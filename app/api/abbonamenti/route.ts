import { NextRequest, NextResponse } from 'next/server';
import { richiediAdmin } from '@/lib/admin';
import sql from '@/lib/db';

export async function GET() {
  const negato = await richiediAdmin();
  if (negato) return negato;
  const abbonamenti = await sql`SELECT * FROM abbonamenti ORDER BY created_at DESC`;
  return NextResponse.json(abbonamenti);
}

export async function POST(req: NextRequest) {
  const negato = await richiediAdmin();
  if (negato) return negato;
  const body = await req.json();
  const [ab] = await sql`
    INSERT INTO abbonamenti (nome, cifra, cadenza, data_inizio, data_fine, attivo, note)
    VALUES (${body.nome}, ${body.cifra}, ${body.cadenza}, ${body.data_inizio}, ${body.data_fine || null}, ${body.attivo !== false}, ${body.note || null})
    RETURNING *
  `;
  return NextResponse.json(ab);
}
