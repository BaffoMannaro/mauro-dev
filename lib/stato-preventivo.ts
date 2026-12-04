import sql from './db';
import { scadenzaRiaperta } from './scadenza';

// Stati di un preventivo e regole che non dipendono da chi agisce:
// - quali stati esistono e quali sono "chiusi";
// - quando smette di funzionare il link pubblico di un preventivo chiuso (30 giorni);
// - come Mauro riapre un preventivo (reset o stato rimesso a mano a "inviato");
// - cosa scrive uno stato messo a mano (date, mai email).

export const STATI_PREVENTIVO = ['inviato', 'accettato', 'rifiutato', 'archiviato'] as const;
export type StatoPreventivo = (typeof STATI_PREVENTIVO)[number];

export const statoAmmesso = (s: unknown): s is StatoPreventivo =>
  typeof s === 'string' && (STATI_PREVENTIVO as readonly string[]).includes(s);

/** Chiuso: il cliente non può più accettare né rifiutare. Solo Mauro lo riapre. */
export const eChiuso = (stato: unknown) => stato === 'accettato' || stato === 'rifiutato' || stato === 'archiviato';

/** Il link pubblico di un preventivo chiuso smette di funzionare dopo 30 × 24 ore dalla chiusura. */
export const GIORNI_LINK_DOPO_CHIUSURA = 30;

type RigaStato = { stato?: unknown; accettato_at?: unknown; rifiutato_at?: unknown; updated_at?: unknown };

/** Data di chiusura: accettazione, rifiuto o (archiviato) ultima modifica di stato. */
export function chiusoIl(p: RigaStato): Date | null {
  const v = p.stato === 'accettato' ? p.accettato_at : p.stato === 'rifiutato' ? p.rifiutato_at : p.stato === 'archiviato' ? p.updated_at : null;
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Il link pubblico non funziona più? Solo per i preventivi chiusi da più di 30 giorni.
 * Un preventivo chiuso senza data (dato vecchio) non perde il link.
 */
export function linkScaduto(p: RigaStato, ora = Date.now()) {
  if (!eChiuso(p.stato)) return false;
  const d = chiusoIl(p);
  if (!d) return false;
  return ora > d.getTime() + GIORNI_LINK_DOPO_CHIUSURA * 24 * 60 * 60 * 1000;
}

/**
 * Preventivo del link pubblico `/p/<token>`: null se il token non esiste o se il link è scaduto
 * (le rotte pubbliche rispondono allo stesso modo nei due casi).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function preventivoDelLink(token: string): Promise<any | null> {
  if (!token) return null;
  const [p] = await sql`SELECT * FROM preventivi WHERE token = ${token}`;
  if (!p || linkScaduto(p)) return null;
  return p;
}

export interface EsitoRiapertura {
  riaperto: boolean;
  nuova_scadenza: string | null;
}

/**
 * Riporta a "inviato" un preventivo chiuso: si cancellano date, firmatario, IP, browser e stato
 * della conferma; la scadenza si sposta a oggi + la durata originale. Su un preventivo già
 * "inviato" non fa nulla. Lancia se il preventivo non esiste.
 */
export async function riapriPreventivo(id: number): Promise<EsitoRiapertura> {
  const [p] = await sql`SELECT * FROM preventivi WHERE id = ${id}`;
  if (!p) throw new Error(`Preventivo ${id} non trovato`);
  if (!eChiuso(p.stato)) return { riaperto: false, nuova_scadenza: null };
  const nuova = scadenzaRiaperta(p);
  const fatto = await sql`
    UPDATE preventivi SET
      stato = 'inviato',
      accettato_at = NULL, accettato_ip = NULL, accettato_ua = NULL,
      accettato_nome = NULL, accettato_cognome = NULL, accettato_email = NULL,
      rifiutato_at = NULL,
      conferma_email_at = NULL, conferma_email_errore = NULL,
      scadenza = ${nuova}::date,
      updated_at = NOW()
    WHERE id = ${id} AND stato = ${p.stato}
    RETURNING id
  `;
  if (!fatto.length) return { riaperto: false, nuova_scadenza: null };
  return { riaperto: true, nuova_scadenza: nuova };
}

/**
 * Stato messo a mano da Mauro (gestionale o Claude). Non parte nessuna email.
 * - inviato: come il reset (riapriPreventivo); su un preventivo già inviato non cambia nulla;
 * - accettato / rifiutato: si scrive la data (vale per la scadenza del link);
 * - archiviato: si aggiorna solo updated_at (data di chiusura per il link).
 * Lo stesso stato di prima non cambia nulla.
 */
export async function impostaStatoManuale(id: number, stato: StatoPreventivo) {
  if (stato === 'inviato') {
    await riapriPreventivo(id);
    return;
  }
  const [p] = await sql`SELECT stato FROM preventivi WHERE id = ${id}`;
  if (!p) throw new Error(`Preventivo ${id} non trovato`);
  if (p.stato === stato) return;
  if (stato === 'accettato') {
    await sql`UPDATE preventivi SET stato = 'accettato', accettato_at = NOW(), rifiutato_at = NULL, updated_at = NOW() WHERE id = ${id}`;
  } else if (stato === 'rifiutato') {
    await sql`UPDATE preventivi SET stato = 'rifiutato', rifiutato_at = NOW(), accettato_at = NULL, updated_at = NOW() WHERE id = ${id}`;
  } else {
    await sql`UPDATE preventivi SET stato = 'archiviato', updated_at = NOW() WHERE id = ${id}`;
  }
}
