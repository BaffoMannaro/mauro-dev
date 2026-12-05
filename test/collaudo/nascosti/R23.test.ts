// Nascosti · R23 · Tranches: 101, 99,99 e 150 non fanno 100; 33,33 + 33,33 + 33,34 e una sola tranche da 100 sì; mancanti contro da migliorare; ciclo di somme; nulla creato senza conferma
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

const DESCRIZIONE_LUNGA =
  'Obiettivo: raccogliere contatti dalla campagna di primavera. Pagine: una landing con modulo, una pagina di ringraziamento. Il cliente fornisce testi, logo e foto; noi curiamo grafica, sviluppo, collegamento del modulo alla posta e pubblicazione.';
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
    cliente: { nome: 'Lia Finta', email: mail, azienda: 'Prove Snc' },
    preventivo: { oggetto: 'Landing page di prova', scadenza: traGiorni(10), iva: false, modalita_pagamento: 'Bonifico' },
    sezioni,
  };
}
const T = (...p: number[]): Tranche[] => p.map((percentuale, i) => ({ descrizione: `Rata ${i + 1}`, percentuale }));
// risposta O9: il campo è esattamente il testo di campi_richiesti
const suTranches = (lista: any[]) => (lista ?? []).filter((x) => x.campo === 'sezioni.tranches');
const righeDi = async (mail: string) => (await sql`SELECT * FROM preventivi WHERE cliente_email = ${mail}`) as Riga[];
const CAMPI_SENZA_TRANCHES = CAMPI_RICHIESTI_DEFAULT.filter((c) => c !== 'sezioni.tranches');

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

