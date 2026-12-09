import { NextRequest, NextResponse } from 'next/server';
import { richiediGiocatore } from '@/lib/scacchi/accesso';
import { eliminaPartita, impostaColore, leggiPartita, salvaReview } from '@/lib/scacchi/db';
import type { Review } from '@/lib/scacchi/partita';
import { corpoOggetto, erroreDiValidazione, idDaParams, nonTrovato, protetta, rifiuto } from '@/lib/rotte';

type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, { params }: Ctx) {
  const { g, negato } = await richiediGiocatore(req);
  if (negato) return negato;
  return protetta(async () => {
    const id = await idDaParams(params);
    if (id === null) return rifiuto('Id non valido');
    const p = await leggiPartita(g.pid, id);
    if (!p) return nonTrovato('Partita');
    return NextResponse.json(p);
  });
}

// { review } salva l'analisi del motore fatta nel browser; { colore } corregge il colore giocato.
export async function PATCH(req: NextRequest, { params }: Ctx) {
  const { g, negato } = await richiediGiocatore(req);
  if (negato) return negato;
  const id = await idDaParams(params);
  if (id === null) return rifiuto('Id non valido');
  const body = await corpoOggetto(req);
  if (!body) return rifiuto('Corpo JSON non valido');
  const colore = body.colore;
  const review = body.review as { mosse?: unknown } | undefined;
  if (colore !== undefined && colore !== 'w' && colore !== 'b') return rifiuto("colore: 'w' oppure 'b'");
  if (review !== undefined && !(review && typeof review === 'object' && Array.isArray(review.mosse)))
    return rifiuto('review: serve un oggetto con le mosse');
  if (colore === undefined && review === undefined) return rifiuto('Niente da cambiare: manda colore o review');
  try {
    if (!(await leggiPartita(g.pid, id))) return nonTrovato('Partita');
    if (colore === 'w' || colore === 'b') await impostaColore(g.pid, id, colore);
    if (review) await salvaReview(g.pid, id, review as unknown as Review);
    return NextResponse.json({ ok: true });
  } catch (e) {
    return erroreDiValidazione(e);
  }
}

export async function DELETE(req: NextRequest, { params }: Ctx) {
  const { g, negato } = await richiediGiocatore(req);
  if (negato) return negato;
  return protetta(async () => {
    const id = await idDaParams(params);
    if (id === null) return rifiuto('Id non valido');
    if (!(await leggiPartita(g.pid, id))) return nonTrovato('Partita');
    await eliminaPartita(g.pid, id);
    return NextResponse.json({ ok: true });
  });
}
