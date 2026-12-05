// Visibili · R38 · Interventi: registra_intervento salva data, ore e descrizione e conta sul mese della sua data, fuori_canone non conta, completa_richiesta chiude la richiesta, elimina_intervento ricalcola il mese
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
const oggiRoma = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const primoDelMese = (delta: number) => {
  const o = oggiRoma();
  const anno = Number(o.slice(0, 4));
  const mese = Number(o.slice(5, 7));
  return new Date(Date.UTC(anno, mese - 1 + delta, 1)).toISOString().slice(0, 10);
};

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

async function nuovoCliente() {
  const nome = uid('Cliente ');
  const mail = `${nome.replace(/\s/g, '').toLowerCase()}@esempio.test`;
  const [c] = await sql`INSERT INTO clienti (nome, email, portale_attivo) VALUES (${nome}, ${mail}, true) RETURNING *`;
  return c as Riga;
}
/** Cliente con un canone di `ore` ore al mese da questo mese. */
async function clienteConCanone(ore = 4, inizio = primoDelMese(0)) {
  const c = await nuovoCliente();
  await sql`INSERT INTO canoni (cliente_id, ore_mese, prezzo_mese, tariffa_extra, inizio) VALUES (${c.id}, ${ore}, 200, 50, ${inizio})`;
  return c;
}
async function meseCorrente(clienteId: number) {
  const r = await strumento('leggi_canone', { cliente_id: clienteId });
  expect(r.isError).toBe(false);
  const m = r.json.mese_corrente;
  return { usate: m.usate.minuti, rimaste: m.rimaste.minuti, extra: m.extra.minuti, fuori_canone: m.fuori_canone.minuti };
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

describe('R38 · interventi', () => {
  it('R38 #1 registra_intervento di 1,5 ore oggi: riga con 90 minuti, data e descrizione; il riepilogo del mese conta 90 minuti usati', async () => {
    const c = await clienteConCanone(4);
    const oggi = oggiRoma();
    const r = await strumento('registra_intervento', { cliente_id: c.id, data: oggi, ore: 1.5, descrizione: 'Aggiornamento plugin', sito: 'sito.esempio.test' });
    expect(r.isError).toBe(false);
    expect(r.json.intervento.minuti).toBe(90);
    expect(r.json.intervento.descrizione).toBe('Aggiornamento plugin');
    expect(r.json.mese_corrente.usate.minuti).toBe(90);
    expect(r.json.mese_corrente.rimaste.minuti).toBe(150);
    const righe = await sql`SELECT cliente_id, to_char(data, 'YYYY-MM-DD') AS data, minuti, descrizione, sito, fuori_canone FROM interventi WHERE cliente_id = ${c.id}`;
    expect(righe).toEqual([{ cliente_id: c.id, data: oggi, minuti: 90, descrizione: 'Aggiornamento plugin', sito: 'sito.esempio.test', fuori_canone: false }]);
  });

  it('R38 #2 fuori_canone: l\'intervento non conta sul monte ore (usate 0) ed è registrato come fuori canone (120 minuti)', async () => {
    const c = await clienteConCanone(4);
    const r = await strumento('registra_intervento', { cliente_id: c.id, data: oggiRoma(), ore: 2, descrizione: 'Lavoro fatturato a parte', fuori_canone: true });
    expect(r.isError).toBe(false);
    expect(await meseCorrente(c.id)).toEqual({ usate: 0, rimaste: 240, extra: 0, fuori_canone: 120 });
    const [riga] = await sql`SELECT minuti, fuori_canone FROM interventi WHERE cliente_id = ${c.id}`;
    expect(riga).toEqual({ minuti: 120, fuori_canone: true });
  });

  it('R38 #3 con richiesta_id e completa_richiesta: true la richiesta diventa completata e l\'intervento le è collegato', async () => {
    const c = await clienteConCanone(4);
    const [ric] = await sql`INSERT INTO richieste (cliente_id, testo) VALUES (${c.id}, 'Aggiungere un modulo') RETURNING *`;
    const r = await strumento('registra_intervento', {
      cliente_id: c.id, data: oggiRoma(), ore: 1, descrizione: 'Modulo aggiunto', richiesta_id: ric.id, completa_richiesta: true,
    });
    expect(r.isError).toBe(false);
    const [dopo] = await sql`SELECT stato FROM richieste WHERE id = ${ric.id}`;
    expect(dopo.stato).toBe('completata');
    const [intv] = await sql`SELECT richiesta_id FROM interventi WHERE cliente_id = ${c.id}`;
    expect(intv.richiesta_id).toBe(ric.id);
  });

  it('R38 #4 elimina_intervento toglie la riga e il mese si ricalcola', async () => {
    const c = await clienteConCanone(4);
    const r1 = await strumento('registra_intervento', { cliente_id: c.id, data: oggiRoma(), ore: 3, descrizione: 'Intervento sbagliato' });
    expect(r1.isError).toBe(false);
    expect((await meseCorrente(c.id)).usate).toBe(180);
    const id = r1.json.intervento.id as number;
    const r2 = await strumento('elimina_intervento', { cliente_id: c.id, id });
    expect(r2.isError).toBe(false);
    expect((await sql`SELECT * FROM interventi WHERE id = ${id}`).length).toBe(0);
    expect(await meseCorrente(c.id)).toEqual({ usate: 0, rimaste: 240, extra: 0, fuori_canone: 0 });
  });

  it('R38 #5 un intervento con la data del mese scorso conta su quel mese e non sul mese corrente', async () => {
    const c = await clienteConCanone(4, primoDelMese(-1));
    const data = primoDelMese(-1);
    const r = await strumento('registra_intervento', { cliente_id: c.id, data, ore: 2, descrizione: 'Intervento del mese scorso' });
    expect(r.isError).toBe(false);
    const [riga] = await sql`SELECT to_char(data, 'YYYY-MM-DD') AS data, minuti FROM interventi WHERE cliente_id = ${c.id}`;
    expect(riga).toEqual({ data, minuti: 120 });
    expect((await meseCorrente(c.id)).usate).toBe(0);
  });

  it('R38 #6 ore come testo ore:minuti anche nello strumento (risposta O56): \'1:30\' → 90 minuti', async () => {
    const c = await clienteConCanone(4);
    const r = await strumento('registra_intervento', { cliente_id: c.id, data: oggiRoma(), ore: '1:30', descrizione: 'Durata come testo' });
    expect(r.isError).toBe(false);
    expect(r.json.intervento.minuti).toBe(90);
    const [riga] = await sql`SELECT minuti FROM interventi WHERE cliente_id = ${c.id}`;
    expect(riga.minuti).toBe(90);
  });

  it('R38 #7 un intervento del mese scorso: il riepilogo nella risposta è quello del mese dell\'intervento (risposta O57)', async () => {
    const c = await clienteConCanone(4, primoDelMese(-1));
    await sql`INSERT INTO interventi (cliente_id, data, descrizione, minuti) VALUES (${c.id}, ${oggiRoma()}, 'Intervento di questo mese', 200)`;
    const r = await strumento('registra_intervento', { cliente_id: c.id, data: primoDelMese(-1), ore: 2, descrizione: 'Intervento del mese scorso' });
    expect(r.isError).toBe(false);
    expect(r.json.mese_corrente.mese).toBe(primoDelMese(-1).slice(0, 7));
    expect(r.json.mese_corrente.usate.minuti).toBe(120);
    expect(r.json.mese_corrente.rimaste.minuti).toBe(120);
  });

  it('R38 #8 intervento per un cliente senza canone: si registra e il riepilogo ha canone null (risposta O58)', async () => {
    const c = await nuovoCliente();
    const r = await strumento('registra_intervento', { cliente_id: c.id, data: oggiRoma(), ore: 1, descrizione: 'Senza canone' });
    expect(r.isError).toBe(false);
    // P15: `canone: null` sta a primo livello della risposta.
    expect(Object.prototype.hasOwnProperty.call(r.json ?? {}, 'canone')).toBe(true);
    expect(r.json.canone).toBeNull();
    const righe = await sql`SELECT cliente_id, minuti, descrizione FROM interventi WHERE cliente_id = ${c.id}`;
    expect(righe).toEqual([{ cliente_id: c.id, minuti: 60, descrizione: 'Senza canone' }]);
  });

  // Caso A14 del giudice (O50, O57): il riepilogo è quello del mese dell'intervento, anche se è il mese prossimo.
  it('R38 #28 intervento di 2 ore il giorno 5 del mese prossimo (A14): mese_corrente è il mese prossimo (\'AAAA-MM\') con 120 minuti usati; il mese di oggi resta a 0', async () => {
    const c = await clienteConCanone(10);
    const data = `${primoDelMese(1).slice(0, 8)}05`;
    const r = await strumento('registra_intervento', { cliente_id: c.id, data, ore: 2, descrizione: 'Intervento del mese prossimo' });
    expect(r.isError).toBe(false);
    expect(r.json.mese_corrente).not.toBeNull();
    expect(r.json.mese_corrente.mese).toBe(primoDelMese(1).slice(0, 7));
    expect(r.json.mese_corrente.usate.minuti).toBe(120);
    const [riga] = await sql`SELECT to_char(data, 'YYYY-MM-DD') AS data, minuti FROM interventi WHERE cliente_id = ${c.id}`;
    expect(riga).toEqual({ data, minuti: 120 });
    expect((await meseCorrente(c.id)).usate).toBe(0);
  });
});
