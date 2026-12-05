import sql from './db';
import { eBooleano, eDataIso, ErroreRichiesta, interoPositivo } from './rotte';

// Controlli comuni delle rotte admin delle fatture (R41, R44 e risposte O69–O71).

export type StatoFatturaManuale = 'pagata' | 'da_pagare';

/** Stato che si può mettere a mano: solo 'pagata' o 'da_pagare' (lo stato vero viene dai pagamenti). */
export function statoFattura(v: unknown): StatoFatturaManuale | undefined {
  if (v === undefined) return undefined;
  if (v === 'pagata' || v === 'da_pagare') return v;
  throw new ErroreRichiesta('Stato non valido: pagata o da_pagare');
}

export function dataFacoltativa(v: unknown, campo: string): string | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  if (!eDataIso(v)) throw new ErroreRichiesta(`${campo} non valida (AAAA-MM-GG)`);
  return v;
}

export function booleanoFacoltativo(v: unknown, campo: string): boolean | undefined {
  if (v === undefined) return undefined;
  if (!eBooleano(v)) throw new ErroreRichiesta(`${campo} deve essere true o false`);
  return v;
}

/** preventivo_id: undefined (non cambia), null (scollega) o l'id di un preventivo che esiste. */
export async function preventivoFacoltativo(v: unknown): Promise<number | null | undefined> {
  if (v === undefined) return undefined;
  if (v === null) return null;
  const id = interoPositivo(v);
  if (!id) throw new ErroreRichiesta('preventivo_id non valido');
  const [p] = await sql`SELECT id FROM preventivi WHERE id = ${id}`;
  if (!p) throw new ErroreRichiesta(`Preventivo ${id} non trovato`, 404);
  return id;
}

/** Fattura della scheda: sua per cliente_id, o senza cliente ma della società legata alla scheda (E28). */
export async function fatturaDellaScheda(fatturaId: number, clienteId: number) {
  const [f] = await sql`
    SELECT id FROM fatture
    WHERE id = ${fatturaId}
      AND (cliente_id = ${clienteId}
           OR (cliente_id IS NULL AND intestatario_id IN (SELECT id FROM intestatari WHERE cliente_id = ${clienteId})))
  `;
  return !!f;
}
