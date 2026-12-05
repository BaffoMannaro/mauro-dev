import { FONTE_IDS, type Fonte } from './fonti';
import { eDataIso, elencoId, ErroreRichiesta } from './rotte';

// Validazione dei campi di una scheda cliente (POST e PATCH di /api/clienti), requisiti R41–R42.

/** Campi di testo facoltativi della scheda: assente = non cambia, null o '' = vuoto. */
export const CAMPI_TESTO = [
  'azienda', 'email', 'telefono', 'piva', 'codice_fiscale', 'indirizzo', 'pec', 'codice_sdi', 'note',
] as const;

export interface CampiScheda {
  nome?: string;
  testi: Partial<Record<(typeof CAMPI_TESTO)[number], string | null>>;
  data_inizio?: string | null;
  fonte?: Fonte | null;
  link_ids?: number[];
  unlink_ids?: number[];
  link_email?: string;
}

/**
 * Legge e controlla i campi della scheda. `nuova`: il nome è obbligatorio.
 * Lancia ErroreRichiesta (400) per un campo del tipo sbagliato o un valore non ammesso.
 */
export function campiScheda(b: Record<string, unknown>, nuova: boolean): CampiScheda {
  const out: CampiScheda = { testi: {} };

  if (b.nome !== undefined || nuova) {
    if (typeof b.nome !== 'string' || !b.nome.trim()) throw new ErroreRichiesta('Il nome è obbligatorio');
    out.nome = b.nome.trim();
  }
  for (const k of CAMPI_TESTO) {
    const v = b[k];
    if (v === undefined) continue;
    if (v !== null && typeof v !== 'string') throw new ErroreRichiesta(`Campo ${k} non valido`);
    const t = typeof v === 'string' ? v.trim() : '';
    out.testi[k] = t === '' ? null : t;
  }
  if (b.data_inizio !== undefined) {
    if (b.data_inizio === null || b.data_inizio === '') out.data_inizio = null;
    else if (eDataIso(b.data_inizio)) out.data_inizio = b.data_inizio;
    else throw new ErroreRichiesta('data_inizio non valida (AAAA-MM-GG)');
  }
  if (b.fonte !== undefined) {
    if (b.fonte === null || b.fonte === '') out.fonte = null;
    else if (typeof b.fonte === 'string' && (FONTE_IDS as string[]).includes(b.fonte)) out.fonte = b.fonte as Fonte;
    else throw new ErroreRichiesta(`Fonte non valida: ${FONTE_IDS.join(', ')} o nessuna`);
  }
  for (const k of ['link_ids', 'unlink_ids'] as const) {
    if (b[k] === undefined || b[k] === null) continue;
    const ids = elencoId(b[k]);
    if (!ids) throw new ErroreRichiesta(`${k} deve essere un elenco di id`);
    out[k] = ids;
  }
  if (b.link_email !== undefined && b.link_email !== null) {
    if (typeof b.link_email !== 'string') throw new ErroreRichiesta('link_email non valida');
    if (b.link_email.trim()) out.link_email = b.link_email.trim();
  }
  return out;
}