describe('R23 · tranches (casi nascosti)', () => {
  it('R23 #6 controlla_preventivo con tranches 60 + 41 (= 101): non completo, segnalazione sulle tranches', async () => {
    const r = await strumento('controlla_preventivo', bozza(`${uid('r23n')}@esempio.test`, T(60, 41)));
    expect(r.isError).toBe(false);
    expect(r.json.completo).toBe(false);
    expect(suTranches(r.json.da_migliorare).length).toBe(1);
  });

  // Giro 5, risposta O13 (tolleranza 0,01): 33,33 × 3 = 99,99 sta esattamente sul bordo, quindi si prova 33,3 × 3 = 99,9.
  it('R23 #7 controlla_preventivo con tranches 33,3 × 3 (= 99,9, fuori dalla tolleranza di 0,01): non completo', async () => {
    const r = await strumento('controlla_preventivo', bozza(`${uid('r23n')}@esempio.test`, T(33.3, 33.3, 33.3)));
    expect(r.isError).toBe(false);
    expect(r.json.completo).toBe(false);
    expect(suTranches(r.json.da_migliorare).length).toBe(1);
  });

  it('R23 #8 controlla_preventivo con tranches 33,33 + 33,33 + 33,34 (= 100 con i decimali): completo, nessuna segnalazione', async () => {
    const r = await strumento('controlla_preventivo', bozza(`${uid('r23n')}@esempio.test`, T(33.33, 33.33, 33.34)));
    expect(r.isError).toBe(false);
    expect(r.json.completo).toBe(true);
    expect(suTranches(r.json.da_migliorare)).toEqual([]);
  });

  it('R23 #9 una sola tranche da 100: controlla dà completo e crea_preventivo crea senza conferma', async () => {
    const mail = `${uid('r23n')}@esempio.test`;
    const c = await strumento('controlla_preventivo', bozza(mail, T(100)));
    expect(c.json.completo).toBe(true);
    const r = await strumento('crea_preventivo', { ...bozza(mail, T(100)), usa_modello: false });
    expect(r.isError).toBe(false);
    expect((await righeDi(mail)).length).toBe(1);
  });

  it('R23 #10 crea_preventivo con tranches 100 + 50 (= 150): isError e database identico', async () => {
    const mail = `${uid('r23n')}@esempio.test`;
    const prima = await fotografia();
    const r = await strumento('crea_preventivo', { ...bozza(mail, T(100, 50)), usa_modello: false });
    expect(r.isError).toBe(true);
    expect(await fotografia()).toEqual(prima);
  });

  it('R23 #11 controllaPreventivo con i campi predefiniti e tranches 70 + 20: tranches presenti (non mancanti) ma da migliorare', () => {
    const esito = controllaPreventivo(bozza('lia@esempio.test', T(70, 20)) as any, { campi_richiesti: CAMPI_RICHIESTI_DEFAULT });
    expect(esito.completo).toBe(false);
    expect(suTranches(esito.mancanti)).toEqual([]);
    expect(suTranches(esito.da_migliorare).length).toBe(1);
  });

  it('R23 #12 controllaPreventivo senza tranches con i campi predefiniti: le tranches mancano, ma non sono «da migliorare»', () => {
    const esito = controllaPreventivo(bozza('lia@esempio.test', null) as any, { campi_richiesti: CAMPI_RICHIESTI_DEFAULT });
    expect(esito.completo).toBe(false);
    expect(suTranches(esito.mancanti).length).toBe(1);
    expect(suTranches(esito.da_migliorare)).toEqual([]);
  });

  it('R23 #13 ciclo di somme (modello che non richiede tranches): completo solo quando fanno 100', () => {
    const casi: [number[], boolean][] = [
      [[50, 50], true],
      [[100], true],
      [[25, 25, 25, 25], true],
      [[40, 60], true],
      [[10, 20, 30, 40], true],
      [[50, 49], false],
      [[50, 51], false],
      [[10, 10], false],
      [[0], false],
      [[99.5], false],
    ];
    for (const [p, atteso] of casi) {
      const esito = controllaPreventivo(bozza('lia@esempio.test', T(...p)) as any, { campi_richiesti: CAMPI_SENZA_TRANCHES });
      expect({ percentuali: p, completo: esito.completo }).toEqual({ percentuali: p, completo: atteso });
    }
  });

  it('R23 #14 crea_preventivo con tranches 30 + 70 si crea senza conferma; con 30 + 60 no (stesso cliente, nessun preventivo in più)', async () => {
    const mOk = `${uid('r23n')}@esempio.test`;
    expect((await strumento('crea_preventivo', { ...bozza(mOk, T(30, 70)), usa_modello: false })).isError).toBe(false);
    expect((await righeDi(mOk)).length).toBe(1);
    const rNo = await strumento('crea_preventivo', { ...bozza(mOk, T(30, 60)), usa_modello: false });
    expect(rNo.isError).toBe(true);
    expect((await righeDi(mOk)).length).toBe(1);
  });

  it('R23 #17 tranche negativa (−10 + 110) e tranche da 0 in mezzo (40 + 0 + 60): da migliorare, mai completo', () => {
    for (const p of [[-10, 110], [40, 0, 60], [100, 0], [-50, 50, 100]]) {
      const esito = controllaPreventivo(bozza('lia@esempio.test', T(...p)) as any, { campi_richiesti: CAMPI_SENZA_TRANCHES });
      expect({ percentuali: p, completo: esito.completo, tranches: suTranches(esito.da_migliorare).length }).toEqual({
        percentuali: p,
        completo: false,
        tranches: 1,
      });
    }
  });

  it('R23 #18 tranches 0 + 100: crea_preventivo non crea (database identico); con conferma_incompleto crea con quelle tranches', async () => {
    const mail = `${uid('r23n')}@esempio.test`;
    const prima = await fotografia();
    expect((await strumento('crea_preventivo', { ...bozza(mail, T(0, 100)), usa_modello: false })).isError).toBe(true);
    expect(await fotografia()).toEqual(prima);
    const r = await strumento('crea_preventivo', { ...bozza(mail, T(0, 100)), usa_modello: false, conferma_incompleto: true });
    expect(r.isError).toBe(false);
    const righe = await righeDi(mail);
    expect(righe.length).toBe(1);
    expect(righe[0].meta.sezioni.tranches).toEqual([
      { descrizione: 'Rata 1', percentuale: 0 },
      { descrizione: 'Rata 2', percentuale: 100 },
    ]);
  });

  it('R23 #19 tranches: [] è come non averle: con un modello che non le richiede completo; con i campi predefiniti mancanti (non da migliorare)', () => {
    const senza = controllaPreventivo(bozza('lia@esempio.test', []) as any, { campi_richiesti: CAMPI_SENZA_TRANCHES });
    expect(senza.completo).toBe(true);
    expect(suTranches(senza.da_migliorare)).toEqual([]);
    const conDefault = controllaPreventivo(bozza('lia@esempio.test', []) as any, { campi_richiesti: CAMPI_RICHIESTI_DEFAULT });
    expect(conDefault.completo).toBe(false);
    expect(suTranches(conDefault.mancanti)).toHaveLength(1);
    expect(suTranches(conDefault.da_migliorare)).toEqual([]);
  });

  it('R23 #20 tranches: [] e modello che non le richiede: crea_preventivo crea senza conferma', async () => {
    expect((await strumento('aggiorna_modello_preventivo', { campi_richiesti: CAMPI_SENZA_TRANCHES })).isError).toBe(false);
    const mail = `${uid('r23n')}@esempio.test`;
    const r = await strumento('crea_preventivo', { ...bozza(mail, []), usa_modello: false });
    expect(r.isError).toBe(false);
    expect((await righeDi(mail)).length).toBe(1);
  });

  it('R23 #21 tolleranza di 0,01 ai lati: 49,995 + 50 e 100,005 complete; 49,98 + 50 e 100,02 no', () => {
    const casi: [number[], boolean][] = [
      [[49.995, 50], true],
      [[100.005], true],
      [[49.98, 50], false],
      [[100.02], false],
      [[60, 39.995], true],
      [[60, 40.05], false],
    ];
    for (const [p, atteso] of casi) {
      const esito = controllaPreventivo(bozza('lia@esempio.test', T(...p)) as any, { campi_richiesti: CAMPI_SENZA_TRANCHES });
      expect({ percentuali: p, completo: esito.completo }).toEqual({ percentuali: p, completo: atteso });
    }
  });
});
