// Nascosti · R13 · Link monouso: terzo uso, uso doppio in contemporanea, dopo l'uscita, link di altre schede, disattivazione dopo l'invio
/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { SignJWT } from 'jose';
import type { Sql } from '@/test/db-pglite';

vi.hoisted(() => {
  process.env.CLIENT_AUTH_SECRET = 'segreto-finto-portale';
  process.env.RESEND_API_KEY = 'chiave-finta-resend';
  process.env.PDFSHIFT_API_KEY = 'chiave-finta-pdfshift';
  process.env.EMAIL_NOTIFICHE = 'mauro@esempio.test';
  process.env.EMAIL_FROM = 'Prove <prove@esempio.test>';
  process.env.SITE_URL = 'https://sito.esempio.test';
  process.env.APP_HOST = 'app.esempio.test';
  process.env.CLIENT_URL = 'https://area.esempio.test';
});
vi.mock('@/lib/db', async () => {
  const { creaSql } = await import('@/test/db-pglite');
  return { default: creaSql().sql };
});
const sessione = vi.hoisted(() => ({ valore: null as null | { user: { email: string }; expires: string } }));
vi.mock('@/lib/auth', () => ({
  auth: vi.fn(async () => sessione.valore),
  signIn: vi.fn(),
  signOut: vi.fn(),
  handlers: { GET: vi.fn(), POST: vi.fn() },
}));
const pendenti = vi.hoisted(() => [] as Promise<unknown>[]);
vi.mock('next/server', async (orig) => ({
  ...(await orig<typeof import('next/server')>()),
  after: (fn: () => unknown) => {
    pendenti.push(Promise.resolve().then(fn));
  },
}));

import dbSql from '@/lib/db';
import { GET as setup } from '@/app/api/setup/route';
import { ensureCanoneSchema } from '@/lib/canone';
import { ensureVisiteSchema } from '@/lib/visite';
import { ensureTardivaSchema } from '@/lib/tardiva';
import { ensureConfermaSchema } from '@/lib/email-accettazione';
import { inserisciPreventivo } from '@/lib/preventivi';
import { CLIENT_COOKIE, createMagicToken } from '@/lib/client-auth';
import { clienteDallaRichiesta } from '@/lib/portale-session';
import { GET as entra } from '@/app/entra/route';
import * as rottaEsci from '@/app/api/portale/esci/route';
import { POST as accettaPortale } from '@/app/api/portale/accetta/route';
import { DELETE as eliminaScheda } from '@/app/api/clienti/[id]/route';

type Riga = Record<string, any>;
const sql = dbSql as unknown as Sql;
// Oggi POST() non ha argomenti; per R14 deve ricevere la richiesta con il cookie (contratto §3.2 e §5).
const esci = rottaEsci.POST as unknown as (req: NextRequest) => Promise<Response>;

// ── Aiuti ──
const AREA = 'https://area.esempio.test';
const APP = 'https://app.esempio.test';
const ADMIN = { user: { email: 'admin@esempio.test' }, expires: '2099-01-01T00:00:00.000Z' };

