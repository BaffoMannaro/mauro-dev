import sql from './db';
import { riapriPreventivo } from './stato-preventivo';
import { ensureVisiteSchema } from './visite';

// Reset di un preventivo dal gestionale o da Claude (solo Mauro):
//  - aperture: cancella lo storico delle aperture del link pubblico (la scadenza non cambia);
//  - accettazione: un preventivo chiuso (accettato, rifiutato o archiviato) torna "inviato":
//    si cancellano date, firmatario, IP, browser e stato della conferma, e la scadenza si sposta
//    a oggi + la durata originale. Su un preventivo già "inviato" non fa nulla.
// Non tocca fatture collegate né pagamenti delle tranches.

export interface EsitoReset {
  aperture_cancellate: number | null;
  accettazione_azzerata: boolean;
  nuova_scadenza: string | null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  preventivo: any;
}

export async function resetPreventivo(id: number, cosa: { aperture?: boolean; accettazione?: boolean }): Promise<EsitoReset> {
  if (!cosa.aperture && !cosa.accettazione) throw new Error('Indica cosa azzerare: aperture e/o accettazione');
  const [p] = await sql`SELECT id FROM preventivi WHERE id = ${id}`;
  if (!p) throw new Error(`Preventivo ${id} non trovato`);

  let aperture: number | null = null;
  if (cosa.aperture) {
    await ensureVisiteSchema();
    const rows = await sql`DELETE FROM preventivi_visite WHERE preventivo_id = ${id} RETURNING id`;
    aperture = rows.length;
  }

  let riapertura = { riaperto: false, nuova_scadenza: null as string | null };
  if (cosa.accettazione) riapertura = await riapriPreventivo(id);

  const [aggiornato] = await sql`SELECT * FROM preventivi WHERE id = ${id}`;
  return {
    aperture_cancellate: aperture,
    accettazione_azzerata: riapertura.riaperto,
    nuova_scadenza: riapertura.nuova_scadenza,
    preventivo: aggiornato,
  };
}
