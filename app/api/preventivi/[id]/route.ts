import { NextRequest, NextResponse } from 'next/server';
import { richiediAdmin } from '@/lib/admin';
import sql from '@/lib/db';
import { impostaStatoManuale, statoAmmesso } from '@/lib/stato-preventivo';

// Modifica dal gestionale: stato (a mano, nessuna email), tranches pagate, date del lavoro.
// Uno stato non ammesso rifiuta tutta la modifica; stato null o assente lascia lo stato com'è.
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const negato = await richiediAdmin();
  if (negato) return negato;

  const { id } = await params;
  const pid = Number(id);
  if (!Number.isInteger(pid) || pid <= 0) return NextResponse.json({ error: 'Preventivo non valido' }, { status: 400 });
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object') return NextResponse.json({ error: 'Corpo non valido' }, { status: 400 });

  const stato = body.stato ?? null;
  if (stato !== null && !statoAmmesso(stato)) {
    return NextResponse.json({ error: 'Stato non valido: inviato, accettato, rifiutato o archiviato' }, { status: 400 });
  }

  const [attuale] = await sql`SELECT id FROM preventivi WHERE id = ${pid}`;
  if (!attuale) return NextResponse.json({ error: 'Preventivo non trovato' }, { status: 404 });

  const altri = body.tranches_stato != null || body.lavoro_inizio != null || body.lavoro_fine != null;
  if (altri) {
    await sql`
      UPDATE preventivi
      SET
        tranches_stato = COALESCE(${body.tranches_stato ? JSON.stringify(body.tranches_stato) : null}::jsonb, tranches_stato),
        lavoro_inizio = COALESCE(${body.lavoro_inizio ?? null}::date, lavoro_inizio),
        lavoro_fine = COALESCE(${body.lavoro_fine ?? null}::date, lavoro_fine),
        updated_at = NOW()
      WHERE id = ${pid}
    `;
  }
  if (stato !== null) await impostaStatoManuale(pid, stato);

  const [aggiornato] = await sql`SELECT * FROM preventivi WHERE id = ${pid}`;
  return NextResponse.json(aggiornato);
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const negato = await richiediAdmin();
  if (negato) return negato;

  const { id } = await params;
  await sql`DELETE FROM preventivi WHERE id = ${id}`;
  return NextResponse.json({ ok: true });
}
