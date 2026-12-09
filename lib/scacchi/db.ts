import sql from '@/lib/db';
import { REPERTORIO_MINI } from './repertorio';
import { SET_PREDEFINITO, setValido, type SetPezzi } from './pezzi';
import { aperturaPartita, leggiPgn, type Review } from './partita';

// Tab Scacchi: partite (chess.com, PGN incollati, partite contro il bot), review del motore e commenti di Claude.

let ensured = false;

export async function ensureScacchiSchema() {
  if (ensured) return;
  // Stessa definizione di lib/schema.ts: la tab Scacchi non dipende dalle tabelle dei preventivi.
  await sql`
    CREATE TABLE IF NOT EXISTS impostazioni (
      chiave TEXT PRIMARY KEY,
      valore JSONB NOT NULL,
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS scacchi_partite (
      id SERIAL PRIMARY KEY,
      fonte TEXT NOT NULL,
      profilo_id INTEGER NOT NULL DEFAULT 1,
      url TEXT,
      pgn TEXT NOT NULL,
      bianco TEXT,
      nero TEXT,
      colore_mio TEXT,
      elo_bianco INTEGER,
      elo_nero INTEGER,
      risultato TEXT,
      esito_mio TEXT,
      cadenza TEXT,
      time_control TEXT,
      eco TEXT,
      apertura TEXT,
      mosse INTEGER NOT NULL DEFAULT 0,
      giocata_il TIMESTAMPTZ,
      review JSONB,
      accuratezza_mia NUMERIC(5,1),
      accuratezza_avv NUMERIC(5,1),
      analizzata_il TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS scacchi_partite_data ON scacchi_partite (giocata_il DESC)`;
  // Profili: ogni dato appartiene a un profilo. Il profilo 1 è Mauro (dati già esistenti).
  await sql`
    CREATE TABLE IF NOT EXISTS scacchi_profili (
      id SERIAL PRIMARY KEY,
      nome TEXT NOT NULL,
      username TEXT,
      ultimo_archivio TEXT,
      pezzi TEXT,
      repertorio TEXT[],
      principiante BOOLEAN NOT NULL DEFAULT false,
      sessioni_valide_dal TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      created_at TIMESTAMPTZ DEFAULT NOW()
    )
  `;
  const [vecchie] = await sql`SELECT valore FROM impostazioni WHERE chiave = 'scacchi'`;
  const v = (vecchie?.valore ?? {}) as { username?: string; ultimoArchivio?: string; pezzi?: string };
  await sql`
    INSERT INTO scacchi_profili (id, nome, username, ultimo_archivio, pezzi)
    VALUES (1, 'Mauro', ${v.username ?? null}, ${v.ultimoArchivio ?? null}, ${v.pezzi ?? null})
    ON CONFLICT (id) DO NOTHING
  `;
  await sql`SELECT setval(pg_get_serial_sequence('scacchi_profili', 'id'), GREATEST((SELECT MAX(id) FROM scacchi_profili), 1))`;
  // Migrazione delle installazioni esistenti: profilo sulle partite, url unico per profilo
  // (una partita tra due profili compare in entrambi).
  await sql`ALTER TABLE scacchi_partite ADD COLUMN IF NOT EXISTS profilo_id INTEGER NOT NULL DEFAULT 1`;
  await sql`ALTER TABLE scacchi_partite DROP CONSTRAINT IF EXISTS scacchi_partite_url_key`;
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS scacchi_partite_profilo_url ON scacchi_partite (profilo_id, url)`;
  await sql`CREATE INDEX IF NOT EXISTS scacchi_partite_profilo ON scacchi_partite (profilo_id, giocata_il DESC)`;
  await sql`
    CREATE TABLE IF NOT EXISTS scacchi_commenti (
      id SERIAL PRIMARY KEY,
      partita_id INTEGER NOT NULL REFERENCES scacchi_partite(id) ON DELETE CASCADE,
      ply INTEGER NOT NULL,
      testo TEXT NOT NULL,
      linea TEXT[] NOT NULL DEFAULT '{}',
      autore TEXT NOT NULL DEFAULT 'claude',
      created_at TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE (partita_id, ply)
    )
  `;
  ensured = true;
}

// ── Profili ──────────────────────────────────────────────────────────────

export type Profilo = {
  id: number;
  nome: string;
  username: string | null;
  ultimoArchivio: string | null;
  pezzi: SetPezzi;
  /** Linee del repertorio del profilo; null = tutto il repertorio. */
  repertorio: string[] | null;
  principiante: boolean;
  sessioniValideDal: string;
};

/** Compatibilità con il codice che leggeva le impostazioni globali. */
export type ImpostazioniScacchi = Pick<Profilo, 'username' | 'ultimoArchivio' | 'pezzi'>;

type RigaProfilo = {
  id: number;
  nome: string;
  username: string | null;
  ultimo_archivio: string | null;
  pezzi: string | null;
  repertorio: string[] | null;
  principiante: boolean;
  sessioni_valide_dal: string | Date;
};

function profilo(r: RigaProfilo): Profilo {
  return {
    id: r.id,
    nome: r.nome,
    username: r.username,
    ultimoArchivio: r.ultimo_archivio,
    pezzi: setValido(r.pezzi) ? r.pezzi : SET_PREDEFINITO,
    repertorio: r.repertorio,
    principiante: r.principiante,
    sessioniValideDal: new Date(r.sessioni_valide_dal).toISOString(),
  };
}

export async function listaProfili(): Promise<Profilo[]> {
  await ensureScacchiSchema();
  return ((await sql`SELECT * FROM scacchi_profili ORDER BY id`) as RigaProfilo[]).map(profilo);
}

export async function leggiProfilo(id: number): Promise<Profilo | null> {
  await ensureScacchiSchema();
  const [r] = await sql`SELECT * FROM scacchi_profili WHERE id = ${id}`;
  return r ? profilo(r as RigaProfilo) : null;
}

export async function creaProfilo(p: { nome: string; username?: string | null; principiante?: boolean; repertorio?: string[] | null }) {
  await ensureScacchiSchema();
  const nome = p.nome.trim();
  if (!nome || nome.length > 40) throw new Error('Nome del profilo non valido');
  const [r] = await sql`
    INSERT INTO scacchi_profili (nome, username, principiante, repertorio)
    VALUES (${nome}, ${p.username?.trim().toLowerCase() || null}, ${p.principiante ?? false}, ${p.repertorio ?? (p.principiante ? REPERTORIO_MINI : null)})
    RETURNING id
  `;
  return r.id as number;
}

export async function aggiornaProfilo(id: number, p: Partial<Pick<Profilo, 'nome' | 'username' | 'pezzi' | 'repertorio' | 'principiante' | 'ultimoArchivio'>>) {
  const att = await leggiProfilo(id);
  if (!att) throw new Error('Profilo non trovato');
  const username = p.username !== undefined ? p.username?.trim().toLowerCase() || null : att.username;
  // Cambiando username si riparte dall'inizio dello storico.
  const ultimo = p.username !== undefined && username !== att.username ? null : p.ultimoArchivio !== undefined ? p.ultimoArchivio : att.ultimoArchivio;
  await sql`
    UPDATE scacchi_profili SET
      nome = ${p.nome?.trim() || att.nome},
      username = ${username},
      ultimo_archivio = ${ultimo},
      pezzi = ${p.pezzi ?? att.pezzi},
      repertorio = ${p.repertorio !== undefined ? p.repertorio : att.repertorio},
      principiante = ${p.principiante ?? att.principiante}
    WHERE id = ${id}
  `;
  return (await leggiProfilo(id))!;
}

/** Chiude tutte le sessioni giocatore del profilo (link e dispositivi già collegati). */
export async function revocaSessioni(id: number) {
  await ensureScacchiSchema();
  await sql`UPDATE scacchi_profili SET sessioni_valide_dal = NOW() WHERE id = ${id}`;
}

/** `pid` predefinito 1 (Mauro): firma compatibile con il collaudo. */
export async function leggiImpostazioni(pid: number = 1): Promise<ImpostazioniScacchi> {
  const p = await leggiProfilo(pid);
  if (!p) throw new Error('Profilo non trovato');
  return { username: p.username, ultimoArchivio: p.ultimoArchivio, pezzi: p.pezzi };
}

export async function salvaImpostazioni(pid: number, p: Partial<ImpostazioniScacchi>) {
  const n = await aggiornaProfilo(pid, p);
  return { username: n.username, ultimoArchivio: n.ultimoArchivio, pezzi: n.pezzi };
}

// ── Partite ──────────────────────────────────────────────────────────────

export type NuovaPartita = {
  fonte: 'chesscom' | 'pgn' | 'bot';
  pgn: string;
  url?: string | null;
  cadenza?: string | null;
  /** Colore giocato da Mauro; se manca lo deduco dallo username chess.com. */
  coloreMio?: 'w' | 'b' | null;
  giocataIl?: string | null;
};

function esito(risultato: string | undefined, colore: 'w' | 'b' | null) {
  if (!colore || !risultato || risultato === '*') return null;
  if (risultato === '1/2-1/2') return 'patta';
  const vinceBianco = risultato === '1-0';
  return vinceBianco === (colore === 'w') ? 'vinta' : 'persa';
}

function dataDaIntestazioni(h: Record<string, string>): string | null {
  const d = (h.UTCDate || h.Date || '').replace(/\./g, '-');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return null;
  const t = /^\d{2}:\d{2}:\d{2}$/.test(h.UTCTime || '') ? h.UTCTime : '12:00:00';
  return `${d}T${t}Z`;
}

/** Inserisce una partita. Restituisce l'id, o null se esiste già (stesso url). */
export async function salvaPartita(pid: number, n: NuovaPartita): Promise<number | null> {
  await ensureScacchiSchema();
  const p = leggiPgn(n.pgn); // lancia se il PGN non è valido
  // Un testo che chess.js legge senza mosse (es. un JSON preso per commento) non è una partita (S28).
  if (!p.mosse.length) throw new Error('PGN senza mosse');
  const h = p.intestazioni;
  let colore = n.coloreMio ?? null;
  if (!colore) {
    const { username } = await leggiImpostazioni(pid);
    const u = username?.toLowerCase();
    if (u && h.White?.toLowerCase() === u) colore = 'w';
    else if (u && h.Black?.toLowerCase() === u) colore = 'b';
  }
  const url = n.url ?? h.Link ?? null;
  // Senza link (PGN incollato) la stessa partita si riconosce dal PGN, a meno degli spazi (R48):
  // mandata di nuovo non crea una seconda riga.
  if (!url) {
    const normale = n.pgn.trim().replace(/\s+/g, ' ');
    const [gia] = await sql`
      SELECT id FROM scacchi_partite
      WHERE profilo_id = ${pid} AND url IS NULL AND btrim(regexp_replace(pgn, '\\s+', ' ', 'g')) = ${normale}
      LIMIT 1
    `;
    if (gia) return null;
  }
  const ap = aperturaPartita(p);
  const num = (x?: string) => (x && /^\d+$/.test(x) ? Number(x) : null);
  const rows = await sql`
    INSERT INTO scacchi_partite
      (profilo_id, fonte, url, pgn, bianco, nero, colore_mio, elo_bianco, elo_nero, risultato, esito_mio,
       cadenza, time_control, eco, apertura, mosse, giocata_il)
    VALUES
      (${pid}, ${n.fonte}, ${url}, ${n.pgn}, ${h.White ?? null}, ${h.Black ?? null}, ${colore},
       ${num(h.WhiteElo)}, ${num(h.BlackElo)}, ${h.Result ?? null}, ${esito(h.Result, colore)},
       ${n.cadenza ?? null}, ${h.TimeControl ?? null}, ${ap?.eco ?? h.ECO ?? null}, ${ap?.nome ?? null},
       ${p.mosse.length}, ${n.giocataIl ?? dataDaIntestazioni(h)})
    ON CONFLICT (profilo_id, url) DO NOTHING
    RETURNING id
  `;
  return rows[0]?.id ?? null;
}

export type RigaPartita = {
  id: number;
  fonte: string;
  url: string | null;
  bianco: string | null;
  nero: string | null;
  colore_mio: 'w' | 'b' | null;
  elo_bianco: number | null;
  elo_nero: number | null;
  risultato: string | null;
  esito_mio: 'vinta' | 'persa' | 'patta' | null;
  cadenza: string | null;
  eco: string | null;
  apertura: string | null;
  mosse: number;
  giocata_il: string | null;
  accuratezza_mia: number | null;
  accuratezza_avv: number | null;
  analizzata: boolean;
  /** 2 = review con "mancata" e tempi; le precedenti vanno rianalizzate. */
  versione_review?: number;
  commenti: number;
};

export type FiltriPartite = {
  esito?: 'vinta' | 'persa' | 'patta';
  apertura?: string;
  colore?: 'w' | 'b';
  cadenza?: string;
  analizzate?: boolean;
  limite?: number;
  offset?: number;
};

export async function listaPartite(pid: number, f: FiltriPartite = {}): Promise<RigaPartita[]> {
  await ensureScacchiSchema();
  const ap = f.apertura ? `%${f.apertura}%` : null;
  const rows = await sql`
    SELECT p.id, p.fonte, p.url, p.bianco, p.nero, p.colore_mio, p.elo_bianco, p.elo_nero, p.risultato,
           p.esito_mio, p.cadenza, p.eco, p.apertura, p.mosse, p.giocata_il,
           p.accuratezza_mia::float AS accuratezza_mia, p.accuratezza_avv::float AS accuratezza_avv,
           (p.review IS NOT NULL) AS analizzata,
           COALESCE((p.review->>'versione')::int, 1) AS versione_review,
           (SELECT COUNT(*)::int FROM scacchi_commenti c WHERE c.partita_id = p.id) AS commenti
    FROM scacchi_partite p
    WHERE p.profilo_id = ${pid}
      AND (${f.esito ?? null}::text IS NULL OR p.esito_mio = ${f.esito ?? null})
      AND (${ap}::text IS NULL OR p.apertura ILIKE ${ap} OR p.eco ILIKE ${ap})
      AND (${f.colore ?? null}::text IS NULL OR p.colore_mio = ${f.colore ?? null})
      AND (${f.cadenza ?? null}::text IS NULL OR p.cadenza = ${f.cadenza ?? null})
      AND (${f.analizzate ?? null}::boolean IS NULL OR (p.review IS NOT NULL) = ${f.analizzate ?? null})
    ORDER BY p.giocata_il DESC NULLS LAST, p.id DESC
    LIMIT ${f.limite ?? 50} OFFSET ${f.offset ?? 0}
  `;
  return rows as RigaPartita[];
}

export type Commento = { ply: number; testo: string; linea: string[]; autore: string };

export type PartitaCompleta = RigaPartita & { pgn: string; review: Review | null; commentiLista: Commento[] };

export async function leggiPartita(pid: number, id: number): Promise<PartitaCompleta | null> {
  await ensureScacchiSchema();
  const [p] = await sql`
    SELECT p.*, p.accuratezza_mia::float AS accuratezza_mia, p.accuratezza_avv::float AS accuratezza_avv,
           (p.review IS NOT NULL) AS analizzata
    FROM scacchi_partite p WHERE p.id = ${id} AND p.profilo_id = ${pid}
  `;
  if (!p) return null;
  const commenti = await sql`
    SELECT ply, testo, linea, autore FROM scacchi_commenti WHERE partita_id = ${id} ORDER BY ply
  `;
  return { ...(p as PartitaCompleta), commenti: commenti.length, commentiLista: commenti as Commento[] };
}

export async function salvaReview(pid: number, id: number, review: Review) {
  await ensureScacchiSchema();
  const [p] = await sql`SELECT colore_mio FROM scacchi_partite WHERE id = ${id} AND profilo_id = ${pid}`;
  if (!p) throw new Error('Partita non trovata');
  // Senza colore noto non so quale accuratezza è la mia: la imposta impostaColore.
  const mio = p.colore_mio as 'w' | 'b' | null;
  const avv = mio === 'w' ? 'b' : 'w';
  await sql`
    UPDATE scacchi_partite
    SET review = ${JSON.stringify(review)}::jsonb,
        accuratezza_mia = ${mio ? review.accuratezza[mio] : null},
        accuratezza_avv = ${mio ? review.accuratezza[avv] : null},
        analizzata_il = NOW()
    WHERE id = ${id} AND profilo_id = ${pid}
  `;
}

export async function impostaColore(pid: number, id: number, colore: 'w' | 'b') {
  await ensureScacchiSchema();
  const [p] = await sql`SELECT risultato, review FROM scacchi_partite WHERE id = ${id} AND profilo_id = ${pid}`;
  if (!p) throw new Error('Partita non trovata');
  const r = p.review as Review | null;
  const avv = colore === 'w' ? 'b' : 'w';
  await sql`
    UPDATE scacchi_partite
    SET colore_mio = ${colore}, esito_mio = ${esito(p.risultato, colore)},
        accuratezza_mia = ${r?.accuratezza[colore] ?? null}, accuratezza_avv = ${r?.accuratezza[avv] ?? null}
    WHERE id = ${id} AND profilo_id = ${pid}
  `;
}

export async function eliminaPartita(pid: number, id: number) {
  await ensureScacchiSchema();
  await sql`DELETE FROM scacchi_partite WHERE id = ${id} AND profilo_id = ${pid}`;
}

// ── Commenti (scritti da Claude via MCP, o a mano) ───────────────────────

export async function salvaCommenti(pid: number, partitaId: number, commenti: { ply: number; testo: string; linea?: string[] }[], autore = 'claude') {
  await ensureScacchiSchema();
  const [p] = await sql`SELECT mosse FROM scacchi_partite WHERE id = ${partitaId} AND profilo_id = ${pid}`;
  if (!p) throw new Error('Partita non trovata');
  for (const c of commenti) {
    if (c.ply < 0 || c.ply > p.mosse) throw new Error(`Ply ${c.ply} fuori dalla partita (0-${p.mosse})`);
  }
  for (const c of commenti) {
    await sql`
      INSERT INTO scacchi_commenti (partita_id, ply, testo, linea, autore)
      VALUES (${partitaId}, ${c.ply}, ${c.testo}, ${c.linea ?? []}, ${autore})
      ON CONFLICT (partita_id, ply) DO UPDATE SET testo = EXCLUDED.testo, linea = EXCLUDED.linea,
        autore = EXCLUDED.autore, created_at = NOW()
    `;
  }
  return commenti.length;
}

export async function eliminaCommento(pid: number, partitaId: number, ply: number) {
  await ensureScacchiSchema();
  await sql`
    DELETE FROM scacchi_commenti
    WHERE partita_id = ${partitaId} AND ply = ${ply}
      AND partita_id IN (SELECT id FROM scacchi_partite WHERE profilo_id = ${pid})
  `;
}
