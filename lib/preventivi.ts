import { nanoid } from 'nanoid';
import sql from './db';
import { ensureClientiSchema } from './schema';
import {
  ErroreScadenza,
  giorno,
  giornoRoma,
  leggiDataPreventivo,
  leggiScadenza,
  oggiRoma,
  scadenzaConTetto,
  VALIDITA_MAX_GIORNI,
} from './scadenza';
import { impostaStatoManuale, statoAmmesso } from './stato-preventivo';

/** Lunghezza del token dei link pubblici: 24 caratteri nanoid (A-Za-z0-9_-), oltre 128 bit. */
export const LUNGHEZZA_TOKEN = 24;

// ─── Formato JSON del preventivo (lo stesso del modulo "Nuovo preventivo") ───

export interface Voce {
  descrizione: string;
  quantita: number;
  prezzo: number;
}

export interface Sezioni {
  intro?: string;
  descrizione?: string;
  voci?: { modalita?: string; items: Voce[] };
  tranches?: { descrizione: string; percentuale: number }[];
  tempi?: string;
  garanzia?: string;
  esclusioni?: string[];
  manutenzione?: { descrizione: string; prezzo: number };
  fasi_successive?: string;
  note?: string;
}

export interface PreventivoJson {
  cliente: { nome: string; email: string; azienda?: string; piva?: string; telefono?: string };
  preventivo: {
    oggetto: string;
    data?: string;
    scadenza?: string;
    iva?: boolean;
    modalita_pagamento?: string;
    schema_pagamento?: string;
  };
  sezioni: Sezioni;
}

/** Input "normalizzato" accettato da POST /api/preventivi. */
export interface NuovoPreventivoInput {
  cliente: { nome: string; azienda?: string | null; email: string };
  oggetto: string;
  voci: Voce[];
  note?: string | null;
  scadenza?: string | null;
  iva?: boolean;
  meta?: unknown;
}

/** Errore di un preventivo non accettabile (totale negativo, scadenza, stato): nulla si salva. */
export class ErrorePreventivo extends Error {}

/** Totale = somma di quantità × prezzo delle voci, arrotondato una volta sola al centesimo. */
export function totaleVoci(voci: Voce[]) {
  const t = (voci || []).reduce((acc, v) => acc + Number(v.quantita) * Number(v.prezzo), 0);
  return Math.round(t * 100) / 100;
}

function totaleAmmesso(voci: Voce[]) {
  const totale = totaleVoci(voci);
  if (!Number.isFinite(totale)) throw new ErrorePreventivo('Voci non valide: quantità e prezzo devono essere numeri');
  if (totale < 0) throw new ErrorePreventivo(`Il totale del preventivo non può essere negativo (${totale})`);
  return totale;
}

/**
 * Funzione di base: salva il preventivo con la scadenza che riceve (anche assente o già passata),
 * senza tetto. Rifiuta solo un totale negativo. Le regole della scadenza sono in `creaPreventivo`.
 */
export async function inserisciPreventivo(body: NuovoPreventivoInput) {
  const voci = body.voci || [];
  const totale = totaleAmmesso(voci);
  const scadenza = leggiScadenza(body.scadenza);

  const [preventivo] = await sql`
    INSERT INTO preventivi (
      token, cliente_nome, cliente_azienda, cliente_email,
      oggetto, voci, note, scadenza, totale, iva, meta
    ) VALUES (
      ${nanoid(LUNGHEZZA_TOKEN)},
      ${body.cliente.nome},
      ${body.cliente.azienda || null},
      ${body.cliente.email},
      ${body.oggetto},
      ${JSON.stringify(voci)},
      ${body.note || null},
      ${scadenza},
      ${totale},
      ${body.iva === true},
      ${body.meta ? JSON.stringify(body.meta) : null}
    )
    RETURNING *
  `;
  return preventivo;
}

/**
 * Creazione con le regole di Mauro (strumento crea_preventivo e POST /api/preventivi):
 * la scadenza si calcola dalla data del preventivo (`meta.preventivo.data`, altrimenti oggi a Roma)
 * con il tetto dei 15 giorni; `meta.preventivo.scadenza` riporta la scadenza salvata.
 */
