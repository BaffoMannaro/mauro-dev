import { NextResponse } from 'next/server';

// Regole comuni delle rotte admin (requisito R41):
// - corpo che non è JSON, campo obbligatorio mancante o di tipo sbagliato → 400, nulla cambia;
// - [id] che non è un numero intero positivo → 400; che non esiste → 404;
// - nessuna risposta di errore riporta il testo di un errore del database o uno stack.

/** Risposta di rifiuto con un messaggio scritto da noi (mai il testo di un'eccezione del database). */
export const rifiuto = (error: string, status = 400) => NextResponse.json({ error }, { status });

export const nonTrovato = (cosa = 'Elemento') => rifiuto(`${cosa} non trovato`, 404);

/** Errore inatteso: si registra nel log del server, al client va un messaggio generico. */
export function erroreInterno(e: unknown) {
  console.error(e);
  return rifiuto('Errore interno', 500);
}

/** Errore con un messaggio pensato per l'utente (validazioni delle funzioni di lib/): si può mostrare. */
export class ErroreRichiesta extends Error {
  constructor(messaggio: string, readonly status = 400) {
    super(messaggio);
  }
}

const MAX_INT = 2147483647;

/** Intero positivo da un testo dell'URL o da un valore JSON; null se non lo è. */
export function interoPositivo(v: unknown): number | null {
  if (typeof v === 'number') return Number.isInteger(v) && v > 0 && v <= MAX_INT ? v : null;
  if (typeof v === 'string' && /^\d{1,10}$/.test(v)) {
    const n = Number(v);
    return n > 0 && n <= MAX_INT ? n : null;
  }
  return null;
}

/** L'`[id]` della rotta (o un altro parametro) come intero positivo; null se non è un numero. */
export async function idDaParams(params: Promise<Record<string, string>>, chiave = 'id'): Promise<number | null> {
  const p = await params;
  return interoPositivo(p?.[chiave]);
}

/** Il carattere nullo: il database lo rifiuta in ogni testo e in JSONB (T17, T18). */
function haCarattereNullo(v: unknown, profondita = 0): boolean {
  if (typeof v === 'string') return v.includes('\u0000');
  if (profondita > 50 || !v || typeof v !== 'object') return false;
  if (Array.isArray(v)) return v.some((x) => haCarattereNullo(x, profondita + 1));
  return Object.entries(v).some(([k, x]) => k.includes('\u0000') || haCarattereNullo(x, profondita + 1));
}

/**
 * Corpo JSON della richiesta se è un oggetto; null se non è JSON, non è un oggetto o contiene
 * valori che il database rifiuta (il carattere nullo): così la rotta risponde 400 invece di lasciar
 * uscire un errore del database.
 */
export async function corpoOggetto(req: Request): Promise<Record<string, unknown> | null> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return null;
  }
  if (!body || typeof body !== 'object' || Array.isArray(body) || haCarattereNullo(body)) return null;
  return body as Record<string, unknown>;
}

// ─── Controlli dei campi ───

export const eTesto = (v: unknown): v is string => typeof v === 'string';
/** Testo non vuoto e non di soli spazi. */
export const eTestoPieno = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';
/** Assente (undefined) oppure testo. */
export const testoOAssente = (v: unknown) => v === undefined || typeof v === 'string';
/** Assente, null oppure testo. */
export const testoONull = (v: unknown) => v === undefined || v === null || typeof v === 'string';
export const eNumero = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
export const eBooleano = (v: unknown): v is boolean => typeof v === 'boolean';

/** 'AAAA-MM-GG' di un giorno che esiste. */
export function eDataIso(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

/** Elenco di interi positivi (es. link_ids); null se il valore non lo è. */
export function elencoId(v: unknown): number[] | null {
  if (!Array.isArray(v)) return null;
  const ids = v.map(interoPositivo);
  return ids.every((x): x is number => x !== null) ? ids : null;
}

/**
 * Esegue l'handler: le ErroreRichiesta diventano rifiuti con il loro messaggio, il resto un 500 generico
 * (nessun testo del database nella risposta).
 */
export async function protetta(fn: () => Promise<Response>): Promise<Response> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof ErroreRichiesta) return rifiuto(e.message, e.status);
    return erroreInterno(e);
  }
}

/** Un errore del database (postgres o PGlite) ha codice, gravità o routine: il suo testo non va al client. */
function eErroreDatabase(e: unknown) {
  if (!(e instanceof Error)) return true;
  const x = e as Error & { code?: unknown; severity?: unknown; routine?: unknown };
  return x.code !== undefined || x.severity !== undefined || x.routine !== undefined || x.name === 'PostgresError';
}

/**
 * Errore lanciato da una funzione di lib/ con un messaggio per l'utente → 400 con quel messaggio;
 * un errore del database o inatteso → 500 generico.
 */
export function erroreDiValidazione(e: unknown) {
  if (e instanceof ErroreRichiesta) return rifiuto(e.message, e.status);
  if (eErroreDatabase(e)) return erroreInterno(e);
  return rifiuto((e as Error).message, 400);
}
