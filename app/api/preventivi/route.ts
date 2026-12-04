import { NextRequest, NextResponse } from 'next/server';
import { richiediAdmin } from '@/lib/admin';
import sql from '@/lib/db';
import { inserisciPreventivo } from '@/lib/preventivi';

export async function GET() {
  const negato = await richiediAdmin();
  if (negato) return negato;

  const preventivi = await sql`SELECT * FROM preventivi ORDER BY created_at DESC`;
  return NextResponse.json(preventivi);
}

export async function POST(req: NextRequest) {
  const negato = await richiediAdmin();
  if (negato) return negato;

  const preventivo = await inserisciPreventivo(await req.json());
  return NextResponse.json(preventivo);
}
