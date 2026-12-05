import sql from './db';
import { parseFattura } from './fattura/parse';
import { preparaArchivio } from './fattura/server';
import { chiaveVoce, type Azione, type Osservazione } from './listino';

let ensured = false;

export async function ensureListinoSchema() {
  await preparaArchivio(); // fatture, intestatari, clienti.fonte
  if (ensured) return;
  await sql`
    CREATE TABLE IF NOT EXISTS azioni (
      id SERIAL PRIMARY KEY,
      nome TEXT UNIQUE NOT NULL,
      categoria TEXT,
      unita TEXT,
      note TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )
  `;
  // Descrizione normalizzata → azione: una volta classificata, la stessa voce resta classificata.
  await sql`
    CREATE TABLE IF NOT EXISTS voci_azioni (
      chiave TEXT PRIMARY KEY,
      azione_id INTEGER NOT NULL,
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )
  `;
  ensured = true;
}

export async function leggiAzioni(): Promise<Azione[]> {
  return (await sql`SELECT id, nome, categoria, unita, note FROM azioni ORDER BY categoria NULLS LAST, nome`) as Azione[];
}

const iso = (d: unknown) => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d ?? '').slice(0, 10));

/** Tutte le voci di lavoro: preventivi (voci + canone di manutenzione) e fatture non collegate a preventivi. */
export async function raccogliOsservazioni(): Promise<Osservazione[]> {
  await ensureListinoSchema();
  const mappa = new Map<string, number>(
    (await sql`SELECT chiave, azione_id FROM voci_azioni`).map((r) => [r.chiave as string, r.azione_id as number])
  );
  const out: Osservazione[] = [];
  const push = (o: Omit<Osservazione, 'chiave' | 'azione_id'>) => {
    const chiave = chiaveVoce(o.descrizione);
    if (chiave) out.push({ ...o, chiave, azione_id: mappa.get(chiave) ?? null });
  };

  const preventivi = await sql`
    SELECT p.id, p.oggetto, p.stato, p.voci, p.created_at, p.cliente_id,
           p.meta->'sezioni'->'manutenzione' AS manutenzione,
           COALESCE(c.nome, p.cliente_azienda, p.cliente_nome) AS cliente, c.fonte
    FROM preventivi p LEFT JOIN clienti c ON c.id = p.cliente_id
  `;
  for (const p of preventivi) {
    const base = {
      origine: 'preventivo' as const,
      rif_id: p.id,
      rif: p.oggetto,
      data: iso(p.created_at),
      cliente: p.cliente,
      cliente_id: p.cliente_id,
      fonte: p.fonte,
      stato: p.stato,
      // Svolta = preventivo accettato (un preventivo archiviato non conta: decisione Q2).
      svolto: p.stato === 'accettato',
    };
    for (const v of (p.voci ?? []) as { descrizione?: string | null; quantita?: number; prezzo?: number }[]) {
      push({
        ...base,
        // I preventivi più vecchi hanno un'unica voce senza descrizione: vale l'oggetto.
        descrizione: (v.descrizione || p.oggetto || '').trim(),
        quantita: Number(v.quantita) || 1,
        prezzo: Number(v.prezzo) || 0,
      });
    }
    const man = p.manutenzione as { prezzo?: number } | null;
    if (man && Number(man.prezzo) > 0) {
      push({ ...base, descrizione: 'Manutenzione mensile (canone)', quantita: 1, prezzo: Number(man.prezzo) });
    }
  }

  const fatture = await sql`
    SELECT f.id, f.numero, f.xml, f.stato, to_char(f.data, 'YYYY-MM-DD') AS data,
           COALESCE(f.cliente_id, i.cliente_id) AS cliente_id,
           COALESCE(c.nome, f.cliente_nome) AS cliente, c.fonte
    FROM fatture f
    LEFT JOIN intestatari i ON i.id = f.intestatario_id
    LEFT JOIN clienti c ON c.id = COALESCE(f.cliente_id, i.cliente_id)
    WHERE f.xml IS NOT NULL AND f.preventivo_id IS NULL
  `;
  for (const f of fatture) {
    let fattura;
    try {
      fattura = parseFattura(f.xml);
    } catch {
      continue;
    }
    // Prezzo unitario della riga (DettaglioLinee) così com'è, senza rivalsa INPS (decisione di Mauro, O46–O47).
    for (const l of fattura.linee) {
      push({
        origine: 'fattura',
        rif_id: f.id,
        rif: `Fattura n. ${f.numero}`,
        data: f.data,
        cliente: f.cliente,
        cliente_id: f.cliente_id,
        fonte: f.fonte,
        stato: f.stato,
        svolto: true,
        descrizione: l.descrizione,
        quantita: l.quantita ?? 1,
        prezzo: Math.round(l.prezzoUnitario * 100) / 100,
      });
    }
  }

  return out.sort((a, b) => b.data.localeCompare(a.data));
}

// ─── Gestione azioni ──────────────────────────────────────────

/** Errore di una modifica del listino non accettabile (nome vuoto o già usato, azione inesistente). */
export class ErroreListino extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

/** Azione con lo stesso nome a meno di maiuscole e spazi all'inizio e alla fine (P12, Q10). */
export async function azionePerNome(nome: string): Promise<Azione | null> {
  await ensureListinoSchema();
  const [a] = await sql`
    SELECT id, nome, categoria, unita, note FROM azioni WHERE lower(trim(nome)) = lower(${nome.trim()}) ORDER BY id LIMIT 1
  `;
  return (a as Azione) ?? null;
}

