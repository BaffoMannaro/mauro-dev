// Nascosti · R24 · Controllo della bozza: somme delle tranches, modello applicato, campi richiesti diversi dai predefiniti, ogni campo tolto da solo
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

const CAMPI_DEFAULT = [
  'cliente.nome', 'cliente.email', 'preventivo.oggetto', 'sezioni.intro', 'sezioni.descrizione',
  'sezioni.voci', 'sezioni.tranches', 'sezioni.tempi', 'sezioni.esclusioni',
];
async function impostaModello(m: ModelloPreventivo) {
  await sql`DELETE FROM impostazioni WHERE chiave = 'modello_preventivo'`;
  await salvaModello(m);
}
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
const tranches = (...p: number[]) => p.map((percentuale, i) => ({ descrizione: `Rata ${i + 1}`, percentuale }));
const haDomanda = (v: any) => typeof v?.domanda === 'string' && v.domanda.trim().length > 0;
// risposta O9: il campo è esattamente il testo di campi_richiesti
const suTranches = (e: { da_migliorare: any[] }) => e.da_migliorare.filter((d: any) => d.campo === 'sezioni.tranches');
const campiDi = (lista: any[]) => lista.map((m: any) => m.campo).sort();
const MODELLO_DEFAULT: ModelloPreventivo = { campi_richiesti: [...CAMPI_DEFAULT] };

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

