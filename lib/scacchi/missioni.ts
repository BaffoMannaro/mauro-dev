import sql from '@/lib/db';
import { ensureScacchiSchema, type RigaPartita } from './db';
import { aderenza, persaPerTempo, PROGRAMMA, type Aderenza, type RegoleMissione } from './coach';
import type { Review } from './partita';
import { REPERTORIO } from './repertorio';
import { allenamentiDal, registraAllenamento } from './allenamento';
import { FINALI } from './finali';

// Missioni del coach e avanzamento dei drill sul repertorio.

let ensured = false;

export async function ensureMissioniSchema() {
  await ensureScacchiSchema();
  if (ensured) return;
  await sql`
    CREATE TABLE IF NOT EXISTS scacchi_missioni (
      id SERIAL PRIMARY KEY,
      codice TEXT,
      titolo TEXT NOT NULL,
      descrizione TEXT NOT NULL,
      regole JSONB NOT NULL,
      stato TEXT NOT NULL DEFAULT 'attiva',
      inizio TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      fine TIMESTAMPTZ,
      feedback TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS scacchi_drill (
      linea_id TEXT PRIMARY KEY,
      livello INTEGER NOT NULL DEFAULT 0,
      ripassi INTEGER NOT NULL DEFAULT 0,
      errori INTEGER NOT NULL DEFAULT 0,
      ultimo TIMESTAMPTZ,
      prossimo TIMESTAMPTZ
    )
  `;
  // Profili: missioni e drill appartengono a un profilo (1 = Mauro, dati esistenti).
  await sql`ALTER TABLE scacchi_missioni ADD COLUMN IF NOT EXISTS profilo_id INTEGER NOT NULL DEFAULT 1`;
  await sql`ALTER TABLE scacchi_drill ADD COLUMN IF NOT EXISTS profilo_id INTEGER NOT NULL DEFAULT 1`;
  // La chiave del drill diventa (profilo, linea): due profili possono ripassare la stessa linea.
  const [pk] = await sql`
    SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
    WHERE conrelid = 'scacchi_drill'::regclass AND contype = 'p'
  `;
  if (pk && !String(pk.def).includes('profilo_id')) {
    await sql`ALTER TABLE scacchi_drill DROP CONSTRAINT scacchi_drill_pkey`;
    await sql`ALTER TABLE scacchi_drill ADD PRIMARY KEY (profilo_id, linea_id)`;
  }
  ensured = true;
}

// ── Drill (ripetizione spaziata semplice) ─────────────────────────────

/** Giorni di attesa per livello: dopo un ripasso perfetto si sale di livello. */
const INTERVALLI = [0, 1, 3, 7, 14, 30];

export type StatoDrill = { linea_id: string; livello: number; ripassi: number; errori: number; ultimo: string | null; prossimo: string | null };

export async function statoDrill(pid: number): Promise<Record<string, StatoDrill>> {
  await ensureMissioniSchema();
  const rows = (await sql`SELECT * FROM scacchi_drill WHERE profilo_id = ${pid}`) as StatoDrill[];
  return Object.fromEntries(rows.map((r) => [r.linea_id, r]));
}

/** Registra un ripasso: errori = mosse sbagliate nel giro. Zero errori fa salire di livello. */
export async function registraRipasso(pid: number, lineaId: string, errori: number) {
  if (!REPERTORIO.some((l) => l.id === lineaId)) throw new Error('Linea sconosciuta');
  await ensureMissioniSchema();
  const [r] = await sql`SELECT livello FROM scacchi_drill WHERE profilo_id = ${pid} AND linea_id = ${lineaId}`;
  const prima = (r?.livello as number | undefined) ?? 0;
  const livello = errori === 0 ? Math.min(prima + 1, INTERVALLI.length - 1) : Math.max(0, prima - 1);
  const giorni = errori === 0 ? INTERVALLI[livello] : 0;
  await sql`
    INSERT INTO scacchi_drill (profilo_id, linea_id, livello, ripassi, errori, ultimo, prossimo)
    VALUES (${pid}, ${lineaId}, ${livello}, 1, ${errori}, NOW(), NOW() + make_interval(days => ${giorni}))
    ON CONFLICT (profilo_id, linea_id) DO UPDATE SET livello = EXCLUDED.livello, ripassi = scacchi_drill.ripassi + 1,
      errori = scacchi_drill.errori + EXCLUDED.errori, ultimo = NOW(), prossimo = EXCLUDED.prossimo
  `;
  await registraAllenamento(pid, 'drill', lineaId, errori === 0);
  return { livello, prossimo_tra_giorni: giorni };
}

/** Una linea è "imparata" per le missioni quando ha almeno un ripasso perfetto (livello >= 1). */
export function imparata(s?: StatoDrill) {
  return !!s && s.livello >= 1;
}