const testoNullo = (v: string | null | undefined) => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** Crea un'azione. Nome vuoto o già usato (a meno di maiuscole e spazi): rifiutata. */
export async function creaAzione(a: { nome: string; categoria?: string | null; unita?: string | null; note?: string | null }) {
  await ensureListinoSchema();
  const nome = typeof a.nome === 'string' ? a.nome.trim() : '';
  if (!nome) throw new ErroreListino('Il nome dell’azione è obbligatorio');
  if (await azionePerNome(nome)) throw new ErroreListino(`Esiste già un’azione «${nome}»`, 409);
  const [row] = await sql`
    INSERT INTO azioni (nome, categoria, unita, note)
    VALUES (${nome}, ${testoNullo(a.categoria)}, ${testoNullo(a.unita)}, ${testoNullo(a.note)})
    RETURNING id, nome, categoria, unita, note
  `;
  return row as Azione;
}

/**
 * Rinomina un'azione o cambia categoria, unità e note (null le svuota; i campi non mandati restano).
 * Con `unisci_in` tutte le sue voci passano all'altra azione e questa non esiste più.
 */
export async function modificaAzione(
  id: number,
  a: { nome?: string; categoria?: string | null; unita?: string | null; note?: string | null; unisci_in?: number }
) {
  await ensureListinoSchema();
  const [attuale] = await sql`SELECT id FROM azioni WHERE id = ${id}`;
  if (!attuale) throw new ErroreListino(`Azione ${id} non trovata`, 404);
  if (a.unisci_in !== undefined && a.unisci_in !== null) {
    if (a.unisci_in === id) throw new ErroreListino('Non si può unire un’azione con sé stessa');
    const [dest] = await sql`SELECT id FROM azioni WHERE id = ${a.unisci_in}`;
    if (!dest) throw new ErroreListino(`Azione ${a.unisci_in} non trovata`, 404);
    // Una sola istruzione: le voci passano all'altra azione e questa sparisce.
    await sql`
      WITH spostate AS (
        UPDATE voci_azioni SET azione_id = ${a.unisci_in}, updated_at = NOW() WHERE azione_id = ${id} RETURNING chiave
      )
      DELETE FROM azioni WHERE id = ${id}
    `;
    return null;
  }
  let nome: string | null = null;
  if (a.nome !== undefined) {
    nome = typeof a.nome === 'string' ? a.nome.trim() : '';
    if (!nome) throw new ErroreListino('Il nome dell’azione è obbligatorio');
    const doppia = await azionePerNome(nome);
    if (doppia && doppia.id !== id) throw new ErroreListino(`Esiste già un’azione «${nome}»`, 409);
  }
  const [row] = await sql`
    UPDATE azioni SET
      nome = COALESCE(${nome}, nome),
      categoria = CASE WHEN ${a.categoria === undefined}::boolean THEN categoria ELSE ${testoNullo(a.categoria)}::text END,
      unita = CASE WHEN ${a.unita === undefined}::boolean THEN unita ELSE ${testoNullo(a.unita)}::text END,
      note = CASE WHEN ${a.note === undefined}::boolean THEN note ELSE ${testoNullo(a.note)}::text END,
      updated_at = NOW()
    WHERE id = ${id}
    RETURNING id, nome, categoria, unita, note
  `;
  return row as Azione;
}

/** Elimina l'azione: le sue voci tornano "da classificare" (nessun dato di lavoro viene toccato). */
export async function eliminaAzione(id: number) {
  await ensureListinoSchema();
  const [a] = await sql`SELECT id FROM azioni WHERE id = ${id}`;
  if (!a) throw new ErroreListino(`Azione ${id} non trovata`, 404);
  await sql`
    WITH libere AS (DELETE FROM voci_azioni WHERE azione_id = ${id} RETURNING chiave)
    DELETE FROM azioni WHERE id = ${id}
  `;
}

/**
 * Assegna le voci (per descrizione) a un'azione, oppure le declassifica con azioneId null.
 * Contano tutte le descrizioni passate, anche quelle che non compaiono ancora in nessuna voce.
 */
export async function classificaVoci(descrizioni: string[], azioneId: number | null) {
  await ensureListinoSchema();
  if (!Array.isArray(descrizioni) || descrizioni.length === 0 || !descrizioni.every((d) => typeof d === 'string')) {
    throw new ErroreListino('Indica almeno una descrizione');
  }
  const chiavi = [...new Set(descrizioni.map(chiaveVoce).filter(Boolean))];
  if (!chiavi.length) throw new ErroreListino('Le descrizioni sono vuote');
  if (azioneId == null) {
    await sql`DELETE FROM voci_azioni WHERE chiave = ANY(${chiavi}::text[])`;
    return chiavi.length;
  }
  const [a] = await sql`SELECT id FROM azioni WHERE id = ${azioneId}`;
  if (!a) throw new ErroreListino(`Azione ${azioneId} non trovata`, 404);
  for (const k of chiavi) {
    await sql`
      INSERT INTO voci_azioni (chiave, azione_id) VALUES (${k}, ${azioneId})
      ON CONFLICT (chiave) DO UPDATE SET azione_id = EXCLUDED.azione_id, updated_at = NOW()
    `;
  }
  return chiavi.length;
}
