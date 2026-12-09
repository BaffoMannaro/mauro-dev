import { NextRequest, NextResponse } from 'next/server';
import { richiediGiocatore } from '@/lib/scacchi/accesso';
import { leggiImpostazioni, salvaImpostazioni } from '@/lib/scacchi/db';
import { setValido } from '@/lib/scacchi/pezzi';
import { corpoOggetto, protetta, rifiuto } from '@/lib/rotte';

export async function GET(req?: NextRequest) {
  const { g, negato } = await richiediGiocatore(req);
  if (negato) return negato;
  return protetta(async () => NextResponse.json(await leggiImpostazioni(g.pid)));
}

export async function POST(req: NextRequest) {
  const { g, negato } = await richiediGiocatore(req);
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
    NextResponse.json(await salvaImpostazioni(g.pid, { ...(username !== undefined ? { username } : {}), ...(pezzi ? { pezzi } : {}) }))
  );
}
