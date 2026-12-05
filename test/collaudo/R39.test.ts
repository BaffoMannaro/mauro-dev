// Visibili · R39 · Lavori: salva_lavoro crea con titolo (senza titolo rifiutato), con id cambia solo i campi passati, stati ammessi, elimina_lavoro lo toglie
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
    lavori: await sql`SELECT * FROM lavori ORDER BY id`,
    interventi: await sql`SELECT * FROM interventi ORDER BY id`,
    richieste: await sql`SELECT * FROM richieste ORDER BY id`,
  };
}

async function nuovoCliente() {
  const nome = uid('Cliente ');
  const mail = `${nome.replace(/\s/g, '').toLowerCase()}@esempio.test`;
  const [c] = await sql`INSERT INTO clienti (nome, email, portale_attivo) VALUES (${nome}, ${mail}, true) RETURNING *`;
  return c as Riga;
}
const leggiLavoro = async (id: number) =>
  (await sql`SELECT id, cliente_id, titolo, sito, stato, note, attesa_cliente, ore_stimate::float AS ore_stimate FROM lavori WHERE id = ${id}`)[0] as Riga | undefined;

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

describe('R39 · lavori', () => {
  it('R39 #1 salva_lavoro senza id crea un lavoro del cliente con titolo, stato, sito e ore stimate', async () => {
    const c = await nuovoCliente();
    const r = await strumento('salva_lavoro', { cliente_id: c.id, titolo: 'Pagina servizi', stato: 'in_corso', ore_stimate: 3, sito: 'sito.esempio.test' });
    expect(r.isError).toBe(false);
    expect(r.json.titolo).toBe('Pagina servizi');
    expect(r.json.stato).toBe('in_corso');
    expect(r.json.ore_stimate).toBe(3);
    const righe = await sql`SELECT id FROM lavori WHERE cliente_id = ${c.id}`;
    expect(righe.length).toBe(1);
    expect(righe[0].id).toBe(r.json.id);
    expect(await leggiLavoro(r.json.id)).toEqual({
      id: r.json.id, cliente_id: c.id, titolo: 'Pagina servizi', sito: 'sito.esempio.test', stato: 'in_corso', note: null, attesa_cliente: null, ore_stimate: 3,
    });
  });

  it('R39 #2 salva_lavoro senza id e senza titolo: rifiutato, nessun lavoro creato', async () => {
    const c = await nuovoCliente();
    const prima = await fotografia();
    const r = await strumento('salva_lavoro', { cliente_id: c.id, stato: 'in_corso' });
    expect(r.isError).toBe(true);
    expect(r.testo.trim().length).toBeGreaterThan(0);
    expect(await fotografia()).toEqual(prima);
  });

  it('R39 #3 salva_lavoro con id e solo lo stato: cambia lo stato, titolo, sito, note e ore stimate restano', async () => {
    const c = await nuovoCliente();
    const [lav] = await sql`INSERT INTO lavori (cliente_id, titolo, sito, note, ore_stimate) VALUES (${c.id}, 'Restyling home', 'sito.esempio.test', 'Nota interna', 5) RETURNING *`;
    const r = await strumento('salva_lavoro', { cliente_id: c.id, id: lav.id, stato: 'attesa_cliente' });
    expect(r.isError).toBe(false);
    expect(await leggiLavoro(lav.id)).toEqual({
      id: lav.id, cliente_id: c.id, titolo: 'Restyling home', sito: 'sito.esempio.test', stato: 'attesa_cliente', note: 'Nota interna', attesa_cliente: null, ore_stimate: 5,
    });
  });

  it('R39 #4 elimina_lavoro toglie il lavoro; l\'altro lavoro del cliente resta', async () => {
    const c = await nuovoCliente();
    const [a] = await sql`INSERT INTO lavori (cliente_id, titolo) VALUES (${c.id}, 'Da togliere') RETURNING *`;
    const [b] = await sql`INSERT INTO lavori (cliente_id, titolo) VALUES (${c.id}, 'Da tenere') RETURNING *`;
    const r = await strumento('elimina_lavoro', { cliente_id: c.id, id: a.id });
    expect(r.isError).toBe(false);
    const ids = await sql`SELECT id FROM lavori WHERE cliente_id = ${c.id} ORDER BY id`;
    expect(ids.map((x: any) => x.id)).toEqual([b.id]);
  });

  it('R39 #5 uno stato fuori elenco («chiuso»): rifiutato, il lavoro non cambia', async () => {
    const c = await nuovoCliente();
    const [lav] = await sql`INSERT INTO lavori (cliente_id, titolo) VALUES (${c.id}, 'Lavoro di prova') RETURNING *`;
    const prima = await fotografia();
    expect(await nonRiesce('salva_lavoro', { cliente_id: c.id, id: lav.id, stato: 'chiuso' })).toBe(true);
    expect(await fotografia()).toEqual(prima);
  });

  it('R39 #6 titolo vuoto o di soli spazi: rifiutato come un lavoro senza titolo, nessun lavoro creato (risposta O60)', async () => {
    const c = await nuovoCliente();
    const prima = await fotografia();
    for (const titolo of ['', '   ']) {
      expect(await nonRiesce('salva_lavoro', { cliente_id: c.id, titolo, stato: 'in_corso' }), JSON.stringify(titolo)).toBe(true);
    }
    expect(await fotografia()).toEqual(prima);
  });

  it('R39 #7 un lavoro creato senza stato è «da_avviare» (risposta O60)', async () => {
    const c = await nuovoCliente();
    const r = await strumento('salva_lavoro', { cliente_id: c.id, titolo: 'Senza stato' });
    expect(r.isError).toBe(false);
    expect(r.json.stato).toBe('da_avviare');
    expect((await leggiLavoro(r.json.id))?.stato).toBe('da_avviare');
  });

  it('R39 #8 portato a «completato» senza completato_il la data è oggi; tornando a «in_corso» si svuota (risposta O60)', async () => {
    const c = await nuovoCliente();
    const [lav] = await sql`INSERT INTO lavori (cliente_id, titolo, stato) VALUES (${c.id}, 'Da completare', 'in_corso') RETURNING *`;
    const oggiRoma = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    expect((await strumento('salva_lavoro', { cliente_id: c.id, id: lav.id, stato: 'completato' })).isError).toBe(false);
    const [dopo] = await sql`SELECT stato, to_char(completato_il, 'YYYY-MM-DD') AS completato_il FROM lavori WHERE id = ${lav.id}`;
    expect(dopo.stato).toBe('completato');
    expect(dopo.completato_il).toBe(oggiRoma); // calendario di Roma (P14)
    expect((await strumento('salva_lavoro', { cliente_id: c.id, id: lav.id, stato: 'in_corso' })).isError).toBe(false);
    const [riaperto] = await sql`SELECT stato, completato_il FROM lavori WHERE id = ${lav.id}`;
    expect(riaperto).toEqual({ stato: 'in_corso', completato_il: null });
  });
});