export async function creaPreventivo(body: NuovoPreventivoInput, validita: number = VALIDITA_MAX_GIORNI) {
  totaleAmmesso(body.voci || []);
  const meta = (body.meta && typeof body.meta === 'object' ? body.meta : null) as PreventivoJson | null;
  const data = leggiDataPreventivo(meta?.preventivo?.data) ?? oggiRoma();
  const scadenza = scadenzaConTetto(data, body.scadenza, validita);
  const nuovoMeta = meta ? { ...meta, preventivo: { ...meta.preventivo, scadenza } } : body.meta;
  return inserisciPreventivo({ ...body, scadenza, meta: nuovoMeta });
}

/** Stessa validazione e mappatura del modulo "Nuovo preventivo". */
export function daJson(dati: PreventivoJson): NuovoPreventivoInput {
  // Nome, email e oggetto servono sempre, anche con conferma_incompleto; soli spazi = vuoto (S18, T2).
  const pieno = (v: unknown) => typeof v === 'string' && v.trim() !== '';
  if (!pieno(dati.cliente?.nome)) throw new ErrorePreventivo('Campo cliente.nome obbligatorio');
  if (!pieno(dati.cliente?.email)) throw new ErrorePreventivo('Campo cliente.email obbligatorio');
  if (!pieno(dati.preventivo?.oggetto)) throw new ErrorePreventivo('Campo preventivo.oggetto obbligatorio');
  if (!dati.sezioni?.voci?.items?.length) throw new Error('Sezione sezioni.voci.items obbligatoria');

  return {
    cliente: { nome: dati.cliente.nome, azienda: dati.cliente.azienda || null, email: dati.cliente.email },
    oggetto: dati.preventivo.oggetto,
    voci: dati.sezioni.voci.items,
    note: dati.sezioni.note || null,
    scadenza: dati.preventivo.scadenza,
    iva: dati.preventivo.iva === true,
    meta: dati,
  };
}

// ─── Modello: predefiniti e linee guida per i nuovi preventivi ───

export const CHIAVE_MODELLO = 'modello_preventivo';

export interface ModelloPreventivo {
  /** Istruzioni di stile/contenuto che Claude segue quando scrive un preventivo. */
  linee_guida?: string;
  /** Giorni di validità usati per la scadenza quando non è indicata (massimo 15). */
  validita_giorni?: number;
  /** Valori predefiniti di "preventivo" (es. iva, modalita_pagamento, schema_pagamento). */
  preventivo?: Partial<PreventivoJson['preventivo']>;
  /** Sezioni predefinite (es. tranches, garanzia, esclusioni, tempi, manutenzione). */
  sezioni?: Partial<Sezioni>;
  /** Campi da compilare prima di creare un preventivo (percorsi, es. "sezioni.tempi"). */
  campi_richiesti?: string[];
}

export async function leggiModello(): Promise<ModelloPreventivo> {
  await ensureClientiSchema();
  const [row] = await sql`SELECT valore FROM impostazioni WHERE chiave = ${CHIAVE_MODELLO}`;
  const m = (row?.valore && typeof row.valore === 'object' ? row.valore : {}) as ModelloPreventivo;
  return { ...m, validita_giorni: validitaModello(m) };
}

/** Giorni di validità del modello: quelli salvati (da 1 a 15), altrimenti 15. */
export function validitaModello(m: ModelloPreventivo | null | undefined): number {
  const v = m?.validita_giorni;
  return typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= VALIDITA_MAX_GIORNI ? v : VALIDITA_MAX_GIORNI;
}

export async function salvaModello(modello: ModelloPreventivo) {
  await ensureClientiSchema();
  await sql`
    INSERT INTO impostazioni (chiave, valore, updated_at)
    VALUES (${CHIAVE_MODELLO}, ${JSON.stringify(modello)}::jsonb, NOW())
    ON CONFLICT (chiave) DO UPDATE SET valore = EXCLUDED.valore, updated_at = NOW()
  `;
}

const vuoto = (v: unknown) =>
  v == null || (typeof v === 'string' && v.trim() === '') || (Array.isArray(v) && v.length === 0);

