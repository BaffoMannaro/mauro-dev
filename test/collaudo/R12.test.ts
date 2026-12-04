// Visibili · R12 · Ognuno vede solo la sua scheda: preventivi, fatture (anche PDF) e richieste; stessa P.IVA non basta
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
import { caricaArea, fatturaDelCliente } from '@/lib/area-cliente';
import { GET as pdfFattura } from '@/app/api/fatture/[id]/pdf/route';

type Riga = Record<string, any>;
const sql = dbSql as unknown as Sql;

// ── Aiuti ──
const AREA = 'https://area.esempio.test';
const XML =
  '<FatturaElettronica><FatturaElettronicaHeader><CedentePrestatore/><CessionarioCommittente/></FatturaElettronicaHeader><FatturaElettronicaBody><DatiBeniServizi><DettaglioLinee><NumeroLinea>1</NumeroLinea><Descrizione>Lavoro di prova</Descrizione><PrezzoTotale>300</PrezzoTotale></DettaglioLinee></DatiBeniServizi></FatturaElettronicaBody></FatturaElettronica>';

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
const chiamatePdf = () => rete.chiamate.filter((c) => c.url.startsWith('https://api.pdfshift.io/')).length;
let contatore = 0;
const uid = (p: string) => `${p}${++contatore}${Math.random().toString(36).slice(2, 8)}`;
const giorno = (d: number) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);
const ordinati = (a: number[]) => [...a].sort((x, y) => x - y);
async function nuovaScheda(o: { piva?: string | null } = {}) {
  const nome = uid('scheda');
  const [c] = await sql`INSERT INTO clienti (nome, email, piva, portale_attivo) VALUES (${nome}, ${nome + '@esempio.test'}, ${o.piva ?? null}, true) RETURNING *`;
  return c as Riga;
}
async function nuovoPreventivo(clienteId: number | null) {
  const p = (await inserisciPreventivo({
    cliente: { nome: 'Cliente Finto', email: `${uid('prev')}@esempio.test` },
    oggetto: uid('Lavoro di prova '),
    voci: [{ descrizione: 'Sviluppo', quantita: 1, prezzo: 1000 }],
    scadenza: giorno(10),
  })) as Riga;
  await sql`UPDATE preventivi SET cliente_id = ${clienteId}, scadenza = ${giorno(10)} WHERE id = ${p.id}`;
  return p;
}
async function nuovaFattura(clienteId: number | null, o: { piva?: string | null; xml?: boolean } = {}) {
  const [f] = await sql`INSERT INTO fatture (cliente_id, numero, anno, importo, data, stato, cliente_piva, xml)
    VALUES (${clienteId}, ${uid('F')}, 2026, 300, ${giorno(-10)}, 'da_pagare', ${o.piva ?? null}, ${o.xml ? XML : null}) RETURNING *`;
  return f as Riga;
}
const cookieSessione = async (id: number) => `${CLIENT_COOKIE}=${await createSessionToken(id)}`;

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

describe('R12 · ognuno vede solo la sua scheda', () => {
  it('R12 #1 il cliente A vede i suoi due preventivi e non quello di B', async () => {
    const A = await nuovaScheda();
    const B = await nuovaScheda();
    const a1 = await nuovoPreventivo(A.id);
    const b1 = await nuovoPreventivo(B.id);
    const a2 = await nuovoPreventivo(A.id);

    const area = await caricaArea(A.id, giorno(0));

    const ids = ordinati(area!.preventivi.map((p: Riga) => p.id));
    expect(ids).toEqual(ordinati([a1.id, a2.id]));
    expect(ids).not.toContain(b1.id);
  });

  it('R12 #2 due schede con la stessa partita IVA non vedono le fatture l\'una dell\'altra', async () => {
    const piva = '01234567897';
    const A = await nuovaScheda({ piva });
    const B = await nuovaScheda({ piva });
    const fA = await nuovaFattura(A.id, { piva });
    const fB = await nuovaFattura(B.id, { piva });

    const areaA = await caricaArea(A.id, giorno(0));
    const areaB = await caricaArea(B.id, giorno(0));

    expect(areaA!.fatture.map((f: Riga) => f.id)).toEqual([fA.id]);
    expect(areaB!.fatture.map((f: Riga) => f.id)).toEqual([fB.id]);
  });

  it('R12 #3 fatturaDelCliente: la fattura di B non è visibile ad A (stessa P.IVA), la sua sì', async () => {
    const piva = '09876543217';
    const A = await nuovaScheda({ piva });
    const B = await nuovaScheda({ piva });
    const fA = await nuovaFattura(A.id, { piva });
    const fB = await nuovaFattura(B.id, { piva });

    expect(await fatturaDelCliente(fB.id, A.id)).toBe(false);
    expect(await fatturaDelCliente(fA.id, A.id)).toBe(true);
  });

  it('R12 #4 il PDF della fattura di B chiesto con la sessione di A: rifiutato e nessun PDF generato', async () => {
    const A = await nuovaScheda();
    const B = await nuovaScheda();
    const fB = await nuovaFattura(B.id, { xml: true });

    const r = await pdfFattura(richiesta(`${AREA}/api/fatture/${fB.id}/pdf`, { cookie: await cookieSessione(A.id) }), parametri({ id: String(fB.id) }));
    await finisci();

    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(r.status).toBeLessThan(500);
    expect(chiamatePdf()).toBe(0);
  });

  it('R12 #14 decide cliente_id della fattura: fattura con cliente_id di B e intestatario di A la vede B, non A', async () => {
    const A = await nuovaScheda();
    const B = await nuovaScheda();
    const [iA] = await sql`INSERT INTO intestatari (chiave, denominazione, cliente_id) VALUES (${uid('chiave')}, 'Società di A', ${A.id}) RETURNING id`;
    const [f] = await sql`INSERT INTO fatture (cliente_id, intestatario_id, numero, anno, importo, data, stato)
      VALUES (${B.id}, ${iA.id}, ${uid('F')}, 2026, 300, ${giorno(-10)}, 'da_pagare') RETURNING id`;

    const areaA = await caricaArea(A.id, giorno(0));
    const areaB = await caricaArea(B.id, giorno(0));

    expect(areaA!.fatture.map((x: Riga) => x.id)).toEqual([]);
    expect(areaB!.fatture.map((x: Riga) => x.id)).toEqual([f.id]);
    expect(await fatturaDelCliente(f.id, A.id)).toBe(false);
    expect(await fatturaDelCliente(f.id, B.id)).toBe(true);
  });
});
