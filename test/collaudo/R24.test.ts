// Visibili · R24 · Controllo della bozza: completo, mancanti con domanda, tranches che non fanno 100, campo tolto dal modello, nessun salvataggio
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
import { controllaPreventivo, salvaModello } from '@/lib/preventivi';
import type { ModelloPreventivo, PreventivoJson } from '@/lib/preventivi';
import { McpServer, InMemoryTransport } from '@modelcontextprotocol/server';
import { Client } from '@modelcontextprotocol/client';
import { registraStrumenti } from '@/lib/mcp/tools';

const sql = dbSql as unknown as Sql;

const finisci = async () => {
  while (pendenti.length) await pendenti.shift();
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

// ── Modello e bozze ──
const CAMPI_DEFAULT = [
  'cliente.nome', 'cliente.email', 'preventivo.oggetto', 'sezioni.intro', 'sezioni.descrizione',
  'sezioni.voci', 'sezioni.tranches', 'sezioni.tempi', 'sezioni.esclusioni',
];
async function modelloMaiCambiato() {
  await sql`DELETE FROM impostazioni WHERE chiave = 'modello_preventivo'`;
}
/** Modello con i soli campi indicati (nessuna sezione predefinita). */
async function impostaModello(m: ModelloPreventivo) {
  await modelloMaiCambiato();
  await salvaModello(m);
}
/** Bozza completa con testi lunghi e concreti (contratto §7 E.3, 2ª chiamata di crea_preventivo). */
function bozza(): any {
  return {
    cliente: { nome: 'Dario Finto', email: 'dario@esempio.test', azienda: 'Prove Snc' },
    preventivo: { oggetto: 'Landing page di prova', iva: false, modalita_pagamento: 'Bonifico' },
    sezioni: {
      intro: 'Grazie per la call di ieri: ecco la proposta per la landing page.',
      descrizione:
        'Obiettivo: raccogliere contatti dalla campagna di primavera. Pagine: una landing con modulo, una pagina di ringraziamento. Il cliente fornisce testi, logo e foto; noi curiamo grafica, sviluppo, collegamento del modulo alla posta e pubblicazione.',
      voci: { items: [{ descrizione: 'Landing page', quantita: 1, prezzo: 800 }] },
      tranches: [
        { descrizione: 'Alla firma', percentuale: 50 },
        { descrizione: 'Alla consegna', percentuale: 50 },
      ],
      tempi: 'Due settimane dalla firma',
      esclusioni: ['Testi', 'Foto'],
    },
  };
}
const haDomanda = (v: any) => typeof v?.domanda === 'string' && v.domanda.trim().length > 0;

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

describe('R24 · controllo della bozza', () => {
  it('R24 #1 bozza completa con testi concreti, modello mai cambiato: completo true, nessun mancante, niente da migliorare', async () => {
    await modelloMaiCambiato();
    const r = await strumento('controlla_preventivo', bozza());
    expect(r.isError).toBe(false);
    expect(r.json.completo).toBe(true);
    expect(r.json.mancanti).toEqual([]);
    expect(r.json.da_migliorare).toEqual([]);
  });

  it('R24 #2 bozza vuota: non completa, una voce in mancanti per ognuno dei 9 campi richiesti, ciascuna con una domanda', async () => {
    await impostaModello({ campi_richiesti: [...CAMPI_DEFAULT] });
    const r = await strumento('controlla_preventivo', {});
    expect(r.isError).toBe(false);
    expect(r.json.completo).toBe(false);
    expect(r.json.mancanti).toHaveLength(9);
    // risposta O9: `campo` è esattamente il testo di campi_richiesti
    expect(r.json.mancanti.map((m: any) => m.campo).sort()).toEqual([...CAMPI_DEFAULT].sort());
    for (const m of r.json.mancanti) expect(haDomanda(m)).toBe(true);
  });

  it('R24 #3 manca solo la sezione tempi: non completa, un solo mancante (tempi) con la sua domanda', async () => {
    await impostaModello({ campi_richiesti: [...CAMPI_DEFAULT] });
    const b = bozza();
    delete b.sezioni.tempi;
    const r = await strumento('controlla_preventivo', b);
    expect(r.isError).toBe(false);
    expect(r.json.completo).toBe(false);
    expect(r.json.mancanti).toHaveLength(1);
    expect(r.json.mancanti[0].campo).toBe('sezioni.tempi');
    expect(haDomanda(r.json.mancanti[0])).toBe(true);
  });

  it('R24 #4 tranches 50 + 40 (= 90): non completa, le tranches sono da migliorare con una domanda', async () => {
    await impostaModello({ campi_richiesti: [...CAMPI_DEFAULT] });
    const b = bozza();
    b.sezioni.tranches = [
      { descrizione: 'Alla firma', percentuale: 50 },
      { descrizione: 'Alla consegna', percentuale: 40 },
    ];
    const r = await strumento('controlla_preventivo', b);
    expect(r.isError).toBe(false);
    expect(r.json.completo).toBe(false);
    expect(r.json.mancanti).toEqual([]);
    const tranche = r.json.da_migliorare.filter((d: any) => d.campo === 'sezioni.tranches');
    expect(tranche.length).toBe(1);
    expect(haDomanda(tranche[0])).toBe(true);
  });

  it('R24 #5 campo tolto dal modello: senza «sezioni.tempi» tra i richiesti, una bozza senza tempi è completa', async () => {
    await impostaModello({ campi_richiesti: CAMPI_DEFAULT.filter((c) => c !== 'sezioni.tempi') });
    const b = bozza();
    delete b.sezioni.tempi;
    const r = await strumento('controlla_preventivo', b);
    expect(r.isError).toBe(false);
    expect(r.json.mancanti).toEqual([]);
    expect(r.json.completo).toBe(true);
  });

  it('R24 #6 il controllo non salva nulla: database identico dopo una bozza completa, una vuota e una incompleta', async () => {
    await impostaModello({ campi_richiesti: [...CAMPI_DEFAULT] });
    const prima = await fotografia();
    const incompleta = bozza();
    delete incompleta.sezioni.intro;
    await strumento('controlla_preventivo', bozza());
    await strumento('controlla_preventivo', {});
    await strumento('controlla_preventivo', incompleta);
    expect(await fotografia()).toEqual(prima);
  });

  it('R24 #7 funzione controllaPreventivo: la bozza completa è completa, la bozza vuota ha 9 mancanti', () => {
    const modello: ModelloPreventivo = { campi_richiesti: [...CAMPI_DEFAULT] };
    const ok = controllaPreventivo(bozza() as PreventivoJson, modello);
    expect(ok.completo).toBe(true);
    expect(ok.mancanti).toEqual([]);
    expect(ok.da_migliorare).toEqual([]);
    const vuota = controllaPreventivo({ cliente: {}, preventivo: {}, sezioni: {} } as unknown as PreventivoJson, modello);
    expect(vuota.completo).toBe(false);
    expect(vuota.mancanti).toHaveLength(9);
    expect(vuota.mancanti.map((m) => m.campo).sort()).toEqual([...CAMPI_DEFAULT].sort());
    for (const m of vuota.mancanti) expect(haDomanda(m)).toBe(true);
  });

  it('R24 #19 campo richiesto di soli spazi (intro: "   "): conta come mancante, esattamente «sezioni.intro»', async () => {
    await impostaModello({ campi_richiesti: [...CAMPI_DEFAULT] });
    const b = bozza();
    b.sezioni.intro = '   ';
    const r = await strumento('controlla_preventivo', b);
    expect(r.isError).toBe(false);
    expect(r.json.completo).toBe(false);
    expect(r.json.mancanti.map((m: any) => m.campo)).toEqual(['sezioni.intro']);
    expect(haDomanda(r.json.mancanti[0])).toBe(true);
  });

  it('R24 #20 elenco vuoto (esclusioni: []): conta come mancante, esattamente «sezioni.esclusioni»', async () => {
    await impostaModello({ campi_richiesti: [...CAMPI_DEFAULT] });
    const b = bozza();
    b.sezioni.esclusioni = [];
    const r = await strumento('controlla_preventivo', b);
    expect(r.isError).toBe(false);
    expect(r.json.completo).toBe(false);
    expect(r.json.mancanti.map((m: any) => m.campo)).toEqual(['sezioni.esclusioni']);
  });

  it('R24 #21 modello con campi_richiesti: [] (nessun campo richiesto): la bozza vuota non ha mancanti', async () => {
    await impostaModello({ campi_richiesti: [] });
    const r = await strumento('controlla_preventivo', {});
    expect(r.isError).toBe(false);
    expect(r.json.mancanti).toEqual([]);
  });

  it('R24 #22 tranches 33,3 + 33,3 + 33,4 (tolleranza 0,01): completo, niente da migliorare', async () => {
    await impostaModello({ campi_richiesti: [...CAMPI_DEFAULT] });
    const b = bozza();
    b.sezioni.tranches = [
      { descrizione: 'Alla firma', percentuale: 33.3 },
      { descrizione: 'A metà lavoro', percentuale: 33.3 },
      { descrizione: 'Alla consegna', percentuale: 33.4 },
    ];
    const r = await strumento('controlla_preventivo', b);
    expect(r.isError).toBe(false);
    expect(r.json.da_migliorare).toEqual([]);
    expect(r.json.completo).toBe(true);
  });

  it('R24 #23 la funzione controllaPreventivo applica il modello che riceve: i tempi mancanti nella bozza arrivano dal modello e la bozza è completa (decisione Q5)', () => {
    const b = bozza();
    delete b.sezioni.tempi;
    const senzaTempi = controllaPreventivo(b as PreventivoJson, { campi_richiesti: [...CAMPI_DEFAULT] });
    expect(senzaTempi.mancanti.map((m) => m.campo)).toEqual(['sezioni.tempi']);
    const e = controllaPreventivo(b as PreventivoJson, {
      campi_richiesti: [...CAMPI_DEFAULT],
      sezioni: { tempi: 'Tre settimane dalla firma del preventivo, con due giri di revisione' },
    });
    expect(e.mancanti).toEqual([]);
    expect(e.completo).toBe(true);
    expect(e.dati.sezioni.tempi).toBe('Tre settimane dalla firma del preventivo, con due giri di revisione');
  });

  it('R24 #36 campi_richiesti: [] e bozza vuota: completo true, mancanti e da_migliorare vuoti, con lo strumento e con la funzione (O14, caso controllo della bozza 1)', async () => {
    await modelloMaiCambiato();
    expect((await strumento('aggiorna_modello_preventivo', { campi_richiesti: [] })).isError).toBe(false);
    const r = await strumento('controlla_preventivo', {});
    expect(r.isError).toBe(false);
    expect(r.json.completo).toBe(true);
    expect(r.json.mancanti).toEqual([]);
    expect(r.json.da_migliorare).toEqual([]);
    const e = controllaPreventivo({ cliente: {}, preventivo: {}, sezioni: {} } as unknown as PreventivoJson, { campi_richiesti: [] });
    expect(e.completo).toBe(true);
    expect(e.mancanti).toEqual([]);
    expect(e.da_migliorare).toEqual([]);
  });
});
