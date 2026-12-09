import { NextRequest, NextResponse } from 'next/server';
import { consumaLink, COOKIE_GIOCATORE, opzioniCookieSessione } from '@/lib/scacchi/accesso';
import { leggiProfilo } from '@/lib/scacchi/db';

// Link di accesso del giocatore: /scacchi/entra?token=… (monouso, 7 giorni).
// Il token sparisce subito dall'URL con il redirect, così non resta nella cronologia della pagina.
export async function GET(req: NextRequest) {
  const token = req.nextUrl.searchParams.get('token') ?? '';
  const r = await consumaLink(token).catch(() => null);
  const principiante = r ? (await leggiProfilo(r.pid))?.principiante : false;
  const dove = new URL(r ? (principiante ? '/scacchi/palestra' : '/scacchi') : '/scacchi/accesso?errore=link', req.nextUrl);
  const res = NextResponse.redirect(dove);
  res.headers.set('Referrer-Policy', 'no-referrer');
  res.headers.set('Cache-Control', 'no-store');
  if (r) res.cookies.set(COOKIE_GIOCATORE, r.sessione, opzioniCookieSessione);
  return res;
}