describe('R24 · controllo della bozza (casi nascosti)', () => {
  it('R24 #8 tranches 60 + 50 (= 110, sopra 100) dallo strumento: non completa, tranches da migliorare', async () => {
    await impostaModello(MODELLO_DEFAULT);
    const b = bozza();
    b.sezioni.tranches = tranches(60, 50);
    const r = await strumento('controlla_preventivo', b);
    expect(r.isError).toBe(false);
    expect(r.json.completo).toBe(false);
    expect(r.json.mancanti).toEqual([]);
    expect(r.json.da_migliorare.filter((d: any) => d.campo === 'sezioni.tranches').length).toBe(1);
  });

  it('R24 #9 tranches che fanno 100 in forme diverse (100; 30+30+40; 25×4; 10+90; 1+99): completa, niente sulle tranches', () => {
    for (const p of [[100], [30, 30, 40], [25, 25, 25, 25], [10, 90], [1, 99]]) {
      const b = bozza();
      b.sezioni.tranches = tranches(...p);
      const e = controllaPreventivo(b as PreventivoJson, MODELLO_DEFAULT);
      expect(suTranches(e)).toEqual([]);
      expect(e.completo).toBe(true);
    }
  });

  it('R24 #10 tranches che non fanno 100 (90; 99; 101; 50+40; 100+10; 0; 70+20+5): mai completa, sempre tranches da migliorare con domanda', () => {
    for (const p of [[90], [99], [101], [50, 40], [100, 10], [0], [70, 20, 5]]) {
      const b = bozza();
      b.sezioni.tranches = tranches(...p);
      const e = controllaPreventivo(b as PreventivoJson, MODELLO_DEFAULT);
      expect(e.completo).toBe(false);
      expect(e.mancanti).toEqual([]);
      const t = suTranches(e);
      expect({ percentuali: p, voci: t.length }).toEqual({ percentuali: p, voci: 1 });
      expect(haDomanda(t[0])).toBe(true);
    }
  });

  it('R24 #11 bozza senza tranches e modello che non le richiede: completa, nessun problema sulle tranches', async () => {
    await impostaModello({ campi_richiesti: CAMPI_DEFAULT.filter((c) => c !== 'sezioni.tranches') });
    const b = bozza();
    delete b.sezioni.tranches;
    const r = await strumento('controlla_preventivo', b);
    expect(r.isError).toBe(false);
    expect(r.json.mancanti).toEqual([]);
    expect(r.json.da_migliorare.filter((d: any) => d.campo === 'sezioni.tranches')).toEqual([]);
    expect(r.json.completo).toBe(true);
  });

  it('R24 #12 lo strumento applica il modello: i tempi mancanti nella bozza arrivano dal modello e la bozza risulta completa', async () => {
    await impostaModello({
      campi_richiesti: [...CAMPI_DEFAULT],
      sezioni: { tempi: 'Tre settimane dalla firma del preventivo, con due giri di revisione' },
    });
    const b = bozza();
    delete b.sezioni.tempi;
    const r = await strumento('controlla_preventivo', b);
    expect(r.isError).toBe(false);
    expect(r.json.mancanti).toEqual([]);
    expect(r.json.completo).toBe(true);
  });

  it('R24 #13 la funzione applica il modello: tranches 70 + 20 prese dal modello rendono incompleta una bozza che non ne ha', () => {
    const b = bozza();
    delete b.sezioni.tranches;
    const e = controllaPreventivo(b as PreventivoJson, { campi_richiesti: [...CAMPI_DEFAULT], sezioni: { tranches: tranches(70, 20) } });
    expect(e.mancanti).toEqual([]);
    expect(e.completo).toBe(false);
    expect(suTranches(e).length).toBe(1); // una sola voce (P7)
  });

  it('R24 #14 le tranches della bozza (50+50) restano sue anche se il modello ne ha di sbagliate (70+20): completa', () => {
    const e = controllaPreventivo(bozza() as PreventivoJson, { campi_richiesti: [...CAMPI_DEFAULT], sezioni: { tranches: tranches(70, 20) } });
    expect(suTranches(e)).toEqual([]);
    expect(e.completo).toBe(true);
  });

  it('R24 #15 ognuno dei 9 campi predefiniti tolto da solo: non completa ed esattamente un mancante, con domanda', () => {
    const togli: Record<string, (b: any) => void> = {
      'cliente.nome': (b) => delete b.cliente.nome,
      'cliente.email': (b) => delete b.cliente.email,
      'preventivo.oggetto': (b) => delete b.preventivo.oggetto,
      'sezioni.intro': (b) => delete b.sezioni.intro,
      'sezioni.descrizione': (b) => delete b.sezioni.descrizione,
      'sezioni.voci': (b) => delete b.sezioni.voci,
      'sezioni.tranches': (b) => delete b.sezioni.tranches,
      'sezioni.tempi': (b) => delete b.sezioni.tempi,
      'sezioni.esclusioni': (b) => delete b.sezioni.esclusioni,
    };
    for (const campo of CAMPI_DEFAULT) {
      const b = bozza();
      togli[campo](b);
      const e = controllaPreventivo(b as PreventivoJson, MODELLO_DEFAULT);
      expect(e.completo).toBe(false);
      expect(e.mancanti).toHaveLength(1);
      expect(haDomanda(e.mancanti[0])).toBe(true);
      expect({ tolto: campo, campo: e.mancanti[0].campo }).toEqual({ tolto: campo, campo });
    }
  });

  it('R24 #16 un campo richiesto in più (sezioni.garanzia): la bozza senza garanzia ha un mancante; con una garanzia concreta è completa', () => {
    const modello: ModelloPreventivo = { campi_richiesti: [...CAMPI_DEFAULT, 'sezioni.garanzia'] };
    const senza = controllaPreventivo(bozza() as PreventivoJson, modello);
    expect(senza.completo).toBe(false);
    expect(senza.mancanti).toHaveLength(1);
    expect(senza.mancanti[0].campo).toBe('sezioni.garanzia');
    const b = bozza();
    b.sezioni.garanzia = 'Dodici mesi di garanzia su malfunzionamenti del codice consegnato, con interventi entro due giorni lavorativi.';
    const con = controllaPreventivo(b as PreventivoJson, modello);
    expect(con.mancanti).toEqual([]);
    expect(con.completo).toBe(true);
  });

  it('R24 #17 modello che richiede solo nome ed email del cliente: la bozza vuota ha 2 mancanti; con nome ed email nessuno', async () => {
    await impostaModello({ campi_richiesti: ['cliente.nome', 'cliente.email'] });
    const vuota = await strumento('controlla_preventivo', {});
    expect(vuota.isError).toBe(false);
    expect(vuota.json.completo).toBe(false);
    expect(vuota.json.mancanti).toHaveLength(2);
    expect(campiDi(vuota.json.mancanti)).toEqual(['cliente.email', 'cliente.nome']);
    for (const m of vuota.json.mancanti) expect(haDomanda(m)).toBe(true);
    const piena = await strumento('controlla_preventivo', { cliente: { nome: 'Elena Finta', email: 'elena@esempio.test' } });
    expect(piena.isError).toBe(false);
    expect(piena.json.mancanti).toEqual([]);
  });

  it('R24 #18 il controllo con un modello che aggiunge sezioni non salva né la bozza né il modello: database identico', async () => {
    await impostaModello({ campi_richiesti: [...CAMPI_DEFAULT], sezioni: { garanzia: 'Sei mesi', tranches: tranches(70, 20) } });
    const prima = await fotografia();
    const b = bozza();
    delete b.sezioni.tranches;
    await strumento('controlla_preventivo', b);
    await strumento('controlla_preventivo', bozza());
    expect(await fotografia()).toEqual(prima);
  });

  it('R24 #23 campi vuoti, di soli spazi o elenchi vuoti contano come mancanti: un mancante esatto per ciascuno', () => {
    const casi: [string, (b: any) => void][] = [
      ['sezioni.intro', (b) => (b.sezioni.intro = '')],
      ['sezioni.descrizione', (b) => (b.sezioni.descrizione = ' \t \n ')],
      ['sezioni.tempi', (b) => (b.sezioni.tempi = '')],
      ['sezioni.esclusioni', (b) => (b.sezioni.esclusioni = [])],
      ['cliente.nome', (b) => (b.cliente.nome = '   ')],
      ['preventivo.oggetto', (b) => (b.preventivo.oggetto = '')],
    ];
    for (const [campo, svuota] of casi) {
      const b = bozza();
      svuota(b);
      const e = controllaPreventivo(b as PreventivoJson, MODELLO_DEFAULT);
      expect({ svuotato: campo, completo: e.completo, mancanti: campiDi(e.mancanti) }).toEqual({ svuotato: campo, completo: false, mancanti: [campo] });
    }
  });

  it('R24 #24 tranches: [] con le tranches tra i campi richiesti: mancante «sezioni.tranches», non «da migliorare»', () => {
    const b = bozza();
    b.sezioni.tranches = [];
    const e = controllaPreventivo(b as PreventivoJson, MODELLO_DEFAULT);
    expect(e.completo).toBe(false);
    expect(campiDi(e.mancanti)).toEqual(['sezioni.tranches']);
    expect(suTranches(e)).toEqual([]);
  });

  it('R24 #25 tranches: [] con un modello che non richiede le tranches: come non averle, completa', async () => {
    await impostaModello({ campi_richiesti: CAMPI_DEFAULT.filter((c) => c !== 'sezioni.tranches') });
    const b = bozza();
    b.sezioni.tranches = [];
    const r = await strumento('controlla_preventivo', b);
    expect(r.isError).toBe(false);
    expect(r.json.mancanti).toEqual([]);
    expect(r.json.da_migliorare).toEqual([]);
    expect(r.json.completo).toBe(true);
  });

  it('R24 #26 una tranche da 0 % o negativa rende la bozza da migliorare anche se la somma fa 100 (0+100; −10+110; 0+50+50)', () => {
    for (const p of [[0, 100], [-10, 110], [0, 50, 50], [100, 0]]) {
      const b = bozza();
      b.sezioni.tranches = tranches(...p);
      const e = controllaPreventivo(b as PreventivoJson, MODELLO_DEFAULT);
      expect({ percentuali: p, completo: e.completo, mancanti: e.mancanti, tranches: suTranches(e).length }).toEqual({
        percentuali: p,
        completo: false,
        mancanti: [],
        tranches: 1,
      });
    }
  });

  it('R24 #27 tolleranza di 0,01 sulla somma: 33,3+33,3+33,4, 50+49,995 e 100,005 complete; 50+49,98, 100,02 e 99,9 no', () => {
    const casi: [number[], boolean][] = [
      [[33.3, 33.3, 33.4], true],
      [[50, 49.995], true],
      [[100.005], true],
      [[50, 49.98], false],
      [[100.02], false],
      [[33.3, 33.3, 33.3], false],
    ];
    for (const [p, atteso] of casi) {
      const b = bozza();
      b.sezioni.tranches = tranches(...p);
      const e = controllaPreventivo(b as PreventivoJson, MODELLO_DEFAULT);
      expect({ percentuali: p, completo: e.completo }).toEqual({ percentuali: p, completo: atteso });
    }
  });

  it('R24 #28 campi_richiesti: [] vuol dire nessun campo richiesto: bozza vuota senza mancanti; bozza senza intro, tempi ed esclusioni completa', () => {
    const modello: ModelloPreventivo = { campi_richiesti: [] };
    const vuota = controllaPreventivo({ cliente: {}, preventivo: {}, sezioni: {} } as unknown as PreventivoJson, modello);
    expect(vuota.mancanti).toEqual([]);
    const b = bozza();
    delete b.sezioni.intro;
    delete b.sezioni.tempi;
    delete b.sezioni.esclusioni;
    const e = controllaPreventivo(b as PreventivoJson, modello);
    expect(e.mancanti).toEqual([]);
    expect(e.completo).toBe(true);
  });

  it('R24 #29 campi_richiesti: [] non spegne il controllo delle tranches: 50 + 40 resta da migliorare', () => {
    const b = bozza();
    b.sezioni.tranches = tranches(50, 40);
    const e = controllaPreventivo(b as PreventivoJson, { campi_richiesti: [] });
    expect(e.mancanti).toEqual([]);
    expect(e.completo).toBe(false);
    expect(suTranches(e)).toHaveLength(1);
  });

  it('R24 #30 sezione vuota nella bozza e presente nel modello: si prende dal modello e non manca (intro "", esclusioni [])', async () => {
    await impostaModello({
      campi_richiesti: [...CAMPI_DEFAULT],
      sezioni: {
        intro: 'Grazie per averci contattato: ecco la nostra proposta dettagliata per il vostro progetto.',
        esclusioni: ['Hosting', 'Dominio'],
      },
    });
    const b = bozza();
    b.sezioni.intro = '';
    b.sezioni.esclusioni = [];
    const r = await strumento('controlla_preventivo', b);
    expect(r.isError).toBe(false);
    expect(r.json.mancanti).toEqual([]);
    expect(r.json.completo).toBe(true);
  });

  it('R24 #31 bozza vuota e modello con tre campi richiesti non predefiniti, dallo strumento: i campi dei mancanti sono esattamente quelli di campi_richiesti', async () => {
    await impostaModello({ campi_richiesti: ['sezioni.garanzia', 'preventivo.oggetto', 'sezioni.fasi_successive'] });
    const r = await strumento('controlla_preventivo', {});
    expect(r.isError).toBe(false);
    expect(campiDi(r.json.mancanti)).toEqual(['preventivo.oggetto', 'sezioni.fasi_successive', 'sezioni.garanzia']);
  });

  it('R24 #32 tranches sbagliate in più modi insieme (0+90; −5+50; 0+0; 0+30+30): una sola voce «sezioni.tranches» in da_migliorare, con domanda (P7)', () => {
    for (const p of [[0, 90], [-5, 50], [0, 0], [0, 30, 30]]) {
      const b = bozza();
      b.sezioni.tranches = tranches(...p);
      const e = controllaPreventivo(b as PreventivoJson, MODELLO_DEFAULT);
      expect({ percentuali: p, completo: e.completo, mancanti: e.mancanti, tranches: suTranches(e).length }).toEqual({
        percentuali: p,
        completo: false,
        mancanti: [],
        tranches: 1,
      });
      expect(haDomanda(suTranches(e)[0])).toBe(true);
    }
  });

  it('R24 #33 tranches 0 + 90 dallo strumento: una sola voce «sezioni.tranches» e nessun\'altra voce in da_migliorare (P7)', async () => {
    await impostaModello(MODELLO_DEFAULT);
    const b = bozza();
    b.sezioni.tranches = tranches(0, 90);
    const r = await strumento('controlla_preventivo', b);
    expect(r.isError).toBe(false);
    expect(r.json.completo).toBe(false);
    expect(campiDi(r.json.da_migliorare)).toEqual(['sezioni.tranches']);
  });

  // Decisione Q5: la funzione controllaPreventivo applica il modello che riceve, come lo strumento.
  it('R24 #34 la funzione con una bozza senza tempi, con intro "" ed esclusioni []: tutto preso dal modello ricevuto, completa; dati con le sezioni del modello e la descrizione della bozza', () => {
    const b = bozza();
    delete b.sezioni.tempi;
    b.sezioni.intro = '';
    b.sezioni.esclusioni = [];
    const modello: ModelloPreventivo = {
      campi_richiesti: [...CAMPI_DEFAULT],
      sezioni: {
        tempi: 'Quattro settimane dalla firma, con una revisione intermedia',
        intro: 'Grazie per averci contattato: qui sotto trovi la proposta completa per il progetto.',
        esclusioni: ['Hosting', 'Dominio'],
        descrizione: 'Descrizione del modello che non deve sostituire quella della bozza.',
      },
    };
    const e = controllaPreventivo(b as PreventivoJson, modello);
    expect(e.mancanti).toEqual([]);
    expect(e.da_migliorare).toEqual([]);
    expect(e.completo).toBe(true);
    expect(e.dati.sezioni.tempi).toBe('Quattro settimane dalla firma, con una revisione intermedia');
    expect(e.dati.sezioni.intro).toBe('Grazie per averci contattato: qui sotto trovi la proposta completa per il progetto.');
    expect(e.dati.sezioni.esclusioni).toEqual(['Hosting', 'Dominio']);
    expect(e.dati.sezioni.descrizione).toBe(bozza().sezioni.descrizione);
  });

  it('R24 #35 la funzione e lo strumento con lo stesso modello danno lo stesso esito: bozza senza tempi né garanzia, modello che dà i tempi e richiede la garanzia (decisione Q5)', async () => {
    const modello: ModelloPreventivo = {
      campi_richiesti: [...CAMPI_DEFAULT, 'sezioni.garanzia'],
      sezioni: { tempi: 'Due mesi dalla firma, consegna in due fasi successive' },
    };
    const b = bozza();
    delete b.sezioni.tempi;
    const e = controllaPreventivo(b as PreventivoJson, modello);
    expect(e.completo).toBe(false);
    expect(campiDi(e.mancanti)).toEqual(['sezioni.garanzia']);
    expect(e.dati.sezioni.tempi).toBe('Due mesi dalla firma, consegna in due fasi successive');
    await impostaModello(modello);
    const r = await strumento('controlla_preventivo', b);
    expect(r.isError).toBe(false);
    expect(r.json.completo).toBe(false);
    expect(campiDi(r.json.mancanti)).toEqual(['sezioni.garanzia']);
  });

  it('R24 #37 campi richiesti non comuni (sezioni.note, sezioni.manutenzione.prezzo, campo.inventato) e bozza vuota: nessun errore, esattamente questi tre mancanti, ciascuno con la domanda (O9, caso controllo della bozza 2)', async () => {
    const CAMPI = ['sezioni.note', 'sezioni.manutenzione.prezzo', 'campo.inventato'];
    await sql`DELETE FROM impostazioni WHERE chiave = 'modello_preventivo'`;
    expect((await strumento('aggiorna_modello_preventivo', { campi_richiesti: CAMPI })).isError).toBe(false);
    const r = await strumento('controlla_preventivo', {});
    expect(r.isError).toBe(false);
    expect(r.json.completo).toBe(false);
    expect(campiDi(r.json.mancanti)).toEqual(['campo.inventato', 'sezioni.manutenzione.prezzo', 'sezioni.note']);
    for (const m of r.json.mancanti) expect(haDomanda(m)).toBe(true);
    const e = controllaPreventivo({ cliente: {}, preventivo: {}, sezioni: {} } as unknown as PreventivoJson, { campi_richiesti: CAMPI });
    expect(e.completo).toBe(false);
    expect(campiDi(e.mancanti)).toEqual(['campo.inventato', 'sezioni.manutenzione.prezzo', 'sezioni.note']);
    for (const m of e.mancanti) expect(haDomanda(m)).toBe(true);
  });

  it('R24 #38 funzione con sezioni.voci = { items: [] } e i campi predefiniti: «sezioni.voci» è l\'unico mancante, la bozza non è completa (O11, caso controllo della bozza 3)', () => {
    const b = bozza();
    b.sezioni.voci = { items: [] };
    const e = controllaPreventivo(b as PreventivoJson, MODELLO_DEFAULT);
    expect(e.completo).toBe(false);
    expect(campiDi(e.mancanti)).toEqual(['sezioni.voci']);
    expect(haDomanda(e.mancanti[0])).toBe(true);
  });
});
