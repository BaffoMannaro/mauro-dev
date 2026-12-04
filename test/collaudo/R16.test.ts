// Visibili · R16 · Cancellazione: con fatture è rifiutata con un motivo; senza fatture si cancella tutto ciò che è suo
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
import { DELETE as eliminaRotta } from '@/app/api/clienti/[id]/route';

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
async function nuovaScheda() {
  const nome = uid('scheda');
  const [c] = await sql`INSERT INTO clienti (nome, email, portale_attivo) VALUES (${nome}, ${nome + '@esempio.test'}, true) RETURNING *`;
  return c as Riga;
}
/** Preventivo, canone, intervento, lavoro, richiesta e intestatario della scheda; fattura solo se richiesta. */
async function popola(id: number, o: { fattura?: boolean } = {}) {
  const p = (await inserisciPreventivo({
    cliente: { nome: 'Cliente Finto', email: `${uid('prev')}@esempio.test` },
    oggetto: uid('Lavoro di prova '),
    voci: [{ descrizione: 'Sviluppo', quantita: 1, prezzo: 1000 }],
    scadenza: giorno(10),
  })) as Riga;
  await sql`UPDATE preventivi SET cliente_id = ${id} WHERE id = ${p.id}`;
  const [i] = await sql`INSERT INTO intestatari (chiave, denominazione, cliente_id) VALUES (${uid('chiave')}, 'Società Finta', ${id}) RETURNING id`;
  if (o.fattura) await sql`INSERT INTO fatture (cliente_id, intestatario_id, numero, anno, importo, data) VALUES (${id}, ${i.id}, ${uid('F')}, 2026, 300, ${giorno(-5)})`;
  await sql`INSERT INTO canoni (cliente_id, ore_mese, prezzo_mese, tariffa_extra, inizio) VALUES (${id}, 10, 500, 50, ${giorno(-90)})`;
  const [r] = await sql`INSERT INTO richieste (cliente_id, testo) VALUES (${id}, ${uid('richiesta ')}) RETURNING id`;
  const [l] = await sql`INSERT INTO lavori (cliente_id, titolo) VALUES (${id}, ${uid('lavoro ')}) RETURNING id`;
  await sql`INSERT INTO interventi (cliente_id, data, descrizione, minuti, richiesta_id, lavoro_id) VALUES (${id}, ${giorno(-3)}, 'Intervento finto', 30, ${r.id}, ${l.id})`;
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
  };
}
const NIENTE = { clienti: 0, preventivi: 0, fatture: 0, intestatari: 0, canoni: 0, interventi: 0, lavori: 0, richieste: 0 };
async function elimina(id: number) {
  sessione.valore = ADMIN;
  try {
    const r = await eliminaRotta(richiesta(`${APP}/api/clienti/${id}`, { method: 'DELETE' }), parametri({ id: String(id) }));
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

describe('R16 · cancellazione', () => {
  it('R16 #1 scheda con una fattura: la cancellazione è rifiutata con un messaggio e nulla cambia', async () => {
    const X = await nuovaScheda();
    await popola(X.id, { fattura: true });
    const prima = await conteggi(X.id);

    const r = await elimina(X.id);

    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(r.status).toBeLessThan(500);
    const corpo = await r.json();
    expect(typeof corpo.error).toBe('string');
    expect(corpo.error.trim().length).toBeGreaterThan(0);
    expect(corpo.error).toMatch(/fatture/i);
    expect(await conteggi(X.id)).toEqual(prima);
    expect(prima.clienti).toBe(1);
  });

  it('R16 #2 scheda senza fatture: si cancella con i suoi preventivi, canoni, interventi, lavori e richieste', async () => {
    const X = await nuovaScheda();
    await popola(X.id);
    expect((await conteggi(X.id)).preventivi).toBe(1);

    const r = await elimina(X.id);

    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true });
    expect(await conteggi(X.id)).toEqual(NIENTE);
  });

  it('R16 #3 scheda vuota, senza nessuna riga legata: si cancella', async () => {
    const X = await nuovaScheda();

    const r = await elimina(X.id);

    expect(r.status).toBe(200);
    expect((await conteggi(X.id)).clienti).toBe(0);
  });

  it('R16 #12 cancellazione di una scheda che non esiste: 404, le altre schede non cambiano', async () => {
    const Y = await nuovaScheda();
    await popola(Y.id);
    const primaY = await conteggi(Y.id);

    const r = await elimina(987654321);

    expect(r.status).toBe(404);
    expect(await conteggi(Y.id)).toEqual(primaY);
  });

  it('R16 #13 cancellando una scheda si cancellano anche le visite dei suoi preventivi e i suoi intestatari', async () => {
    const X = await nuovaScheda();
    const p = (await inserisciPreventivo({
      cliente: { nome: 'Cliente Finto', email: `${uid('prev')}@esempio.test` },
      oggetto: uid('Lavoro di prova '),
      voci: [{ descrizione: 'Sviluppo', quantita: 1, prezzo: 1000 }],
      scadenza: giorno(10),
    })) as Riga;
    await sql`UPDATE preventivi SET cliente_id = ${X.id} WHERE id = ${p.id}`;
    await sql`INSERT INTO preventivi_visite (preventivo_id, visita_id) VALUES (${p.id}, ${uid('visita-')})`;
    const [i] = await sql`INSERT INTO intestatari (chiave, denominazione, cliente_id) VALUES (${uid('chiave')}, 'Società Finta', ${X.id}) RETURNING id`;

    const r = await elimina(X.id);

    expect(r.status).toBe(200);
    expect((await sql`SELECT id FROM preventivi_visite WHERE preventivo_id = ${p.id}`).length).toBe(0);
    expect((await sql`SELECT id FROM intestatari WHERE id = ${i.id}`).length).toBe(0);
  });
});