/** Completa i campi mancanti con i predefiniti del modello (i dati espliciti vincono sempre). */
export function applicaModello(dati: PreventivoJson, modello: ModelloPreventivo): PreventivoJson {
  const preventivo = { ...dati.preventivo } as Record<string, unknown>;
  for (const [k, v] of Object.entries(modello.preventivo ?? {})) {
    if (vuoto(preventivo[k]) && !vuoto(v)) preventivo[k] = v;
  }

  const sezioni = { ...dati.sezioni } as Record<string, unknown>;
  for (const [k, v] of Object.entries(modello.sezioni ?? {})) {
    if (k !== 'voci' && vuoto(sezioni[k]) && !vuoto(v)) sezioni[k] = v;
  }

  return { ...dati, preventivo: preventivo as PreventivoJson['preventivo'], sezioni: sezioni as Sezioni };
}

// ─── Modifica di un preventivo esistente ───

export interface ModificaPreventivo {
  cliente?: Partial<PreventivoJson['cliente']>;
  preventivo?: Partial<PreventivoJson['preventivo']>;
  /** Le sezioni indicate sostituiscono quelle esistenti; le altre restano invariate. */
  sezioni?: Partial<Sezioni>;
  stato?: 'inviato' | 'accettato' | 'rifiutato' | 'archiviato';
}

export async function modificaPreventivo(id: number, m: ModificaPreventivo) {
  const [attuale] = await sql`SELECT * FROM preventivi WHERE id = ${id}`;
  if (!attuale) throw new Error(`Preventivo ${id} non trovato`);
  if (m.stato != null && !statoAmmesso(m.stato)) {
    throw new ErrorePreventivo('Stato non valido: inviato, accettato, rifiutato o archiviato');
  }

  // Solo lo stato (o niente): il contenuto non si riscrive. Così «inviato» su un inviato non cambia nulla (H2)
  // e «archiviato» aggiorna solo updated_at (H3).
  const pieno = (o: unknown) => !!o && typeof o === 'object' && Object.keys(o).length > 0;
  if (!pieno(m.cliente) && !pieno(m.preventivo) && !pieno(m.sezioni)) {
    if (!m.stato || m.stato === attuale.stato) return attuale;
    await impostaStatoManuale(id, m.stato);
    const [aggiornato] = await sql`SELECT * FROM preventivi WHERE id = ${id}`;
    return aggiornato;
  }

  // Le colonne sono la verità per cliente, oggetto e voci; il resto viene da meta.
  const meta = (attuale.meta && typeof attuale.meta === 'object' ? attuale.meta : {}) as Partial<PreventivoJson>;
  const vociAttuali: Voce[] = Array.isArray(attuale.voci) ? attuale.voci : [];
  const cliente = {
    ...meta.cliente,
    nome: attuale.cliente_nome,
    email: attuale.cliente_email,
    ...(attuale.cliente_azienda != null && { azienda: attuale.cliente_azienda }),
    ...m.cliente,
  };
  const preventivo = { ...meta.preventivo, oggetto: attuale.oggetto, ...m.preventivo };
  const sezioni: Sezioni = { ...meta.sezioni, voci: { ...meta.sezioni?.voci, items: vociAttuali }, ...m.sezioni };

  const cambianoVoci = m.sezioni?.voci?.items !== undefined;
  const voci: Voce[] = cambianoVoci ? m.sezioni!.voci!.items : vociAttuali;
  const totale = cambianoVoci ? totaleAmmesso(voci) : attuale.totale;

  // Scadenza: si ricalcola con la regola dei 15 giorni solo se cambiano scadenza o data.
  let scadenza: string | null = giorno(attuale.scadenza);
  const nuovaScadenza = m.preventivo?.scadenza;
  const nuovaData = m.preventivo?.data;
  if ((nuovaScadenza != null && nuovaScadenza !== '') || nuovaData !== undefined) {
    const data = leggiDataPreventivo(preventivo.data) ?? giornoRoma(attuale.created_at) ?? oggiRoma();
    if (nuovaScadenza != null && nuovaScadenza !== '') {
      scadenza = scadenzaConTetto(data, nuovaScadenza, validitaModello(await leggiModello()));
    } else if (scadenza === null) {
      scadenza = scadenzaConTetto(data, null, validitaModello(await leggiModello()));
    } else {
      if (scadenza < data) throw new ErroreScadenza(`La data ${data} è dopo la scadenza attuale (${scadenza})`);
      scadenza = scadenzaConTetto(data, scadenza);
    }
  }
  if (scadenza !== null) preventivo.scadenza = scadenza;

  const nuovo: PreventivoJson = { cliente, preventivo, sezioni } as PreventivoJson;
  const note = m.sezioni && 'note' in m.sezioni ? m.sezioni.note || null : attuale.note;
  const azienda = m.cliente && 'azienda' in m.cliente ? m.cliente.azienda || null : attuale.cliente_azienda;
  const iva = typeof m.preventivo?.iva === 'boolean' ? m.preventivo.iva : attuale.iva;

  const [row] = await sql`
    UPDATE preventivi SET
      cliente_nome = ${cliente.nome},
      cliente_azienda = ${azienda},
      cliente_email = ${cliente.email},
      oggetto = ${preventivo.oggetto},
      voci = ${JSON.stringify(voci)},
      note = ${note},
      scadenza = ${scadenza},
      totale = ${totale},
      iva = ${iva},
      meta = ${JSON.stringify(nuovo)},
      updated_at = NOW()
    WHERE id = ${id}
    RETURNING *
  `;
  if (!m.stato || m.stato === row.stato) return row;
  // Stato a mano: stesse regole del gestionale (date, riapertura come il reset, nessuna email).
  await impostaStatoManuale(id, m.stato);
  const [aggiornato] = await sql`SELECT * FROM preventivi WHERE id = ${id}`;
  return aggiornato;
}

