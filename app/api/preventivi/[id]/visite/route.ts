import { NextRequest, NextResponse } from 'next/server';
import { richiediAdmin } from '@/lib/admin';
import { visiteDelPreventivo } from '@/lib/visite';

// Aperture del link pubblico di un preventivo: riepilogo + ultime visite.
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const negato = await richiediAdmin();
  if (negato) return negato;
  const { id } = await params;
  return NextResponse.json(await visiteDelPreventivo(Number(id)));
}
