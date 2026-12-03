// Visibili · R15 · Unione di schede: tutto passa a D, S sparisce, nessuna riga punta a S; casi rifiutati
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
import { POST as mergeRotta } from '@/app/api/clienti/[id]/merge/route';
import { CLIENT_COOKIE, createSessionToken } from '@/lib/client-auth';
import { clienteDallaRichiesta } from '@/lib/portale-session';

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
function rifiutata(r: Response | null) {
  expect(r?.status ?? 0).toBeGreaterThanOrEqual(400);
  expect(r?.status ?? 0).toBeLessThan(500);
}
async function nuovaScheda() {
  const nome = uid('scheda');
  const [c] = await sql`INSERT INTO clienti (nome, email, portale_attivo) VALUES (${nome}, ${nome + '@esempio.test'}, true) RETURNING *`;
  return c as Riga;
}
/** Una riga di ogni tipo legata alla scheda (canone facoltativo: uno solo per scheda). */
async function popola(id: number, o: { canone?: boolean } = {}) {
  const p = (await inserisciPreventivo({
    cliente: { nome: 'Cliente Finto', email: `${uid('prev')}@esempio.test` },
    oggetto: uid('Lavoro di prova '),
    voci: [{ descrizione: 'Sviluppo', quantita: 1, prezzo: 1000 }],
    scadenza: giorno(10),
  })) as Riga;
  await sql`UPDATE preventivi SET cliente_id = ${id} WHERE id = ${p.id}`;
  const [i] = await sql`INSERT INTO intestatari (chiave, denominazione, cliente_id) VALUES (${uid('chiave')}, 'Società Finta', ${id}) RETURNING id`;
  const [f] = await sql`INSERT INTO fatture (cliente_id, intestatario_id, numero, anno, importo, data)
    VALUES (${id}, ${i.id}, ${uid('F')}, 2026, 300, ${giorno(-5)}) RETURNING id`;
  await sql`INSERT INTO pagamenti_fattura (fattura_id, data, importo) VALUES (${f.id}, ${giorno(-2)}, 10000)`;
  if (o.canone !== false) await sql`INSERT INTO canoni (cliente_id, ore_mese, prezzo_mese, tariffa_extra, inizio) VALUES (${id}, 10, 500, 50, ${giorno(-90)})`;
  const [r] = await sql`INSERT INTO richieste (cliente_id, testo) VALUES (${id}, ${uid('richiesta ')}) RETURNING id`;
  const [l] = await sql`INSERT INTO lavori (cliente_id, titolo) VALUES (${id}, ${uid('lavoro ')}) RETURNING id`;
  await sql`INSERT INTO interventi (cliente_id, data, descrizione, minuti, richiesta_id, lavoro_id) VALUES (${id}, ${giorno(-3)}, 'Intervento finto', 30, ${r.id}, ${l.id})`;
  return { preventivo: p.id as number, fattura: f.id as number };
}
async function conteggi(id: number) {
  const n = async (q: any) => Number((await q)[0].n);
  return {
    clienti: await n(sql`SELECT COUNT(*) AS n FROM clienti WHERE id = ${id}`),
    preventivi: await n(sql`SELECT COUNT(*) AS n FROM preventivi WHERE cliente_id = ${id}`),
    fatture: await n(sql`SELECT COUNT(*) AS n FROM fatture WHERE cliente_id = ${id}`),
    intestatari: await n(sql`SELECT COUNT(*) AS n FROM intestatari WHERE cliente_id = ${id}`),
    canoni: await n(sql`SELECT COUNT(*) AS n FROM canoni WHERE cliente_id = ${id}`),
    interventi: await n(sql`SELECT COUNT(*) AS n FROM interventi WHERE cliente_id = ${id}`),
    lavori: await n(sql`SELECT COUNT(*) AS n FROM lavori WHERE cliente_id = ${id}`),
    richieste: await n(sql`SELECT COUNT(*) AS n FROM richieste WHERE cliente_id = ${id}`),
    pagamenti: await n(sql`SELECT COUNT(*) AS n FROM pagamenti_fattura pf JOIN fatture f ON f.id = pf.fattura_id WHERE f.cliente_id = ${id}`),
  };
}
const NIENTE = { clienti: 0, preventivi: 0, fatture: 0, intestatari: 0, canoni: 0, interventi: 0, lavori: 0, richieste: 0, pagamenti: 0 };
async function unisci(resta: number, corpo: unknown) {
  sessione.valore = ADMIN;
  try {
    const r = await mergeRotta(richiesta(`${APP}/api/clienti/${resta}/merge`, { method: 'POST', body: corpo }), parametri({ id: String(resta) }));
    await finisci();
    return r;
  } finally {
    sessione.valore = null;
  }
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

describe('R15 · unione: passa tutto', () => {
  it('R15 #1 S unita in D: a D passano preventivi, fatture, intestatari, canone, interventi, lavori, richieste; S non esiste più', async () => {
    const D = await nuovaScheda();
    const S = await nuovaScheda();
    await popola(D.id, { canone: false });
    await popola(S.id);

    const r = await unisci(D.id, { source_id: S.id });

    expect(r.status).toBe(200);
    expect((await r.json()).id).toBe(D.id);
    expect(await conteggi(D.id)).toEqual({
      clienti: 1,
      preventivi: 2,
      fatture: 2,
      intestatari: 2,
      canoni: 1,
      interventi: 2,
      lavori: 2,
      richieste: 2,
      pagamenti: 2,
    });
    expect(await conteggi(S.id)).toEqual(NIENTE);
  });

  it('R15 #2 unire una scheda con sé stessa è rifiutato e non cambia nulla', async () => {
    const D = await nuovaScheda();
    await popola(D.id);
    const prima = await conteggi(D.id);

    rifiutata(await unisci(D.id, { source_id: D.id }));

    expect(await conteggi(D.id)).toEqual(prima);
  });

  it('R15 #3 unire con una scheda S che non esiste è rifiutato e D non cambia', async () => {
    const D = await nuovaScheda();
    await popola(D.id);
    const prima = await conteggi(D.id);

    rifiutata(await unisci(D.id, { source_id: 987654321 }));

    expect(await conteggi(D.id)).toEqual(prima);
  });

  it('R15 #17 S e D hanno entrambe un canone: l\'unione è rifiutata con un messaggio e non cambia nulla', async () => {
    const D = await nuovaScheda();
    const S = await nuovaScheda();
    await popola(D.id);
    await popola(S.id);
    const primaD = await conteggi(D.id);
    const primaS = await conteggi(S.id);

    const r = await unisci(D.id, { source_id: S.id });

    rifiutata(r);
    const corpo = await r.json();
    expect(typeof corpo.error).toBe('string');
    expect(corpo.error.trim().length).toBeGreaterThan(0);
    expect(await conteggi(S.id)).toEqual(primaS);
    expect(await conteggi(D.id)).toEqual(primaD);
    expect(primaS.clienti).toBe(1);
  });

  it('R15 #18 dopo l\'unione la sessione del portale aperta da D resta valida; quella di S no', async () => {
    const D = await nuovaScheda();
    const S = await nuovaScheda();
    await popola(S.id);
    const AREA = 'https://area.esempio.test';
    const cookieD = `${CLIENT_COOKIE}=${await createSessionToken(D.id)}`;
    const cookieS = `${CLIENT_COOKIE}=${await createSessionToken(S.id)}`;
    expect(await clienteDallaRichiesta(richiesta(`${AREA}/portale`, { cookie: cookieD }))).toBe(D.id);

    expect((await unisci(D.id, { source_id: S.id })).status).toBe(200);

    expect(await clienteDallaRichiesta(richiesta(`${AREA}/portale`, { cookie: cookieD }))).toBe(D.id);
    expect(await clienteDallaRichiesta(richiesta(`${AREA}/portale`, { cookie: cookieS }))).toBeNull();
  });
});
