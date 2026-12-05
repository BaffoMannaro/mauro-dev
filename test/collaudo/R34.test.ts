// Visibili · R34 · Clienti: lista_clienti con fonte e conteggi, filtro cerca, imposta_fonte_cliente, la fonte non compare nei preventivi creati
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
import { inserisciPreventivo } from '@/lib/preventivi';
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

async function fotografia() {
  return {
    clienti: await sql`SELECT * FROM clienti ORDER BY id`,
    preventivi: await sql`SELECT * FROM preventivi ORDER BY id`,
    fatture: await sql`SELECT * FROM fatture ORDER BY id`,
    intestatari: await sql`SELECT * FROM intestatari ORDER BY id`,
    pagamenti_fattura: await sql`SELECT * FROM pagamenti_fattura ORDER BY id`,
    canoni: await sql`SELECT * FROM canoni ORDER BY id`,
    interventi: await sql`SELECT * FROM interventi ORDER BY id`,
    lavori: await sql`SELECT * FROM lavori ORDER BY id`,
    richieste: await sql`SELECT * FROM richieste ORDER BY id`,
    preventivi_visite: await sql`SELECT * FROM preventivi_visite ORDER BY id`,
    impostazioni: await sql`SELECT * FROM impostazioni ORDER BY chiave`,
    abbonamenti: await sql`SELECT * FROM abbonamenti ORDER BY id`,
    azioni: await sql`SELECT * FROM azioni ORDER BY id`,
    voci_azioni: await sql`SELECT * FROM voci_azioni ORDER BY chiave`,
  };
}

async function nuovoCliente(extra: { fonte?: string | null; azienda?: string | null; nome?: string } = {}) {
  const nome = extra.nome ?? uid('Cliente ');
  const mail = `${uid('cli')}@esempio.test`;
  const [c] = await sql`INSERT INTO clienti (nome, azienda, email, fonte, portale_attivo)
    VALUES (${nome}, ${extra.azienda ?? null}, ${mail}, ${extra.fonte ?? null}, true) RETURNING *`;
  return c as Riga;
}
async function nuovoPreventivo(clienteId: number | null) {
  const p = (await inserisciPreventivo({
    cliente: { nome: 'Cliente Finto', email: `${uid('prev')}@esempio.test` },
    oggetto: uid('Lavoro di prova '),
    voci: [{ descrizione: 'Sviluppo', quantita: 1, prezzo: 1000 }],
    scadenza: traGiorni(10),
  })) as Riga;
  if (clienteId !== null) await sql`UPDATE preventivi SET cliente_id = ${clienteId} WHERE id = ${p.id}`;
  return p;
}
async function nuovaFattura(clienteId: number) {
  const [f] = await sql`INSERT INTO fatture (cliente_id, numero, anno, importo, imponibile, data, stato, cliente_nome)
    VALUES (${clienteId}, ${uid('F')}, 2026, 500, 500, '2026-06-01', 'da_pagare', 'Finta Srl') RETURNING *`;
  return f as Riga;
}
const rigaDi = (lista: any[], id: number) => lista.find((c: any) => c.id === id);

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

