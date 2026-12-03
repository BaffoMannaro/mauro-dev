// Visibili · R3 · Niente richiesta tardiva: le vecchie rotte non cambiano nulla, lo strumento MCP non c'è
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
import PreventivoPage from '@/app/p/[token]/page';
import { GET as setup } from '@/app/api/setup/route';
import { ensureCanoneSchema } from '@/lib/canone';
import { ensureVisiteSchema } from '@/lib/visite';
import { ensureTardivaSchema } from '@/lib/tardiva';
import { ensureConfermaSchema } from '@/lib/email-accettazione';
import { inserisciPreventivo } from '@/lib/preventivi';
import { McpServer, InMemoryTransport } from '@modelcontextprotocol/server';
import { Client } from '@modelcontextprotocol/client';
import { registraStrumenti } from '@/lib/mcp/tools';

type Riga = Record<string, any>;
const sql = dbSql as unknown as Sql;

// ── Aiuti ──
const SITO = 'https://sito.esempio.test';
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
/** Una richiesta tardiva rimasta nel database da prima della decisione. */
async function conRichiestaVecchia(id: number) {
  const vecchia = {
    nome: 'Tardo',
    cognome: 'Ritardatario',
    email: 'tardo@esempio.test',
    messaggio: 'Posso ancora accettare?',
    ip: null,
    ua: null,
    inviata_at: new Date(Date.now() - 86400000).toISOString(),
  };
  await sql`UPDATE preventivi SET richiesta_tardiva = ${JSON.stringify(vecchia)}::jsonb WHERE id = ${id}`;
  return leggi(id);
}
/** Rotta tolta: il modulo non si importa (o non ha POST). */
const ASSENTE = 'assente' as const;
/** Risposta ammessa dalle vecchie rotte: rotta tolta, oppure risposta 4xx (un'eccezione, cioè un 500, non va bene). */
function esitoAmmesso(r: Response | null | typeof ASSENTE) {
  if (r === ASSENTE) return;
  expect(r).not.toBeNull();
  expect((r as Response).status).toBeGreaterThanOrEqual(400);
  expect((r as Response).status).toBeLessThan(500);
}
/** Vecchia rotta pubblica: se il file non esiste più, non c'è nulla da chiamare. null = eccezione. */
async function tardivaPubblica(token: string): Promise<Response | null | typeof ASSENTE> {
  const mod: any = await import('@/app/api/p/[token]/richiesta-tardiva/route').catch(() => null);
  if (!mod || typeof mod.POST !== 'function') return ASSENTE;
  const r = await mod
    .POST(
      richiesta(`${SITO}/api/p/${token}/richiesta-tardiva`, {
        method: 'POST',
        body: { nome: 'Tardo', cognome: 'Ritardatario', email: 'tardo@esempio.test', messaggio: 'Per favore' },
        headers: { 'x-forwarded-for': '203.0.113.9' },
      }),
      parametri({ token })
    )
    .catch(() => null);
  await finisci();
  return r as Response | null;
}
/** Vecchia rotta admin. null = eccezione. */
async function tardivaAdmin(id: number, azione: string): Promise<Response | null | typeof ASSENTE> {
  const mod: any = await import('@/app/api/preventivi/[id]/tardiva/route').catch(() => null);
  if (!mod || typeof mod.POST !== 'function') return ASSENTE;
  sessione.valore = ADMIN;
  try {
    const r = await mod
      .POST(richiesta(`${APP}/api/preventivi/${id}/tardiva`, { method: 'POST', body: { azione } }), parametri({ id: String(id) }))
      .catch(() => null);
    await finisci();
    return r as Response | null;
  } finally {
    sessione.valore = null;
  }
}
async function clientMcp() {
  const server = new McpServer({ name: 'prova', version: '1.0.0' });
  registraStrumenti(server);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: 'prova-client', version: '1.0.0' });
  await client.connect(b);
  return client;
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

describe('R3 · niente richiesta tardiva', () => {
  it('R3 #1 la vecchia rotta pubblica richiesta-tardiva su un preventivo scaduto non cambia nulla e non manda email', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id, { scadenza: giorno(-3) });
    const prima = await leggi(p.id);

    const r = await tardivaPubblica(p.token);

    esitoAmmesso(r);
    expect(await leggi(p.id)).toEqual(prima);
    expect((await leggi(p.id)).richiesta_tardiva).toBeNull();
    expect(email().length).toBe(0);
  });

  it('R3 #2 la vecchia rotta admin tardiva con «approva», anche con sessione admin, non cambia nulla e non manda email', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id, { scadenza: giorno(-3) });
    const prima = await conRichiestaVecchia(p.id);

    const r = await tardivaAdmin(p.id, 'approva');

    esitoAmmesso(r);
    const dopo = await leggi(p.id);
    expect(dopo).toEqual(prima);
    expect(dopo.stato).toBe('inviato');
    expect(email().length).toBe(0);
  });

  it('R3 #3 l\'elenco degli strumenti del connettore non contiene gestisci_accettazione_tardiva', async () => {
    const client = await clientMcp();
    const { tools } = await client.listTools();
    const nomi = tools.map((t) => t.name);
    expect(nomi.length).toBeGreaterThan(0);
    expect(nomi).not.toContain('gestisci_accettazione_tardiva');
  });

  it('R3 #11 la pagina pubblica di un preventivo scaduto non offre la richiesta: richiestaInviata assente o false', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id, { scadenza: giorno(-3) });
    const el = (await PreventivoPage({ params: Promise.resolve({ token: p.token }), searchParams: Promise.resolve({}) })) as { props: Riga };
    await finisci();
    expect(el.props.preventivo.id).toBe(p.id);
    expect(el.props.richiestaInviata === undefined || el.props.richiestaInviata === false).toBe(true);
  });

  it('R3 #12 una richiesta tardiva già salvata resta nel database così com\'era', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id, { scadenza: giorno(-3) });
    const prima = await conRichiestaVecchia(p.id);
    const salvata = prima.richiesta_tardiva;

    await PreventivoPage({ params: Promise.resolve({ token: p.token }), searchParams: Promise.resolve({}) });
    await finisci();
    await tardivaPubblica(p.token);

    const dopo = await leggi(p.id);
    expect(dopo.richiesta_tardiva).toEqual(salvata);
    expect(dopo.richiesta_tardiva.nome).toBe('Tardo');
    expect(dopo.richiesta_tardiva.messaggio).toBe('Posso ancora accettare?');
  });
});
