import { NextRequest, NextResponse } from 'next/server';
import { richiediAdmin } from '@/lib/admin';
import sql from '@/lib/db';
import { impostaStatoManuale, statoAmmesso } from '@/lib/stato-preventivo';
import { ensureVisiteSchema } from '@/lib/visite';
import { corpoOggetto, eDataIso, idDaParams, nonTrovato, protetta, rifiuto } from '@/lib/rotte';

// Modifica dal gestionale: stato (a mano, nessuna email), tranches pagate, date del lavoro.
// Uno stato non ammesso rifiuta tutta la modifica; stato null o assente lascia lo stato com'è.
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const negato = await richiediAdmin();
  if (negato) return negato;

  // Nessuna eccezione esce dall'handler e nessun testo del database nella risposta (T17).
  return protetta(async () => {
    const { id } = await params;
    // Solo cifre: '1.0', '1e0', '0x1', ' 1', '+1' sono rifiutati (S16).
    const pid = /^\d{1,9}$/.test(id) ? Number(id) : 0;
    if (!pid) return rifiuto('Preventivo non valido');
    const body = await corpoOggetto(req);
    if (!body) return rifiuto('Corpo non valido');

    const stato = body.stato ?? null;
    if (stato !== null && !statoAmmesso(stato)) {
      return rifiuto('Stato non valido: inviato, accettato, rifiutato o archiviato');
    }

    const dataOk = (v: unknown) => v === undefined || v === null || eDataIso(v);
    if (!dataOk(body.lavoro_inizio) || !dataOk(body.lavoro_fine)) {
      return rifiuto('Date del lavoro non valide (AAAA-MM-GG)');
    }
    const tranches = body.tranches_stato;
    const trancheOk = (t: unknown) => {
      if (!t || typeof t !== 'object' || Array.isArray(t)) return false;
      const x = t as { percentuale?: unknown; pagato?: unknown };
      return typeof x.percentuale === 'number' && Number.isFinite(x.percentuale) && typeof x.pagato === 'boolean';
    };
    if (!(tranches === undefined || tranches === null || (Array.isArray(tranches) && tranches.every(trancheOk)))) {
      return rifiuto('tranches_stato: serve un elenco di { percentuale: numero, pagato: true/false }');
    }

    const [attuale] = await sql`SELECT id FROM preventivi WHERE id = ${pid}`;
    if (!attuale) return nonTrovato('Preventivo');

    // null vale «non passato» (S17).
    const altri = tranches != null || body.lavoro_inizio != null || body.lavoro_fine != null;
    if (altri) {
      await sql`
        UPDATE preventivi
        SET
          tranches_stato = COALESCE(${tranches != null ? JSON.stringify(tranches) : null}::jsonb, tranches_stato),
          lavoro_inizio = COALESCE(${(body.lavoro_inizio as string | null | undefined) ?? null}::date, lavoro_inizio),
          lavoro_fine = COALESCE(${(body.lavoro_fine as string | null | undefined) ?? null}::date, lavoro_fine),
          updated_at = NOW()
        WHERE id = ${pid}
      `;
    }
    if (stato !== null) await impostaStatoManuale(pid, stato);

    const [aggiornato] = await sql`SELECT * FROM preventivi WHERE id = ${pid}`;
    return NextResponse.json(aggiornato);
  });
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const negato = await richiediAdmin();
  if (negato) return negato;

  return protetta(async () => {
    const id = await idDaParams(params);
    if (!id) return rifiuto('Preventivo non valido');
    const [p] = await sql`SELECT id FROM preventivi WHERE id = ${id}`;
    if (!p) return nonTrovato('Preventivo');
    await ensureVisiteSchema();
    // Una sola istruzione: le fatture collegate restano ma non puntano più al preventivo,
    // le aperture del link se ne vanno con lui.
    await sql`
      WITH fatture_staccate AS (
        UPDATE fatture SET preventivo_id = NULL, updated_at = NOW() WHERE preventivo_id = ${id} RETURNING id
      ), visite_tolte AS (
        DELETE FROM preventivi_visite WHERE preventivo_id = ${id} RETURNING id
      )
      DELETE FROM preventivi WHERE id = ${id}
    `;
    return NextResponse.json({ ok: true });
  });
}
