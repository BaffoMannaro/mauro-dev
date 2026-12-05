// Validità dei preventivi: al massimo 15 giorni da quando la scadenza viene fissata.
// Il preventivo resta accettabile fino alle 23:59 (ora italiana) del giorno di scadenza.
// Funzioni pure: usate sia dal server sia dalla pagina pubblica.

export const VALIDITA_MAX_GIORNI = 15;

/** Data di oggi in Italia, YYYY-MM-DD. */
export const oggiRoma = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Rome' });

export function aggiungiGiorni(giorno: string, n: number) {
  const d = new Date(`${giorno}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/**
 * Giorno (YYYY-MM-DD) da un valore del database: le colonne DATE arrivano come Date a
 * mezzanotte locale, i TIMESTAMPTZ come istanti; entrambi letti in ora italiana.
 */
export function giorno(v: unknown): string | null {
  if (!v) return null;
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  const d = v instanceof Date ? v : new Date(String(v));
  if (Number.isNaN(d.getTime())) return null;
  if (v instanceof Date && d.getHours() === 0 && d.getMinutes() === 0) {
    // DATE di Postgres: mezzanotte nel fuso del server, il giorno è quello locale.
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }
  return d.toLocaleDateString('sv-SE', { timeZone: 'Europe/Rome' });
}

/** Scadenza richiesta, limitata a 15 giorni da `da` (oggi di default). Senza richiesta: il massimo. */
export function limitaScadenza(richiesta: string | null | undefined, da = oggiRoma()) {
  const max = aggiungiGiorni(da, VALIDITA_MAX_GIORNI);
  const r = richiesta ? giorno(richiesta) : null;
  return r && r < max ? r : max;
}

/** Errore di una scadenza non accettabile (prima della data del preventivo, o data spostata dopo la scadenza). */
export class ErroreScadenza extends Error {}

const MESI = [
  'gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno',
  'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre',
];

/** 'AAAA-MM-GG' se anno, mese e giorno formano una data che esiste; altrimenti null. */
function dataVera(a: number, m: number, g: number): string | null {
  if (!a || m < 1 || m > 12 || g < 1 || g > 31) return null;
  const d = new Date(Date.UTC(a, m - 1, g, 12));
  if (d.getUTCFullYear() !== a || d.getUTCMonth() !== m - 1 || d.getUTCDate() !== g) return null;
  return d.toISOString().slice(0, 10);
}

/**
 * Data del preventivo (`meta.preventivo.data`) in 'AAAA-MM-GG'. Si leggono 'AAAA-MM-GG', 'gg/mm/aaaa' e
 * 'gg <mese per intero> aaaa' (es. '10 Settembre 2027'); tutto il resto (mesi abbreviati, date
 * impossibili, senza giorno) non si legge: null.
 */
export function leggiDataPreventivo(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const t = v.trim().toLowerCase();
  let r = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
  if (r) return dataVera(+r[1], +r[2], +r[3]);
  r = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(t);
  if (r) return dataVera(+r[3], +r[2], +r[1]);
  r = /^(\d{1,2})\s+([a-z]+)\s+(\d{4})$/.exec(t);
  if (r) {
    const mese = MESI.indexOf(r[2]);
    return mese < 0 ? null : dataVera(+r[3], mese + 1, +r[1]);
  }
  return null;
}

/** Una scadenza 'AAAA-MM-GG' valida, null se assente; lancia se è un testo che non è una data. */
export function leggiScadenza(v: unknown): string | null {
  if (v == null || v === '') return null;
  const s = typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v.trim()) ? dataVera(+v.slice(0, 4), +v.slice(5, 7), +v.slice(8, 10)) : giorno(v);
  if (!s) throw new ErroreScadenza(`Scadenza non valida: ${String(v)}`);
  return s;
}

/**
 * Regola della scadenza (decisione di Mauro): un preventivo vale al massimo 15 giorni dalla sua data.
 * Senza scadenza: data + validità (predefinita 15, mai oltre 15). Oltre il tetto: data + 15.
 * Prima della data: rifiutata.
 */
export function scadenzaConTetto(data: string, scadenza: unknown, validita: number = VALIDITA_MAX_GIORNI): string {
  const max = aggiungiGiorni(data, VALIDITA_MAX_GIORNI);
  const s = leggiScadenza(scadenza);
  if (s === null) {
    const g = Number.isInteger(validita) && validita >= 1 ? Math.min(validita, VALIDITA_MAX_GIORNI) : VALIDITA_MAX_GIORNI;
    return aggiungiGiorni(data, g);
  }
  if (s < data) throw new ErroreScadenza(`La scadenza ${s} è prima della data del preventivo (${data})`);
  return s > max ? max : s;
}

/** Scadenza effettiva: quella salvata. Senza scadenza un preventivo non scade mai (decisione di Mauro). */
export function scadenzaEffettiva(p: { scadenza?: unknown }): string | null {
  return giorno(p.scadenza);
}

/** Scaduto: la scadenza è passata sul calendario di Roma (vale fino alla fine del giorno di scadenza). */
export const isScaduto = (p: { scadenza?: unknown }) => {
  const s = scadenzaEffettiva(p);
  return s !== null && s < oggiRoma();
};

/** Giorni di calendario da `da` ad `a` (entrambi 'AAAA-MM-GG'). */
export function giorniTra(da: string, a: string) {
  return Math.round((Date.parse(`${a}T12:00:00Z`) - Date.parse(`${da}T12:00:00Z`)) / 86400000);
}

/** Giorno di calendario a Roma di un istante (TIMESTAMPTZ). */
export function giornoRoma(v: unknown): string | null {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(String(v));
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString('sv-SE', { timeZone: 'Europe/Rome' });
}

/**
 * Nuova scadenza quando un preventivo chiuso torna "inviato" (reset o stato a mano):
 * oggi (Roma) più la durata originale (scadenza meno giorno di creazione), tagliata a 15 giorni.
 * Senza scadenza resta senza.
 */
export function scadenzaRiaperta(p: { scadenza?: unknown; created_at?: unknown }, oggi = oggiRoma()): string | null {
  const s = giorno(p.scadenza);
  if (!s) return null;
  const creato = giornoRoma(p.created_at) ?? s;
  return aggiungiGiorni(oggi, Math.min(VALIDITA_MAX_GIORNI, Math.max(0, giorniTra(creato, s))));
}
