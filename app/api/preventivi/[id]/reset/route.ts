import { NextRequest, NextResponse } from 'next/server';
import { richiediAdmin } from '@/lib/admin';
import sql from '@/lib/db';
import { resetPreventivo } from '@/lib/reset-preventivo';
import { corpoOggetto, nonTrovato, protetta, rifiuto } from '@/lib/rotte';

// Reset di aperture del link e/o accettazione di un preventivo (solo gestionale).
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const negato = await richiediAdmin();
  if (negato) return negato;
  // Nessuna eccezione esce dall'handler e nessun testo del database nella risposta (T17).
  return protetta(async () => {
    const { id } = await params;
    // Solo cifre (S16).
    const pid = /^\d{1,9}$/.test(id) ? Number(id) : 0;
    if (!pid) return rifiuto('Preventivo non valido');
    const body = await corpoOggetto(req);
    if (!body) return rifiuto('Corpo non valido');
    const { aperture, accettazione } = body as { aperture?: unknown; accettazione?: unknown };
    if ((aperture !== undefined && typeof aperture !== 'boolean') || (accettazione !== undefined && typeof accettazione !== 'boolean')) {
      return rifiuto('aperture e accettazione devono essere true o false');
    }
    const [p] = await sql`SELECT id FROM preventivi WHERE id = ${pid}`;
    if (!p) return nonTrovato('Preventivo');
    try {
      return NextResponse.json(await resetPreventivo(pid, { aperture: aperture === true, accettazione: accettazione === true }));
    } catch (e) {
      if (e instanceof Error && /^Indica cosa azzerare/.test(e.message)) return rifiuto(e.message);
      throw e;
    }
  });
}
