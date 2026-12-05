// Visibili · R21 · Scadenza: data del preventivo più la validità del modello (predefinita 15), al massimo 15 giorni, senza data vale oggi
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
import { inserisciPreventivo } from '@/lib/preventivi';

type Riga = Record<string, any>;
const sql = dbSql as unknown as Sql;

const finisci = async () => {
  while (pendenti.length) await pendenti.shift();
};
let contatore = 0;
const uid = (p: string) => `${p}${++contatore}${Math.random().toString(36).slice(2, 7)}`;
const oggiRoma = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
/** Aggiunge n giorni di calendario a una data 'AAAA-MM-GG' (solo per i casi relativi a oggi). */
const piuGiorni = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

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

/** Modello mai cambiato (riga tolta); con `validita` la si imposta con lo strumento. */
async function modello(validita?: number) {
  await sql`DELETE FROM impostazioni WHERE chiave = 'modello_preventivo'`;
  if (validita !== undefined) {
    const r = await strumento('aggiorna_modello_preventivo', { validita_giorni: validita });
    expect(r.isError).toBe(false);
  }
}
/** Chiama crea_preventivo (conferma_incompleto) e restituisce la risposta e le righe create con quell'email. */
async function crea(prev: { data?: string; scadenza?: string }, usaModello = true) {
  const mail = `${uid('r21v')}@esempio.test`;
  const r = await strumento('crea_preventivo', {
    cliente: { nome: 'Carla Finta', email: mail },
    preventivo: { oggetto: 'Prova della scadenza', ...prev },
    sezioni: { voci: { items: [{ descrizione: 'Sviluppo', quantita: 1, prezzo: 500 }] } },
    usa_modello: usaModello,
    conferma_incompleto: true,
  });
  const righe = (await sql`SELECT id, meta, to_char(scadenza, 'YYYY-MM-DD') AS s FROM preventivi WHERE cliente_email = ${mail}`) as Riga[];
  return { r, righe };
}
/** Crea con crea_preventivo (modello applicato, conferma_incompleto) e restituisce la scadenza salvata. */
async function scadenzaSalvata(prev: { data?: string; scadenza?: string }, usaModello = true) {
  const { r, righe } = await crea(prev, usaModello);
  expect(r.isError).toBe(false);
  expect(righe.length).toBe(1);
  return righe[0].s as string | null;
}
const scadenzaDb = async (id: number) =>
  ((await sql`SELECT to_char(scadenza, 'YYYY-MM-DD') AS s FROM preventivi WHERE id = ${id}`)[0] as Riga).s as string | null;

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

