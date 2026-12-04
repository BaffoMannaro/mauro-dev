import { NextRequest, NextResponse } from 'next/server';
import { richiediAdmin } from '@/lib/admin';
import { resetPreventivo } from '@/lib/reset-preventivo';

// Reset di aperture del link e/o accettazione di un preventivo (solo gestionale).
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const negato = await richiediAdmin();
  if (negato) return negato;
  const { id } = await params;
  const pid = Number(id);
  if (!Number.isInteger(pid) || pid <= 0) return NextResponse.json({ error: 'Preventivo non valido' }, { status: 400 });
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object') return NextResponse.json({ error: 'Corpo non valido' }, { status: 400 });
  const { aperture, accettazione } = body as { aperture?: unknown; accettazione?: unknown };
  try {
    return NextResponse.json(await resetPreventivo(pid, { aperture: aperture === true, accettazione: accettazione === true }));
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