// ─── Controllo di completezza (guida l'intervista di Claude) ───

/** Campi richiesti se il modello non ne definisce altri. */
export const CAMPI_RICHIESTI_DEFAULT = [
  'cliente.nome',
  'cliente.email',
  'preventivo.oggetto',
  'sezioni.intro',
  'sezioni.descrizione',
  'sezioni.voci',
  'sezioni.tranches',
  'sezioni.tempi',
  'sezioni.esclusioni',
];

const DOMANDE: Record<string, string> = {
  'cliente.nome': 'Chi è il referente del cliente (nome e cognome)?',
  'cliente.email': 'A quale email mando il preventivo?',
  'cliente.azienda': 'Per quale azienda è il preventivo (ragione sociale)?',
  'cliente.piva': 'Qual è la P.IVA dell’azienda?',
  'cliente.telefono': 'Hai un numero di telefono del referente?',
  'preventivo.oggetto': 'Come intitoliamo il progetto (oggetto del preventivo)?',
  'preventivo.scadenza': 'Fino a quando deve essere valida l’offerta? (massimo 15 giorni, predefinito 15)',
  'preventivo.modalita_pagamento': 'Come pagherà il cliente (bonifico, altro)?',
  'sezioni.intro': 'Com’è nato il contatto (call, email, passaparola) e cosa vuoi dire in apertura al cliente?',
  'sezioni.descrizione': 'Qual è l’obiettivo del progetto e quali attività comprende, passo per passo?',
  'sezioni.voci': 'Quali sono le voci di costo, con quantità e prezzo di ciascuna?',
  'sezioni.tranches': 'Come dividiamo il pagamento (es. 50% alla firma e 50% alla consegna)?',
  'sezioni.tempi': 'In quanto tempo consegni e da quando partono i tempi?',
  'sezioni.garanzia': 'Che garanzia o supporto post-lancio includi?',
  'sezioni.esclusioni': 'Cosa NON è incluso (testi, foto, hosting, dominio, campagne…)?',
  'sezioni.manutenzione': 'Vuoi proporre un piano di manutenzione mensile? Con quale canone?',
  'sezioni.fasi_successive': 'Ci sono fasi successive o sviluppi futuri da anticipare?',
};

export interface EsitoControllo {
  completo: boolean;
  mancanti: { campo: string; domanda: string }[];
  da_migliorare: { campo: string; problema: string; domanda: string }[];
  totale: number;
  dati: PreventivoJson;
}

