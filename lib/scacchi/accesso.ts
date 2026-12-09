import { NextResponse, type NextRequest } from 'next/server';
import { auth } from '@/lib/auth';
import { eAdminEmail } from '@/lib/admin-email';
import { leggiProfilo, type Profilo } from './db';
import { COOKIE_GIOCATORE, COOKIE_PROFILO, profiloDaSessione, SESSIONE_GIORNI } from './accesso-token';

export { COOKIE_GIOCATORE, COOKIE_PROFILO, consumaLink, creaLinkAccesso, profiloDaSessione, SESSIONE_GIORNI } from './accesso-token';

// Accesso all'area Scacchi.
// - Mauro (sessione admin di next-auth) usa qualsiasi profilo: quello scelto è nel cookie `scacchi_profilo`.
// - Un giocatore (la moglie) entra con un link monouso creato da Mauro e riceve una sessione propria,
//   valida SOLO per /scacchi e /api/scacchi: le altre rotte controllano la sessione admin e la ignorano.
// - Chiave di firma separata (derivata con separazione di dominio, mai il segreto grezzo di next-auth).
// - "Disconnetti" sposta `sessioni_valide_dal` del profilo: ogni sessione emessa prima non vale più.

export type Giocatore = {
  ruolo: 'admin' | 'giocatore';
  /** Profilo su cui si lavora. */
  pid: number;
  profilo: Profilo;
};

type FonteCookie = { get(nome: string): { value: string } | undefined };

const NESSUN_COOKIE: FonteCookie = { get: () => undefined };

async function cookieDi(req?: NextRequest): Promise<FonteCookie> {
  if (req) return req.cookies;
  try {
    const { cookies } = await import('next/headers');
    return await cookies();
  } catch {
    // Fuori da una richiesta (script, test che chiamano la rotta senza Request): nessun cookie.
    return NESSUN_COOKIE;
  }
}

/**
 * Chi sta usando l'area Scacchi. Admin: profilo scelto (cookie) o il primo. Giocatore: solo il suo.
 * `sessioneNonAdmin` dice se c'è una sessione next-auth che non è dell'admin (per rispondere 403).
 */
export async function chiGioca(req?: NextRequest): Promise<{ g: Giocatore | null; sessioneNonAdmin: boolean }> {
  const s = await auth();
  const c = await cookieDi(req);
  if (s?.user && eAdminEmail(s.user.email)) {
    const scelto = Number(c.get(COOKIE_PROFILO)?.value);
    const p = (Number.isInteger(scelto) && scelto > 0 ? await leggiProfilo(scelto) : null) ?? (await leggiProfilo(1));
    if (!p) return { g: null, sessioneNonAdmin: false };
    return { g: { ruolo: 'admin', pid: p.id, profilo: p }, sessioneNonAdmin: false };
  }
  const p = await profiloDaSessione(c.get(COOKIE_GIOCATORE)?.value);
  if (p) return { g: { ruolo: 'giocatore', pid: p.id, profilo: p }, sessioneNonAdmin: false };
  return { g: null, sessioneNonAdmin: !!s?.user };
}

/**
 * Per le rotte /api/scacchi: `const { g, negato } = await richiediGiocatore(req); if (negato) return negato;`
 * 401 senza nessuna sessione, 403 con una sessione next-auth che non è dell'admin (come richiediAdmin).
 */
export async function richiediGiocatore(req?: NextRequest): Promise<{ g: Giocatore; negato: null } | { g: null; negato: NextResponse }> {
  const { g, sessioneNonAdmin } = await chiGioca(req);
  if (g) return { g, negato: null };
  return {
    g: null,
    negato: sessioneNonAdmin
      ? NextResponse.json({ error: 'Accesso negato' }, { status: 403 })
      : NextResponse.json({ error: 'Non autorizzato' }, { status: 401 }),
  };
}

/** Solo Mauro: gestione profili e link. */
export async function richiediAdminScacchi(req?: NextRequest) {
  const r = await richiediGiocatore(req);
  if (r.negato) return r;
  if (r.g.ruolo !== 'admin') return { g: null, negato: NextResponse.json({ error: 'Accesso negato' }, { status: 403 }) } as const;
  return r;
}

export const opzioniCookieSessione = {
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'lax' as const,
  path: '/',
  maxAge: SESSIONE_GIORNI * 86400,
};

/** Per le pagine: profilo su cui lavorare, o redirect all'accesso. */
export async function profiloAttivo(): Promise<Giocatore> {
  const { g } = await chiGioca();
  if (!g) {
    const { redirect } = await import('next/navigation');
    redirect('/scacchi/accesso');
  }
  return g!;
}
