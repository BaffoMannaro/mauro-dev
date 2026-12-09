import { NextResponse } from 'next/server';
import { COOKIE_GIOCATORE } from '@/lib/scacchi/accesso';

// Esce dalla sessione giocatore di questo dispositivo.
export async function POST() {
  const res = NextResponse.json({ ok: true });
  res.cookies.set(COOKIE_GIOCATORE, '', { path: '/', maxAge: 0, httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production' });
  return res;
}
