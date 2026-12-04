import { createHash, randomUUID } from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';

// Autenticazione dei CLIENTI per il portale (area.maurodev.it), separata e
// indipendente da next-auth (che resta l'autenticazione admin di Mauro).
//
// - Chiave: CLIENT_AUTH_SECRET; in mancanza si deriva dal segreto di next-auth con una
//   separazione di dominio (mai il segreto grezzo di next-auth, mai un valore fisso).
// - Link d'accesso (magic): JWT di 7 giorni con un jti; /entra lo consuma una volta sola.
// - Sessione: JWT di 30 giorni con un jti, firmato senza toccare il database (il proxy lo controlla
//   solo per la firma). Vale finché la scheda esiste con il portale attivo, il jti non è tra le
//   sessioni chiuse (uscita) ed è stata aperta dopo l'ultima disattivazione del portale.
//
// Il database si carica solo nelle funzioni che lo usano: il proxy importa questo modulo.

export const CLIENT_COOKIE = 'cliente_sessione';

const MAGIC_GIORNI = 7;
const SESSIONE_GIORNI = 30;

type Scope = 'magic' | 'session';

/** Chiave di firma; null se nessun segreto è configurato. */
function chiave(): Uint8Array | null {
  const proprio = process.env.CLIENT_AUTH_SECRET;
  if (proprio) return new TextEncoder().encode(proprio);
  const nextAuth = process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET;
  if (!nextAuth) return null;
  return createHash('sha256').update(`portale-clienti:${nextAuth}`).digest();
}

async function db() {
  const [{ default: sql }, { ensurePortaleSchema }] = await Promise.all([import('./db'), import('./schema')]);
  await ensurePortaleSchema();
  return sql;
}

async function sign(clienteId: number, scope: Scope, giorni: number, jti: string) {
  const k = chiave();
  if (!k) throw new Error('CLIENT_AUTH_SECRET non configurato: impossibile firmare i token del portale');
  // ims: istante di creazione in millisecondi (iat ha la grana del secondo).
  return new SignJWT({ cid: clienteId, scope, ims: Date.now() })
    .setProtectedHeader({ alg: 'HS256' })
    .setJti(jti)
    .setIssuedAt()
    .setExpirationTime(`${giorni}d`)
    .sign(k);
}

/** Link di accesso (`/entra?token=…`): vale una volta sola e al massimo 7 giorni. */
export async function createMagicToken(clienteId: number) {
  return sign(clienteId, 'magic', MAGIC_GIORNI, randomUUID());
}

/** Valore del cookie di sessione (30 giorni, revocabile con l'uscita o disattivando il portale). */
export async function createSessionToken(clienteId: number) {
  return sign(clienteId, 'session', SESSIONE_GIORNI, randomUUID());
}

export interface TokenCliente {
  cid: number;
  scope: Scope;
  jti: string | null;
  exp: number | null;
  /** Istante di creazione in millisecondi. */
  creatoMs: number | null;
}

/** Firma e scadenza del token (senza guardare il database). */
export async function verifyClientToken(token: string): Promise<TokenCliente | null> {
  const k = chiave();
  if (!k) return null;
  try {
    const { payload } = await jwtVerify(token, k, { algorithms: ['HS256'] });
    const cid = payload.cid;
    const scope = payload.scope;
    if (typeof cid !== 'number' || (scope !== 'magic' && scope !== 'session')) {
      return null;
    }
    const creatoMs = typeof payload.ims === 'number' ? payload.ims : typeof payload.iat === 'number' ? payload.iat * 1000 : null;
    return { cid, scope, jti: typeof payload.jti === 'string' ? payload.jti : null, exp: payload.exp ?? null, creatoMs };
  } catch {
    return null;
  }
}

/**
 * Id del cliente di un cookie di sessione ancora valido: firma giusta, sessione non revocata,
 * scheda esistente con il portale attivo. Altrimenti null.
 */
export async function clienteDellaSessione(token: string | null | undefined): Promise<number | null> {
  if (!token) return null;
  const s = await verifyClientToken(token);
  if (!s || s.scope !== 'session' || !s.jti || s.creatoMs === null) return null;
  const sql = await db();
  const [r] = await sql`
    SELECT c.id FROM clienti c
    WHERE c.id = ${s.cid} AND c.portale_attivo = true
      AND (c.sessioni_valide_dal IS NULL
           OR ${s.creatoMs}::bigint > floor(extract(epoch FROM c.sessioni_valide_dal) * 1000)::bigint)
      AND NOT EXISTS (SELECT 1 FROM portale_sessioni_chiuse x WHERE x.jti = ${s.jti})
  `;
  return r ? Number(r.id) : null;
}

/** Chiude la sessione di questo cookie (solo questa: le altre della scheda restano). */
export async function revocaSessione(token: string | null | undefined) {
  if (!token) return;
  const s = await verifyClientToken(token);
  if (!s || s.scope !== 'session' || !s.jti) return;
  const sql = await db();
  const scade = new Date((s.exp ?? Math.floor(Date.now() / 1000) + SESSIONE_GIORNI * 86400) * 1000).toISOString();
  await sql`
    INSERT INTO portale_sessioni_chiuse (jti, cliente_id, scade_at)
    VALUES (${s.jti}, ${s.cid}, ${scade}::timestamptz)
    ON CONFLICT (jti) DO NOTHING
  `;
  // Pulizia: una sessione scaduta non vale comunque.
  await sql`DELETE FROM portale_sessioni_chiuse WHERE scade_at < NOW()`;
}

export type EsitoLink = { ok: true; clienteId: number } | { ok: false };

/**
 * Consuma un link d'accesso: la scheda deve esistere e avere il portale attivo, e il link
 * non deve essere già stato usato. Un link usato a portale disattivato non viene consumato.
 */
export async function consumaMagicToken(token: string | null | undefined): Promise<EsitoLink> {
  if (!token) return { ok: false };
  const m = await verifyClientToken(token);
  if (!m || m.scope !== 'magic' || !m.jti) return { ok: false };
  const sql = await db();
  const [cliente] = await sql`SELECT id FROM clienti WHERE id = ${m.cid} AND portale_attivo = true`;
  if (!cliente) return { ok: false };
  const scade = new Date((m.exp ?? Math.floor(Date.now() / 1000) + MAGIC_GIORNI * 86400) * 1000).toISOString();
  const usato = await sql`
    INSERT INTO portale_link_usati (jti, cliente_id, scade_at)
    VALUES (${m.jti}, ${m.cid}, ${scade}::timestamptz)
    ON CONFLICT (jti) DO NOTHING
    RETURNING jti
  `;
  if (!usato.length) return { ok: false };
  // Pulizia: i link scaduti non servono più per riconoscere un secondo uso.
  await sql`DELETE FROM portale_link_usati WHERE scade_at < NOW()`;
  return { ok: true, clienteId: m.cid };
}
