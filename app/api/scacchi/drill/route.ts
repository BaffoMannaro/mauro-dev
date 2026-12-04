import { NextRequest, NextResponse } from 'next/server';
import { richiediAdmin } from '@/lib/admin';
import { registraRipasso } from '@/lib/scacchi/missioni';

export async function POST(req: NextRequest) {
  const negato = await richiediAdmin();
  if (negato) return negato;
  const body = await req.json().catch(() => ({}));
  const errori = Number(body.errori);
  if (typeof body.linea !== 'string' || !Number.isInteger(errori) || errori < 0) {
    return NextResponse.json({ error: 'Dati non validi' }, { status: 400 });
  }
  try {
    return NextResponse.json(await registraRipasso(body.linea, errori));
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