describe('R21 · scadenza del preventivo', () => {
  it('R21 #1 data 2027-03-01, scadenza assente, modello mai cambiato (validità 15): scadenza 2027-03-16', async () => {
    await modello();
    expect(await scadenzaSalvata({ data: '2027-03-01' })).toBe('2027-03-16');
  });

  it('R21 #2 data 2027-03-01 e scadenza 2027-04-30 (oltre 15 giorni): si salva 2027-03-16, senza errore', async () => {
    await modello();
    expect(await scadenzaSalvata({ data: '2027-03-01', scadenza: '2027-04-30' })).toBe('2027-03-16');
  });

  it('R21 #3 data 2027-03-01 e scadenza 2027-03-10 (entro 15 giorni): si salva 2027-03-10', async () => {
    await modello();
    expect(await scadenzaSalvata({ data: '2027-03-01', scadenza: '2027-03-10' })).toBe('2027-03-10');
  });

  it('R21 #4 validità del modello 7, data 2027-03-01, scadenza assente: 2027-03-08', async () => {
    await modello(7);
    expect(await scadenzaSalvata({ data: '2027-03-01' })).toBe('2027-03-08');
  });

  it('R21 #5 senza data né scadenza, modello predefinito: scadenza = oggi (calendario di Roma) più 15 giorni', async () => {
    await modello();
    const s = await scadenzaSalvata({});
    expect(s).toBe(piuGiorni(oggiRoma(), 15));
  });

  it('R21 #17 usa_modello false con il modello a validità 7: la validità è il predefinito 15 (2027-03-01 → 2027-03-16, non 2027-03-08)', async () => {
    await modello(7);
    expect(await scadenzaSalvata({ data: '2027-03-01' }, false)).toBe('2027-03-16');
  });

  it('R21 #18 scadenza prima della data del preventivo (data 2027-03-01, scadenza 2027-02-20): errore e nessun preventivo creato', async () => {
    await modello();
    const { r, righe } = await crea({ data: '2027-03-01', scadenza: '2027-02-20' });
    expect(r.isError).toBe(true);
    expect(r.testo.length).toBeGreaterThan(0);
    expect(righe.length).toBe(0);
  });

  it('R21 #19 scadenza tagliata: anche meta.preventivo.scadenza riporta 2027-03-16, uguale alla colonna', async () => {
    await modello();
    const { r, righe } = await crea({ data: '2027-03-01', scadenza: '2027-04-30' });
    expect(r.isError).toBe(false);
    expect(righe.length).toBe(1);
    expect(righe[0].s).toBe('2027-03-16');
    expect(righe[0].meta.preventivo.scadenza).toBe('2027-03-16');
  });

  it('R21 #20 inserisciPreventivo (funzione di base) con una scadenza fra 40 giorni: si salva com\'è, senza tetto (P2)', async () => {
    await modello();
    const mail = `${uid('r21i')}@esempio.test`;
    const p = (await inserisciPreventivo({
      cliente: { nome: 'Carla Finta', email: mail },
      oggetto: 'Prova della scadenza',
      voci: [{ descrizione: 'Sviluppo', quantita: 1, prezzo: 500 }],
      scadenza: piuGiorni(oggiRoma(), 40),
    })) as Riga;
    expect(await scadenzaDb(p.id)).toBe(piuGiorni(oggiRoma(), 40));
  });

  it('R21 #33 inserisciPreventivo senza scadenza: la colonna resta NULL, non data più validità (P2)', async () => {
    await modello();
    const mail = `${uid('r21i')}@esempio.test`;
    const p = (await inserisciPreventivo({
      cliente: { nome: 'Carla Finta', email: mail },
      oggetto: 'Prova senza scadenza',
      voci: [{ descrizione: 'Sviluppo', quantita: 1, prezzo: 500 }],
    })) as Riga;
    expect(await scadenzaDb(p.id)).toBe(null);
  });

  it('R21 #34 modifica_preventivo con una scadenza prima della data (data 2027-03-01, scadenza 2027-02-20): errore e la riga non cambia (P4)', async () => {
    await modello();
    const { r, righe } = await crea({ data: '2027-03-01', scadenza: '2027-03-10' });
    expect(r.isError).toBe(false);
    const id = righe[0].id as number;
    const [prima] = (await sql`SELECT * FROM preventivi WHERE id = ${id}`) as Riga[];
    const m = await strumento('modifica_preventivo', { id, preventivo: { scadenza: '2027-02-20' } });
    expect(m.isError).toBe(true);
    const [dopo] = (await sql`SELECT * FROM preventivi WHERE id = ${id}`) as Riga[];
    expect(dopo).toEqual(prima);
    expect(await scadenzaDb(id)).toBe('2027-03-10');
  });

  it('R21 #21 modifica_preventivo che porta la scadenza a 2027-04-30 su un preventivo con data 2027-03-01: la colonna diventa 2027-03-16', async () => {
    await modello();
    const { r, righe } = await crea({ data: '2027-03-01', scadenza: '2027-03-10' });
    expect(r.isError).toBe(false);
    expect(righe[0].s).toBe('2027-03-10');
    const m = await strumento('modifica_preventivo', { id: righe[0].id, preventivo: { scadenza: '2027-04-30' } });
    expect(m.isError).toBe(false);
    expect(await scadenzaDb(righe[0].id)).toBe('2027-03-16');
  });

  // Decisione Q6: una data scritta per esteso si prova a leggere; se non si legge vale il giorno di creazione (P5).
  it('R21 #35 data scritta per esteso «10 Settembre 2027», scadenza assente: 2027-09-25; data illeggibile: oggi (Roma) più 15', async () => {
    await modello();
    expect(await scadenzaSalvata({ data: '10 Settembre 2027' })).toBe('2027-09-25');
    expect(await scadenzaSalvata({ data: 'appena possibile' })).toBe(piuGiorni(oggiRoma(), 15));
  });

  // Decisione Q13: si leggono «giorno mese-per-intero anno» (con o senza maiuscola) e «gg/mm/aaaa».
  it('R21 #44 data «10 settembre 2027» (mese minuscolo) e «10/09/2027» (gg/mm/aaaa), scadenza assente: tutte e due 2027-09-25', async () => {
    await modello();
    expect(await scadenzaSalvata({ data: '10 settembre 2027' })).toBe('2027-09-25');
    expect(await scadenzaSalvata({ data: '10/09/2027' })).toBe('2027-09-25');
  });

  it('R21 #45 date che non si leggono (Q13): mese abbreviato «10 set 2027», data impossibile «32 Marzo 2027», senza giorno «Settembre 2027»: oggi (Roma) più 15, senza errore', async () => {
    await modello();
    const oggiPiu15 = piuGiorni(oggiRoma(), 15);
    expect(await scadenzaSalvata({ data: '10 set 2027' })).toBe(oggiPiu15);
    expect(await scadenzaSalvata({ data: '32 Marzo 2027' })).toBe(oggiPiu15);
    expect(await scadenzaSalvata({ data: 'Settembre 2027' })).toBe(oggiPiu15);
  });

  it('R21 #52 preventivo senza scadenza (inserisciPreventivo): modifica_preventivo dei soli tempi lascia la colonna scadenza NULL (R21 + O4, P2 · scadenza in modifica 1)', async () => {
    await modello();
    const p = (await inserisciPreventivo({
      cliente: { nome: 'Carla Finta', email: `${uid('r21m')}@esempio.test` },
      oggetto: 'Prova senza scadenza',
      voci: [{ descrizione: 'Sviluppo', quantita: 1, prezzo: 500 }],
    })) as Riga;
    expect(await scadenzaDb(p.id)).toBe(null);
    const m = await strumento('modifica_preventivo', { id: p.id, sezioni: { tempi: 'Tre settimane dalla firma' } });
    expect(m.isError).toBe(false);
    expect(await scadenzaDb(p.id)).toBe(null);
  });

  it('R21 #53 preventivo senza scadenza, modello mai cambiato: modifica_preventivo con la sola data 2027-03-01 → colonna scadenza e meta.preventivo.scadenza 2027-03-16 (R21 + O4, O8 · scadenza in modifica 3)', async () => {
    await modello();
    const p = (await inserisciPreventivo({
      cliente: { nome: 'Carla Finta', email: `${uid('r21m')}@esempio.test` },
      oggetto: 'Prova senza scadenza',
      voci: [{ descrizione: 'Sviluppo', quantita: 1, prezzo: 500 }],
    })) as Riga;
    const m = await strumento('modifica_preventivo', { id: p.id, preventivo: { data: '2027-03-01' } });
    expect(m.isError).toBe(false);
    const [r] = (await sql`SELECT to_char(scadenza, 'YYYY-MM-DD') AS s, meta FROM preventivi WHERE id = ${p.id}`) as Riga[];
    expect(r.s).toBe('2027-03-16');
    expect(r.meta?.preventivo?.scadenza).toBe('2027-03-16');
  });
});
