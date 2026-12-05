// Visibili · R40 · Richieste: rispondi_richiesta scrive la stima, porta a «stimata» e manda una email all'email della scheda; aggiorna_richiesta imposta lo stato senza email; valori fuori schema rifiutati
/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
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
  process.env.ADMIN_EMAIL = 'admin@esempio.test';
  process.env.MCP_AUTH_SECRET = 'segreto-finto-mcp';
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
import { ensureListinoSchema } from '@/lib/listino-db';
import { ensureScacchiSchema } from '@/lib/scacchi/db';
import { ensureMissioniSchema } from '@/lib/scacchi/missioni';
import { ensurePuzzleSchema } from '@/lib/scacchi/puzzle';
import { progressiFinali } from '@/lib/scacchi/finali-db';
import { allenamentiDal } from '@/lib/scacchi/allenamento';
import { McpServer, InMemoryTransport } from '@modelcontextprotocol/server';
import { Client } from '@modelcontextprotocol/client';
import { registraStrumenti } from '@/lib/mcp/tools';

type Riga = Record<string, any>;
const sql = dbSql as unknown as Sql;

const finisci = async () => {
  while (pendenti.length) await pendenti.shift();
};
let contatore = 0;
const uid = (p: string) => `${p}${++contatore}${Math.random().toString(36).slice(2, 7)}`;
const traGiorni = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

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

let client: Client;
type Esito = { isError: boolean; testo: string; json: any };
async function strumento(name: string, args: Record<string, unknown> = {}): Promise<Esito> {
  const r = (await client.callTool({ name, arguments: args })) as { content: { type: string; text: string }[]; isError?: boolean };
  await finisci();
  const testo = r.content?.[0]?.text ?? '';
  let json: any;
  try {
    json = JSON.parse(testo);
  } catch {
    json = undefined;
  }
  return { isError: r.isError === true, testo, json };
}
async function nonRiesce(name: string, args: Record<string, unknown>) {
  try {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean };
    await finisci();
    return r.isError === true;
  } catch {
    await finisci();
    return true;
  }
}
async function fotografia() {
  return {
    clienti: await sql`SELECT * FROM clienti ORDER BY id`,
    richieste: await sql`SELECT * FROM richieste ORDER BY id`,
    interventi: await sql`SELECT * FROM interventi ORDER BY id`,
    lavori: await sql`SELECT * FROM lavori ORDER BY id`,
  };
}

async function nuovoCliente() {
  const nome = uid('Cliente ');
  const mail = `${nome.replace(/\s/g, '').toLowerCase()}@esempio.test`;
  const [c] = await sql`INSERT INTO clienti (nome, email, portale_attivo) VALUES (${nome}, ${mail}, true) RETURNING *`;
  return c as Riga;
}
async function nuovaRichiesta(clienteId: number, testo = 'Aggiungere una pagina') {
  const [r] = await sql`INSERT INTO richieste (cliente_id, testo) VALUES (${clienteId}, ${testo}) RETURNING *`;
  return r as Riga;
}
const leggiRichiesta = async (id: number) =>
  (
    await sql`SELECT stato, ore_stimate::float AS ore_stimate, risposta, to_char(consegna_prevista, 'YYYY-MM-DD') AS consegna_prevista
      FROM richieste WHERE id = ${id}`
  )[0] as Riga;

beforeAll(async () => {
  await setup();
  await ensureCanoneSchema();
  await ensureVisiteSchema();
  await ensureTardivaSchema();
  await ensureConfermaSchema();
  await ensureListinoSchema();
  await ensureScacchiSchema();
  await ensureMissioniSchema();
  await ensurePuzzleSchema();
  await progressiFinali();
  await allenamentiDal(new Date().toISOString().slice(0, 10), null);
}, 60000);
// Un server MCP nuovo per ogni test (contratto §6): in produzione il server nasce a ogni richiesta.
beforeEach(async () => {
  const server = new McpServer({ name: 'collaudo', version: '1.0.0' });
  registraStrumenti(server);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  client = new Client({ name: 'collaudo-client', version: '1.0.0' });
  await client.connect(b);
});
beforeEach(() => {
  sessione.valore = null;
  rete = fetchFinto();
  vi.stubGlobal('fetch', rete.f);
});
afterEach(async () => {
  await finisci();
});