// ── Missioni ─────────────────────────────────────────────────────────

export type Missione = {
  id: number;
  profilo_id: number;
  codice: string | null;
  titolo: string;
  descrizione: string;
  regole: RegoleMissione;
  stato: 'attiva' | 'completata' | 'annullata';
  inizio: string;
  fine: string | null;
  feedback: string | null;
};

export async function listaMissioni(pid: number): Promise<Missione[]> {
  await ensureMissioniSchema();
  return (await sql`SELECT * FROM scacchi_missioni WHERE profilo_id = ${pid} ORDER BY inizio DESC, id DESC`) as Missione[];
}

export async function missioneAttiva(pid: number): Promise<Missione | null> {
  await ensureMissioniSchema();
  const [m] = await sql`SELECT * FROM scacchi_missioni WHERE profilo_id = ${pid} AND stato = 'attiva' ORDER BY inizio DESC LIMIT 1`;
  return (m as Missione) ?? null;
}

export async function creaMissione(pid: number, m: { codice?: string | null; titolo: string; descrizione: string; regole: RegoleMissione }) {
  await ensureMissioniSchema();
  const sconosciute = m.regole.linee.filter((id) => !REPERTORIO.some((l) => l.id === id));
  if (sconosciute.length) throw new Error(`Linee sconosciute: ${sconosciute.join(', ')}`);
  const finaliIgnoti = (m.regole.finali ?? []).filter((id) => !FINALI.some((f) => f.id === id));
  if (finaliIgnoti.length) throw new Error(`Finali sconosciuti: ${finaliIgnoti.join(', ')}`);
  // Una sola missione attiva alla volta.
  await sql`UPDATE scacchi_missioni SET stato = 'annullata', fine = NOW() WHERE profilo_id = ${pid} AND stato = 'attiva'`;
  const [r] = await sql`
    INSERT INTO scacchi_missioni (profilo_id, codice, titolo, descrizione, regole)
    VALUES (${pid}, ${m.codice ?? null}, ${m.titolo}, ${m.descrizione}, ${JSON.stringify(m.regole)}::jsonb)
    RETURNING id
  `;
  return r.id as number;
}

/** Attiva la prossima missione del programma non ancora completata. */
export async function attivaProssima(pid: number) {
  const fatte = new Set((await listaMissioni(pid)).filter((m) => m.stato === 'completata').map((m) => m.codice));
  const p = PROGRAMMA.find((x) => !fatte.has(x.codice));
  if (!p) throw new Error('Programma completato: chiedi a Claude una missione nuova');
  return creaMissione(pid, p);
}

export async function chiudiMissione(pid: number, id: number, stato: 'completata' | 'annullata', feedback?: string) {
  await ensureMissioniSchema();
  const r = await sql`
    UPDATE scacchi_missioni SET stato = ${stato}, fine = NOW(), feedback = COALESCE(${feedback ?? null}, feedback)
    WHERE id = ${id} AND profilo_id = ${pid}
    RETURNING id
  `;
  // Un id che non esiste è un errore (S30), non un aggiornamento a vuoto.
  if (!r.length) throw new Error('Missione non trovata');
}

export async function salvaFeedback(pid: number, id: number, feedback: string) {
  await ensureMissioniSchema();
  const r = await sql`UPDATE scacchi_missioni SET feedback = ${feedback} WHERE id = ${id} AND profilo_id = ${pid} RETURNING id`;
  if (!r.length) throw new Error('Missione non trovata');
}

export type PartitaMissione = Pick<
  RigaPartita,
  'id' | 'bianco' | 'nero' | 'colore_mio' | 'esito_mio' | 'apertura' | 'eco' | 'giocata_il' | 'accuratezza_mia' | 'cadenza'
> & { aderenza: Aderenza; persaPerTempo: boolean; gravi: number | null; analizzata: boolean; aggiornata: boolean };

export type Avanzamento = {
  missione: Missione;
  partite: PartitaMissione[];
  giocate: number;
  inRegola: number;
  vinte: number;
  perse: number;
  patte: number;
  persePerTempo: number;
  analizzate: number;
  accuratezzaMedia: number | null;
  graviMedi: number | null;
  deviazioni: { mossa: string; attesa: string; volte: number }[];
  obiettivi: { testo: string; ok: boolean | null }[];
  completa: boolean;
};

