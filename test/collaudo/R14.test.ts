// Visibili · R14 · Uscita e disattivazione chiudono la sessione: lo stesso cookie, copiato, non vale più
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
import { CLIENT_COOKIE, createSessionToken } from '@/lib/client-auth';
import { clienteDallaRichiesta } from '@/lib/portale-session';
import * as rottaEsci from '@/app/api/portale/esci/route';
import { POST as accettaPortale } from '@/app/api/portale/accetta/route';

type Riga = Record<string, any>;
const sql = dbSql as unknown as Sql;
// Oggi POST() non ha argomenti; per R14 deve ricevere la richiesta con il cookie (contratto §3.2 e §5).
const esciRotta = rottaEsci.POST as unknown as (req: NextRequest) => Promise<Response>;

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
const giorno = (d: number) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);
function rifiutata(r: Response | null) {
  expect(r?.status ?? 0).toBeGreaterThanOrEqual(400);
  expect(r?.status ?? 0).toBeLessThan(500);
}
async function nuovaScheda() {
  const nome = uid('scheda');
  const [c] = await sql`INSERT INTO clienti (nome, email, portale_attivo) VALUES (${nome}, ${nome + '@esempio.test'}, true) RETURNING *`;
  return c as Riga;
}
async function nuovoPreventivo(clienteId: number) {
  const p = (await inserisciPreventivo({
    cliente: { nome: 'Cliente Finto', email: `${uid('prev')}@esempio.test` },
    oggetto: uid('Lavoro di prova '),
    voci: [{ descrizione: 'Sviluppo', quantita: 1, prezzo: 1000 }],
    scadenza: giorno(10),
  })) as Riga;
  await sql`UPDATE preventivi SET cliente_id = ${clienteId}, scadenza = ${giorno(10)} WHERE id = ${p.id}`;
  return p;
}
const statoDi = async (id: number) => (await sql`SELECT stato FROM preventivi WHERE id = ${id}`)[0].stato as string;
const cookieSessione = async (id: number) => `${CLIENT_COOKIE}=${await createSessionToken(id)}`;
const clienteDelCookie = (cookie: string) => clienteDallaRichiesta(richiesta(`${AREA}/portale`, { cookie }));
async function esci(cookie: string) {
  const r = await esciRotta(richiesta(`${AREA}/api/portale/esci`, { method: 'POST', cookie }));
  await finisci();
  return r;
}
async function accetta(cookie: string, id: number) {
  const r = await accettaPortale(richiesta(`${AREA}/api/portale/accetta`, { method: 'POST', body: { preventivo_id: id }, cookie }));
  await finisci();
  return r;
}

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

describe('R14 · uscita e disattivazione chiudono la sessione', () => {
  it('R14 #1 prima dell\'uscita il cookie vale; dopo l\'uscita lo stesso cookie copiato non vale più', async () => {
    const A = await nuovaScheda();
    const cookie = await cookieSessione(A.id);
    expect(await clienteDelCookie(cookie)).toBe(A.id);

    const r = await esci(cookie);
    expect(r.status).toBe(200);

    expect(await clienteDelCookie(cookie)).toBeNull();
  });

  it('R14 #2 dopo l\'uscita il cookie copiato non accetta un preventivo: errore, resta inviato', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);
    const cookie = await cookieSessione(A.id);
    await esci(cookie);

    rifiutata(await accetta(cookie, p.id));

    expect(await statoDi(p.id)).toBe('inviato');
  });

  it('R14 #3 Mauro disattiva il portale della scheda: la sessione già aperta smette di valere', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);
    const cookie = await cookieSessione(A.id);
    expect(await clienteDelCookie(cookie)).toBe(A.id);

    await sql`UPDATE clienti SET portale_attivo = false WHERE id = ${A.id}`;

    expect(await clienteDelCookie(cookie)).toBeNull();
    rifiutata(await accetta(cookie, p.id));
    expect(await statoDi(p.id)).toBe('inviato');
  });

  it('R14 #11 l\'uscita chiude solo la sessione di quel cookie: l\'altra sessione della stessa scheda (altro dispositivo) vale ancora', async () => {
    const A = await nuovaScheda();
    const telefono = await cookieSessione(A.id);
    await new Promise((r) => setTimeout(r, 1100)); // seconda sessione aperta più tardi
    const computer = await cookieSessione(A.id);
    expect(computer).not.toBe(telefono);

    await esci(telefono);

    expect(await clienteDelCookie(telefono)).toBeNull();
    expect(await clienteDelCookie(computer)).toBe(A.id);
  });
});
