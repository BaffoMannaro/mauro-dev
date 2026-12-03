// Visibili · R7 · Email all'accettazione: conferma all'email della scheda, avviso a Mauro, firmatario registrato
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
import { POST as accettaPubblico } from '@/app/api/p/[token]/accetta/route';
import { POST as accettaPortale } from '@/app/api/portale/accetta/route';

type Riga = Record<string, any>;
const sql = dbSql as unknown as Sql;

// ── Aiuti ──
const SITO = 'https://sito.esempio.test';
const AREA = 'https://area.esempio.test';
const MAURO = 'mauro@esempio.test';
const FIRMATARIO = { nome: 'Ugo', cognome: 'Firmatario', email: 'firmatario@esempio.test' };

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
const email = () =>
  rete.chiamate
    .filter((c) => c.url === 'https://api.resend.com/emails')
    .map((c) => c.body as { from: string; to: string[]; subject: string; html: string; text: string; reply_to?: string });
const emailA = (i: string) => email().filter((m) => m.to.includes(i));
let contatore = 0;
const uid = (p: string) => `${p}${++contatore}${Math.random().toString(36).slice(2, 8)}`;
const giorno = (d: number) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);
async function nuovaScheda(o: { email?: string | null } = {}) {
  const nome = uid('scheda');
  const mail = o.email === undefined ? `${nome}@esempio.test` : o.email;
  const [c] = await sql`INSERT INTO clienti (nome, email, portale_attivo) VALUES (${nome}, ${mail}, true) RETURNING *`;
  return c as Riga;
}
async function leggi(id: number) {
  const [r] = await sql`SELECT * FROM preventivi WHERE id = ${id}`;
  return r as Riga;
}
async function nuovoPreventivo(clienteId: number | null, o: { email?: string } = {}) {
  const p = (await inserisciPreventivo({
    cliente: { nome: 'Cliente Finto', email: o.email ?? `${uid('prev')}@esempio.test` },
    oggetto: uid('Lavoro di prova '),
    voci: [{ descrizione: 'Sviluppo', quantita: 1, prezzo: 1000 }],
    scadenza: giorno(10),
  })) as Riga;
  await sql`UPDATE preventivi SET cliente_id = ${clienteId}, scadenza = ${giorno(10)} WHERE id = ${p.id}`;
  return leggi(p.id);
}
const cookieSessione = async (id: number) => `${CLIENT_COOKIE}=${await createSessionToken(id)}`;
async function accettaLink(token: string, corpo: unknown = FIRMATARIO) {
  const r = await accettaPubblico(
    richiesta(`${SITO}/api/p/${token}/accetta`, { method: 'POST', body: corpo, headers: { 'x-forwarded-for': '203.0.113.7' } }),
    parametri({ token })
  );
  await finisci();
  return r;
}
async function accettaDaPortale(clienteId: number, preventivoId: number) {
  const r = await accettaPortale(
    richiesta(`${AREA}/api/portale/accetta`, { method: 'POST', body: { preventivo_id: preventivoId }, cookie: await cookieSessione(clienteId) })
  );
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

describe('R7 · email all\'accettazione', () => {
  it('R7 #1 accettato dal link: esattamente due email, una all\'email della scheda e una a Mauro, nessuna al firmatario', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);

    expect((await accettaLink(p.token)).status).toBe(200);

    expect(email().length).toBe(2);
    expect(emailA(A.email).length).toBe(1);
    expect(emailA(MAURO).length).toBe(1);
    expect(emailA('firmatario@esempio.test').length).toBe(0);
  });

  it('R7 #2 nome ed email dichiarati dal link restano registrati come firmatario', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);

    expect((await accettaLink(p.token, { nome: 'Gemma', cognome: 'Firmante', email: 'gemma.firmante@esempio.test' })).status).toBe(200);

    const dopo = await leggi(p.id);
    expect(dopo.accettato_nome).toBe('Gemma');
    expect(dopo.accettato_email).toBe('gemma.firmante@esempio.test');
  });

  // Terzo giro (risposta F1): con la scheda a email NULL la conferma va a cliente_email del preventivo.
  it('R7 #3 la scheda ha email NULL: la conferma va a cliente_email del preventivo, l\'avviso a Mauro, nulla al firmatario', async () => {
    const A = await nuovaScheda({ email: null });
    const indirizzo = `${uid('mandato')}@esempio.test`;
    const p = await nuovoPreventivo(A.id, { email: indirizzo });

    expect((await accettaLink(p.token)).status).toBe(200);

    expect(email().length).toBe(2);
    expect(emailA(indirizzo).length).toBe(1);
    expect(emailA(MAURO).length).toBe(1);
    expect(emailA('firmatario@esempio.test').length).toBe(0);
  });

  it('R7 #4 accettato dal portale: esattamente due email, alla scheda e a Mauro', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);

    expect((await accettaDaPortale(A.id, p.id)).status).toBe(200);

    expect(email().length).toBe(2);
    expect(emailA(A.email).length).toBe(1);
    expect(emailA(MAURO).length).toBe(1);
  });

  it('R7 #13 preventivo senza scheda accettato dal link: conferma a cliente_email del preventivo, avviso a Mauro, nulla al firmatario', async () => {
    const indirizzo = `${uid('mandato')}@esempio.test`;
    const p = await nuovoPreventivo(null, { email: indirizzo });
    expect(p.cliente_email).toBe(indirizzo);

    expect((await accettaLink(p.token)).status).toBe(200);

    expect(email().length).toBe(2);
    expect(emailA(indirizzo).length).toBe(1);
    expect(emailA(MAURO).length).toBe(1);
    expect(emailA('firmatario@esempio.test').length).toBe(0);
  });

  it('R7 #14 accettato dal portale: il firmatario è il cliente della scheda (nome ed email della scheda, cognome vuoto)', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id, { email: `${uid('altro')}@esempio.test` });

    expect((await accettaDaPortale(A.id, p.id)).status).toBe(200);

    const dopo = await leggi(p.id);
    expect(dopo.accettato_nome).toBe(A.nome);
    expect(dopo.accettato_email).toBe(A.email);
    expect(['', null]).toContain(dopo.accettato_cognome);
  });

  it('R7 #21 accettato dal portale con la scheda a email NULL: conferma a cliente_email, che è anche l\'email del firmatario', async () => {
    const A = await nuovaScheda({ email: null });
    const indirizzo = `${uid('mandato')}@esempio.test`;
    const p = await nuovoPreventivo(A.id, { email: indirizzo });

    expect((await accettaDaPortale(A.id, p.id)).status).toBe(200);

    expect(email().length).toBe(2);
    expect(emailA(indirizzo).length).toBe(1);
    expect(emailA(MAURO).length).toBe(1);
    const dopo = await leggi(p.id);
    expect(dopo.accettato_email).toBe(indirizzo);
    expect(dopo.accettato_nome).toBe(A.nome);
  });
});
