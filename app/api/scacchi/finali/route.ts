import { NextRequest, NextResponse } from 'next/server';
import { richiediAdmin } from '@/lib/admin';
import { registraFinale } from '@/lib/scacchi/finali-db';

export async function POST(req: NextRequest) {
  const negato = await richiediAdmin();
  if (negato) return negato;
  const body = await req.json().catch(() => ({}));
  if (typeof body.id !== 'string' || typeof body.riuscito !== 'boolean' || !Number.isInteger(body.mosse)) {
    return NextResponse.json({ error: 'Dati non validi' }, { status: 400 });
  }
  try {
    await registraFinale(body.id, body.riuscito, body.mosse);
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
