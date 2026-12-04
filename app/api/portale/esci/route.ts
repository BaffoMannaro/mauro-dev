import { NextRequest, NextResponse } from 'next/server';
import { CLIENT_COOKIE, revocaSessione } from '@/lib/client-auth';

// Uscita dal portale: chiude la sessione di questo cookie (una copia del cookie non vale più)
// e cancella il cookie nel browser. Le altre sessioni della stessa scheda restano aperte.
export async function POST(req?: NextRequest) {
  let token = req?.cookies.get(CLIENT_COOKIE)?.value;
  if (!token && !req) {
    // Chiamata senza richiesta: si legge il cookie dal contesto di Next, se c'è.
    try {
      const { cookies } = await import('next/headers');
      token = (await cookies()).get(CLIENT_COOKIE)?.value;
    } catch {
      token = undefined;
    }
  }
  await revocaSessione(token);
  const res = NextResponse.json({ ok: true });
  res.cookies.set(CLIENT_COOKIE, '', { path: '/', maxAge: 0 });
  return res;
}
