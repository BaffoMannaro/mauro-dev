// Visibili · R20 · Totale: somma di quantità × prezzo delle voci, senza manutenzione né IVA; alla creazione (strumento e funzione) e alla modifica delle voci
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
import { inserisciPreventivo, modificaPreventivo } from '@/lib/preventivi';
import { McpServer, InMemoryTransport } from '@modelcontextprotocol/server';
import { Client } from '@modelcontextprotocol/client';
import { registraStrumenti } from '@/lib/mcp/tools';

type Riga = Record<string, any>;
type Voce = { descrizione: string; quantita: number; prezzo: number };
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

/** Crea con lo strumento una bozza con queste voci; conferma_incompleto per non dipendere dalla completezza (R24). */
async function creaConStrumento(items: Voce[], extra: { manutenzione?: { descrizione: string; prezzo: number }; iva?: boolean } = {}) {
  const mail = `${uid('r20v')}@esempio.test`;
  const sezioni: Record<string, unknown> = { voci: { items } };
  if (extra.manutenzione) sezioni.manutenzione = extra.manutenzione;
  const r = await strumento('crea_preventivo', {
    cliente: { nome: 'Ada Finta', email: mail },
    preventivo: { oggetto: 'Prova del totale', iva: extra.iva ?? false },
    sezioni,
    usa_modello: false,
    conferma_incompleto: true,
  });
  const righe = (await sql`SELECT * FROM preventivi WHERE cliente_email = ${mail}`) as Riga[];
  return { r, righe };
}
/** Crea con la funzione, con meta coerente con le voci. */
async function creaConFunzione(items: Voce[], manutenzione?: { descrizione: string; prezzo: number }) {
  const mail = `${uid('r20f')}@esempio.test`;
  const meta = {
    cliente: { nome: 'Ada Finta', email: mail },
    preventivo: { oggetto: 'Prova del totale' },
    sezioni: manutenzione ? { voci: { items }, manutenzione } : { voci: { items } },
  };
  return (await inserisciPreventivo({
    cliente: { nome: 'Ada Finta', email: mail },
    oggetto: 'Prova del totale',
    voci: items,
    scadenza: traGiorni(10),
    meta,
  })) as Riga;
}
const totaleDb = async (id: number) => Number(((await sql`SELECT totale FROM preventivi WHERE id = ${id}`)[0] as Riga).totale);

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