function valore(dati: PreventivoJson, percorso: string): unknown {
  const v = percorso.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], dati);
  if (percorso === 'sezioni.voci') return (v as Sezioni['voci'])?.items;
  return v;
}

/**
 * Verifica che il preventivo (già completato con il modello) abbia tutto ciò che serve.
 * Restituisce i campi mancanti e quelli deboli, ciascuno con la domanda da fare all'utente.
 */
export function controllaPreventivo(bozza: PreventivoJson, modello: ModelloPreventivo): EsitoControllo {
  const dati = applicaModello(
    { ...bozza, cliente: { ...bozza?.cliente }, preventivo: { ...bozza?.preventivo }, sezioni: { ...bozza?.sezioni } } as PreventivoJson,
    modello ?? {}
  );
  const richiesti = Array.isArray(modello?.campi_richiesti) ? modello.campi_richiesti : CAMPI_RICHIESTI_DEFAULT;
  const domanda = (c: string) => DOMANDE[c] ?? `Mi dai il valore di "${c}"?`;

  const mancanti = richiesti.filter((c) => vuoto(valore(dati, c))).map((campo) => ({ campo, domanda: domanda(campo) }));
  const da_migliorare: EsitoControllo['da_migliorare'] = [];
  const debole = (campo: string, problema: string, d = domanda(campo)) => da_migliorare.push({ campo, problema, domanda: d });

  const email = dati.cliente?.email ?? '';
  if (email && (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || /da_?compilare|example|test@/i.test(email))) {
    debole('cliente.email', `L’email "${email}" non sembra reale.`);
  }

  const voci = dati.sezioni?.voci?.items ?? [];
  voci.forEach((v, i) => {
    if (v.prezzo == null || v.prezzo === 0) debole(`sezioni.voci[${i}]`, `La voce "${v.descrizione}" non ha un prezzo.`, `Quanto costa "${v.descrizione}"?`);
    if ((v.descrizione ?? '').trim().length < 8) debole(`sezioni.voci[${i}]`, `La voce "${v.descrizione}" è troppo generica.`, 'Puoi descrivere meglio questa voce (cosa include)?');
  });
  const totale = totaleVoci(voci);
  if (totale < 0) {
    debole('sezioni.voci', `Il totale è negativo (${totale}): un preventivo non può avere un totale sotto zero.`, 'Quali sono i prezzi giusti delle voci?');
  }

  // Tranches (decisione di Mauro): devono fare 100 (tolleranza 0,01) e nessuna può essere 0 % o negativa.
  const tranches = Array.isArray(dati.sezioni?.tranches) ? dati.sezioni.tranches : [];
  if (tranches.length) {
    const somma = tranches.reduce((t, x) => t + Number(x?.percentuale ?? 0), 0);
    const nulla = tranches.some((x) => !(Number(x?.percentuale) > 0));
    if (nulla) {
      debole('sezioni.tranches', 'Una tranche ha una percentuale di 0 % o negativa.', 'Come correggiamo le percentuali delle tranches?');
    } else if (!(Math.abs(somma - 100) <= 0.01 + 1e-9)) {
      debole('sezioni.tranches', `Le tranches sommano al ${Math.round(somma * 100) / 100}% invece che al 100%.`, 'Come correggiamo le percentuali delle tranches?');
    }
  }

  const scad = typeof dati.preventivo?.scadenza === 'string' ? dati.preventivo.scadenza : null;
  const dataPrev = leggiDataPreventivo(dati.preventivo?.data) ?? oggiRoma();
  if (scad && scad < dataPrev) {
    debole('preventivo.scadenza', `La scadenza ${scad} è prima della data del preventivo (${dataPrev}).`);
  }

  const descr = typeof dati.sezioni?.descrizione === 'string' ? dati.sezioni.descrizione.trim() : '';
  if (descr && descr.length < 120) {
    debole('sezioni.descrizione', 'La descrizione del progetto è molto breve.', 'Mi racconti meglio il progetto: obiettivo, pagine/funzionalità, cosa ti fornisce il cliente?');
  }

  return { completo: mancanti.length === 0 && da_migliorare.length === 0, mancanti, da_migliorare, totale, dati };
}
