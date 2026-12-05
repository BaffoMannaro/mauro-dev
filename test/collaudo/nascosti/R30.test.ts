// Nascosti · R30 · Stato derivato dai pagamenti: centesimi, superamenti, serie di pagamenti, argomenti fuori schema, eliminazioni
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

// ── Aiuti ──
const finisci = async () => {
  while (pendenti.length) await pendenti.shift();
};
let contatore = 0;
const uid = (p: string) => `${p}${++contatore}${Math.random().toString(36).slice(2, 7)}`;
let numeri = 400;
const nuovoNumero = () => String(++numeri);
const cent = (x: unknown) => Math.round(Number(x) * 100);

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
    preventivi: await sql`SELECT * FROM preventivi ORDER BY id`,
    fatture: await sql`SELECT * FROM fatture ORDER BY id`,
    intestatari: await sql`SELECT * FROM intestatari ORDER BY id`,
    pagamenti_fattura: await sql`SELECT * FROM pagamenti_fattura ORDER BY id`,
  };
}
async function nuovaFattura(importo: number, data = '2032-01-15') {
  const [f] = await sql`
    INSERT INTO fatture (numero, anno, importo, imponibile, data, stato, cliente_nome, cliente_piva)
    VALUES (${nuovoNumero()}, ${Number(data.slice(0, 4))}, ${importo}, ${importo}, ${data}, 'da_pagare', ${uid('Societa Finta ')}, '09876543210')
    RETURNING *`;
  return f as Riga;
}
const pagamentiDi = async (fatturaId: number) =>
  (await sql`SELECT id, to_char(data, 'YYYY-MM-DD') AS data, importo, metodo, nota FROM pagamenti_fattura WHERE fattura_id = ${fatturaId} ORDER BY id`) as Riga[];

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

