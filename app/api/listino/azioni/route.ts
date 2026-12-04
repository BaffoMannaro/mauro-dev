import { NextRequest, NextResponse } from 'next/server';
import { richiediAdmin } from '@/lib/admin';
import { creaAzione } from '@/lib/listino-db';

// Crea un'azione del listino (tipo di lavoro), es. "Landing page".
export async function POST(req: NextRequest) {
  const negato = await richiediAdmin();
  if (negato) return negato;
  try {
    return NextResponse.json(await creaAzione(await req.json()));
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
