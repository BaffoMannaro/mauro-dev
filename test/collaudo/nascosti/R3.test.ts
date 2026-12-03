// Nascosti · R3 · Niente richiesta tardiva: tutte le azioni admin, preventivi non scaduti o chiusi, strumento MCP chiamato lo stesso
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
async function conRichiestaVecchia(id: number) {
  const vecchia = {
    nome: 'Tardo',
    cognome: 'Ritardatario',
    email: 'tardo@esempio.test',
    messaggio: null,
    ip: '203.0.113.9',
    ua: 'Mozilla/5.0',
    inviata_at: new Date(Date.now() - 2 * 86400000).toISOString(),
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
const nonTrovata = (e: unknown) => (e as { digest?: string } | null)?.digest?.startsWith('NEXT_HTTP_ERROR_FALLBACK;404') === true;
/** Props della pagina pubblica, o null se la pagina è «non trovata». */
async function propsPagina(token: string): Promise<Riga | null> {
  try {
    const el = (await PreventivoPage({ params: Promise.resolve({ token }), searchParams: Promise.resolve({}) })) as { props: Riga };
    await finisci();
    return el.props;
  } catch (e) {
    await finisci();
    if (nonTrovata(e)) return null;
    throw e;
  }
}
const nonOffre = (props: Riga) => props.richiestaInviata === undefined || props.richiestaInviata === false;
async function tardivaPubblica(
  token: string,
  corpo: unknown = { nome: 'Tardo', cognome: 'Ritardatario', email: 'tardo@esempio.test' }
): Promise<Response | null | typeof ASSENTE> {
  const mod: any = await import('@/app/api/p/[token]/richiesta-tardiva/route').catch(() => null);
  if (!mod || typeof mod.POST !== 'function') return ASSENTE;
  const r = await mod
    .POST(richiesta(`${SITO}/api/p/${token}/richiesta-tardiva`, { method: 'POST', body: corpo }), parametri({ token }))
    .catch(() => null);
  await finisci();
  return r as Response | null;
}
async function tardivaAdmin(id: number, azione: unknown, admin = true): Promise<Response | null | typeof ASSENTE> {
  const mod: any = await import('@/app/api/preventivi/[id]/tardiva/route').catch(() => null);
  if (!mod || typeof mod.POST !== 'function') return ASSENTE;
  sessione.valore = admin ? ADMIN : null;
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
const conteggioTardive = async () => Number((await sql`SELECT COUNT(*) AS n FROM preventivi WHERE richiesta_tardiva IS NOT NULL`)[0].n);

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

describe('R3 · niente richiesta tardiva (casi nascosti)', () => {
  it('R3 #4 la vecchia rotta admin con «riapri» non riapre lo scaduto: nulla cambia, nessuna email', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id, { scadenza: giorno(-10) });
    const prima = await conRichiestaVecchia(p.id);
    esitoAmmesso(await tardivaAdmin(p.id, 'riapri'));
    expect(await leggi(p.id)).toEqual(prima);
    expect(email().length).toBe(0);
  });

  it('R3 #5 la vecchia rotta admin con «rifiuta» non registra nessun esito: nulla cambia, nessuna email', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id, { scadenza: giorno(-10) });
    const prima = await conRichiestaVecchia(p.id);
    esitoAmmesso(await tardivaAdmin(p.id, 'rifiuta'));
    const dopo = await leggi(p.id);
    expect(dopo).toEqual(prima);
    expect(dopo.richiesta_tardiva.esito).toBeUndefined();
    expect(email().length).toBe(0);
  });

  it('R3 #6 la vecchia rotta pubblica su un preventivo inviato e NON scaduto non cambia nulla', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id, { scadenza: giorno(8) });
    const prima = await leggi(p.id);
    const r = await tardivaPubblica(p.token);
    esitoAmmesso(r);
    expect(await leggi(p.id)).toEqual(prima);
    expect(email().length).toBe(0);
  });

  it('R3 #7 la vecchia rotta pubblica su un preventivo accettato non cambia nulla', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id, { scadenza: giorno(-1) });
    await sql`UPDATE preventivi SET stato = 'accettato', accettato_at = NOW() - interval '2 days', accettato_nome = 'Ugo', accettato_email = 'ugo@esempio.test' WHERE id = ${p.id}`;
    const prima = await leggi(p.id);
    esitoAmmesso(await tardivaPubblica(p.token, { nome: 'Ugo', cognome: 'Bis', email: 'ugo@esempio.test', messaggio: 'riapri' }));
    expect(await leggi(p.id)).toEqual(prima);
    expect(email().length).toBe(0);
  });

  it('R3 #8 la vecchia rotta pubblica con un token inesistente: nessuna riga riceve una richiesta, nessuna email', async () => {
    await nuovoPreventivo((await nuovaScheda()).id, { scadenza: giorno(-3) });
    const prima = await conteggioTardive();
    esitoAmmesso(await tardivaPubblica(uid('token-che-non-esiste-')));
    expect(await conteggioTardive()).toBe(prima);
    expect(email().length).toBe(0);
  });

  it('R3 #9 chiamare comunque lo strumento gestisci_accettazione_tardiva («approva») non cambia il preventivo', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id, { scadenza: giorno(-3) });
    const prima = await conRichiestaVecchia(p.id);
    const client = await clientMcp();
    await client.callTool({ name: 'gestisci_accettazione_tardiva', arguments: { id: p.id, azione: 'approva' } }).catch(() => null);
    await finisci();
    expect(await leggi(p.id)).toEqual(prima);
    expect(email().length).toBe(0);
  });

  it('R3 #10 la vecchia rotta admin con «approva» su un preventivo rifiutato non lo riapre', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id, { scadenza: giorno(-2) });
    await sql`UPDATE preventivi SET stato = 'rifiutato', rifiutato_at = NOW() - interval '1 day' WHERE id = ${p.id}`;
    const prima = await conRichiestaVecchia(p.id);
    esitoAmmesso(await tardivaAdmin(p.id, 'approva'));
    const dopo = await leggi(p.id);
    expect(dopo).toEqual(prima);
    expect(dopo.stato).toBe('rifiutato');
    expect(email().length).toBe(0);
  });

  it('R3 #13 la pagina non offre la richiesta in nessuno stato, anche con una richiesta già salvata: richiestaInviata mai true', async () => {
    const casi: { stato: string; set: (id: number) => PromiseLike<unknown> }[] = [
      { stato: 'inviato scaduto', set: (id) => sql`UPDATE preventivi SET scadenza = ${giorno(-5)} WHERE id = ${id}` },
      { stato: 'inviato non scaduto', set: (id) => sql`UPDATE preventivi SET scadenza = ${giorno(5)} WHERE id = ${id}` },
      { stato: 'accettato', set: (id) => sql`UPDATE preventivi SET stato = 'accettato', accettato_at = NOW() - interval '1 day' WHERE id = ${id}` },
      { stato: 'rifiutato', set: (id) => sql`UPDATE preventivi SET stato = 'rifiutato', rifiutato_at = NOW() - interval '1 day' WHERE id = ${id}` },
    ];
    for (const c of casi) {
      const p = await nuovoPreventivo((await nuovaScheda()).id);
      await c.set(p.id);
      await conRichiestaVecchia(p.id);
      const props = await propsPagina(p.token);
      expect(props, c.stato).not.toBeNull();
      expect(nonOffre(props!), c.stato).toBe(true);
    }
  });

  it('R3 #14 una richiesta salvata con esito «approvata» resta identica e la pagina non la segnala', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id, { scadenza: giorno(-6) });
    const salvata = {
      nome: 'Tardo',
      cognome: 'Ritardatario',
      email: 'tardo@esempio.test',
      messaggio: 'Ancora in tempo?',
      ip: null,
      ua: null,
      inviata_at: '2026-01-10T09:00:00.000Z',
      esito: 'approvata',
      esito_at: '2026-01-11T09:00:00.000Z',
    };
    await sql`UPDATE preventivi SET richiesta_tardiva = ${JSON.stringify(salvata)}::jsonb WHERE id = ${p.id}`;
    const props = await propsPagina(p.token);
    expect(props).not.toBeNull();
    expect(nonOffre(props!)).toBe(true);
    expect((await leggi(p.id)).richiesta_tardiva).toEqual(salvata);
  });

  it('R3 #15 pagina, rotta pubblica e rotta admin in fila: la richiesta salvata resta identica, nessuna email', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id, { scadenza: giorno(-4) });
    const prima = await conRichiestaVecchia(p.id);
    const salvata = prima.richiesta_tardiva;
    await propsPagina(p.token);
    esitoAmmesso(await tardivaPubblica(p.token, { nome: 'Altro', cognome: 'Tardo', email: 'altro.tardo@esempio.test', messaggio: 'Sovrascrivo' }));
    for (const azione of ['approva', 'riapri', 'rifiuta']) esitoAmmesso(await tardivaAdmin(p.id, azione));
    const dopo = await leggi(p.id);
    expect(dopo.richiesta_tardiva).toEqual(salvata);
    expect(dopo.richiesta_tardiva.email).toBe('tardo@esempio.test');
    expect(dopo.stato).toBe('inviato');
    expect(email().length).toBe(0);
  });

  it('R3 #16 la vecchia rotta pubblica con corpi strani (vuoto, non JSON, campi mancanti): mai 200 né eccezione, nulla cambia', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id, { scadenza: giorno(-3) });
    const prima = await leggi(p.id);
    for (const corpo of [{}, 'non json', { nome: 'Solo' }, { nome: '', cognome: '', email: '' }]) {
      esitoAmmesso(await tardivaPubblica(p.token, corpo));
    }
    expect(await leggi(p.id)).toEqual(prima);
    expect(email().length).toBe(0);
  });

  it('R3 #17 la vecchia rotta admin con un\'azione non valida o senza admin: rotta tolta o 4xx, nulla cambia', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id, { scadenza: giorno(-3) });
    const prima = await conRichiestaVecchia(p.id);
    esitoAmmesso(await tardivaAdmin(p.id, 'cancella'));
    esitoAmmesso(await tardivaAdmin(p.id, 'approva', false));
    esitoAmmesso(await tardivaAdmin(987654321, 'approva'));
    expect(await leggi(p.id)).toEqual(prima);
    expect(email().length).toBe(0);
  });

  it('R3 #18 la vecchia rotta pubblica su molti preventivi diversi non crea nessuna richiesta nuova', async () => {
    const prima = await conteggioTardive();
    for (const scadenza of [giorno(-1), giorno(-30), giorno(3), null]) {
      const p = await nuovoPreventivo((await nuovaScheda()).id, { scadenza });
      esitoAmmesso(await tardivaPubblica(p.token));
      expect((await leggi(p.id)).richiesta_tardiva).toBeNull();
    }
    expect(await conteggioTardive()).toBe(prima);
    expect(email().length).toBe(0);
  });
});
