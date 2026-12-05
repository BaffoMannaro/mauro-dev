// Visibili · R19 · Ogni cosa del suo cliente: intervento, lavoro e richiesta di un altro cliente non si toccano (errore come per un id inesistente, nulla cambia); con il cliente giusto gli strumenti agiscono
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
async function fotografia() {
  return {
    clienti: await sql`SELECT * FROM clienti ORDER BY id`,
    canoni: await sql`SELECT * FROM canoni ORDER BY id`,
    interventi: await sql`SELECT * FROM interventi ORDER BY id`,
    lavori: await sql`SELECT * FROM lavori ORDER BY id`,
    richieste: await sql`SELECT * FROM richieste ORDER BY id`,
    preventivi: await sql`SELECT * FROM preventivi ORDER BY id`,
  };
}
/** Riga di un altro cliente: errore (isError) con un testo, nulla cambia su nessun cliente. */
async function rifiutatoSenzaModifiche(name: string, args: Record<string, unknown>) {
  const prima = await fotografia();
  const r = await strumento(name, args);
  expect(r.isError, `${name} ${JSON.stringify(args)}`).toBe(true);
  expect(r.testo.trim().length, `${name}: testo`).toBeGreaterThan(0);
  expect(await fotografia(), `${name}: database`).toEqual(prima);
}

async function nuovoCliente() {
  const nome = uid('Cliente ');
  const [c] = await sql`INSERT INTO clienti (nome, email, portale_attivo) VALUES (${nome}, ${uid('cli') + '@esempio.test'}, true) RETURNING *`;
  return c as Riga;
}
/** Un cliente con un intervento, un lavoro e una richiesta. */
async function clienteConRighe() {
  const c = await nuovoCliente();
  const [intv] = await sql`INSERT INTO interventi (cliente_id, data, descrizione, minuti) VALUES (${c.id}, '2026-11-10', 'Backup', 30) RETURNING *`;
  const [lav] = await sql`INSERT INTO lavori (cliente_id, titolo) VALUES (${c.id}, 'Nuova sezione') RETURNING *`;
  const [ric] = await sql`INSERT INTO richieste (cliente_id, testo) VALUES (${c.id}, 'Aggiungere una pagina') RETURNING *`;
  return { c, intv: intv as Riga, lav: lav as Riga, ric: ric as Riga };
}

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

describe('R19 · ogni cosa del suo cliente', () => {
  it('R19 #1 elimina_intervento con l\'intervento di B e cliente_id di A: errore, l\'intervento di B resta', async () => {
    const A = await clienteConRighe();
    const B = await clienteConRighe();
    await rifiutatoSenzaModifiche('elimina_intervento', { cliente_id: A.c.id, id: B.intv.id });
    const [n] = await sql`SELECT COUNT(*)::int AS n FROM interventi WHERE id = ${B.intv.id} AND cliente_id = ${B.c.id}`;
    expect(n.n).toBe(1);
  });

  it('R19 #2 salva_lavoro con l\'id del lavoro di B e cliente_id di A: errore, titolo e stato del lavoro di B restano, A non riceve un lavoro', async () => {
    const A = await clienteConRighe();
    const B = await clienteConRighe();
    await rifiutatoSenzaModifiche('salva_lavoro', { cliente_id: A.c.id, id: B.lav.id, titolo: 'Rubato', stato: 'completato' });
    const [l] = await sql`SELECT titolo, stato, cliente_id FROM lavori WHERE id = ${B.lav.id}`;
    expect(l).toEqual({ titolo: 'Nuova sezione', stato: 'da_avviare', cliente_id: B.c.id });
    const [n] = await sql`SELECT COUNT(*)::int AS n FROM lavori WHERE cliente_id = ${A.c.id}`;
    expect(n.n).toBe(1);
  });

  it('R19 #3 elimina_lavoro con il lavoro di B e cliente_id di A: errore, il lavoro di B resta', async () => {
    const A = await clienteConRighe();
    const B = await clienteConRighe();
    await rifiutatoSenzaModifiche('elimina_lavoro', { cliente_id: A.c.id, id: B.lav.id });
  });

  it('R19 #4 rispondi_richiesta sulla richiesta di B con cliente_id di A: errore, la richiesta resta nuova e non parte nessuna email', async () => {
    const A = await clienteConRighe();
    const B = await clienteConRighe();
    await rifiutatoSenzaModifiche('rispondi_richiesta', { cliente_id: A.c.id, id: B.ric.id, ore_stimate: 2, risposta: 'Fattibile' });
    expect(email().length).toBe(0);
    const [r] = await sql`SELECT stato, ore_stimate FROM richieste WHERE id = ${B.ric.id}`;
    expect(r.stato).toBe('nuova');
    expect(r.ore_stimate).toBeNull();
  });

  it('R19 #5 aggiorna_richiesta sulla richiesta di B con cliente_id di A: errore e lo stato resta nuova', async () => {
    const A = await clienteConRighe();
    const B = await clienteConRighe();
    await rifiutatoSenzaModifiche('aggiorna_richiesta', { cliente_id: A.c.id, id: B.ric.id, stato: 'approvata' });
  });

  it('R19 #6 con il cliente giusto gli stessi strumenti agiscono: elimina_intervento, salva_lavoro, aggiorna_richiesta, elimina_lavoro', async () => {
    const B = await clienteConRighe();
    expect((await strumento('elimina_intervento', { cliente_id: B.c.id, id: B.intv.id })).isError).toBe(false);
    const [ni] = await sql`SELECT COUNT(*)::int AS n FROM interventi WHERE id = ${B.intv.id}`;
    expect(ni.n).toBe(0);
    expect((await strumento('salva_lavoro', { cliente_id: B.c.id, id: B.lav.id, stato: 'in_corso' })).isError).toBe(false);
    const [l] = await sql`SELECT stato, titolo FROM lavori WHERE id = ${B.lav.id}`;
    expect(l).toEqual({ stato: 'in_corso', titolo: 'Nuova sezione' });
    expect((await strumento('aggiorna_richiesta', { cliente_id: B.c.id, id: B.ric.id, stato: 'rifiutata' })).isError).toBe(false);
    const [r] = await sql`SELECT stato FROM richieste WHERE id = ${B.ric.id}`;
    expect(r.stato).toBe('rifiutata');
    expect((await strumento('elimina_lavoro', { cliente_id: B.c.id, id: B.lav.id })).isError).toBe(false);
    const [nl] = await sql`SELECT COUNT(*)::int AS n FROM lavori WHERE id = ${B.lav.id}`;
    expect(nl.n).toBe(0);
  });
});
