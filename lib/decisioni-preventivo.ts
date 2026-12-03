import sql from './db';
import { isScaduto, oggiRoma } from './scadenza';

// Decisioni del cliente su un preventivo: accettazione (link pubblico o portale) e rifiuto (portale).
// Regole comuni:
//  - solo un preventivo "inviato" e non scaduto (scadenza passata sul calendario di Roma);
//  - una decisione sola: l'aggiornamento è condizionato a stato = 'inviato', quindi se arrivano
//    insieme più richieste ne riesce una e le altre ricevono lo stesso rifiuto di un preventivo chiuso;
//  - le email partono solo per la richiesta che riesce (le manda chi chiama, dopo la risposta).

export type Esito = { ok: true; id: number } | { ok: false; status: number; error: string };

const rifiuto = (status: number, error: string): Esito => ({ ok: false, status, error });
const GIA_CHIUSO = 'Il preventivo non è più modificabile: è già stato accettato o rifiutato.';
const SCADUTO = 'Il preventivo è scaduto e non si può più accettare né rifiutare.';

/** Testo pulito: senza spazi all'inizio e alla fine, lunghezza limitata. */
export const pulito = (v: unknown, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/**
 * Email con un formato valido: una sola @, niente spazi, dominio con almeno un punto
 * che non comincia né finisce con un punto e non ha due punti di fila.
 */
export function emailValida(v: unknown): v is string {
  if (typeof v !== 'string') return false;
  const m = /^([^@\s]+)@([^@\s]+)$/.exec(v);
  if (!m) return false;
  const dominio = m[2];
  return dominio.includes('.') && !dominio.startsWith('.') && !dominio.endsWith('.') && !dominio.includes('..');
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Riga = any;

/** Controlli prima di aggiornare: chiuso → 400, scaduto → 400. */
function controllaApribile(p: Riga): Esito | null {
  if (p.stato !== 'inviato') return rifiuto(400, GIA_CHIUSO);
  if (isScaduto(p)) return rifiuto(400, SCADUTO);
  return null;
}

/** Condizione SQL di un preventivo ancora decidibile (inviato e non scaduto, oggi a Roma). */
const ancoraAperto = () => sql`stato = 'inviato' AND (scadenza IS NULL OR scadenza >= ${oggiRoma()}::date)`;

/** Email della scheda se valida, altrimenti l'indirizzo a cui è stato mandato il preventivo. */
export async function destinatarioConferma(p: Riga): Promise<string | null> {
  if (p.cliente_id != null) {
    const [c] = await sql`SELECT email FROM clienti WHERE id = ${p.cliente_id}`;
    const scheda = pulito(c?.email, 320);
    if (emailValida(scheda)) return scheda;
  }
  const inviato = pulito(p.cliente_email, 320);
  return inviato || null;
}

export interface Firmatario {
  nome: string;
  cognome: string;
  email: string;
}

/** Valida nome, cognome ed email di chi accetta dal link (obbligatori, ripuliti dagli spazi). */
export function leggiFirmatario(body: unknown): Firmatario | null {
  const b = (body ?? {}) as Record<string, unknown>;
  const f = { nome: pulito(b.nome, 100), cognome: pulito(b.cognome, 100), email: pulito(b.email, 320) };
  if (!f.nome || !f.cognome || !emailValida(f.email)) return null;
  return f;
}

/** Accettazione dal link pubblico: il firmatario resta registrato, la conferma va alla scheda. */
export async function accettaDalLink(p: Riga, f: Firmatario, ip: string, ua: string): Promise<Esito> {
  const no = controllaApribile(p);
  if (no) return no;
  const fatto = await sql`
    UPDATE preventivi SET
      stato = 'accettato',
      accettato_at = NOW(),
      accettato_ip = ${ip},
      accettato_ua = ${ua},
      accettato_nome = ${f.nome},
      accettato_cognome = ${f.cognome},
      accettato_email = ${f.email},
      vuole_email = true,
      rifiutato_at = NULL,
      conferma_email_at = NULL,
      conferma_email_errore = NULL,
      updated_at = NOW()
    WHERE id = ${p.id} AND ${ancoraAperto()}
    RETURNING id
  `;
  return fatto.length ? { ok: true, id: p.id } : rifiuto(400, GIA_CHIUSO);
}

/** Preventivo della scheda del cliente del portale; null se non c'è o è di un'altra scheda. */
async function delCliente(preventivoId: unknown, clienteId: number): Promise<Riga | null> {
  const id = Number(preventivoId);
  if (!Number.isInteger(id) || id <= 0) return null;
  const [p] = await sql`SELECT * FROM preventivi WHERE id = ${id}`;
  if (!p || p.cliente_id !== clienteId) return null;
  return p;
}

/**
 * Accettazione dal portale: il firmatario è il cliente della scheda (nome della scheda, cognome
 * vuoto); accettato_email è l'indirizzo a cui va la conferma.
 */
export async function accettaDalPortale(preventivoId: unknown, clienteId: number, ip: string, ua: string): Promise<Esito> {
  const p = await delCliente(preventivoId, clienteId);
  if (!p) return rifiuto(404, 'Preventivo non trovato');
  const no = controllaApribile(p);
  if (no) return no;
  const [c] = await sql`SELECT nome FROM clienti WHERE id = ${clienteId}`;
  const email = await destinatarioConferma(p);
  const fatto = await sql`
    UPDATE preventivi SET
      stato = 'accettato',
      accettato_at = NOW(),
      accettato_ip = ${ip},
      accettato_ua = ${ua},
      accettato_nome = ${pulito(c?.nome, 100) || null},
      accettato_cognome = NULL,
      accettato_email = ${email},
      rifiutato_at = NULL,
      conferma_email_at = NULL,
      conferma_email_errore = NULL,
      updated_at = NOW()
    WHERE id = ${p.id} AND cliente_id = ${clienteId} AND ${ancoraAperto()}
    RETURNING id
  `;
  return fatto.length ? { ok: true, id: p.id } : rifiuto(400, GIA_CHIUSO);
}

/** Rifiuto dal portale (senza motivo): solo un preventivo inviato, non scaduto e della scheda. */
export async function rifiutaDalPortale(preventivoId: unknown, clienteId: number): Promise<Esito> {
  const p = await delCliente(preventivoId, clienteId);
  if (!p) return rifiuto(404, 'Preventivo non trovato');
  const no = controllaApribile(p);
  if (no) return no;
  const fatto = await sql`
    UPDATE preventivi SET stato = 'rifiutato', rifiutato_at = NOW(), updated_at = NOW()
    WHERE id = ${p.id} AND cliente_id = ${clienteId} AND ${ancoraAperto()}
    RETURNING id
  `;
  return fatto.length ? { ok: true, id: p.id } : rifiuto(400, GIA_CHIUSO);
}
