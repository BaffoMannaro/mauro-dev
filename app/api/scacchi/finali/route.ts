import { NextRequest, NextResponse } from 'next/server';
import { richiediGiocatore } from '@/lib/scacchi/accesso';
import { corpoOggetto, erroreDiValidazione, rifiuto } from '@/lib/rotte';
import { registraFinale } from '@/lib/scacchi/finali-db';

export async function POST(req: NextRequest) {
  const { g, negato } = await richiediGiocatore(req);
  if (negato) return negato;
  const body = await corpoOggetto(req);
  if (!body) return rifiuto('Corpo JSON non valido');
  if (typeof body.id !== 'string' || typeof body.riuscito !== 'boolean' || !Number.isInteger(body.mosse)) {
    return NextResponse.json({ error: 'Dati non validi' }, { status: 400 });
  }
  try {
    await registraFinale(g.pid, body.id, body.riuscito, body.mosse as number);
    return NextResponse.json({ ok: true });
  } catch (e) {
    return erroreDiValidazione(e);
  }
}
