import { NextRequest, NextResponse } from 'next/server';
import { richiediAdmin } from '@/lib/admin';
import { corpoOggetto, erroreDiValidazione, rifiuto } from '@/lib/rotte';
import { registraTentativo } from '@/lib/scacchi/puzzle';

export async function POST(req: NextRequest) {
  const negato = await richiediAdmin();
  if (negato) return negato;
  const body = await corpoOggetto(req);
  if (!body) return rifiuto('Corpo JSON non valido');
  if (!Number.isInteger(body.id) || typeof body.risolto !== 'boolean') return NextResponse.json({ error: 'Dati non validi' }, { status: 400 });
  try {
    return NextResponse.json(await registraTentativo(body.id as number, body.risolto));
  } catch (e) {
    return erroreDiValidazione(e);
  }
}
