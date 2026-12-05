// Nascosti · R19 · Ogni cosa del suo cliente: verso opposto, cliente inesistente, tre clienti, tutti gli stati, campi diversi, chiamata giusta dopo quella rifiutata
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
async function clienteConRighe() {
  const c = await nuovoCliente();
  const [intv] = await sql`INSERT INTO interventi (cliente_id, data, descrizione, minuti) VALUES (${c.id}, '2026-11-10', 'Backup', 30) RETURNING *`;
  const [lav] = await sql`INSERT INTO lavori (cliente_id, titolo) VALUES (${c.id}, 'Nuova sezione') RETURNING *`;
  const [ric] = await sql`INSERT INTO richieste (cliente_id, testo) VALUES (${c.id}, 'Aggiungere una pagina') RETURNING *`;
  return { c, intv: intv as Riga, lav: lav as Riga, ric: ric as Riga };
}
/** Le cinque chiamate di R19 con cliente_id = chi e le righe di da. */
const cinque = (chi: number, da: { intv: Riga; lav: Riga; ric: Riga }): [string, Record<string, unknown>][] => [
  ['elimina_intervento', { cliente_id: chi, id: da.intv.id }],
  ['salva_lavoro', { cliente_id: chi, id: da.lav.id, titolo: 'Cambiato' }],
  ['elimina_lavoro', { cliente_id: chi, id: da.lav.id }],
  ['rispondi_richiesta', { cliente_id: chi, id: da.ric.id, ore_stimate: 3 }],
  ['aggiorna_richiesta', { cliente_id: chi, id: da.ric.id, stato: 'completata' }],
];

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

describe('R19 · ogni cosa del suo cliente (casi nascosti)', () => {
  it('R19 #7 verso opposto: B con le righe di A, tutti e cinque gli strumenti rifiutati, nessuna email', async () => {
    const A = await clienteConRighe();
    const B = await clienteConRighe();
    for (const [nome, args] of cinque(B.c.id, A)) await rifiutatoSenzaModifiche(nome, args);
    expect(email().length).toBe(0);
  });

  it('R19 #8 cliente_id che non esiste con le righe vere di B: errore e nulla cambia', async () => {
    const B = await clienteConRighe();
    for (const [nome, args] of cinque(999999, B)) await rifiutatoSenzaModifiche(nome, args);
    expect(email().length).toBe(0);
  });

  it('R19 #9 con tre clienti, le righe di C chiamate con A: nulla cambia per A, B e C', async () => {
    const A = await clienteConRighe();
    await clienteConRighe();
    const C = await clienteConRighe();
    for (const [nome, args] of cinque(A.c.id, C)) await rifiutatoSenzaModifiche(nome, args);
  });

  it('R19 #10 aggiorna_richiesta con il cliente sbagliato e ciascuno dei cinque stati: sempre rifiutato, la richiesta resta nuova', async () => {
    const A = await clienteConRighe();
    const B = await clienteConRighe();
    for (const stato of ['nuova', 'stimata', 'approvata', 'rifiutata', 'completata']) {
      await rifiutatoSenzaModifiche('aggiorna_richiesta', { cliente_id: A.c.id, id: B.ric.id, stato });
    }
    const [r] = await sql`SELECT stato FROM richieste WHERE id = ${B.ric.id}`;
    expect(r.stato).toBe('nuova');
  });

  it('R19 #11 salva_lavoro con l\'id di B e qualunque campo (note, ore, date, preventivo nullo, attesa): rifiutato e A non riceve lavori nuovi', async () => {
    const A = await clienteConRighe();
    const B = await clienteConRighe();
    const varianti: Record<string, unknown>[] = [
      { note: 'Nota estranea' },
      { ore_stimate: 5 },
      { inizio: '2026-12-01', consegna_prevista: '2026-12-15' },
      { preventivo_id: null },
      { stato: 'attesa_cliente', attesa_cliente: 'Testi' },
      { completato_il: '2026-11-30' },
    ];
    for (const v of varianti) await rifiutatoSenzaModifiche('salva_lavoro', { cliente_id: A.c.id, id: B.lav.id, ...v });
    const [n] = await sql`SELECT COUNT(*)::int AS n FROM lavori WHERE cliente_id = ${A.c.id}`;
    expect(n.n).toBe(1);
  });

  it('R19 #12 dopo un tentativo con il cliente sbagliato, la chiamata con il cliente giusto riesce: rispondi_richiesta porta a stimata e manda una email al cliente B', async () => {
    const A = await clienteConRighe();
    const B = await clienteConRighe();
    await rifiutatoSenzaModifiche('rispondi_richiesta', { cliente_id: A.c.id, id: B.ric.id, ore_stimate: 4 });
    expect(email().length).toBe(0);
    const ok = await strumento('rispondi_richiesta', { cliente_id: B.c.id, id: B.ric.id, ore_stimate: 4 });
    expect(ok.isError).toBe(false);
    const [r] = await sql`SELECT stato, ore_stimate FROM richieste WHERE id = ${B.ric.id}`;
    expect(r.stato).toBe('stimata');
    expect(Number(r.ore_stimate)).toBe(4);
    expect(email().length).toBe(1);
    expect(email()[0].to).toEqual([B.c.email]);
  });

  it('R19 #13 elimina_intervento ed elimina_lavoro rifiutati con A non toccano nemmeno le righe di A con lo stesso contenuto; poi B li elimina', async () => {
    const A = await clienteConRighe();
    const B = await clienteConRighe();
    await rifiutatoSenzaModifiche('elimina_intervento', { cliente_id: A.c.id, id: B.intv.id });
    await rifiutatoSenzaModifiche('elimina_lavoro', { cliente_id: A.c.id, id: B.lav.id });
    expect((await strumento('elimina_intervento', { cliente_id: B.c.id, id: B.intv.id })).isError).toBe(false);
    expect((await strumento('elimina_lavoro', { cliente_id: B.c.id, id: B.lav.id })).isError).toBe(false);
    const [ia] = await sql`SELECT COUNT(*)::int AS n FROM interventi WHERE cliente_id = ${A.c.id}`;
    const [la] = await sql`SELECT COUNT(*)::int AS n FROM lavori WHERE cliente_id = ${A.c.id}`;
    const [ib] = await sql`SELECT COUNT(*)::int AS n FROM interventi WHERE cliente_id = ${B.c.id}`;
    const [lb] = await sql`SELECT COUNT(*)::int AS n FROM lavori WHERE cliente_id = ${B.c.id}`;
    expect([ia.n, la.n, ib.n, lb.n]).toEqual([1, 1, 0, 0]);
  });
});
