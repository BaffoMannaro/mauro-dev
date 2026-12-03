// Visibili · R8 · Rifiuto dal portale: solo preventivo inviato, non scaduto, della propria scheda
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
import { POST as rifiutaPortale } from '@/app/api/portale/rifiuta/route';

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
    let body: unknown = init?.body;
    try {
      body = typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body;
    } catch {
      /* testo */
    }
    chiamate.push({ url, body });
    if (url.startsWith('https://api.resend.com/')) return Response.json({ id: `em_${chiamate.length}` });
    if (url.startsWith('https://api.pdfshift.io/')) return new Response(new Uint8Array([37, 80, 68, 70]), { status: 200 });
    return new Response('non trovato', { status: 404 });
  };
  return { f, chiamate };
}
let rete = fetchFinto();
const MAURO = 'mauro@esempio.test';
const email = () => rete.chiamate.filter((c) => c.url === 'https://api.resend.com/emails').map((c) => c.body as { to: string[] });
const emailA = (i: string) => email().filter((m) => m.to.includes(i));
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
async function leggi(id: number) {
  const [r] = await sql`SELECT * FROM preventivi WHERE id = ${id}`;
  return r as Riga;
}
async function nuovoPreventivo(clienteId: number | null, o: { scadenza?: string | null } = {}) {
  const p = (await inserisciPreventivo({
    cliente: { nome: 'Cliente Finto', email: `${uid('prev')}@esempio.test` },
    oggetto: uid('Lavoro di prova '),
    voci: [{ descrizione: 'Sviluppo', quantita: 1, prezzo: 1000 }],
    scadenza: giorno(10),
  })) as Riga;
  const scadenza = o.scadenza === undefined ? giorno(10) : o.scadenza;
  await sql`UPDATE preventivi SET cliente_id = ${clienteId}, scadenza = ${scadenza} WHERE id = ${p.id}`;
  return leggi(p.id);
}
const cookieSessione = async (id: number) => `${CLIENT_COOKIE}=${await createSessionToken(id)}`;
async function rifiutaConCookie(cookie: string | undefined, preventivoId: unknown) {
  const r = await rifiutaPortale(richiesta(`${AREA}/api/portale/rifiuta`, { method: 'POST', body: { preventivo_id: preventivoId }, cookie }));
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

describe('R8 · rifiuto', () => {
  it('R8 #1 il cliente A rifiuta dal portale un preventivo inviato della sua scheda: lo stato diventa rifiutato', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);

    const r = await rifiutaConCookie(await cookieSessione(A.id), p.id);

    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true });
    expect((await leggi(p.id)).stato).toBe('rifiutato');
  });

  it('R8 #2 il cliente B prova a rifiutare un preventivo della scheda A: errore, resta inviato', async () => {
    const A = await nuovaScheda();
    const B = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);

    rifiutata(await rifiutaConCookie(await cookieSessione(B.id), p.id));

    const dopo = await leggi(p.id);
    expect(dopo.stato).toBe('inviato');
    expect(dopo.rifiutato_at).toBeNull();
  });

  it('R8 #3 rifiuto senza sessione del portale: errore, resta inviato', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);

    rifiutata(await rifiutaConCookie(undefined, p.id));

    expect((await leggi(p.id)).stato).toBe('inviato');
  });

  it('R8 #4 rifiuto di un preventivo scaduto della propria scheda: errore, resta inviato', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id, { scadenza: giorno(-2) });

    rifiutata(await rifiutaConCookie(await cookieSessione(A.id), p.id));

    expect((await leggi(p.id)).stato).toBe('inviato');
  });

  it('R8 #12 al rifiuto parte una sola email, l\'avviso a Mauro; al cliente nessuna', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);

    expect((await rifiutaConCookie(await cookieSessione(A.id), p.id)).status).toBe(200);

    expect(email().length).toBe(1);
    expect(emailA(MAURO).length).toBe(1);
    expect(emailA(A.email).length).toBe(0);
    expect(emailA(p.cliente_email).length).toBe(0);
  });

  it('R8 #19 un campo «motivo» mandato nel corpo si ignora: il rifiuto riesce come senza', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);

    const r = await rifiutaPortale(
      richiesta(`${AREA}/api/portale/rifiuta`, {
        method: 'POST',
        body: { preventivo_id: p.id, motivo: 'Costa troppo' },
        cookie: await cookieSessione(A.id),
      })
    );
    await finisci();

    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true });
    expect((await leggi(p.id)).stato).toBe('rifiutato');
    expect(email().length).toBe(1);
    expect(emailA(MAURO).length).toBe(1);
  });
});
