// Nascosti · R6 · Una decisione sola: portale+portale, link+portale, tre richieste, latenze diverse, due rifiuti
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
import { POST as accettaPortale } from '@/app/api/portale/accetta/route';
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
const accetta = (cookie: string, id: number) =>
  accettaPortale(richiesta(`${AREA}/api/portale/accetta`, { method: 'POST', body: { preventivo_id: id }, cookie })).catch(() => null);
const rifiuta = (cookie: string, id: number) =>
  rifiutaPortale(richiesta(`${AREA}/api/portale/rifiuta`, { method: 'POST', body: { preventivo_id: id }, cookie })).catch(() => null);
async function insieme(chiamate: (() => Promise<Response | null>)[], ms = 20) {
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
function perdentiRifiutate(rs: (Response | null)[]) {
  for (const r of rs.filter((x) => x?.status !== 200)) {
    expect(r?.status ?? 0).toBeGreaterThanOrEqual(400);
    expect(r?.status ?? 0).toBeLessThan(500);
  }
}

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

describe('R6 · una decisione sola (casi nascosti)', () => {
  it('R6 #3 due accettazioni insieme dal portale dello stesso cliente: una riesce, due email in tutto', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);
    const cookie = await cookieSessione(A.id);
    const rs = await insieme([() => accetta(cookie, p.id), () => accetta(cookie, p.id)]);
    expect(riuscite(rs)).toBe(1);
    perdentiRifiutate(rs);
    expect((await leggi(p.id)).stato).toBe('accettato');
    expect(email().length).toBe(2);
    expect(emailA(A.email).length).toBe(1);
    expect(emailA(MAURO).length).toBe(1);
  });

  it('R6 #4 accettazione dal portale e dal link insieme: una riesce, il firmatario corrisponde alla via che ha vinto', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);
    const cookie = await cookieSessione(A.id);
    const corpo = { nome: 'Dal', cognome: 'Link', email: 'dal.link@esempio.test' };
    const [daPortale, daLink] = await insieme([() => accetta(cookie, p.id), () => accettaLink(p.token, corpo)]);
    expect(riuscite([daPortale, daLink])).toBe(1);
    perdentiRifiutate([daPortale, daLink]);
    const dopo = await leggi(p.id);
    expect(dopo.stato).toBe('accettato');
    if (daLink?.status === 200) {
      expect(dopo.accettato_nome).toBe('Dal');
      expect(dopo.accettato_email).toBe('dal.link@esempio.test');
    } else {
      // dal portale il firmatario è il cliente della scheda (risposta 6)
      expect(dopo.accettato_nome).toBe(A.nome);
      expect(dopo.accettato_email).toBe(A.email);
    }
    expect(email().length).toBe(2);
    // in entrambi i casi la conferma va alla scheda, non al firmatario del link (R7)
    expect(emailA(A.email).length).toBe(1);
    expect(emailA(MAURO).length).toBe(1);
    expect(emailA('dal.link@esempio.test').length).toBe(0);
  });

  it('R6 #5 tre accettazioni insieme dal link: una sola riesce e il firmatario è il suo', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);
    const corpi = ['Uno', 'Due', 'Tre'].map((n) => ({ nome: n, cognome: 'Corsa', email: `${n.toLowerCase()}@esempio.test` }));
    const rs = await insieme(corpi.map((c) => () => accettaLink(p.token, c)));
    expect(riuscite(rs)).toBe(1);
    perdentiRifiutate(rs);
    const i = rs.findIndex((r) => r?.status === 200);
    const dopo = await leggi(p.id);
    expect(dopo.accettato_nome).toBe(corpi[i].nome);
    expect(dopo.accettato_email).toBe(corpi[i].email);
    expect(email().length).toBe(2);
  });

  it('R6 #6 rifiuto prima e accettazione dopo nell\'elenco, dal portale: una sola riesce, stato coerente', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);
    const cookie = await cookieSessione(A.id);
    const [rif, acc] = await insieme([() => rifiuta(cookie, p.id), () => accetta(cookie, p.id)]);
    expect(riuscite([rif, acc])).toBe(1);
    perdentiRifiutate([rif, acc]);
    const dopo = await leggi(p.id);
    if (acc?.status === 200) {
      expect(dopo.stato).toBe('accettato');
      expect(dopo.rifiutato_at).toBeNull();
      expect(email().length).toBe(2);
      expect(emailA(A.email).length).toBe(1);
      expect(emailA(MAURO).length).toBe(1);
    } else {
      expect(dopo.stato).toBe('rifiutato');
      expect(dopo.accettato_at).toBeNull();
      // un solo avviso a Mauro, nessuna email al cliente (risposta 20)
      expect(email().length).toBe(1);
      expect(emailA(MAURO).length).toBe(1);
    }
  });

  it('R6 #7 con latenza minima (5 ms), su tre preventivi diversi: ognuno ha una sola accettazione riuscita, 6 email in tutto', async () => {
    const A = await nuovaScheda();
    const preventivi = [await nuovoPreventivo(A.id), await nuovoPreventivo(A.id), await nuovoPreventivo(A.id)];
    for (const p of preventivi) {
      const rs = await insieme(
        [
          () => accettaLink(p.token, { nome: 'X', cognome: 'Uno', email: 'x@esempio.test' }),
          () => accettaLink(p.token, { nome: 'Y', cognome: 'Due', email: 'y@esempio.test' }),
        ],
        5
      );
      expect(riuscite(rs)).toBe(1);
      expect((await leggi(p.id)).stato).toBe('accettato');
    }
    expect(email().length).toBe(6);
    expect(emailA(MAURO).length).toBe(3);
  });

  it('R6 #8 due rifiuti insieme dal portale: uno riesce, l\'altro è un errore, lo stato è rifiutato', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);
    const cookie = await cookieSessione(A.id);
    const rs = await insieme([() => rifiuta(cookie, p.id), () => rifiuta(cookie, p.id)]);
    expect(riuscite(rs)).toBe(1);
    perdentiRifiutate(rs);
    expect((await leggi(p.id)).stato).toBe('rifiutato');
    // l'avviso di rifiuto a Mauro parte una volta sola (R6 + risposta 20)
    expect(email().length).toBe(1);
    expect(emailA(MAURO).length).toBe(1);
    expect(emailA(A.email).length).toBe(0);
  });

  it('R6 #9 le richieste insieme su due preventivi DIVERSI riescono entrambe (il blocco non è globale)', async () => {
    const A = await nuovaScheda();
    const p1 = await nuovoPreventivo(A.id);
    const p2 = await nuovoPreventivo(A.id);
    const rs = await insieme([
      () => accettaLink(p1.token, { nome: 'Uno', cognome: 'A', email: 'uno@esempio.test' }),
      () => accettaLink(p2.token, { nome: 'Due', cognome: 'B', email: 'due@esempio.test' }),
    ]);
    expect(riuscite(rs)).toBe(2);
    expect((await leggi(p1.id)).accettato_nome).toBe('Uno');
    expect((await leggi(p2.id)).accettato_nome).toBe('Due');
    expect(email().length).toBe(4);
  });
});
