// Visibili · R23 · Tranches: se le percentuali non fanno 100 la bozza non è completa; controlla_preventivo lo segnala, crea_preventivo crea solo con conferma_incompleto; senza tranches nessun problema di tranches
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
import { controllaPreventivo, CAMPI_RICHIESTI_DEFAULT } from '@/lib/preventivi';
import { McpServer, InMemoryTransport } from '@modelcontextprotocol/server';
import { Client } from '@modelcontextprotocol/client';
import { registraStrumenti } from '@/lib/mcp/tools';

type Riga = Record<string, any>;
type Tranche = { descrizione: string; percentuale: number };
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

const DESCRIZIONE_LUNGA =
  'Obiettivo: raccogliere contatti dalla campagna di primavera. Pagine: una landing con modulo, una pagina di ringraziamento. Il cliente fornisce testi, logo e foto; noi curiamo grafica, sviluppo, collegamento del modulo alla posta e pubblicazione.';
/** Bozza completa (testi lunghi e concreti, R24); `tranches` null = senza tranches. */
function bozza(mail: string, tranches: Tranche[] | null) {
  const sezioni: Record<string, any> = {
    intro: 'Grazie per la call di ieri: ecco la proposta per la landing page.',
    descrizione: DESCRIZIONE_LUNGA,
    voci: { items: [{ descrizione: 'Landing page', quantita: 1, prezzo: 800 }] },
    tempi: 'Due settimane dalla firma',
    esclusioni: ['Testi', 'Foto'],
  };
  if (tranches) sezioni.tranches = tranches;
  return {
    cliente: { nome: 'Ivo Finto', email: mail, azienda: 'Prove Snc' },
    preventivo: { oggetto: 'Landing page di prova', scadenza: traGiorni(10), iva: false, modalita_pagamento: 'Bonifico' },
    sezioni,
  };
}
const T = (...p: number[]): Tranche[] => p.map((percentuale, i) => ({ descrizione: `Rata ${i + 1}`, percentuale }));
// risposta O9: il campo è esattamente il testo di campi_richiesti
const suTranches = (lista: any[]) => (lista ?? []).filter((x) => x.campo === 'sezioni.tranches');
const righeDi = async (mail: string) => (await sql`SELECT * FROM preventivi WHERE cliente_email = ${mail}`) as Riga[];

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
beforeEach(async () => {
  sessione.valore = null;
  rete = fetchFinto();
  vi.stubGlobal('fetch', rete.f);
  await sql`DELETE FROM impostazioni WHERE chiave = 'modello_preventivo'`; // modello mai cambiato
});
afterEach(async () => {
  await finisci();
});

describe('R23 · tranches', () => {
  it('R23 #1 controlla_preventivo con tranches 50 + 50: completo, nessuna segnalazione sulle tranches', async () => {
    const r = await strumento('controlla_preventivo', bozza(`${uid('r23v')}@esempio.test`, T(50, 50)));
    expect(r.isError).toBe(false);
    expect(r.json.completo).toBe(true);
    expect(suTranches(r.json.da_migliorare)).toEqual([]);
  });

  it('R23 #2 controlla_preventivo con tranches 50 + 40 (= 90): non completo, da migliorare sulle tranches con una domanda', async () => {
    const r = await strumento('controlla_preventivo', bozza(`${uid('r23v')}@esempio.test`, T(50, 40)));
    expect(r.isError).toBe(false);
    expect(r.json.completo).toBe(false);
    const t = suTranches(r.json.da_migliorare);
    expect(t.length).toBe(1);
    expect(String(t[0].domanda).trim().length).toBeGreaterThan(0);
  });

  it('R23 #3 crea_preventivo con tranches 50 + 40: isError e nessun preventivo creato', async () => {
    const mail = `${uid('r23v')}@esempio.test`;
    const r = await strumento('crea_preventivo', { ...bozza(mail, T(50, 40)), usa_modello: false });
    expect(r.isError).toBe(true);
    expect((await righeDi(mail)).length).toBe(0);
  });

  it('R23 #4 crea_preventivo con tranches 50 + 40 e conferma_incompleto: creato, con le tranches della bozza nel meta', async () => {
    const mail = `${uid('r23v')}@esempio.test`;
    const r = await strumento('crea_preventivo', { ...bozza(mail, T(50, 40)), usa_modello: false, conferma_incompleto: true });
    expect(r.isError).toBe(false);
    const righe = await righeDi(mail);
    expect(righe.length).toBe(1);
    expect(righe[0].meta.sezioni.tranches).toEqual([
      { descrizione: 'Rata 1', percentuale: 50 },
      { descrizione: 'Rata 2', percentuale: 40 },
    ]);
  });

  it('R23 #5 controllaPreventivo senza tranches e con un modello che non le richiede: completo, nessun problema di tranches', () => {
    const campi = CAMPI_RICHIESTI_DEFAULT.filter((c) => c !== 'sezioni.tranches');
    const esito = controllaPreventivo(bozza('ivo@esempio.test', null) as any, { campi_richiesti: campi });
    expect(esito.completo).toBe(true);
    expect(suTranches(esito.da_migliorare)).toEqual([]);
    expect(suTranches(esito.mancanti)).toEqual([]);
  });

  it('R23 #15 tranches 33,3 + 33,3 + 33,4 (tolleranza 0,01): controlla dà completo e crea_preventivo crea senza conferma', async () => {
    const mail = `${uid('r23v')}@esempio.test`;
    const c = await strumento('controlla_preventivo', bozza(mail, T(33.3, 33.3, 33.4)));
    expect(c.isError).toBe(false);
    expect(c.json.completo).toBe(true);
    expect(suTranches(c.json.da_migliorare)).toEqual([]);
    const r = await strumento('crea_preventivo', { ...bozza(mail, T(33.3, 33.3, 33.4)), usa_modello: false });
    expect(r.isError).toBe(false);
    expect((await righeDi(mail)).length).toBe(1);
  });

  it('R23 #16 tranches 0 + 100: la somma fa 100 ma la tranche da 0 % è da migliorare; crea_preventivo non crea', async () => {
    const mail = `${uid('r23v')}@esempio.test`;
    const c = await strumento('controlla_preventivo', bozza(mail, T(0, 100)));
    expect(c.isError).toBe(false);
    expect(c.json.completo).toBe(false);
    expect(suTranches(c.json.da_migliorare)).toHaveLength(1);
    const r = await strumento('crea_preventivo', { ...bozza(mail, T(0, 100)), usa_modello: false });
    expect(r.isError).toBe(true);
    expect((await righeDi(mail)).length).toBe(0);
  });
});
