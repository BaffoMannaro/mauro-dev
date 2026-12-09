import { NextRequest, NextResponse } from 'next/server';
import { richiediGiocatore } from '@/lib/scacchi/accesso';
import { corpoOggetto, erroreDiValidazione, rifiuto } from '@/lib/rotte';
import { registraRipasso } from '@/lib/scacchi/missioni';

export async function POST(req: NextRequest) {
  const { g, negato } = await richiediGiocatore(req);
  if (negato) return negato;
  const body = await corpoOggetto(req);
  if (!body) return rifiuto('Corpo JSON non valido');
  // errori: solo un intero (testo, null e booleani rifiutati: R41 alla lettera, S31).
  const errori = body.errori;
  if (typeof body.linea !== 'string' || typeof errori !== 'number' || !Number.isInteger(errori) || errori < 0) {
    return NextResponse.json({ error: 'Dati non validi' }, { status: 400 });
  }
  try {
    return NextResponse.json(await registraRipasso(g.pid, body.linea, errori));
  } catch (e) {
    return erroreDiValidazione(e);
  }
}
