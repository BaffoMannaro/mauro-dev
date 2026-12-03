import { NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { eAdminEmail } from '@/lib/admin-email';

export { ADMIN_EMAIL, eAdminEmail } from '@/lib/admin-email';

// Controllo comune delle rotte del gestionale (app/api/** che non sono pubbliche, portale o OAuth).
// Non basta una sessione next-auth: deve essere quella dell'admin (difesa in profondità,
// oltre al controllo dell'email al login in lib/auth.ts).

/** true se la richiesta ha la sessione dell'admin. */
export async function sessioneAdmin(): Promise<boolean> {
  const s = await auth();
  return eAdminEmail(s?.user?.email);
}

/**
 * Da chiamare come prima cosa in ogni handler admin:
 *   const negato = await richiediAdmin(); if (negato) return negato;
 * 401 senza sessione, 403 con una sessione che non è dell'admin, null se si può procedere.
 */
export async function richiediAdmin(): Promise<NextResponse | null> {
  const s = await auth();
  if (!s?.user) return NextResponse.json({ error: 'Non autorizzato' }, { status: 401 });
  if (!eAdminEmail(s.user.email)) return NextResponse.json({ error: 'Accesso negato' }, { status: 403 });
  return null;
}
