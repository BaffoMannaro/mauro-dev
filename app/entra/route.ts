import { NextRequest, NextResponse } from 'next/server';
import sql from '@/lib/db';
import { consumaMagicToken, createSessionToken, CLIENT_COOKIE } from '@/lib/client-auth';

// Consuma il link d'accesso (?token=...): una volta sola, solo se il portale della scheda è
// attivo. Apre la sessione cliente e reindirizza alla dashboard.
export async function GET(req: NextRequest) {
  // Redirect sullo STESSO host della richiesta (dall'header), per evitare che
  // il magic link atterri su un host diverso e finisca sul login admin.
  const host = req.headers.get('host') || req.nextUrl.host;
  const verso = (pathname: string, search = '') => {
    const dest = new URL(req.nextUrl.toString());
    dest.host = host;
    dest.pathname = pathname;
    dest.search = search;
    return dest;
  };

  const esito = await consumaMagicToken(req.nextUrl.searchParams.get('token'));
  if (!esito.ok) return NextResponse.redirect(verso('/accedi', '?errore=link'));

  await sql`UPDATE clienti SET ultimo_accesso_portale = NOW() WHERE id = ${esito.clienteId}`;
  const session = await createSessionToken(esito.clienteId);

  const res = NextResponse.redirect(verso('/portale'));
  res.cookies.set(CLIENT_COOKIE, session, {
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    path: '/',
    maxAge: 60 * 60 * 24 * 30,
  });
  return res;
}
