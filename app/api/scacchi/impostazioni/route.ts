import { NextRequest, NextResponse } from 'next/server';
import { richiediAdmin } from '@/lib/admin';
import { leggiImpostazioni, salvaImpostazioni } from '@/lib/scacchi/db';
import { setValido } from '@/lib/scacchi/pezzi';

export async function GET() {
  const negato = await richiediAdmin();
  if (negato) return negato;
  return NextResponse.json(await leggiImpostazioni());
}

export async function POST(req: NextRequest) {
  const negato = await richiediAdmin();
  if (negato) return negato;
  const body = await req.json().catch(() => ({}));
  const username = typeof body.username === 'string' ? body.username.trim().toLowerCase() || null : undefined;
  const pezzi = setValido(body.pezzi) ? body.pezzi : undefined;
  return NextResponse.json(await salvaImpostazioni({ ...(username !== undefined ? { username } : {}), ...(pezzi ? { pezzi } : {}) }));
}
