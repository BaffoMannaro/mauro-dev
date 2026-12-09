import { NextRequest, NextResponse } from 'next/server';
import { richiediGiocatore } from '@/lib/scacchi/accesso';
import { corpoOggetto, erroreDiValidazione, rifiuto } from '@/lib/rotte';
import { attivaProssima, chiudiMissione } from '@/lib/scacchi/missioni';
import { accettaProposta } from '@/lib/scacchi/bilancio';

// { azione: 'attiva_prossima' } oppure { azione: 'chiudi', id, stato: 'completata' | 'annullata' }
export async function POST(req: NextRequest) {
  const { g, negato } = await richiediGiocatore(req);
  if (negato) return negato;
  const body = await corpoOggetto(req);
  if (!body) return rifiuto('Corpo JSON non valido');
  try {
    if (body.azione === 'attiva_prossima') return NextResponse.json({ id: await attivaProssima(g.pid) });
    if (body.azione === 'accetta_proposta') return NextResponse.json({ id: await accettaProposta(g.pid) });
    if (body.azione === 'chiudi' && Number.isInteger(body.id) && (body.stato === 'completata' || body.stato === 'annullata')) {
      await chiudiMissione(g.pid, body.id as number, body.stato);
      return NextResponse.json({ ok: true });
    }
    return NextResponse.json({ error: 'Azione non valida' }, { status: 400 });
  } catch (e) {
    return erroreDiValidazione(e);
  }
}
