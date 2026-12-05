import { NextRequest, NextResponse } from 'next/server';
import { richiediAdmin } from '@/lib/admin';
import { leggiImpostazioni, salvaImpostazioni } from '@/lib/scacchi/db';
import { setValido } from '@/lib/scacchi/pezzi';
import { corpoOggetto, protetta, rifiuto } from '@/lib/rotte';

export async function GET() {
  const negato = await richiediAdmin();
  if (negato) return negato;
  return protetta(async () => NextResponse.json(await leggiImpostazioni()));
}

export async function POST(req: NextRequest) {
  const negato = await richiediAdmin();
  if (negato) return negato;
  const body = await corpoOggetto(req);
  if (!body) return rifiuto('Corpo JSON non valido');
  if (body.username !== undefined && body.username !== null && typeof body.username !== 'string')
    return rifiuto('username: serve un testo');
  if (body.pezzi !== undefined && !setValido(body.pezzi)) return rifiuto('pezzi: set non valido');
  const username =
    typeof body.username === 'string' ? body.username.trim().toLowerCase() || null : body.username === null ? null : undefined;
  const pezzi = body.pezzi !== undefined && setValido(body.pezzi) ? body.pezzi : undefined;
  return protetta(async () =>
    NextResponse.json(await salvaImpostazioni({ ...(username !== undefined ? { username } : {}), ...(pezzi ? { pezzi } : {}) }))
  );
}