describe('R34 · clienti', () => {
  it('R34 #1 lista_clienti riporta la fonte, il numero di preventivi e il numero di fatture del cliente', async () => {
    const c = await nuovoCliente({ fonte: 'astrolancer', azienda: uid('Azienda ') });
    await nuovoPreventivo(c.id);
    await nuovoPreventivo(c.id);
    await nuovaFattura(c.id);
    const r = await strumento('lista_clienti', {});
    expect(r.isError).toBe(false);
    const riga = rigaDi(r.json, c.id);
    expect(riga.nome).toBe(c.nome);
    expect(riga.azienda).toBe(c.azienda);
    expect(riga.fonte).toBe('astrolancer');
    expect(riga.preventivi).toBe(2);
    expect(riga.fatture).toBe(1);
  });

  it('R34 #2 cerca con il nome del cliente restituisce solo quel cliente', async () => {
    const c = await nuovoCliente();
    await nuovoCliente();
    const r = await strumento('lista_clienti', { cerca: c.nome });
    expect(r.isError).toBe(false);
    expect(r.json.map((x: any) => x.id)).toEqual([c.id]);
  });

  it('R34 #3 cerca con l\'azienda trova il cliente anche se il nome è diverso', async () => {
    const azienda = uid('Officina ');
    const c = await nuovoCliente({ azienda });
    await nuovoCliente({ azienda: uid('Altra ') });
    const r = await strumento('lista_clienti', { cerca: azienda });
    expect(r.isError).toBe(false);
    expect(r.json.map((x: any) => x.id)).toEqual([c.id]);
  });

  it('R34 #4 imposta_fonte_cliente scrive la fonte nel database e lista_clienti la mostra', async () => {
    const c = await nuovoCliente({ fonte: 'diretto' });
    const r = await strumento('imposta_fonte_cliente', { cliente_id: c.id, fonte: 'cream' });
    expect(r.isError).toBe(false);
    const [riga] = await sql`SELECT fonte FROM clienti WHERE id = ${c.id}`;
    expect(riga.fonte).toBe('cream');
    const lista = await strumento('lista_clienti', { cerca: c.nome });
    expect(rigaDi(lista.json, c.id).fonte).toBe('cream');
  });

  it('R34 #5 imposta_fonte_cliente con null toglie la fonte', async () => {
    const c = await nuovoCliente({ fonte: 'astrolancer' });
    const r = await strumento('imposta_fonte_cliente', { cliente_id: c.id, fonte: null });
    expect(r.isError).toBe(false);
    const [riga] = await sql`SELECT fonte FROM clienti WHERE id = ${c.id}`;
    expect(riga.fonte).toBeNull();
    const lista = await strumento('lista_clienti', { cerca: c.nome });
    expect(rigaDi(lista.json, c.id).fonte).toBeNull();
  });

  it('R34 #6 un preventivo creato con crea_preventivo per un cliente astrolancer non contiene la fonte, né nei campi né in meta', async () => {
    const c = await nuovoCliente({ fonte: 'astrolancer' });
    const r = await strumento('crea_preventivo', {
      cliente: { nome: c.nome, email: c.email },
      preventivo: { oggetto: 'Sito per il negozio' },
      sezioni: { voci: { items: [{ descrizione: 'Sviluppo sito', quantita: 1, prezzo: 900 }] } },
      usa_modello: false,
      conferma_incompleto: true,
    });
    expect(r.isError).toBe(false);
    const [riga] = await sql`SELECT * FROM preventivi WHERE id = ${r.json.id}`;
    expect(riga.cliente_nome).toBe(c.nome);
    const testo = JSON.stringify({ ...riga, token: null }).toLowerCase();
    expect(testo).not.toContain('astrolancer');
  });

  it('R34 #7 imposta_fonte_cliente su un cliente che non esiste: isError con un messaggio e nulla cambia', async () => {
    const prima = await fotografia();
    const r = await strumento('imposta_fonte_cliente', { cliente_id: 999999, fonte: 'diretto' });
    expect(r.isError).toBe(true);
    expect(r.testo.trim().length).toBeGreaterThan(0);
    expect(await fotografia()).toEqual(prima);
  });

  // Risposta O38: basta che il testo sia contenuto, senza maiuscole, nel nome, nell'azienda o nell'email.
  it('R34 #18 cerca con una parte del nome scritta in maiuscolo trova il cliente', async () => {
    const pezzo = uid('Tosc');
    const c = await nuovoCliente({ nome: `Studio ${pezzo} Associati` });
    await nuovoCliente({ nome: uid('Studio ') });
    const r = await strumento('lista_clienti', { cerca: pezzo.toUpperCase() });
    expect(r.isError).toBe(false);
    expect(r.json.map((x: any) => x.id)).toEqual([c.id]);
  });

  // Risposta O39: una fattura con cliente_id NULL e intestatario legato alla scheda conta tra le fatture del cliente (come E28).
  it('R34 #19 una fattura con cliente_id NULL ma con l\'intestatario della scheda conta tra le fatture del cliente', async () => {
    const c = await nuovoCliente();
    const [ins] = await sql`INSERT INTO intestatari (chiave, denominazione, piva, cliente_id)
      VALUES (${uid('IT')}, ${uid('Societa ')}, '12312312312', ${c.id}) RETURNING *`;
    await sql`INSERT INTO fatture (cliente_id, intestatario_id, numero, anno, importo, imponibile, data, stato, cliente_nome)
      VALUES (NULL, ${ins.id}, ${uid('F')}, 2026, 300, 300, '2026-07-01', 'da_pagare', 'Societa Finta')`;
    await nuovaFattura(c.id);
    const r = await strumento('lista_clienti', { cerca: c.nome });
    expect(r.isError).toBe(false);
    expect(rigaDi(r.json, c.id).fatture).toBe(2);
  });

  it('R34 #24 risposta di imposta_fonte_cliente (A10): cliente è il nome della scheda e fonte è un testo non vuoto', async () => {
    const c = await nuovoCliente();
    const r = await strumento('imposta_fonte_cliente', { cliente_id: c.id, fonte: 'diretto' });
    expect(r.isError).toBe(false);
    expect(r.json.cliente).toBe(c.nome);
    expect(typeof r.json.fonte).toBe('string');
    expect(r.json.fonte.trim().length).toBeGreaterThan(0);
  });
});