describe('R40 · richieste', () => {
  it('R40 #1 rispondi_richiesta con ore, risposta e consegna: la richiesta è «stimata» con quei valori e parte una sola email, all\'email della scheda', async () => {
    const c = await nuovoCliente();
    const ric = await nuovaRichiesta(c.id);
    const consegna = traGiorni(7);
    const r = await strumento('rispondi_richiesta', { cliente_id: c.id, id: ric.id, ore_stimate: 2, risposta: 'Fattibile in settimana', consegna_prevista: consegna });
    expect(r.isError).toBe(false);
    expect(await leggiRichiesta(ric.id)).toEqual({ stato: 'stimata', ore_stimate: 2, risposta: 'Fattibile in settimana', consegna_prevista: consegna });
    expect(email().length).toBe(1);
    expect(email()[0].to).toEqual([c.email]);
  });

  it('R40 #2 rispondi_richiesta con le sole ore: «stimata», ore 1,5, risposta e consegna vuote, una email alla scheda', async () => {
    const c = await nuovoCliente();
    const ric = await nuovaRichiesta(c.id);
    const r = await strumento('rispondi_richiesta', { cliente_id: c.id, id: ric.id, ore_stimate: 1.5 });
    expect(r.isError).toBe(false);
    expect(await leggiRichiesta(ric.id)).toEqual({ stato: 'stimata', ore_stimate: 1.5, risposta: null, consegna_prevista: null });
    expect(email().map((m) => m.to)).toEqual([[c.email]]);
  });

  it('R40 #3 aggiorna_richiesta «approvata»: lo stato cambia e non parte nessuna email', async () => {
    const c = await nuovoCliente();
    const ric = await nuovaRichiesta(c.id);
    const r = await strumento('aggiorna_richiesta', { cliente_id: c.id, id: ric.id, stato: 'approvata' });
    expect(r.isError).toBe(false);
    expect((await leggiRichiesta(ric.id)).stato).toBe('approvata');
    expect(email().length).toBe(0);
  });

  it('R40 #4 rispondi_richiesta con ore_stimate 0: rifiutato, la richiesta resta com\'era e non parte nessuna email', async () => {
    const c = await nuovoCliente();
    const ric = await nuovaRichiesta(c.id);
    const prima = await fotografia();
    expect(await nonRiesce('rispondi_richiesta', { cliente_id: c.id, id: ric.id, ore_stimate: 0 })).toBe(true);
    expect(await fotografia()).toEqual(prima);
    expect(email().length).toBe(0);
  });

  it('R40 #5 aggiorna_richiesta con uno stato fuori elenco («chiusa»): rifiutato, nulla cambia, nessuna email', async () => {
    const c = await nuovoCliente();
    const ric = await nuovaRichiesta(c.id);
    const prima = await fotografia();
    expect(await nonRiesce('aggiorna_richiesta', { cliente_id: c.id, id: ric.id, stato: 'chiusa' })).toBe(true);
    expect(await fotografia()).toEqual(prima);
    expect(email().length).toBe(0);
  });

  it('R40 #6 scheda senza email: la richiesta diventa «stimata» lo stesso, nessuna email e nessun errore (risposta O61)', async () => {
    const c = await nuovoCliente();
    await sql`UPDATE clienti SET email = NULL WHERE id = ${c.id}`;
    const ric = await nuovaRichiesta(c.id);
    const r = await strumento('rispondi_richiesta', { cliente_id: c.id, id: ric.id, ore_stimate: 2, risposta: 'Si può fare' });
    expect(r.isError).toBe(false);
    expect(await leggiRichiesta(ric.id)).toEqual({ stato: 'stimata', ore_stimate: 2, risposta: 'Si può fare', consegna_prevista: null });
    expect(email().length).toBe(0);
  });

  it('R40 #7 stima su una richiesta già «approvata»: rifiutata, nulla cambia, nessuna email (risposta O63)', async () => {
    const c = await nuovoCliente();
    const ric = await nuovaRichiesta(c.id);
    await sql`UPDATE richieste SET stato = 'approvata', ore_stimate = 3 WHERE id = ${ric.id}`;
    const prima = await fotografia();
    expect(await nonRiesce('rispondi_richiesta', { cliente_id: c.id, id: ric.id, ore_stimate: 5, risposta: 'Nuova stima' })).toBe(true);
    expect(await fotografia()).toEqual(prima);
    expect(email().length).toBe(0);
  });
});