describe('R20 · totale del preventivo', () => {
  it('R20 #1 crea_preventivo con voci 2 × 150 e 1 × 99,50: totale 399,50 nel database e nella risposta', async () => {
    const { r, righe } = await creaConStrumento([
      { descrizione: 'Pagina', quantita: 2, prezzo: 150 },
      { descrizione: 'Modulo contatti', quantita: 1, prezzo: 99.5 },
    ]);
    expect(r.isError).toBe(false);
    expect(righe.length).toBe(1);
    expect(Number(righe[0].totale)).toBe(399.5);
    expect(r.json.totale).toBe(399.5);
  });

  it('R20 #2 crea_preventivo con voce 1 × 1000 e manutenzione 300: totale 1000 (la manutenzione non entra)', async () => {
    const { r, righe } = await creaConStrumento([{ descrizione: 'Sito', quantita: 1, prezzo: 1000 }], {
      manutenzione: { descrizione: 'Manutenzione annuale', prezzo: 300 },
    });
    expect(r.isError).toBe(false);
    expect(righe.length).toBe(1);
    expect(Number(righe[0].totale)).toBe(1000);
  });

  it('R20 #3 crea_preventivo con voci 3 × 33,33: totale 99,99', async () => {
    const { r, righe } = await creaConStrumento([{ descrizione: 'Banner', quantita: 3, prezzo: 33.33 }]);
    expect(r.isError).toBe(false);
    expect(righe.length).toBe(1);
    expect(Number(righe[0].totale)).toBe(99.99);
  });

  it('R20 #4 inserisciPreventivo con voci 2 × 150 e 1 × 99,50 e manutenzione 300 nel meta: totale 399,50', async () => {
    const p = await creaConFunzione(
      [
        { descrizione: 'Pagina', quantita: 2, prezzo: 150 },
        { descrizione: 'Modulo contatti', quantita: 1, prezzo: 99.5 },
      ],
      { descrizione: 'Manutenzione annuale', prezzo: 300 }
    );
    expect(Number(p.totale)).toBe(399.5);
    expect(await totaleDb(p.id)).toBe(399.5);
  });

  it('R20 #5 modifica_preventivo che cambia le voci da 1 × 1000 a 3 × 33,33: il totale si ricalcola a 99,99', async () => {
    const p = await creaConFunzione([{ descrizione: 'Sito', quantita: 1, prezzo: 1000 }]);
    expect(await totaleDb(p.id)).toBe(1000);
    const r = await strumento('modifica_preventivo', { id: p.id, sezioni: { voci: { items: [{ descrizione: 'Banner', quantita: 3, prezzo: 33.33 }] } } });
    expect(r.isError).toBe(false);
    expect(await totaleDb(p.id)).toBe(99.99);
    expect(r.json.totale).toBe(99.99);
  });

  it('R20 #6 modificaPreventivo (funzione) con voci 2 × 150 e 1 × 99,50 su un preventivo da 1000: totale 399,50', async () => {
    const p = await creaConFunzione([{ descrizione: 'Sito', quantita: 1, prezzo: 1000 }]);
    const riga = await modificaPreventivo(p.id, {
      sezioni: {
        voci: {
          items: [
            { descrizione: 'Pagina', quantita: 2, prezzo: 150 },
            { descrizione: 'Modulo contatti', quantita: 1, prezzo: 99.5 },
          ],
        },
      },
    });
    expect(Number(riga.totale)).toBe(399.5);
    expect(await totaleDb(p.id)).toBe(399.5);
  });

  it('R20 #7 modifica_preventivo che cambia solo i tempi: il totale resta 399,50', async () => {
    const p = await creaConFunzione([
      { descrizione: 'Pagina', quantita: 2, prezzo: 150 },
      { descrizione: 'Modulo contatti', quantita: 1, prezzo: 99.5 },
    ]);
    const r = await strumento('modifica_preventivo', { id: p.id, sezioni: { tempi: 'Tre settimane dalla firma' } });
    expect(r.isError).toBe(false);
    expect(await totaleDb(p.id)).toBe(399.5);
  });

  it('R20 #18 crea_preventivo con tre voci da 1 × 0,333: totale 1,00 (si arrotonda una volta sola il totale, non ogni voce: 0,99 è sbagliato)', async () => {
    const { r, righe } = await creaConStrumento([
      { descrizione: 'Terzo A', quantita: 1, prezzo: 0.333 },
      { descrizione: 'Terzo B', quantita: 1, prezzo: 0.333 },
      { descrizione: 'Terzo C', quantita: 1, prezzo: 0.333 },
    ]);
    expect(r.isError).toBe(false);
    expect(righe.length).toBe(1);
    expect(Number(righe[0].totale)).toBe(1);
  });

  it('R20 #19 crea_preventivo con uno sconto: 1 × 1000 e 1 × −100 → totale 900', async () => {
    const { r, righe } = await creaConStrumento([
      { descrizione: 'Sito', quantita: 1, prezzo: 1000 },
      { descrizione: 'Sconto fedeltà', quantita: 1, prezzo: -100 },
    ]);
    expect(r.isError).toBe(false);
    expect(righe.length).toBe(1);
    expect(Number(righe[0].totale)).toBe(900);
  });

  it('R20 #20 crea_preventivo con un totale finale negativo (1 × 100 e 1 × −200): errore e nessun preventivo creato', async () => {
    const { r, righe } = await creaConStrumento([
      { descrizione: 'Pagina', quantita: 1, prezzo: 100 },
      { descrizione: 'Sconto troppo grande', quantita: 1, prezzo: -200 },
    ]);
    expect(r.isError).toBe(true);
    expect(righe.length).toBe(0);
  });
});