const finisci = async () => {
  while (pendenti.length) await pendenti.shift();
};
function richiesta(
  url: string,
  { method = 'GET', body, headers = {}, cookie }: { method?: string; body?: unknown; headers?: Record<string, string>; cookie?: string } = {}
) {
  const h: Record<string, string> = { 'user-agent': 'Mozilla/5.0 (Macintosh) Chrome/130', host: new URL(url).host, ...headers };
  if (cookie) h.cookie = cookie;
  if (body !== undefined && !h['content-type']) h['content-type'] = 'application/json';
  return new NextRequest(url, { method, headers: h, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
}
const parametri = <T extends Record<string, string>>(p: T) => ({ params: Promise.resolve(p) });
function fetchFinto() {
  const chiamate: { url: string; body: unknown }[] = [];
  const f = async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    chiamate.push({ url, body: init?.body });
    if (url.startsWith('https://api.resend.com/')) return Response.json({ id: `em_${chiamate.length}` });
    if (url.startsWith('https://api.pdfshift.io/')) return new Response(new Uint8Array([37, 80, 68, 70]), { status: 200 });
    return new Response('non trovato', { status: 404 });
  };
  return { f, chiamate };
}
let rete = fetchFinto();
let contatore = 0;
const uid = (p: string) => `${p}${++contatore}${Math.random().toString(36).slice(2, 8)}`;
const giorno = (d: number) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);
const cookieDi = (res: Response) => res.headers.get('set-cookie')?.match(new RegExp(`${CLIENT_COOKIE}=([^;]*)`))?.[1] ?? '';
async function nuovaScheda(o: { portale?: boolean } = {}) {
  const nome = uid('scheda');
  const [c] = await sql`INSERT INTO clienti (nome, email, portale_attivo) VALUES (${nome}, ${nome + '@esempio.test'}, ${o.portale ?? true}) RETURNING *`;
  return c as Riga;
}
const chiamaEntra = (magic: string) =>
  entra(richiesta(`${AREA}/entra?token=${encodeURIComponent(magic)}`, { headers: { host: 'area.esempio.test' } }));
async function usaLink(magic: string) {
  const r = await chiamaEntra(magic);
  await finisci();
  return cookieDi(r);
}
const clienteDelCookie = (valore: string) => clienteDallaRichiesta(richiesta(`${AREA}/portale`, { cookie: `${CLIENT_COOKIE}=${valore}` }));

beforeAll(async () => {
  await setup();
  await ensureCanoneSchema();
  await ensureVisiteSchema();
  await ensureTardivaSchema();
  await ensureConfermaSchema();
}, 60000);
beforeEach(() => {
  sessione.valore = null;
  rete = fetchFinto();
  vi.stubGlobal('fetch', rete.f);
});
afterEach(async () => {
  await finisci();
});

