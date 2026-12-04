// Visibili · R6 · Una decisione sola: con richieste insieme ne riesce una, le email partono una volta
/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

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
// Database con latenza regolabile (contratto §1.10).
const latenza = vi.hoisted(() => ({ ms: 0 }));
vi.mock('@/lib/db', async () => {
  const { creaSql } = await import('@/test/db-pglite');
  const { sql } = creaSql();
  const conLatenza = (strings: TemplateStringsArray, ...values: unknown[]) => {
    const q = sql(strings, ...values);
    const esegui = q.then.bind(q);
    (q as { then: unknown }).then = (ok: never, ko: never) => new Promise((r) => setTimeout(r, latenza.ms)).then(() => esegui(ok, ko));
    return q;
  };
  return { default: conLatenza };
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
import { POST as rifiutaPortale } from '@/app/api/portale/rifiuta/route';

type Riga = Record<string, any>;
const sql = dbSql as unknown as (s: TemplateStringsArray, ...v: unknown[]) => Promise<Riga[]>;

// ── Aiuti ──
const SITO = 'https://sito.esempio.test';
const AREA = 'https://area.esempio.test';
const MAURO = 'mauro@esempio.test';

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
  rete.chiamate.filter((c) => c.url === 'https://api.resend.com/emails').map((c) => c.body as { to: string[]; subject: string });
const emailA = (i: string) => email().filter((m) => m.to.includes(i));
let contatore = 0;
const uid = (p: string) => `${p}${++contatore}${Math.random().toString(36).slice(2, 8)}`;
const giorno = (d: number) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);
async function nuovaScheda() {
  const nome = uid('scheda');
  const [c] = await sql`INSERT INTO clienti (nome, email, portale_attivo) VALUES (${nome}, ${nome + '@esempio.test'}, true) RETURNING *`;
  return c;
}
async function leggi(id: number) {
  const [r] = await sql`SELECT * FROM preventivi WHERE id = ${id}`;
  return r;
}
async function nuovoPreventivo(clienteId: number | null) {
  const p = (await inserisciPreventivo({
    cliente: { nome: 'Cliente Finto', email: `${uid('prev')}@esempio.test` },
    oggetto: uid('Lavoro di prova '),
    voci: [{ descrizione: 'Sviluppo', quantita: 1, prezzo: 1000 }],
    scadenza: giorno(10),
  })) as Riga;
  await sql`UPDATE preventivi SET cliente_id = ${clienteId}, scadenza = ${giorno(10)} WHERE id = ${p.id}`;
  return leggi(p.id);
}
const cookieSessione = async (id: number) => `${CLIENT_COOKIE}=${await createSessionToken(id)}`;
const accettaLink = (token: string, corpo: unknown) =>
  accettaPubblico(richiesta(`${SITO}/api/p/${token}/accetta`, { method: 'POST', body: corpo }), parametri({ token })).catch(() => null);
const rifiuta = (cookie: string, id: number) =>
  rifiutaPortale(richiesta(`${AREA}/api/portale/rifiuta`, { method: 'POST', body: { preventivo_id: id }, cookie })).catch(() => null);
/** Lancia le chiamate insieme con il database lento. */
async function insieme<T>(chiamate: (() => Promise<T>)[], ms = 20) {
  latenza.ms = ms;
  try {
    const esiti = await Promise.all(chiamate.map((c) => c()));
    await finisci();
    return esiti;
  } finally {
    latenza.ms = 0;
  }
}
const riuscite = (rs: (Response | null)[]) => rs.filter((r) => r?.status === 200).length;

beforeAll(async () => {
  await setup();
  await ensureCanoneSchema();
  await ensureVisiteSchema();
  await ensureTardivaSchema();
  await ensureConfermaSchema();
}, 120000);
beforeEach(() => {
  latenza.ms = 0;
  sessione.valore = null;
  rete = fetchFinto();
  vi.stubGlobal('fetch', rete.f);
});
afterEach(async () => {
  latenza.ms = 0;
  await finisci();
});

describe('R6 · una decisione sola', () => {
  it('R6 #1 due accettazioni insieme dal link: ne riesce una, il firmatario è quello della riuscita, due email in tutto', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);
    const corpi = [
      { nome: 'Primo', cognome: 'Concorrente', email: 'primo@esempio.test' },
      { nome: 'Secondo', cognome: 'Concorrente', email: 'secondo@esempio.test' },
    ];

    const rs = await insieme(corpi.map((c) => () => accettaLink(p.token, c)));

    expect(riuscite(rs)).toBe(1);
    const vincitore = rs.findIndex((r) => r?.status === 200);
    const perdente = rs[1 - vincitore];
    expect(perdente!.status).toBeGreaterThanOrEqual(400);
    expect(perdente!.status).toBeLessThan(500);
    const dopo = await leggi(p.id);
    expect(dopo.stato).toBe('accettato');
    expect(dopo.accettato_nome).toBe(corpi[vincitore].nome);
    expect(dopo.accettato_email).toBe(corpi[vincitore].email);
    expect(email().length).toBe(2);
    expect(emailA(A.email).length).toBe(1);
    expect(emailA(MAURO).length).toBe(1);
  });

  it('R6 #2 accettazione dal link e rifiuto dal portale insieme: ne riesce una sola e lo stato è quello della riuscita', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);
    const cookie = await cookieSessione(A.id);

    const [acc, rif] = await insieme<Response | null>([
      () => accettaLink(p.token, { nome: 'Ugo', cognome: 'Firmatario', email: 'firmatario@esempio.test' }),
      () => rifiuta(cookie, p.id),
    ]);

    expect(riuscite([acc, rif])).toBe(1);
    // la richiesta che perde riceve un rifiuto 4xx (risposta 16)
    const perdente = acc?.status === 200 ? rif : acc;
    expect(perdente?.status ?? 0).toBeGreaterThanOrEqual(400);
    expect(perdente?.status ?? 0).toBeLessThan(500);
    const dopo = await leggi(p.id);
    if (acc?.status === 200) {
      expect(dopo.stato).toBe('accettato');
      expect(dopo.rifiutato_at).toBeNull();
      // solo le due email dell'accettazione (R7), nessun avviso di rifiuto
      expect(email().length).toBe(2);
      expect(emailA(A.email).length).toBe(1);
      expect(emailA(MAURO).length).toBe(1);
    } else {
      expect(dopo.stato).toBe('rifiutato');
      expect(dopo.accettato_at).toBeNull();
      expect(dopo.accettato_nome).toBeNull();
      // rifiuto: un solo avviso a Mauro, nessuna email al cliente (risposta 20)
      expect(email().length).toBe(1);
      expect(emailA(MAURO).length).toBe(1);
      expect(emailA(A.email).length).toBe(0);
    }
  });
});