export async function avanzamento(m: Missione): Promise<Avanzamento> {
  await ensureMissioniSchema();
  const cad = m.regole.cadenze ?? [];
  const rows = await sql`
    SELECT id, bianco, nero, colore_mio, esito_mio, apertura, eco, giocata_il, cadenza, pgn, review,
           accuratezza_mia::float AS accuratezza_mia
    FROM scacchi_partite
    WHERE profilo_id = ${m.profilo_id ?? 1} AND colore_mio IS NOT NULL AND giocata_il >= ${m.inizio}
      AND (${m.fine}::timestamptz IS NULL OR giocata_il <= ${m.fine})
      AND (cardinality(${cad}::text[]) = 0 OR cadenza = ANY(${cad}::text[]))
    ORDER BY giocata_il ASC
    LIMIT ${m.regole.partite}
  `;
  const partite: PartitaMissione[] = rows.map((r) => {
    const review = r.review as Review | null;
    const colore = r.colore_mio as 'w' | 'b';
    return {
      id: r.id,
      bianco: r.bianco,
      nero: r.nero,
      colore_mio: colore,
      esito_mio: r.esito_mio,
      apertura: r.apertura,
      eco: r.eco,
      giocata_il: r.giocata_il,
      cadenza: r.cadenza,
      accuratezza_mia: r.accuratezza_mia,
      aderenza: aderenza(r.pgn, colore, m.regole.linee),
      persaPerTempo: persaPerTempo(r.pgn, colore),
      gravi: review ? review.conteggi[colore].grave : null,
      analizzata: !!review,
      aggiornata: (review?.versione ?? 1) >= 2,
    };
  });
  const n = partite.length;
  const conta = (f: (p: PartitaMissione) => boolean) => partite.filter(f).length;
  const acc = partite.filter((p) => p.accuratezza_mia !== null).map((p) => Number(p.accuratezza_mia));
  const gr = partite.filter((p) => p.gravi !== null).map((p) => p.gravi as number);
  const dev = new Map<string, { mossa: string; attesa: string; volte: number }>();
  for (const p of partite) {
    const d = p.aderenza.deviazione;
    if (!d) continue;
    const k = `${d.attesa}|${d.giocata}`;
    const x = dev.get(k) ?? { mossa: d.giocata, attesa: d.attesa, volte: 0 };
    x.volte++;
    dev.set(k, x);
  }
  const r = m.regole;
  const inRegola = conta((p) => p.aderenza.inRegola);
  const persePerTempo = conta((p) => p.persaPerTempo);
  const graviMedi = gr.length ? Math.round((gr.reduce((s, x) => s + x, 0) / gr.length) * 10) / 10 : null;
  const finita = n >= r.partite;
  const obiettivi: { testo: string; ok: boolean | null }[] = [{ testo: `${r.partite} partite giocate`, ok: finita ? true : null }];
  if (r.minInRegola !== undefined) obiettivi.push({ testo: `Almeno ${r.minInRegola} partite nel repertorio`, ok: finita ? inRegola >= r.minInRegola : null });
  if (r.maxPersePerTempo !== undefined)
    obiettivi.push({ testo: r.maxPersePerTempo === 0 ? 'Nessuna partita persa per tempo' : `Al massimo ${r.maxPersePerTempo} perse per tempo`, ok: persePerTempo > r.maxPersePerTempo ? false : finita ? true : null });
  const fatti = await allenamentiDal(m.inizio, m.fine, m.profilo_id ?? 1);
  if (r.puzzle) obiettivi.push({ testo: `Risolvi ${r.puzzle} puzzle (fatti: ${Math.min(fatti.puzzleRisolti, r.puzzle)})`, ok: fatti.puzzleRisolti >= r.puzzle ? true : null });
  for (const f of r.finali ?? []) {
    const nome = FINALI.find((x) => x.id === f)?.titolo ?? f;
    obiettivi.push({ testo: `Completa il finale: ${nome}`, ok: fatti.finaliCompletati.includes(f) ? true : null });
  }
  if (r.maxGraviMedi !== undefined)
    obiettivi.push({ testo: `Al massimo ${r.maxGraviMedi} errore grave per partita (media)`, ok: finita && gr.length === n ? (graviMedi ?? 0) <= r.maxGraviMedi : null });
  return {
    missione: m,
    partite,
    giocate: n,
    inRegola,
    vinte: conta((p) => p.esito_mio === 'vinta'),
    perse: conta((p) => p.esito_mio === 'persa'),
    patte: conta((p) => p.esito_mio === 'patta'),
    persePerTempo,
    analizzate: conta((p) => p.analizzata),
    accuratezzaMedia: acc.length ? Math.round((acc.reduce((s, x) => s + x, 0) / acc.length) * 10) / 10 : null,
    graviMedi,
    deviazioni: [...dev.values()].sort((a, b) => b.volte - a.volte),
    obiettivi,
    completa: finita && obiettivi.every((o) => o.ok !== false) && (!r.puzzle || fatti.puzzleRisolti >= r.puzzle) && (r.finali ?? []).every((f) => fatti.finaliCompletati.includes(f)),
  };
}