describe('R13 · link d\'accesso monouso (casi nascosti)', () => {
  it('R13 #5 la sessione aperta dal primo uso vale davvero: con quel cookie il cliente accetta il suo preventivo', async () => {
    const A = await nuovaScheda();
    const p = (await inserisciPreventivo({
      cliente: { nome: 'Cliente Finto', email: `${uid('prev')}@esempio.test` },
      oggetto: uid('Lavoro '),
      voci: [{ descrizione: 'Sviluppo', quantita: 1, prezzo: 1000 }],
      scadenza: giorno(10),
    })) as Riga;
    await sql`UPDATE preventivi SET cliente_id = ${A.id}, scadenza = ${giorno(10)} WHERE id = ${p.id}`;
    const valore = await usaLink(await createMagicToken(A.id));
    const r = await accettaPortale(
      richiesta(`${AREA}/api/portale/accetta`, { method: 'POST', body: { preventivo_id: p.id }, cookie: `${CLIENT_COOKIE}=${valore}` })
    );
    await finisci();
    expect(r.status).toBe(200);
  });

  it('R13 #6 anche il terzo uso dello stesso link è rifiutato', async () => {
    const A = await nuovaScheda();
    const magic = await createMagicToken(A.id);
    expect(await usaLink(magic)).not.toBe('');
    expect(await usaLink(magic)).toBe('');
    expect(await usaLink(magic)).toBe('');
  });

  it('R13 #7 dopo l\'uscita dal portale lo stesso link non riapre una sessione', async () => {
    const A = await nuovaScheda();
    const magic = await createMagicToken(A.id);
    const valore = await usaLink(magic);
    expect(valore).not.toBe('');
    await esci(richiesta(`${AREA}/api/portale/esci`, { method: 'POST', cookie: `${CLIENT_COOKIE}=${valore}` }));
    await finisci();
    expect(await usaLink(magic)).toBe('');
  });

  it('R13 #8 due usi insieme dello stesso link: si apre una sessione sola', async () => {
    const A = await nuovaScheda();
    const magic = await createMagicToken(A.id);
    const rs = await Promise.all([chiamaEntra(magic), chiamaEntra(magic)]);
    await finisci();
    const valori = rs.map(cookieDi).filter((v) => v !== '');
    expect(valori.length).toBe(1);
    expect(await clienteDelCookie(valori[0])).toBe(A.id);
  });

  it('R13 #9 usare il link di A non consuma quello di B: il primo uso del link di B apre la sessione di B', async () => {
    const A = await nuovaScheda();
    const B = await nuovaScheda();
    const magicA = await createMagicToken(A.id);
    const magicB = await createMagicToken(B.id);
    expect(await usaLink(magicA)).not.toBe('');
    const valoreB = await usaLink(magicB);
    expect(valoreB).not.toBe('');
    expect(await clienteDelCookie(valoreB)).toBe(B.id);
  });

  it('R13 #10 scheda cancellata con la rotta admin dopo l\'invio del link: il link non apre una sessione', async () => {
    const A = await nuovaScheda();
    const magic = await createMagicToken(A.id);
    sessione.valore = ADMIN;
    const r = await eliminaScheda(richiesta(`${APP}/api/clienti/${A.id}`, { method: 'DELETE' }), parametri({ id: String(A.id) }));
    sessione.valore = null;
    await finisci();
    expect(r.status).toBe(200);
    expect(await usaLink(magic)).toBe('');
  });

  it('R13 #11 portale disattivato dopo l\'invio del link e prima del primo uso: nessuna sessione', async () => {
    const A = await nuovaScheda();
    const magic = await createMagicToken(A.id);
    await sql`UPDATE clienti SET portale_attivo = false WHERE id = ${A.id}`;
    expect(await usaLink(magic)).toBe('');
  });

  it('R13 #13 il link d\'accesso vale al massimo 7 giorni: nel token exp − iat è tra 1 secondo e 7 × 86400 secondi', async () => {
    const A = await nuovaScheda();
    const magic = await createMagicToken(A.id);
    const payload = JSON.parse(Buffer.from(magic.split('.')[1], 'base64url').toString('utf8')) as { exp?: number; iat?: number; scope?: string };
    expect(payload.scope).toBe('magic');
    expect(typeof payload.exp).toBe('number');
    expect(typeof payload.iat).toBe('number');
    expect(payload.exp! - payload.iat!).toBeGreaterThan(0);
    expect(payload.exp! - payload.iat!).toBeLessThanOrEqual(604800);
  });

  it('R13 #14 un link firmato bene ma mandato 8 giorni fa e scaduto ieri non apre una sessione', async () => {
    const A = await nuovaScheda();
    const ora = Math.floor(Date.now() / 1000);
    const vecchio = await new SignJWT({ cid: A.id, scope: 'magic' })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuedAt(ora - 8 * 86400)
      .setExpirationTime(ora - 86400)
      .sign(new TextEncoder().encode('segreto-finto-portale'));
    expect(await usaLink(vecchio)).toBe('');
  });

  it('R13 #15 un link usato mentre il portale è disattivato non viene consumato: riattivato il portale, lo stesso link apre la sessione (una volta)', async () => {
    const A = await nuovaScheda({ portale: false });
    const magic = await createMagicToken(A.id);
    expect(await usaLink(magic)).toBe('');
    await sql`UPDATE clienti SET portale_attivo = true WHERE id = ${A.id}`;
    const valore = await usaLink(magic);
    expect(valore).not.toBe('');
    expect(await clienteDelCookie(valore)).toBe(A.id);
    expect(await usaLink(magic)).toBe('');
  });

  it('R13 #16 tre link della stessa scheda usati in ordine inverso: ognuno apre una sessione una volta', async () => {
    const A = await nuovaScheda();
    const links: string[] = [];
    for (let i = 0; i < 3; i++) {
      if (i > 0) await new Promise((r) => setTimeout(r, 1100));
      links.push(await createMagicToken(A.id));
    }
    expect(new Set(links).size).toBe(3);
    for (const m of [...links].reverse()) {
      const v = await usaLink(m);
      expect(v).not.toBe('');
      expect(await clienteDelCookie(v)).toBe(A.id);
    }
    for (const m of links) expect(await usaLink(m)).toBe('');
  }, 15000);
});
