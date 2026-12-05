// Nascosti · R21 · Scadenza: bordo 15/16 giorni, validità 1 e 7 contro il tetto di 15, cambio di mese, di anno e febbraio bisestile, senza data con scadenza indicata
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
import { inserisciPreventivo, modificaPreventivo } from '@/lib/preventivi';

type Riga = Record<string, any>;
const sql = dbSql as unknown as Sql;

const finisci = async () => {
  while (pendenti.length) await pendenti.shift();
};
let contatore = 0;
const uid = (p: string) => `${p}${++contatore}${Math.random().toString(36).slice(2, 7)}`;
const oggiRoma = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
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

async function modello(validita?: number) {
  await sql`DELETE FROM impostazioni WHERE chiave = 'modello_preventivo'`;
  if (validita !== undefined) {
    const r = await strumento('aggiorna_modello_preventivo', { validita_giorni: validita });
    expect(r.isError).toBe(false);
  }
}
async function crea(prev: { data?: string; scadenza?: string }, usaModello = true) {
  const mail = `${uid('r21n')}@esempio.test`;
  const r = await strumento('crea_preventivo', {
    cliente: { nome: 'Dora Finta', email: mail },
    preventivo: { oggetto: 'Prova della scadenza', ...prev },
    sezioni: { voci: { items: [{ descrizione: 'Sviluppo', quantita: 1, prezzo: 500 }] } },
    usa_modello: usaModello,
    conferma_incompleto: true,
  });
  const righe = (await sql`SELECT id, meta, to_char(scadenza, 'YYYY-MM-DD') AS s FROM preventivi WHERE cliente_email = ${mail}`) as Riga[];
  return { r, righe };
}
async function scadenzaSalvata(prev: { data?: string; scadenza?: string }, usaModello = true) {
  const { r, righe } = await crea(prev, usaModello);
  expect(r.isError).toBe(false);
  expect(righe.length).toBe(1);
  return righe[0].s as string | null;
}
const scadenzaDb = async (id: number) =>
  ((await sql`SELECT to_char(scadenza, 'YYYY-MM-DD') AS s FROM preventivi WHERE id = ${id}`)[0] as Riga).s as string | null;