describe('R30 · stato derivato dai pagamenti (casi nascosti)', () => {
  it('R30 #8 totale 100,10: 100,09 lascia 0,01 di residuo; 0,02 è rifiutato col residuo nel messaggio; 0,01 chiude il saldo', async () => {
    const f = await nuovaFattura(100.1);
    const r1 = await strumento('registra_pagamento', { fattura_id: f.id, importo: 100.09, data: '2027-04-01' });
    expect(r1.json.stato).toBe('parziale');
    expect(cent(r1.json.residuo)).toBe(1);
    const prima = await fotografia();
    const r2 = await strumento('registra_pagamento', { fattura_id: f.id, importo: 0.02, data: '2027-04-02' });
    expect(r2.isError).toBe(true);
    expect(r2.testo).toMatch(/0[.,]01/);
    expect(await fotografia()).toEqual(prima);
    const r3 = await strumento('registra_pagamento', { fattura_id: f.id, importo: 0.01, data: '2027-04-03' });
    expect(r3.isError).toBe(false);
    expect(r3.json.stato).toBe('pagata');
    expect(r3.json.pagata_il).toBe('2027-04-03');
    expect(cent(r3.json.residuo)).toBe(0);
    expect((await pagamentiDi(f.id)).map((p) => Number(p.importo))).toEqual([10009, 1]);
  });

  it('R30 #9 totale 0,30 pagato con 0,10 e 0,20: il secondo pagamento non supera il totale e la fattura è pagata', async () => {
    const f = await nuovaFattura(0.3);
    await strumento('registra_pagamento', { fattura_id: f.id, importo: 0.1, data: '2027-05-01' });
    const r = await strumento('registra_pagamento', { fattura_id: f.id, importo: 0.2, data: '2027-05-02' });
    expect(r.isError).toBe(false);
    expect(r.json.stato).toBe('pagata');
    expect(cent(r.json.incassato)).toBe(30);
    expect(cent(r.json.residuo)).toBe(0);
    expect((await pagamentiDi(f.id)).map((p) => Number(p.importo))).toEqual([10, 20]);
  });

  it('R30 #10 un primo pagamento già oltre il totale (1040,01 su 1040) è rifiutato con il residuo 1040 e non si salva', async () => {
    const f = await nuovaFattura(1040);
    const prima = await fotografia();
    const r = await strumento('registra_pagamento', { fattura_id: f.id, importo: 1040.01, data: '2027-01-10' });
    expect(r.isError).toBe(true);
    expect(r.testo).toMatch(/1[.]?040/);
    expect(await fotografia()).toEqual(prima);
  });

  it('R30 #11 eliminando il pagamento da 400 (e non quello da 640) di una fattura pagata: parziale, incassato 640, residuo 400, pagata_il vuota', async () => {
    const f = await nuovaFattura(1040);
    const r1 = await strumento('registra_pagamento', { fattura_id: f.id, importo: 400, data: '2027-01-10' });
    await strumento('registra_pagamento', { fattura_id: f.id, importo: 640, data: '2027-02-05' });
    const id400 = r1.json.pagamenti[0].id;
    const r = await strumento('elimina_pagamento', { pagamento_id: id400 });
    expect(r.isError).toBe(false);
    expect(r.json.stato).toBe('parziale');
    expect(cent(r.json.incassato)).toBe(64000);
    expect(cent(r.json.residuo)).toBe(40000);
    expect(r.json.pagata_il).toBeNull();
    expect((await pagamentiDi(f.id)).map((p) => [p.data, Number(p.importo)])).toEqual([['2027-02-05', 64000]]);
  });

  it('R30 #12 serie di cinque pagamenti su 250: dopo ognuno stato, incassato e residuo attesi, e incassato + residuo = totale', async () => {
    const f = await nuovaFattura(250);
    const passi = [
      { importo: 50, data: '2027-06-01', incassato: 5000, residuo: 20000, stato: 'parziale' },
      { importo: 0.5, data: '2027-06-02', incassato: 5050, residuo: 19950, stato: 'parziale' },
      { importo: 99.5, data: '2027-06-03', incassato: 15000, residuo: 10000, stato: 'parziale' },
      { importo: 99.99, data: '2027-06-04', incassato: 24999, residuo: 1, stato: 'parziale' },
      { importo: 0.01, data: '2027-06-05', incassato: 25000, residuo: 0, stato: 'pagata' },
    ];
    for (const [i, p] of passi.entries()) {
      const r = await strumento('registra_pagamento', { fattura_id: f.id, importo: p.importo, data: p.data });
      expect(r.isError).toBe(false);
      expect(r.json.stato).toBe(p.stato);
      expect(cent(r.json.incassato)).toBe(p.incassato);
      expect(cent(r.json.residuo)).toBe(p.residuo);
      expect(cent(r.json.incassato) + cent(r.json.residuo)).toBe(25000);
      expect(r.json.pagamenti).toHaveLength(i + 1);
      expect(r.json.pagata_il).toBe(p.stato === 'pagata' ? '2027-06-05' : null);
    }
  });

  it('R30 #13 i pagamenti di una fattura non contano per un\'altra', async () => {
    const a = await nuovaFattura(300);
    const b = await nuovaFattura(300);
    await strumento('registra_pagamento', { fattura_id: a.id, importo: 250, data: '2027-07-01' });
    const r = await strumento('registra_pagamento', { fattura_id: b.id, importo: 100, data: '2027-07-02' });
    expect(r.json.stato).toBe('parziale');
    expect(cent(r.json.incassato)).toBe(10000);
    expect(cent(r.json.residuo)).toBe(20000);
    expect(r.json.pagamenti).toHaveLength(1);
    expect(await pagamentiDi(a.id)).toHaveLength(1);
  });

  it('R30 #14 importo 0 o negativo: la chiamata non riesce e nulla cambia', async () => {
    const f = await nuovaFattura(100);
    const prima = await fotografia();
    expect(await nonRiesce('registra_pagamento', { fattura_id: f.id, importo: 0, data: '2027-01-10' })).toBe(true);
    expect(await nonRiesce('registra_pagamento', { fattura_id: f.id, importo: -5, data: '2027-01-10' })).toBe(true);
    expect(await fotografia()).toEqual(prima);
  });

  it('R30 #15 data in formato sbagliato, metodo di 61 caratteri, nota di 301 caratteri, importo stringa: la chiamata non riesce e nulla cambia', async () => {
    const f = await nuovaFattura(100);
    const prima = await fotografia();
    expect(await nonRiesce('registra_pagamento', { fattura_id: f.id, importo: 10, data: '10/01/2027' })).toBe(true);
    expect(await nonRiesce('registra_pagamento', { fattura_id: f.id, importo: 10, data: '2027-1-5' })).toBe(true);
    expect(await nonRiesce('registra_pagamento', { fattura_id: f.id, importo: 10, data: '2027-01-10', metodo: 'm'.repeat(61) })).toBe(true);
    expect(await nonRiesce('registra_pagamento', { fattura_id: f.id, importo: 10, data: '2027-01-10', nota: 'n'.repeat(301) })).toBe(true);
    expect(await nonRiesce('registra_pagamento', { fattura_id: f.id, importo: '10', data: '2027-01-10' })).toBe(true);
    expect(await fotografia()).toEqual(prima);
  });

  it('R30 #16 metodo di 60 caratteri e nota di 300 sono ammessi e si salvano', async () => {
    const f = await nuovaFattura(100);
    const metodo = 'b'.repeat(60);
    const nota = 'c'.repeat(300);
    const r = await strumento('registra_pagamento', { fattura_id: f.id, importo: 10, data: '2027-01-10', metodo, nota });
    expect(r.isError).toBe(false);
    const [p] = await pagamentiDi(f.id);
    expect(p.metodo).toBe(metodo);
    expect(p.nota).toBe(nota);
    expect(Number(p.importo)).toBe(1000);
  });

  it('R30 #17 elimina_pagamento con un id che non esiste: errore e nulla cambia', async () => {
    const f = await nuovaFattura(100);
    await strumento('registra_pagamento', { fattura_id: f.id, importo: 10, data: '2027-01-10' });
    const prima = await fotografia();
    const r = await strumento('elimina_pagamento', { pagamento_id: 999999 });
    expect(r.isError).toBe(true);
    expect(r.testo.trim().length).toBeGreaterThan(0);
    expect(await fotografia()).toEqual(prima);
  });

  it('R30 #18 eliminati tutti i pagamenti di una fattura pagata: da_pagare, incassato 0, residuo uguale al totale', async () => {
    const f = await nuovaFattura(200);
    const r1 = await strumento('registra_pagamento', { fattura_id: f.id, importo: 120, data: '2027-08-01' });
    const r2 = await strumento('registra_pagamento', { fattura_id: f.id, importo: 80, data: '2027-08-02' });
    expect(r2.json.stato).toBe('pagata');
    await strumento('elimina_pagamento', { pagamento_id: r1.json.pagamenti[0].id });
    const r = await strumento('elimina_pagamento', { pagamento_id: r2.json.pagamenti.find((p: any) => cent(p.importo) === 8000).id });
    expect(r.json.stato).toBe('da_pagare');
    expect(cent(r.json.incassato)).toBe(0);
    expect(cent(r.json.residuo)).toBe(20000);
    expect(r.json.pagata_il).toBeNull();
    expect(await pagamentiDi(f.id)).toEqual([]);
  });

  it('R30 #19 lo stesso pagamento eliminato due volte: la seconda volta è un errore e nulla cambia', async () => {
    const f = await nuovaFattura(100);
    const r1 = await strumento('registra_pagamento', { fattura_id: f.id, importo: 30, data: '2027-01-10' });
    const pid = r1.json.pagamenti[0].id;
    expect((await strumento('elimina_pagamento', { pagamento_id: pid })).isError).toBe(false);
    const prima = await fotografia();
    const r = await strumento('elimina_pagamento', { pagamento_id: pid });
    expect(r.isError).toBe(true);
    expect(await fotografia()).toEqual(prima);
  });

  it('R30 #20 tolto il pagamento che chiudeva il saldo, un nuovo saldo del 2027-03-01 porta pagata_il a quella data', async () => {
    const f = await nuovaFattura(1040);
    await strumento('registra_pagamento', { fattura_id: f.id, importo: 400, data: '2027-01-10' });
    const r2 = await strumento('registra_pagamento', { fattura_id: f.id, importo: 640, data: '2027-02-05' });
    const id640 = r2.json.pagamenti.find((p: any) => cent(p.importo) === 64000).id;
    await strumento('elimina_pagamento', { pagamento_id: id640 });
    const r = await strumento('registra_pagamento', { fattura_id: f.id, importo: 640, data: '2027-03-01' });
    expect(r.json.stato).toBe('pagata');
    expect(r.json.pagata_il).toBe('2027-03-01');
    expect(cent(r.json.incassato)).toBe(104000);
  });

  it('R30 #21 fattura_id mancante o non intero: la chiamata non riesce e nulla cambia', async () => {
    const prima = await fotografia();
    expect(await nonRiesce('registra_pagamento', { importo: 10, data: '2027-01-10' })).toBe(true);
    expect(await nonRiesce('registra_pagamento', { fattura_id: 1.5, importo: 10, data: '2027-01-10' })).toBe(true);
    expect(await nonRiesce('elimina_pagamento', {})).toBe(true);
    expect(await fotografia()).toEqual(prima);
  });

  it('R30 #22 tre pagamenti registrati in ordine diverso dalla data: pagata_il è la data in cui la somma arriva al totale, non quella dell\'ultimo registrato', async () => {
    const f = await nuovaFattura(1000);
    await strumento('registra_pagamento', { fattura_id: f.id, importo: 200, data: '2033-03-10' });
    await strumento('registra_pagamento', { fattura_id: f.id, importo: 500, data: '2033-01-05' });
    const r = await strumento('registra_pagamento', { fattura_id: f.id, importo: 300, data: '2033-02-20' });
    expect(r.json.stato).toBe('pagata');
    expect(r.json.pagata_il).toBe('2033-03-10');
    const [riga] = await sql`SELECT stato, to_char(pagata_il, 'YYYY-MM-DD') AS pagata_il FROM fatture WHERE id = ${f.id}`;
    expect(riga.stato).toBe('pagata');
    expect(riga.pagata_il).toBe('2033-03-10');
  });

  it('R30 #23 eliminando il pagamento con la data più tarda di una fattura pagata e risaldando con una data più vecchia, pagata_il segue il nuovo ordine di data', async () => {
    const f = await nuovaFattura(1000);
    await strumento('registra_pagamento', { fattura_id: f.id, importo: 600, data: '2033-04-01' });
    const r2 = await strumento('registra_pagamento', { fattura_id: f.id, importo: 400, data: '2033-06-01' });
    expect(r2.json.pagata_il).toBe('2033-06-01');
    const id400 = r2.json.pagamenti.find((p: any) => cent(p.importo) === 40000).id;
    await strumento('elimina_pagamento', { pagamento_id: id400 });
    const r3 = await strumento('registra_pagamento', { fattura_id: f.id, importo: 400, data: '2033-02-01' });
    expect(r3.json.pagata_il).toBe('2033-04-01');
    const [riga] = await sql`SELECT to_char(pagata_il, 'YYYY-MM-DD') AS pagata_il FROM fatture WHERE id = ${f.id}`;
    expect(riga.pagata_il).toBe('2033-04-01');
  });

  it('R30 #24 un pagamento con data futura è ammesso e si salva con quella data (risposta O28)', async () => {
    const f = await nuovaFattura(500, '2032-02-01');
    const futura = new Date(Date.now() + 400 * 86400000).toISOString().slice(0, 10);
    const r = await strumento('registra_pagamento', { fattura_id: f.id, importo: 100, data: futura });
    expect(r.isError).toBe(false);
    expect(r.json.stato).toBe('parziale');
    expect((await pagamentiDi(f.id)).map((p) => [p.data, Number(p.importo)])).toEqual([[futura, 10000]]);
  });

  it('R30 #25 un pagamento con data precedente alla data della fattura è ammesso e chiude il saldo con quella data (risposta O28)', async () => {
    const f = await nuovaFattura(500, '2032-06-15');
    const r = await strumento('registra_pagamento', { fattura_id: f.id, importo: 500, data: '2032-01-03' });
    expect(r.isError).toBe(false);
    expect(r.json.stato).toBe('pagata');
    expect(r.json.pagata_il).toBe('2032-01-03');
    expect((await pagamentiDi(f.id)).map((p) => [p.data, Number(p.importo)])).toEqual([['2032-01-03', 50000]]);
  });

  it('R30 #26 dopo aver tolto tutti i pagamenti le colonne del database tornano da_pagare e pagata_il NULL (risposta O27)', async () => {
    const f = await nuovaFattura(300);
    const r = await strumento('registra_pagamento', { fattura_id: f.id, importo: 300, data: '2032-07-07' });
    const [a] = await sql`SELECT stato, to_char(pagata_il, 'YYYY-MM-DD') AS pagata_il FROM fatture WHERE id = ${f.id}`;
    expect(a).toEqual({ stato: 'pagata', pagata_il: '2032-07-07' });
    await strumento('elimina_pagamento', { pagamento_id: r.json.pagamenti[0].id });
    const [b] = await sql`SELECT stato, pagata_il FROM fatture WHERE id = ${f.id}`;
    expect(b).toEqual({ stato: 'da_pagare', pagata_il: null });
  });
});
