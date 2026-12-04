// Visibili · R13 · Link d'accesso monouso: una sessione sola; niente sessione se portale disattivato o scheda sparita
/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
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
import { CLIENT_COOKIE, createMagicToken } from '@/lib/client-auth';
import { clienteDallaRichiesta } from '@/lib/portale-session';
import { GET as entra } from '@/app/entra/route';

type Riga = Record<string, any>;
const sql = dbSql as unknown as Sql;

// ── Aiuti ──
const AREA = 'https://area.esempio.test';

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
const cookieDi = (res: Response) => res.headers.get('set-cookie')?.match(new RegExp(`${CLIENT_COOKIE}=([^;]*)`))?.[1] ?? '';
async function nuovaScheda(o: { portale?: boolean } = {}) {
  const nome = uid('scheda');
  const [c] = await sql`INSERT INTO clienti (nome, email, portale_attivo) VALUES (${nome}, ${nome + '@esempio.test'}, ${o.portale ?? true}) RETURNING *`;
  return c as Riga;
}
/** Usa il link d'accesso; restituisce il valore del cookie di sessione impostato ('' se nessuno). */
async function usaLink(magic: string) {
  const r = await entra(richiesta(`${AREA}/entra?token=${encodeURIComponent(magic)}`, { headers: { host: 'area.esempio.test' } }));
  await finisci();
  expect(r.status).toBe(307);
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

describe('R13 · link d\'accesso monouso', () => {
  it('R13 #1 il primo uso del link apre una sessione valida per quella scheda', async () => {
    const A = await nuovaScheda();
    const magic = await createMagicToken(A.id);

    const valore = await usaLink(magic);

    expect(valore).not.toBe('');
    expect(await clienteDelCookie(valore)).toBe(A.id);
  });

  it('R13 #2 il secondo uso dello stesso link è rifiutato: nessuna sessione', async () => {
    const A = await nuovaScheda();
    const magic = await createMagicToken(A.id);
    expect(await usaLink(magic)).not.toBe('');

    const secondo = await usaLink(magic);

    expect(secondo).toBe('');
  });

  it('R13 #3 portale della scheda disattivato: il link non apre una sessione', async () => {
    const A = await nuovaScheda({ portale: false });
    const magic = await createMagicToken(A.id);

    expect(await usaLink(magic)).toBe('');
  });

  it('R13 #4 la scheda non esiste più: il link non apre una sessione', async () => {
    const A = await nuovaScheda();
    const magic = await createMagicToken(A.id);
    await sql`DELETE FROM clienti WHERE id = ${A.id}`;

    expect(await usaLink(magic)).toBe('');
  });

  it('R13 #12 un link nuovo non annulla quello vecchio: entrambi aprono una sessione, una volta ciascuno', async () => {
    const A = await nuovaScheda();
    const vecchio = await createMagicToken(A.id);
    await new Promise((r) => setTimeout(r, 1100)); // due link mandati in momenti diversi
    const nuovo = await createMagicToken(A.id);
    expect(nuovo).not.toBe(vecchio);

    const dalNuovo = await usaLink(nuovo);
    const dalVecchio = await usaLink(vecchio);

    expect(dalNuovo).not.toBe('');
    expect(dalVecchio).not.toBe('');
    expect(await clienteDelCookie(dalNuovo)).toBe(A.id);
    expect(await clienteDelCookie(dalVecchio)).toBe(A.id);
    expect(await usaLink(vecchio)).toBe('');
    expect(await usaLink(nuovo)).toBe('');
  });
});