const riga = async (id: number) => (await sql`SELECT * FROM preventivi WHERE id = ${id}`)[0] as Riga;
const quantiPreventivi = async () => Number(((await sql`SELECT COUNT(*)::int AS n FROM preventivi`)[0] as Riga).n);
async function inserisci(scadenza: string) {
  const mail = `${uid('r21i')}@esempio.test`;
  return (await inserisciPreventivo({
    cliente: { nome: 'Dora Finta', email: mail },
    oggetto: 'Prova della scadenza',
    voci: [{ descrizione: 'Sviluppo', quantita: 1, prezzo: 500 }],
    scadenza,
  })) as Riga;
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

describe('R21 · scadenza del preventivo (casi nascosti)', () => {
  it('R21 #6 scadenza esattamente 15 giorni dopo la data (2027-03-16): si salva quella', async () => {
    await modello();
    expect(await scadenzaSalvata({ data: '2027-03-01', scadenza: '2027-03-16' })).toBe('2027-03-16');
  });

  it('R21 #7 scadenza 16 giorni dopo la data (2027-03-17): si salva 2027-03-16', async () => {
    await modello();
    expect(await scadenzaSalvata({ data: '2027-03-01', scadenza: '2027-03-17' })).toBe('2027-03-16');
  });

  it('R21 #8 validità del modello 1, data 2027-03-01, scadenza assente: 2027-03-02', async () => {
    await modello(1);
    expect(await scadenzaSalvata({ data: '2027-03-01' })).toBe('2027-03-02');
  });

  it('R21 #9 cambio di anno: data 2027-12-20, validità 15, scadenza assente → 2028-01-04', async () => {
    await modello(15);
    expect(await scadenzaSalvata({ data: '2027-12-20' })).toBe('2028-01-04');
  });

  it('R21 #10 febbraio: 2027-02-20 → 2027-03-07 (28 giorni), 2028-02-20 → 2028-03-06 (bisestile)', async () => {
    await modello();
    expect(await scadenzaSalvata({ data: '2027-02-20' })).toBe('2027-03-07');
    expect(await scadenzaSalvata({ data: '2028-02-20' })).toBe('2028-03-06');
  });

  it('R21 #11 validità 7 e scadenza 10 giorni dopo la data (2027-03-11): il tetto è 15, non la validità → 2027-03-11', async () => {
    await modello(7);
    expect(await scadenzaSalvata({ data: '2027-03-01', scadenza: '2027-03-11' })).toBe('2027-03-11');
  });

  it('R21 #12 validità 7 e scadenza 2027-05-01: si taglia a data più 15 (2027-03-16), non a data più 7', async () => {
    await modello(7);
    expect(await scadenzaSalvata({ data: '2027-03-01', scadenza: '2027-05-01' })).toBe('2027-03-16');
  });

  it('R21 #13 scadenza uguale alla data (2027-03-01): entro i 15 giorni, si salva quella', async () => {
    await modello();
    expect(await scadenzaSalvata({ data: '2027-03-01', scadenza: '2027-03-01' })).toBe('2027-03-01');
  });

  it('R21 #14 senza data e con scadenza fra 40 giorni: si salva oggi (calendario di Roma) più 15', async () => {
    await modello();
    const s = await scadenzaSalvata({ scadenza: piuGiorni(oggiRoma(), 40) });
    expect(s).toBe(piuGiorni(oggiRoma(), 15));
  });

  it('R21 #15 senza data e con scadenza fra 5 giorni (Roma): entro i 15, si salva quella', async () => {
    await modello();
    const scad = piuGiorni(oggiRoma(), 5);
    expect(await scadenzaSalvata({ scadenza: scad })).toBe(scad);
  });

  it('R21 #16 ciclo di scadenze per la data 2027-03-01 con i valori attesi scritti a mano', async () => {
    await modello();
    const casi: [string, string][] = [
      ['2027-03-02', '2027-03-02'],
      ['2027-03-15', '2027-03-15'],
      ['2027-03-16', '2027-03-16'],
      ['2027-03-17', '2027-03-16'],
      ['2027-03-31', '2027-03-16'],
      ['2027-12-31', '2027-03-16'],
      ['2030-01-01', '2027-03-16'],
    ];
    for (const [scadenza, atteso] of casi) {
      expect({ scadenza, salvata: await scadenzaSalvata({ data: '2027-03-01', scadenza }) }).toEqual({ scadenza, salvata: atteso });
    }
  });

  it('R21 #22 usa_modello false con il modello a validità 1: senza scadenza vale 15 (2027-03-01 → 2027-03-16, non 2027-03-02)', async () => {
    await modello(1);
    expect(await scadenzaSalvata({ data: '2027-03-01' }, false)).toBe('2027-03-16');
  });

  it('R21 #23 usa_modello false: il tetto vale lo stesso (2027-04-30 → 2027-03-16) e una scadenza entro i 15 resta (2027-03-05)', async () => {
    await modello(7);
    expect(await scadenzaSalvata({ data: '2027-03-01', scadenza: '2027-04-30' }, false)).toBe('2027-03-16');
    expect(await scadenzaSalvata({ data: '2027-03-01', scadenza: '2027-03-05' }, false)).toBe('2027-03-05');
  });

  it('R21 #24 scadenza un giorno prima della data (2027-02-28 su 2027-03-01), anche con usa_modello false: errore e nessuna riga nuova', async () => {
    await modello();
    const prima = await quantiPreventivi();
    const a = await crea({ data: '2027-03-01', scadenza: '2027-02-28' });
    expect(a.r.isError).toBe(true);
    expect(a.righe.length).toBe(0);
    const b = await crea({ data: '2027-03-01', scadenza: '2026-12-31' }, false);
    expect(b.r.isError).toBe(true);
    expect(b.righe.length).toBe(0);
    expect(await quantiPreventivi()).toBe(prima);
  });

  it('R21 #25 senza data e con scadenza ieri (Roma): la data è oggi, la scadenza è prima → errore e nessuna riga', async () => {
    await modello();
    const { r, righe } = await crea({ scadenza: piuGiorni(oggiRoma(), -1) });
    expect(r.isError).toBe(true);
    expect(righe.length).toBe(0);
  });

  it('R21 #26 meta.preventivo.scadenza uguale alla colonna in ogni taglio (ciclo con valori scritti a mano)', async () => {
    await modello();
    const casi: [string, string][] = [
      ['2027-03-17', '2027-03-16'],
      ['2027-04-30', '2027-03-16'],
      ['2031-06-01', '2027-03-16'],
    ];
    for (const [scadenza, atteso] of casi) {
      const { r, righe } = await crea({ data: '2027-03-01', scadenza });
      expect(r.isError).toBe(false);
      expect({ scadenza, colonna: righe[0].s, meta: righe[0].meta?.preventivo?.scadenza }).toEqual({ scadenza, colonna: atteso, meta: atteso });
    }
  });

  it('R21 #27 inserisciPreventivo non ha tetto (P2): scadenza fra 15, 16 e 1 giorni si salva com\'è', async () => {
    await modello();
    const p15 = await inserisci(piuGiorni(oggiRoma(), 15));
    expect(await scadenzaDb(p15.id)).toBe(piuGiorni(oggiRoma(), 15));
    const p16 = await inserisci(piuGiorni(oggiRoma(), 16));
    expect(await scadenzaDb(p16.id)).toBe(piuGiorni(oggiRoma(), 16));
    const p1 = await inserisci(piuGiorni(oggiRoma(), 1));
    expect(await scadenzaDb(p1.id)).toBe(piuGiorni(oggiRoma(), 1));
  });

  it('R21 #28 inserisciPreventivo con una scadenza fra 400 giorni e il modello a validità 7: si salva fra 400 giorni (P2)', async () => {
    await modello(7);
    const p = await inserisci(piuGiorni(oggiRoma(), 400));
    expect(await scadenzaDb(p.id)).toBe(piuGiorni(oggiRoma(), 400));
  });

  it('R21 #35 inserisciPreventivo con una scadenza già passata (ieri e 2020-01-15): si salva com\'è, senza errore (P2, P3)', async () => {
    await modello();
    const ieri = piuGiorni(oggiRoma(), -1);
    const a = await inserisci(ieri);
    expect(await scadenzaDb(a.id)).toBe(ieri);
    const b = await inserisci('2020-01-15');
    expect(await scadenzaDb(b.id)).toBe('2020-01-15');
  });

  it('R21 #36 inserisciPreventivo con scadenza null, anche con il modello a validità 7: la colonna resta NULL (P2)', async () => {
    await modello(7);
    const mail = `${uid('r21i')}@esempio.test`;
    const p = (await inserisciPreventivo({
      cliente: { nome: 'Dora Finta', email: mail },
      oggetto: 'Prova senza scadenza',
      voci: [{ descrizione: 'Sviluppo', quantita: 1, prezzo: 500 }],
      scadenza: null,
    })) as Riga;
    expect(await scadenzaDb(p.id)).toBe(null);
  });

  it('R21 #37 modifica_preventivo che sposta la data dopo la scadenza attuale (data 2027-03-20, scadenza 2027-03-05): errore e la riga non cambia (P4)', async () => {
    await modello();
    const { righe } = await crea({ data: '2027-03-01', scadenza: '2027-03-05' });
    const id = righe[0].id as number;
    const prima = await riga(id);
    const m = await strumento('modifica_preventivo', { id, preventivo: { data: '2027-03-20' } });
    expect(m.isError).toBe(true);
    expect(await riga(id)).toEqual(prima);
  });

  it('R21 #38 modificaPreventivo (funzione) con una scadenza un giorno prima della data: Promise rifiutata e la riga non cambia (P4)', async () => {
    await modello();
    const { righe } = await crea({ data: '2027-03-01', scadenza: '2027-03-10' });
    const id = righe[0].id as number;
    const prima = await riga(id);
    let rifiutata = false;
    try {
      await modificaPreventivo(id, { preventivo: { scadenza: '2027-02-28' } });
    } catch {
      rifiutata = true;
    }
    expect(rifiutata).toBe(true);
    expect(await riga(id)).toEqual(prima);
  });

  it('R21 #39 modifica_preventivo con data e scadenza incoerenti nella stessa chiamata (data 2027-04-10, scadenza 2027-04-01): errore, nulla cambia (P4)', async () => {
    await modello();
    const { righe } = await crea({ data: '2027-03-01', scadenza: '2027-03-10' });
    const id = righe[0].id as number;
    const prima = await riga(id);
    const m = await strumento('modifica_preventivo', { id, preventivo: { data: '2027-04-10', scadenza: '2027-04-01' } });
    expect(m.isError).toBe(true);
    expect(await riga(id)).toEqual(prima);
  });

  it('R21 #40 preventivo senza meta.preventivo.data (creato con inserisciPreventivo oggi): in modifica la data è il giorno di creazione a Roma, scadenza fra 40 giorni → oggi più 15 (P5)', async () => {
    await modello();
    const p = await inserisci(piuGiorni(oggiRoma(), 3));
    const m = await strumento('modifica_preventivo', { id: p.id, preventivo: { scadenza: piuGiorni(oggiRoma(), 40) } });
    expect(m.isError).toBe(false);
    expect(await scadenzaDb(p.id)).toBe(piuGiorni(oggiRoma(), 15));
  });

  it('R21 #29 modificaPreventivo (funzione) con preventivo.scadenza: 2027-05-01 diventa 2027-03-16, poi 2027-03-12 resta', async () => {
    await modello();
    const { righe } = await crea({ data: '2027-03-01', scadenza: '2027-03-10' });
    const id = righe[0].id as number;
    await modificaPreventivo(id, { preventivo: { scadenza: '2027-05-01' } });
    expect(await scadenzaDb(id)).toBe('2027-03-16');
    await modificaPreventivo(id, { preventivo: { scadenza: '2027-03-12' } });
    expect(await scadenzaDb(id)).toBe('2027-03-12');
  });

  it('R21 #30 modifica_preventivo che anticipa la data a 2027-02-01 con la scadenza 2027-03-10: la colonna si taglia a 2027-02-16', async () => {
    await modello();
    const { righe } = await crea({ data: '2027-03-01', scadenza: '2027-03-10' });
    const m = await strumento('modifica_preventivo', { id: righe[0].id, preventivo: { data: '2027-02-01' } });
    expect(m.isError).toBe(false);
    expect(await scadenzaDb(righe[0].id)).toBe('2027-02-16');
  });

  it('R21 #32 modifica_preventivo che non tocca data né scadenza (solo i tempi): la scadenza resta 2027-03-10', async () => {
    await modello();
    const { righe } = await crea({ data: '2027-03-01', scadenza: '2027-03-10' });
    const m = await strumento('modifica_preventivo', { id: righe[0].id, sezioni: { tempi: 'Quattro settimane dalla firma' } });
    expect(m.isError).toBe(false);
    expect(await scadenzaDb(righe[0].id)).toBe('2027-03-10');
  });

  // Decisione Q6: la data del preventivo scritta per esteso si prova a leggere; se non si legge vale il giorno di creazione (P5).
  it('R21 #41 date per esteso ai cambi di mese e di anno: «28 Febbraio 2027» → 2027-03-15; «20 Dicembre 2027» → 2028-01-04; «1 Gennaio 2028» con validità 7 → 2028-01-08', async () => {
    await modello();
    expect(await scadenzaSalvata({ data: '28 Febbraio 2027' })).toBe('2027-03-15');
    expect(await scadenzaSalvata({ data: '20 Dicembre 2027' })).toBe('2028-01-04');
    await modello(7);
    expect(await scadenzaSalvata({ data: '1 Gennaio 2028' })).toBe('2028-01-08');
    await modello();
  });

  it('R21 #42 data per esteso con una scadenza: entro 15 giorni resta, oltre si taglia, prima della data è un errore senza preventivo (Q6, O6)', async () => {
    await modello();
    expect(await scadenzaSalvata({ data: '30 Settembre 2027', scadenza: '2027-10-05' })).toBe('2027-10-05');
    expect(await scadenzaSalvata({ data: '30 Settembre 2027', scadenza: '2027-11-30' })).toBe('2027-10-15');
    const { r, righe } = await crea({ data: '30 Settembre 2027', scadenza: '2027-09-20' });
    expect(r.isError).toBe(true);
    expect(righe.length).toBe(0);
  });

  it('R21 #43 data che non si legge («da definire», «entro fine progetto»): vale il giorno di creazione a Roma, scadenza oggi più 15 (Q6, P5)', async () => {
    await modello();
    for (const data of ['da definire', 'entro fine progetto']) {
      expect({ data, s: await scadenzaSalvata({ data }) }).toEqual({ data, s: piuGiorni(oggiRoma(), 15) });
    }
  });

  // Decisione Q13: si leggono il giorno, il mese italiano per intero (con o senza maiuscola) e l'anno, e la forma gg/mm/aaaa.
  // Mesi abbreviati, date impossibili e date senza giorno non si leggono: vale il giorno di creazione, senza errore.
  it('R21 #46 i dodici mesi in minuscolo, ciascuno con un giorno diverso, anche a cavallo di mese e di anno (Q13)', async () => {
    await modello();
    const casi: [string, string][] = [
      ['1 gennaio 2027', '2027-01-16'],
      ['14 febbraio 2027', '2027-03-01'],
      ['20 marzo 2027', '2027-04-04'],
      ['16 aprile 2027', '2027-05-01'],
      ['31 maggio 2027', '2027-06-15'],
      ['15 giugno 2027', '2027-06-30'],
      ['17 luglio 2027', '2027-08-01'],
      ['3 agosto 2027', '2027-08-18'],
      ['30 settembre 2027', '2027-10-15'],
      ['21 ottobre 2027', '2027-11-05'],
      ['25 novembre 2027', '2027-12-10'],
      ['24 dicembre 2027', '2028-01-08'],
    ];
    const ottenuti: [string, string | null][] = [];
    for (const [data] of casi) ottenuti.push([data, await scadenzaSalvata({ data })]);
    expect(ottenuti).toEqual(casi);
  });

  it('R21 #47 forma gg/mm/aaaa letta come giorno/mese, non mese/giorno: «01/02/2027» → 2027-02-16, «12/01/2027» → 2027-01-27, «28/02/2028» → 2028-03-14, «31/12/2027» → 2028-01-15 (Q13)', async () => {
    await modello();
    expect(await scadenzaSalvata({ data: '01/02/2027' })).toBe('2027-02-16');
    expect(await scadenzaSalvata({ data: '12/01/2027' })).toBe('2027-01-27');
    expect(await scadenzaSalvata({ data: '28/02/2028' })).toBe('2028-03-14');
    expect(await scadenzaSalvata({ data: '31/12/2027' })).toBe('2028-01-15');
    await modello(7);
    expect(await scadenzaSalvata({ data: '10/09/2027' })).toBe('2027-09-17');
    await modello();
  });

  it('R21 #48 data gg/mm/aaaa o con il mese minuscolo e una scadenza: oltre 15 giorni si taglia, entro resta, prima della data è un errore senza preventivo (Q13, O6)', async () => {
    await modello();
    expect(await scadenzaSalvata({ data: '10/09/2027', scadenza: '2027-12-01' })).toBe('2027-09-25');
    expect(await scadenzaSalvata({ data: '10 settembre 2027', scadenza: '2027-09-12' })).toBe('2027-09-12');
    const a = await crea({ data: '10/09/2027', scadenza: '2027-09-01' });
    expect(a.r.isError).toBe(true);
    expect(a.righe.length).toBe(0);
    const b = await crea({ data: '10 settembre 2027', scadenza: '2027-09-09' });
    expect(b.r.isError).toBe(true);
    expect(b.righe.length).toBe(0);
  });

  it('R21 #49 date impossibili non si leggono e non sono un errore: «31 Aprile 2027», «29 Febbraio 2027», «0 Marzo 2027», «31/04/2027», «10/13/2027», «00/05/2027» → oggi (Roma) più 15; «29 Febbraio 2028» (bisestile) si legge → 2028-03-15 (Q13)', async () => {
    await modello();
    const oggiPiu15 = piuGiorni(oggiRoma(), 15);
    for (const data of ['31 Aprile 2027', '29 Febbraio 2027', '0 Marzo 2027', '31/04/2027', '10/13/2027', '00/05/2027']) {
      expect({ data, s: await scadenzaSalvata({ data }) }).toEqual({ data, s: oggiPiu15 });
    }
    expect(await scadenzaSalvata({ data: '29 Febbraio 2028' })).toBe('2028-03-15');
  });

  it('R21 #50 data impossibile «32 Marzo 2027» con una scadenza fra 40 giorni: la data è oggi, quindi si salva oggi più 15 senza errore (Q13)', async () => {
    await modello();
    expect(await scadenzaSalvata({ data: '32 Marzo 2027', scadenza: piuGiorni(oggiRoma(), 40) })).toBe(piuGiorni(oggiRoma(), 15));
  });

  it('R21 #51 mesi abbreviati e date senza giorno non si leggono: «1 gen 2028», «5 dic. 2027», «10 Set 2027», «settembre 2027», «Settembre 2027», «09/2027» → oggi (Roma) più 15, senza errore (Q13)', async () => {
    await modello();
    const oggiPiu15 = piuGiorni(oggiRoma(), 15);
    for (const data of ['1 gen 2028', '5 dic. 2027', '10 Set 2027', 'settembre 2027', 'Settembre 2027', '09/2027']) {
      expect({ data, s: await scadenzaSalvata({ data }) }).toEqual({ data, s: oggiPiu15 });
    }
  });

  it('R21 #54 preventivo di inserisciPreventivo con scadenza fra 40 giorni: modifica_preventivo dei soli tempi non la taglia a 15 (R21 + O4, P2 · scadenza in modifica 2)', async () => {
    await modello();
    const fra40 = piuGiorni(oggiRoma(), 40);
    const p = await inserisci(fra40);
    const m = await strumento('modifica_preventivo', { id: p.id, sezioni: { tempi: 'Tre settimane dalla firma' } });
    expect(m.isError).toBe(false);
    expect(await scadenzaDb(p.id)).toBe(fra40);
  });

  it('R21 #55 data 2027-03-01 e scadenza 2027-03-10: modifica_preventivo con data 2027-03-12 (dopo la scadenza) → errore e riga invariata (R21 + P4 · scadenza in modifica 4)', async () => {
    await modello();
    const { r, righe } = await crea({ data: '2027-03-01', scadenza: '2027-03-10' });
    expect(r.isError).toBe(false);
    const id = righe[0].id as number;
    const prima = await riga(id);
    const m = await strumento('modifica_preventivo', { id, preventivo: { data: '2027-03-12' } });
    expect(m.isError).toBe(true);
    expect(await riga(id)).toEqual(prima);
  });

  it('R21 #56 data 2027-03-01 e scadenza 2027-03-10: modifica_preventivo con data 2027-03-10 (uguale alla scadenza, non «prima») → riesce e la scadenza resta 2027-03-10 (R21 + O6, P4 · scadenza in modifica 5)', async () => {
    await modello();
    const { r, righe } = await crea({ data: '2027-03-01', scadenza: '2027-03-10' });
    expect(r.isError).toBe(false);
    const id = righe[0].id as number;
    const m = await strumento('modifica_preventivo', { id, preventivo: { data: '2027-03-10' } });
    expect(m.isError).toBe(false);
    expect(await scadenzaDb(id)).toBe('2027-03-10');
  });
});
