import { NextRequest, NextResponse } from 'next/server';
import { richiediGiocatore } from '@/lib/scacchi/accesso';
import { corpoOggetto, erroreDiValidazione, rifiuto } from '@/lib/rotte';
import { registraTentativo } from '@/lib/scacchi/puzzle';

export async function POST(req: NextRequest) {
  const { g, negato } = await richiediGiocatore(req);
  if (negato) return negato;
  const body = await corpoOggetto(req);
  if (!body) return rifiuto('Corpo JSON non valido');
  if (!Number.isInteger(body.id) || typeof body.risolto !== 'boolean') return NextResponse.json({ error: 'Dati non validi' }, { status: 400 });
  try {
    return NextResponse.json(await registraTentativo(g.pid, body.id as number, body.risolto));
  } catch (e) {
    return erroreDiValidazione(e);
  }
}
