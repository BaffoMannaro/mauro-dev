import { NextRequest, NextResponse } from 'next/server';
import { richiediGiocatore } from '@/lib/scacchi/accesso';
import { corpoOggetto, erroreDiValidazione, rifiuto } from '@/lib/rotte';
import { leggiPalestra, registraEsercizio, registraLezione } from '@/lib/scacchi/palestra-db';

const TESTO = /^[A-Za-z0-9_-]{1,40}$/;

export async function GET(req: NextRequest) {
  const { g, negato } = await richiediGiocatore(req);
  if (negato) return negato;
  const livello = req.nextUrl.searchParams.get('livello');
  if (livello !== null && !TESTO.test(livello)) return rifiuto('livello non valido');
  try {
    return NextResponse.json(await leggiPalestra(g.pid, livello ?? undefined));
  } catch (e) {
    return erroreDiValidazione(e);
  }
}

export async function POST(req: NextRequest) {
  const { g, negato } = await richiediGiocatore(req);
  if (negato) return negato;
  const body = await corpoOggetto(req);
  if (!body) return rifiuto('Corpo JSON non valido');
  try {
    if (body.azione === 'esercizio') {
      if (typeof body.livello !== 'string' || !TESTO.test(body.livello) || typeof body.id !== 'string' || !TESTO.test(body.id) || typeof body.giusto !== 'boolean')
        return rifiuto('Dati non validi');
      return NextResponse.json(await registraEsercizio(g.pid, body.livello, body.id, body.giusto));
    }
    if (body.azione === 'lezione') {
      if (typeof body.id !== 'string' || !TESTO.test(body.id)) return rifiuto('Dati non validi');
      return NextResponse.json(await registraLezione(g.pid, body.id));
    }
    return rifiuto("azione: 'esercizio' oppure 'lezione'");
  } catch (e) {
    return erroreDiValidazione(e);
  }
}
