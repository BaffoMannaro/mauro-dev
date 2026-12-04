// Visibili · R1 · Chi può accettare (link pubblico con nome ed email; portale solo per la propria scheda)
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
vi.mock('@/components/PreventivoCliente', () => ({ default: function PreventivoCliente() { return null; } }));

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
const email = () => rete.chiamate.filter((c) => c.url === 'https://api.resend.com/emails');
let contatore = 0;
const uid = (p: string) => `${p}${++contatore}${Math.random().toString(36).slice(2, 8)}`;
const giorno = (d: number) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);
const recente = (v: unknown) => v instanceof Date && Math.abs(v.getTime() - Date.now()) < 10 * 60 * 1000;
function rifiutata(r: Response | null) {
  expect(r?.status ?? 0).toBeGreaterThanOrEqual(400);
  expect(r?.status ?? 0).toBeLessThan(500);
}
async function nuovaScheda(o: { email?: string | null; piva?: string | null; portale?: boolean } = {}) {
  const nome = uid('scheda');
  const mail = o.email === undefined ? `${nome}@esempio.test` : o.email;
  const [c] = await sql`INSERT INTO clienti (nome, email, piva, portale_attivo) VALUES (${nome}, ${mail}, ${o.piva ?? null}, ${o.portale ?? true}) RETURNING *`;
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
async function accettaLink(token: string, corpo: unknown = FIRMATARIO) {
  const r = await accettaPubblico(
    richiesta(`${SITO}/api/p/${token}/accetta`, { method: 'POST', body: corpo, headers: { 'x-forwarded-for': '203.0.113.7' } }),
    parametri({ token })
  );
  await finisci();
  return r;
}
async function accettaConCookie(cookie: string | undefined, preventivoId: unknown) {
  const r = await accettaPortale(richiesta(`${AREA}/api/portale/accetta`, { method: 'POST', body: { preventivo_id: preventivoId }, cookie }));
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

describe('R1 · chi può accettare', () => {
  it('R1 #1 dal link pubblico, lasciando nome ed email, il preventivo inviato e non scaduto diventa accettato con la data', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);
    expect(p.stato).toBe('inviato');
    expect(p.accettato_at).toBeNull();

    const r = await accettaLink(p.token);

    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true });
    const dopo = await leggi(p.id);
    expect(dopo.stato).toBe('accettato');
    expect(recente(dopo.accettato_at)).toBe(true);
  });

  it('R1 #2 dal portale, il cliente A accetta un preventivo della scheda A: riesce', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);

    const r = await accettaConCookie(await cookieSessione(A.id), p.id);

    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true });
    const dopo = await leggi(p.id);
    expect(dopo.stato).toBe('accettato');
    expect(recente(dopo.accettato_at)).toBe(true);
  });

  it('R1 #3 dal portale, il cliente B prova ad accettare un preventivo della scheda A: rifiutato, lo stato non cambia', async () => {
    const A = await nuovaScheda();
    const B = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);

    const r = await accettaConCookie(await cookieSessione(B.id), p.id);

    rifiutata(r);
    const dopo = await leggi(p.id);
    expect(dopo.stato).toBe('inviato');
    expect(dopo.accettato_at).toBeNull();
  });

  it('R1 #4 dal portale senza sessione: rifiutato, lo stato resta inviato', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);

    const r = await accettaConCookie(undefined, p.id);

    rifiutata(r);
    const dopo = await leggi(p.id);
    expect(dopo.stato).toBe('inviato');
    expect(dopo.accettato_at).toBeNull();
  });

  it('R1 #17 dal link il cognome è obbligatorio: senza cognome rifiutato, nulla cambia, nessuna email', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);

    const r = await accettaLink(p.token, { nome: 'Ugo', email: 'firmatario@esempio.test' });

    rifiutata(r);
    const dopo = await leggi(p.id);
    expect(dopo.stato).toBe('inviato');
    expect(dopo.accettato_at).toBeNull();
    expect(dopo.accettato_nome).toBeNull();
    expect(email().length).toBe(0);
  });

  it('R1 #18 dal portale il firmatario è il cliente della scheda: nome ed email della scheda, cognome vuoto', async () => {
    const [A] = await sql`INSERT INTO clienti (nome, email, portale_attivo) VALUES ('Ada Schedata', 'ada.scheda@esempio.test', true) RETURNING *`;
    const p = await nuovoPreventivo(A.id as number);

    const r = await accettaConCookie(await cookieSessione(A.id as number), p.id);

    expect(r.status).toBe(200);
    const dopo = await leggi(p.id);
    expect(dopo.accettato_nome).toBe('Ada Schedata');
    expect(dopo.accettato_email).toBe('ada.scheda@esempio.test');
    expect(dopo.accettato_cognome === '' || dopo.accettato_cognome === null).toBe(true);
  });

  it('R1 #19 un preventivo senza scadenza non scade mai: dal link si accetta', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id, { scadenza: null });
    expect(p.scadenza).toBeNull();

    const r = await accettaLink(p.token);

    expect(r.status).toBe(200);
    const dopo = await leggi(p.id);
    expect(dopo.stato).toBe('accettato');
    expect(recente(dopo.accettato_at)).toBe(true);
  });

  it('R1 #32 dal link nome, cognome ed email si salvano senza gli spazi all\'inizio e alla fine', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);

    const r = await accettaLink(p.token, { nome: '  Lia ', cognome: ' Ripulita  ', email: '  lia.ripulita@esempio.test ' });

    expect(r.status).toBe(200);
    const dopo = await leggi(p.id);
    expect(dopo.stato).toBe('accettato');
    expect(dopo.accettato_nome).toBe('Lia');
    expect(dopo.accettato_cognome).toBe('Ripulita');
    expect(dopo.accettato_email).toBe('lia.ripulita@esempio.test');
  });
});
