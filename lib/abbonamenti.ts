import { eDataIso, ErroreRichiesta } from './rotte';

// Campi di un abbonamento (costi fissi di Mauro), requisiti R45 e risposte O72–O73, P20–P21, Q11.

export interface CampiAbbonamento {
  nome?: string;
  cifra?: number;
  cadenza?: string;
  data_inizio?: string;
  data_fine?: string | null;
  attivo?: boolean;
  note?: string | null;
  tag?: string | null;
}

const testoONullo = (b: Record<string, unknown>, k: string): string | null | undefined => {
  const v = b[k];
  if (v === undefined) return undefined;
  if (v === null) return null;
  if (typeof v !== 'string') throw new ErroreRichiesta(`Campo ${k} non valido`);
  return v.trim() === '' ? null : v.trim();
};

/**
 * Controlla i campi mandati. `nuovo`: nome, cifra, cadenza e data_inizio obbligatori.
 * Nella modifica i campi non mandati restano com'erano; null svuota note, tag e data_fine.
 */
export function campiAbbonamento(b: Record<string, unknown>, nuovo: boolean): CampiAbbonamento {
  const c: CampiAbbonamento = {};
  if (b.nome !== undefined || nuovo) {
    if (typeof b.nome !== 'string' || !b.nome.trim()) throw new ErroreRichiesta('Il nome è obbligatorio');
    c.nome = b.nome.trim();
  }
  if (b.cifra !== undefined || nuovo) {
    if (typeof b.cifra !== 'number' || !Number.isFinite(b.cifra) || b.cifra < 0) {
      throw new ErroreRichiesta('La cifra deve essere un numero non negativo');
    }
    c.cifra = Math.round(b.cifra * 100) / 100;
  }
  if (b.cadenza !== undefined || nuovo) {
    if (typeof b.cadenza !== 'string' || !b.cadenza.trim()) throw new ErroreRichiesta('La cadenza è obbligatoria');
    c.cadenza = b.cadenza.trim();
  }
  if (b.data_inizio !== undefined || nuovo) {
    if (!eDataIso(b.data_inizio)) throw new ErroreRichiesta('data_inizio non valida (AAAA-MM-GG)');
    c.data_inizio = b.data_inizio;
  }
  if (b.data_fine !== undefined) {
    if (b.data_fine === null || b.data_fine === '') c.data_fine = null;
    else if (eDataIso(b.data_fine)) c.data_fine = b.data_fine;
    else throw new ErroreRichiesta('data_fine non valida (AAAA-MM-GG)');
  }
  if (b.attivo !== undefined) {
    if (typeof b.attivo !== 'boolean') throw new ErroreRichiesta('attivo deve essere true o false');
    c.attivo = b.attivo;
  }
  const note = testoONullo(b, 'note');
  if (note !== undefined) c.note = note;
  const tag = testoONullo(b, 'tag');
  if (tag !== undefined) c.tag = tag;
  return c;
}
