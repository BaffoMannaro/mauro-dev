import { NextRequest, NextResponse } from 'next/server';
import { richiediGiocatore } from '@/lib/scacchi/accesso';
import { corpoOggetto, erroreDiValidazione, rifiuto } from '@/lib/rotte';
import { elencoArchivi, importaArchivi, importaChesscom, segnaSincronizzato } from '@/lib/scacchi/chesscom';
import { leggiImpostazioni } from '@/lib/scacchi/db';

export const maxDuration = 60;

const MAX_ARCHIVI = 6;

/** URL di un archivio mensile di chess.com di quel giocatore (solo https, S29 e T19). */
function archivioDelGiocatore(url: string, username: string) {
  const m = /^https:\/\/api\.chess\.com\/pub\/player\/([^/]+)\/games\/\d{4}\/\d{2}$/.exec(url);
  if (!m) return false;
  try {
    return decodeURIComponent(m[1]).toLowerCase() === username.toLowerCase();
  } catch {
    return false;
  }
}

// {} o { username }: import incrementale.
// { azione: 'elenco' }: archivi mensili per l'import completo.
// { azione: 'blocco', archivi: [...] }: importa un blocco di archivi.
// { azione: 'fine', ultimo }: segna lo storico come sincronizzato.
// Il corpo si controlla tutto prima di chiamare chess.com (R41 alla lettera, S31): se è malformato
// la risposta è 400, nessuna chiamata esce e nulla si scrive.
export async function POST(req: NextRequest) {
  const { g, negato } = await richiediGiocatore(req);
  if (negato) return negato;
  const body = await corpoOggetto(req);
  if (!body) return rifiuto('Corpo JSON non valido');
  const azione = body.azione;
  if (body.username !== undefined && body.username !== null && typeof body.username !== 'string')
    return rifiuto('username: serve un testo');
  const username = typeof body.username === 'string' ? body.username : undefined;

  try {
    if (azione === undefined || azione === null) {
      return NextResponse.json(await importaChesscom(g.pid, { username }));
    }
    if (azione === 'elenco') return NextResponse.json(await elencoArchivi(g.pid, username));
    if (azione === 'blocco') {
      const archivi = body.archivi;
      if (!Array.isArray(archivi) || archivi.length === 0 || archivi.length > MAX_ARCHIVI)
        return rifiuto(`archivi: serve un elenco da 1 a ${MAX_ARCHIVI} URL`);
      if (!archivi.every((a): a is string => typeof a === 'string')) return rifiuto('archivi: ogni archivio è un URL');
      const giocatore = (await leggiImpostazioni(g.pid)).username;
      if (!giocatore) return rifiuto('Imposta prima lo username chess.com');
      if (!archivi.every((a) => archivioDelGiocatore(a, giocatore)))
        return rifiuto('archivi: solo URL https degli archivi chess.com del giocatore');
      return NextResponse.json(await importaArchivi(g.pid, giocatore, archivi));
    }
    if (azione === 'fine') {
      if (typeof body.ultimo !== 'string' || !body.ultimo.trim()) return rifiuto('ultimo: serve l’URL dell’ultimo archivio');
      const { username: u, archivi } = await elencoArchivi(g.pid);
      if (archivi.includes(body.ultimo)) await segnaSincronizzato(g.pid, u, body.ultimo);
      return NextResponse.json({ ok: true });
    }
    return rifiuto("Azione non valida: elenco, blocco o fine (o nessuna per l'import incrementale)");
  } catch (e) {
    return erroreDiValidazione(e);
  }
}
