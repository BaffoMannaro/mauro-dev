import { NextRequest, NextResponse } from 'next/server';
import { richiediGiocatore } from '@/lib/scacchi/accesso';
import { leggiPartita, listaPartite, salvaPartita } from '@/lib/scacchi/db';
import { registraAllenamento } from '@/lib/scacchi/allenamento';
import { corpoOggetto, erroreInterno, protetta, rifiuto } from '@/lib/rotte';

/** Intero non negativo dalla query; altrimenti il valore predefinito. */
const intero = (v: string | null, base: number) => (v && /^\d{1,6}$/.test(v) ? Number(v) : base);

export async function GET(req: NextRequest) {
  const { g, negato } = await richiediGiocatore(req);
  if (negato) return negato;
  return protetta(async () => {
    const q = req.nextUrl.searchParams;
    const esito = q.get('esito');
    const apertura = q.get('apertura');
    if (apertura?.includes('\u0000')) return rifiuto('apertura non valida');
    const partite = await listaPartite(g.pid, {
      esito: esito === 'vinta' || esito === 'persa' || esito === 'patta' ? esito : undefined,
      apertura: apertura ?? undefined,
      limite: Math.min(intero(q.get('limite'), 50), 200),
      offset: intero(q.get('offset'), 0),
    });
    return NextResponse.json({ partite });
  });
}

// Nuova partita: PGN incollato o partita contro il bot.
export async function POST(req: NextRequest) {
  const { g, negato } = await richiediGiocatore(req);
  if (negato) return negato;
  const body = await corpoOggetto(req);
  if (!body) return rifiuto('Corpo JSON non valido');
  if (body.pgn !== undefined && typeof body.pgn !== 'string') return rifiuto('pgn: serve un testo');
  // Fuori elenco: rifiutati, non corretti (R41 alla lettera, S31).
  if (body.coloreMio !== undefined && body.coloreMio !== null && body.coloreMio !== 'w' && body.coloreMio !== 'b')
    return rifiuto("coloreMio: 'w' oppure 'b'");
  if (body.fonte !== undefined && body.fonte !== null && body.fonte !== 'pgn' && body.fonte !== 'bot')
    return rifiuto("fonte: 'pgn' oppure 'bot'");
  const pgn = typeof body.pgn === 'string' ? body.pgn.trim() : '';
  if (!pgn) return NextResponse.json({ error: 'PGN mancante' }, { status: 400 });
  const colore = body.coloreMio === 'w' || body.coloreMio === 'b' ? body.coloreMio : null;
  try {
    const id = await salvaPartita(g.pid, {
      fonte: body.fonte === 'bot' ? 'bot' : 'pgn',
      pgn,
      coloreMio: colore,
      cadenza: body.fonte === 'bot' ? 'bot' : null,
    });
    if (!id) return NextResponse.json({ error: 'Partita già presente' }, { status: 409 });
    if (body.fonte === 'bot') {
      // Per la sfida del giorno e le medaglie della Palestra.
      const p = await leggiPartita(g.pid, id);
      await registraAllenamento(g.pid, 'bot', `${id}:${p?.esito_mio ?? 'nd'}`, p?.esito_mio === 'vinta');
    }
    return NextResponse.json({ id });
  } catch (e) {
    if ((e as { code?: unknown }).code !== undefined) return erroreInterno(e);
    return NextResponse.json({ error: 'PGN non valido' }, { status: 400 });
  }
}
