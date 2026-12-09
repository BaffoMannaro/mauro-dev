import { createHash, randomUUID } from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';
import sql from '@/lib/db';
import { ensureScacchiSchema, leggiProfilo, type Profilo } from './db';

// Token del giocatore scacchi (link monouso e sessione), senza next-auth:
// lo usano sia l'area web (lib/scacchi/accesso.ts) sia il connettore MCP.

export const COOKIE_GIOCATORE = 'scacchi_sessione';
export const COOKIE_PROFILO = 'scacchi_profilo';
const LINK_GIORNI = 7;
export const SESSIONE_GIORNI = 180;

type Scope = 'link' | 'sessione';

function chiave(): Uint8Array | null {
  const propria = process.env.SCACCHI_AUTH_SECRET;
  if (propria) return new TextEncoder().encode(propria);
  const base = process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET;
  if (!base) return null;
  return createHash('sha256').update(`scacchi-giocatori:${base}`).digest();
}

let ensured = false;
async function ensureAccessi() {
  await ensureScacchiSchema();
  if (ensured) return;
  await sql`
    CREATE TABLE IF NOT EXISTS scacchi_accessi (
      jti TEXT PRIMARY KEY,
      profilo_id INTEGER NOT NULL,
      scade TIMESTAMPTZ NOT NULL,
      usato_il TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )
  `;
  ensured = true;
}

async function firma(pid: number, scope: Scope, giorni: number, jti: string) {
  const k = chiave();
  if (!k) throw new Error('Segreto di firma non configurato');
  return new SignJWT({ pid, scope, ims: Date.now() })
    .setProtectedHeader({ alg: 'HS256' })
    .setJti(jti)
    .setIssuedAt()
    .setExpirationTime(`${giorni}d`)
    .sign(k);
}

async function verifica(token: string, scope: Scope): Promise<{ pid: number; jti: string; ims: number } | null> {
  const k = chiave();
  if (!k || !token || token.length > 2000) return null;
  try {
    const { payload } = await jwtVerify(token, k, { algorithms: ['HS256'] });
    if (payload.scope !== scope || typeof payload.pid !== 'number' || !Number.isInteger(payload.pid)) return null;
    if (typeof payload.jti !== 'string' || typeof payload.ims !== 'number') return null;
    return { pid: payload.pid, jti: payload.jti, ims: payload.ims };
  } catch {
    return null;
  }
}

/** Link di accesso monouso per un profilo (valido 7 giorni). Restituisce il token da mettere nell'URL. */
export async function creaLinkAccesso(pid: number): Promise<{ token: string; scade: string }> {
  await ensureAccessi();
  if (!(await leggiProfilo(pid))) throw new Error('Profilo non trovato');
  const jti = randomUUID();
  const scade = new Date(Date.now() + LINK_GIORNI * 86400000);
  await sql`INSERT INTO scacchi_accessi (jti, profilo_id, scade) VALUES (${jti}, ${pid}, ${scade.toISOString()})`;
  return { token: await firma(pid, 'link', LINK_GIORNI, jti), scade: scade.toISOString() };
}

/** Consuma il link (una volta sola) e restituisce il valore del cookie di sessione; null se non vale. */
export async function consumaLink(token: string): Promise<{ sessione: string; pid: number } | null> {
  const t = await verifica(token, 'link');
  if (!t) return null;
  await ensureAccessi();
  // UPDATE condizionato: due aperture simultanee dello stesso link non danno due sessioni.
  const r = await sql`
    UPDATE scacchi_accessi SET usato_il = NOW()
    WHERE jti = ${t.jti} AND profilo_id = ${t.pid} AND usato_il IS NULL AND scade > NOW()
    RETURNING profilo_id
  `;
  if (!r.length) return null;
  const p = await leggiProfilo(t.pid);
  if (!p) return null;
  return { sessione: await firma(t.pid, 'sessione', SESSIONE_GIORNI, randomUUID()), pid: t.pid };
}

/** Profilo della sessione giocatore, se valida e non revocata. */
export async function profiloDaSessione(token: string | undefined): Promise<Profilo | null> {
  if (!token) return null;
  const t = await verifica(token, 'sessione');
  if (!t) return null;
  const p = await leggiProfilo(t.pid);
  if (!p) return null;
  if (t.ims < new Date(p.sessioniValideDal).getTime()) return null;
  return p;
}

