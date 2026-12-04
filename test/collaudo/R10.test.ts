// Visibili · R10 · Link nuovi lunghi: token di almeno 22 caratteri, mai uguali, i vecchi restano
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
import { inserisciPreventivo } from '@/lib/preventivi';
import { POST as creaPreventivo } from '@/app/api/preventivi/route';

type Riga = Record<string, any>;
const sql = dbSql as unknown as Sql;

// ── Aiuti ──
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
const input = () => ({
  cliente: { nome: 'Cliente Finto', email: `${uid('prev')}@esempio.test` },
  oggetto: uid('Lavoro di prova '),
  voci: [{ descrizione: 'Sviluppo', quantita: 1, prezzo: 1000 }],
  scadenza: giorno(10),
});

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

describe('R10 · link nuovi lunghi', () => {
  it('R10 #1 un preventivo nuovo creato con inserisciPreventivo ha un token di almeno 22 caratteri', async () => {
    const p = (await inserisciPreventivo(input())) as Riga;
    expect(typeof p.token).toBe('string');
    expect(p.token.length).toBeGreaterThanOrEqual(22);
    const [riga] = await sql`SELECT token FROM preventivi WHERE id = ${p.id}`;
    expect(riga.token).toBe(p.token);
  });

  it('R10 #2 un preventivo creato dalla rotta admin POST /api/preventivi ha un token di almeno 22 caratteri', async () => {
    sessione.valore = ADMIN;
    const r = await creaPreventivo(richiesta(`${APP}/api/preventivi`, { method: 'POST', body: input() }));
    sessione.valore = null;
    expect(r.status).toBe(200);
    const p = (await r.json()) as Riga;
    expect(p.token.length).toBeGreaterThanOrEqual(22);
    const [riga] = await sql`SELECT token FROM preventivi WHERE id = ${p.id}`;
    expect(riga.token).toBe(p.token);
  });

  it('R10 #3 venti preventivi nuovi hanno venti token diversi', async () => {
    const tokens: string[] = [];
    for (let i = 0; i < 20; i++) tokens.push(((await inserisciPreventivo(input())) as Riga).token);
    expect(new Set(tokens).size).toBe(20);
  });

  it('R10 #4 un preventivo che esiste già con un token corto tiene il suo token', async () => {
    const vecchio = uid('ab');
    const [p] = await sql`INSERT INTO preventivi (token, cliente_nome, cliente_email, oggetto, voci, totale, scadenza)
      VALUES (${vecchio}, 'Cliente Vecchio', 'vecchio@esempio.test', 'Preventivo di prima', ${'[]'}::jsonb, 500, ${giorno(10)}) RETURNING id`;
    for (let i = 0; i < 3; i++) await inserisciPreventivo(input());
    const [riga] = await sql`SELECT token FROM preventivi WHERE id = ${p.id}`;
    expect(riga.token).toBe(vecchio);
  });

  it('R10 #12 il token nuovo usa solo lettere, cifre, «_» e «-» (almeno 22): da inserisciPreventivo e dalla rotta admin', async () => {
    const FORMA = /^[A-Za-z0-9_-]{22,}$/;
    const p = (await inserisciPreventivo(input())) as Riga;
    expect(p.token).toMatch(FORMA);
    sessione.valore = ADMIN;
    const r = await creaPreventivo(richiesta(`${APP}/api/preventivi`, { method: 'POST', body: input() }));
    sessione.valore = null;
    expect(r.status).toBe(200);
    expect(((await r.json()) as Riga).token).toMatch(FORMA);
  });
});
