// Nascosti · R25 · Modello: limiti della validità, chiamate rifiutate che non cambiano nulla, aggiornamenti in sequenza, effetto sulla scadenza, applicaModello su preventivo e sezioni
/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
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
import { applicaModello, controllaPreventivo, leggiModello, salvaModello } from '@/lib/preventivi';
import type { ModelloPreventivo, PreventivoJson } from '@/lib/preventivi';
import * as rottaImpostazioni from '@/app/api/impostazioni/route';
import { McpServer, InMemoryTransport } from '@modelcontextprotocol/server';
import { Client } from '@modelcontextprotocol/client';
import { registraStrumenti } from '@/lib/mcp/tools';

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

async function modelloMaiCambiato() {
  await sql`DELETE FROM impostazioni WHERE chiave = 'modello_preventivo'`;
}
async function impostaModello(m: ModelloPreventivo) {
  await modelloMaiCambiato();
  await salvaModello(m);
}
async function scadenzaCreata(data: string) {
  const oggetto = uid('Prova validità ');
  const r = await strumento('crea_preventivo', {
    cliente: { nome: 'Elio Finto', email: 'elio@esempio.test' },
    preventivo: { oggetto, data },
    sezioni: { voci: { items: [{ descrizione: 'Sviluppo', quantita: 1, prezzo: 500 }] } },
    conferma_incompleto: true,
  });
  expect(r.isError).toBe(false);
  const righe = await sql`SELECT to_char(scadenza, 'YYYY-MM-DD') AS s FROM preventivi WHERE oggetto = ${oggetto}`;
  expect(righe).toHaveLength(1);
  return righe[0].s as string;
}
const BASE: ModelloPreventivo = { linee_guida: 'Tono formale.', validita_giorni: 10, campi_richiesti: ['cliente.nome', 'cliente.email'] };
const ADMIN = { user: { email: 'admin@esempio.test' }, expires: '2099-01-01T00:00:00.000Z' };
const salvaImpostazione = rottaImpostazioni.POST as unknown as (req: NextRequest) => Promise<Response>;
/** POST /api/impostazioni con la sessione admin (contratto §7 A.5); restituisce il codice. */
async function postImpostazione(chiave: string, valore: unknown) {
  sessione.valore = ADMIN;
  try {
    const res = await salvaImpostazione(
      new NextRequest('https://app.esempio.test/api/impostazioni', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 (Macintosh) Chrome/130' },
        body: JSON.stringify({ chiave, valore }),
      })
    );
    await finisci();
    return res.status;
  } finally {
    sessione.valore = null;
  }
}
const CAMPI_DEFAULT = [
  'cliente.nome', 'cliente.email', 'preventivo.oggetto', 'sezioni.intro', 'sezioni.descrizione',
  'sezioni.voci', 'sezioni.tranches', 'sezioni.tempi', 'sezioni.esclusioni',
];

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

describe('R25 · modello (casi nascosti)', () => {
  it('R25 #8 validità 0 (sotto il minimo): rifiutata, modello e database invariati', async () => {
    await impostaModello(BASE);
    const prima = await leggiModello();
    const foto = await fotografia();
    expect(await nonRiesce('aggiorna_modello_preventivo', { validita_giorni: 0 })).toBe(true);
    expect(await leggiModello()).toEqual(prima);
    expect(await fotografia()).toEqual(foto);
  });

  it('R25 #9 validità ai bordi 1 e 15: accettate e salvate', async () => {
    for (const v of [1, 15]) {
      await impostaModello(BASE);
      const r = await strumento('aggiorna_modello_preventivo', { validita_giorni: v });
      expect(r.isError).toBe(false);
      expect((await leggiModello()).validita_giorni).toBe(v);
    }
  });

  it('R25 #10 validità non ammesse (7.5, "10", -3, 100, null): rifiutate, il modello resta a 10', async () => {
    for (const v of [7.5, '10', -3, 100, null]) {
      await impostaModello(BASE);
      expect(await nonRiesce('aggiorna_modello_preventivo', { validita_giorni: v })).toBe(true);
      expect((await leggiModello()).validita_giorni).toBe(10);
    }
  });

  it('R25 #11 chiamata rifiutata con linee guida valide e validità 16: neanche le linee guida cambiano', async () => {
    await impostaModello(BASE);
    expect(await nonRiesce('aggiorna_modello_preventivo', { linee_guida: 'Tono amichevole.', validita_giorni: 16 })).toBe(true);
    const m = await leggiModello();
    expect(m.linee_guida).toBe('Tono formale.');
    expect(m.validita_giorni).toBe(10);
  });

  it('R25 #12 aggiornare solo i campi richiesti li sostituisce per intero e lascia linee guida e validità', async () => {
    await impostaModello(BASE);
    const r = await strumento('aggiorna_modello_preventivo', { campi_richiesti: ['preventivo.oggetto', 'sezioni.voci', 'sezioni.garanzia'] });
    expect(r.isError).toBe(false);
    const m = await leggiModello();
    expect(m.campi_richiesti).toEqual(['preventivo.oggetto', 'sezioni.voci', 'sezioni.garanzia']);
    expect(m.linee_guida).toBe('Tono formale.');
    expect(m.validita_giorni).toBe(10);
  });

  it('R25 #13 due aggiornamenti in fila su campi diversi si sommano: validità 5 poi linee guida', async () => {
    await impostaModello(BASE);
    expect((await strumento('aggiorna_modello_preventivo', { validita_giorni: 5 })).isError).toBe(false);
    expect((await strumento('aggiorna_modello_preventivo', { linee_guida: 'Elenchi puntati.' })).isError).toBe(false);
    const m = await leggiModello();
    expect(m.validita_giorni).toBe(5);
    expect(m.linee_guida).toBe('Elenchi puntati.');
    expect(m.campi_richiesti).toEqual(['cliente.nome', 'cliente.email']);
  });

  it('R25 #14 la validità aggiornata vale per i preventivi nuovi: 1 giorno dal 2027-02-28 → 2027-03-01; 15 dal 2027-12-25 → 2028-01-09', async () => {
    await impostaModello(BASE);
    expect((await strumento('aggiorna_modello_preventivo', { validita_giorni: 1 })).isError).toBe(false);
    expect(await scadenzaCreata('2027-02-28')).toBe('2027-03-01');
    expect((await strumento('aggiorna_modello_preventivo', { validita_giorni: 15 })).isError).toBe(false);
    expect(await scadenzaCreata('2027-12-25')).toBe('2028-01-09');
  });

  it('R25 #15 salvare due volte lo stesso modello con valori diversi: si rilegge il secondo', async () => {
    await modelloMaiCambiato();
    const A: ModelloPreventivo = { linee_guida: 'Prima versione.', validita_giorni: 3, campi_richiesti: ['cliente.nome'], sezioni: { tempi: 'Una settimana' } };
    const B: ModelloPreventivo = { linee_guida: 'Seconda versione.', validita_giorni: 9, campi_richiesti: ['cliente.email', 'sezioni.voci'], sezioni: { tempi: 'Due mesi' } };
    await salvaModello(A);
    await salvaModello(B);
    expect(await leggiModello()).toEqual(B);
  });

  it('R25 #16 applicaModello sul preventivo: iva e modalità della bozza restano sue; senza, arrivano dal modello', () => {
    const modello: ModelloPreventivo = { preventivo: { iva: false, modalita_pagamento: 'Bonifico a 30 giorni', schema_pagamento: '50/50' } };
    const conIva: PreventivoJson = {
      cliente: { nome: 'Ada Finta', email: 'ada@esempio.test' },
      preventivo: { oggetto: 'Sito', iva: true, modalita_pagamento: 'Contanti' },
      sezioni: {},
    };
    const a = applicaModello(conIva, modello);
    expect(a.preventivo.iva).toBe(true);
    expect(a.preventivo.modalita_pagamento).toBe('Contanti');
    expect(a.preventivo.schema_pagamento).toBe('50/50');
    expect(a.preventivo.oggetto).toBe('Sito');
    const senza: PreventivoJson = { cliente: { nome: 'Ada Finta', email: 'ada@esempio.test' }, preventivo: { oggetto: 'Sito' }, sezioni: {} };
    const b = applicaModello(senza, modello);
    expect(b.preventivo.iva).toBe(false);
    expect(b.preventivo.modalita_pagamento).toBe('Bonifico a 30 giorni');
  });

  it('R25 #17 applicaModello: tranches ed esclusioni della bozza restano sue, le sezioni mancanti (manutenzione, garanzia) arrivano dal modello', () => {
    const modello: ModelloPreventivo = {
      sezioni: {
        tranches: [
          { descrizione: 'Alla firma', percentuale: 30 },
          { descrizione: 'Alla consegna', percentuale: 70 },
        ],
        esclusioni: ['Hosting', 'Dominio', 'Testi'],
        manutenzione: { descrizione: 'Canone annuo', prezzo: 240 },
        garanzia: 'Sei mesi',
      },
    };
    const bozza: PreventivoJson = {
      cliente: { nome: 'Bruno Finto', email: 'bruno@esempio.test' },
      preventivo: { oggetto: 'Negozio online' },
      sezioni: {
        tranches: [{ descrizione: 'Unica soluzione', percentuale: 100 }],
        esclusioni: ['Foto'],
      },
    };
    const out = applicaModello(bozza, modello);
    expect(out.sezioni.tranches).toEqual([{ descrizione: 'Unica soluzione', percentuale: 100 }]);
    expect(out.sezioni.esclusioni).toEqual(['Foto']);
    expect(out.sezioni.manutenzione).toEqual({ descrizione: 'Canone annuo', prezzo: 240 });
    expect(out.sezioni.garanzia).toBe('Sei mesi');
  });

  it('R25 #18 applicaModello lascia identici cliente, oggetto e voci della bozza', () => {
    const bozza: PreventivoJson = {
      cliente: { nome: 'Carla Finta', email: 'carla@esempio.test', azienda: 'Finta Spa', piva: '12345678901' },
      preventivo: { oggetto: 'Gestionale interno' },
      sezioni: { voci: { modalita: 'a corpo', items: [{ descrizione: 'Analisi', quantita: 2, prezzo: 350 }, { descrizione: 'Sviluppo', quantita: 1, prezzo: 2400 }] } },
    };
    const out = applicaModello(bozza, { sezioni: { tempi: 'Due mesi', intro: 'Introduzione del modello.' }, preventivo: { iva: true } });
    expect(out.cliente).toEqual({ nome: 'Carla Finta', email: 'carla@esempio.test', azienda: 'Finta Spa', piva: '12345678901' });
    expect(out.preventivo.oggetto).toBe('Gestionale interno');
    expect(out.sezioni.voci).toEqual({ modalita: 'a corpo', items: [{ descrizione: 'Analisi', quantita: 2, prezzo: 350 }, { descrizione: 'Sviluppo', quantita: 1, prezzo: 2400 }] });
    expect(out.sezioni.tempi).toBe('Due mesi');
    expect(out.sezioni.intro).toBe('Introduzione del modello.');
  });

  // risposta O15: chiave `validita_giorni`, a primo livello o dentro `modello`
  const validita = (j: any) => j?.validita_giorni ?? j?.modello?.validita_giorni;

  it('R25 #22 leggi_modello_preventivo riporta la validità salvata: 1, poi 15, poi 6', async () => {
    await impostaModello(BASE);
    for (const v of [1, 15, 6]) {
      expect((await strumento('aggiorna_modello_preventivo', { validita_giorni: v })).isError).toBe(false);
      const r = await strumento('leggi_modello_preventivo', {});
      expect(r.isError).toBe(false);
      expect({ salvata: v, letta: validita(r.json) }).toEqual({ salvata: v, letta: v });
    }
  });

  it('R25 #23 leggi_modello_preventivo dopo una modifica rifiutata (validità 16): resta la validità di prima (10)', async () => {
    await impostaModello(BASE);
    expect(await nonRiesce('aggiorna_modello_preventivo', { validita_giorni: 16 })).toBe(true);
    const r = await strumento('leggi_modello_preventivo', {});
    expect(r.isError).toBe(false);
    expect(validita(r.json)).toBe(10);
  });

  it('R25 #24 modello mai cambiato e poi aggiornate solo le linee guida: la validità letta resta 15', async () => {
    await modelloMaiCambiato();
    expect((await strumento('aggiorna_modello_preventivo', { linee_guida: 'Frasi brevi.' })).isError).toBe(false);
    const r = await strumento('leggi_modello_preventivo', {});
    expect(r.isError).toBe(false);
    expect(validita(r.json)).toBe(15);
  });

  it('R25 #25 sezioni passate in parte: sostituire i tempi lascia garanzia, esclusioni e tranches del modello', async () => {
    const TRANCHES = [
      { descrizione: 'Alla firma', percentuale: 40 },
      { descrizione: 'Alla consegna', percentuale: 60 },
    ];
    await impostaModello({ ...BASE, sezioni: { tempi: 'Un mese', garanzia: 'Sei mesi', esclusioni: ['Hosting'], tranches: TRANCHES } });
    expect((await strumento('aggiorna_modello_preventivo', { sezioni: { tempi: 'Due settimane' } })).isError).toBe(false);
    const m = await leggiModello();
    expect(m.sezioni).toEqual({ tempi: 'Due settimane', garanzia: 'Sei mesi', esclusioni: ['Hosting'], tranches: TRANCHES });
    expect(m.validita_giorni).toBe(10);
  });

  it('R25 #26 due aggiornamenti di sezioni diverse si sommano: prima garanzia, poi note; entrambe restano', async () => {
    await impostaModello(BASE);
    expect((await strumento('aggiorna_modello_preventivo', { sezioni: { garanzia: 'Dodici mesi' } })).isError).toBe(false);
    expect((await strumento('aggiorna_modello_preventivo', { sezioni: { note: 'Prezzi validi per il 2027' } })).isError).toBe(false);
    const m = await leggiModello();
    expect(m.sezioni?.garanzia).toBe('Dodici mesi');
    expect(m.sezioni?.note).toBe('Prezzi validi per il 2027');
  });

  it('R25 #27 preventivo passato in parte: schema_pagamento si aggiunge, iva e modalità del modello restano', async () => {
    await impostaModello({ ...BASE, preventivo: { iva: false, modalita_pagamento: 'Bonifico' } });
    expect((await strumento('aggiorna_modello_preventivo', { preventivo: { schema_pagamento: '30/70' } })).isError).toBe(false);
    const m = await leggiModello();
    expect(m.preventivo).toEqual({ iva: false, modalita_pagamento: 'Bonifico', schema_pagamento: '30/70' });
  });

  it('R25 #28 preventivo passato in parte: cambiare solo l\'iva lascia modalità e schema di pagamento', async () => {
    await impostaModello({ ...BASE, preventivo: { iva: false, modalita_pagamento: 'Bonifico', schema_pagamento: '50/50' } });
    expect((await strumento('aggiorna_modello_preventivo', { preventivo: { iva: true } })).isError).toBe(false);
    const m = await leggiModello();
    expect(m.preventivo).toEqual({ iva: true, modalita_pagamento: 'Bonifico', schema_pagamento: '50/50' });
  });

  it('R25 #29 applicaModello: esclusioni [], tranches [] e garanzia "" della bozza contano come assenti e arrivano dal modello', () => {
    const modello: ModelloPreventivo = {
      sezioni: {
        esclusioni: ['Hosting', 'Dominio'],
        tranches: [{ descrizione: 'Unica soluzione', percentuale: 100 }],
        garanzia: 'Sei mesi',
      },
    };
    const bozza: PreventivoJson = {
      cliente: { nome: 'Dina Finta', email: 'dina@esempio.test' },
      preventivo: { oggetto: 'Blog' },
      sezioni: { esclusioni: [], tranches: [], garanzia: '' },
    };
    const out = applicaModello(bozza, modello);
    expect(out.sezioni.esclusioni).toEqual(['Hosting', 'Dominio']);
    expect(out.sezioni.tranches).toEqual([{ descrizione: 'Unica soluzione', percentuale: 100 }]);
    expect(out.sezioni.garanzia).toBe('Sei mesi');
  });

  it('R25 #30 modello salvato con salvaModello senza validita_giorni: la validità letta è 15 e un preventivo del 2027-03-01 scade il 2027-03-16 (P8)', async () => {
    await impostaModello({ campi_richiesti: ['cliente.nome'], linee_guida: 'Tono cordiale.' } as ModelloPreventivo);
    const r = await strumento('leggi_modello_preventivo', {});
    expect(r.isError).toBe(false);
    expect(validita(r.json)).toBe(15);
    expect(await scadenzaCreata('2027-03-01')).toBe('2027-03-16');
  });

  it('R25 #31 modello salvato dallo strumento (prima mai cambiato) con le sole sezioni, senza validità: la validità letta è 15 (P8)', async () => {
    await modelloMaiCambiato();
    expect((await strumento('aggiorna_modello_preventivo', { sezioni: { garanzia: 'Tre mesi' } })).isError).toBe(false);
    const r = await strumento('leggi_modello_preventivo', {});
    expect(r.isError).toBe(false);
    expect(validita(r.json)).toBe(15);
    expect(await scadenzaCreata('2027-12-20')).toBe('2028-01-04');
  });

  it('R25 #32 salvaModello con sezioni e preventivo ma senza validita_giorni: leggiModello restituisce validita_giorni 15 e il resto uguale (decisione Q9)', async () => {
    await impostaModello({
      linee_guida: 'Senza validità.',
      campi_richiesti: ['cliente.nome', 'sezioni.tempi'],
      preventivo: { iva: false },
      sezioni: { tempi: 'Quattro settimane' },
    } as ModelloPreventivo);
    const m = await leggiModello();
    expect(m.validita_giorni).toBe(15);
    expect(m.linee_guida).toBe('Senza validità.');
    expect(m.campi_richiesti).toEqual(['cliente.nome', 'sezioni.tempi']);
    expect(m.sezioni?.tempi).toBe('Quattro settimane');
    expect(m.preventivo?.iva).toBe(false);
  });

  it('R25 #33 dopo un modello con validità 4, un salvataggio senza validità torna a 15 in leggiModello (non resta 4) (decisione Q9)', async () => {
    await impostaModello({ validita_giorni: 4, linee_guida: 'Prima.' });
    expect((await leggiModello()).validita_giorni).toBe(4);
    await salvaModello({ linee_guida: 'Dopo, senza validità.' });
    const m = await leggiModello();
    expect(m.validita_giorni).toBe(15);
    expect(m.linee_guida).toBe('Dopo, senza validità.');
  });

  it('R25 #38 validità 0, 7.5 e "7" salvate con salvaModello: leggiModello e leggi_modello_preventivo danno 15 (S13)', async () => {
    for (const v of [0, 7.5, '7']) {
      await modelloMaiCambiato();
      // se salvaModello rifiuta il valore, il modello resta mai cambiato: si legge 15 lo stesso
      await salvaModello({ ...BASE, validita_giorni: v } as unknown as ModelloPreventivo).catch(() => undefined);
      expect({ salvata: v, letta: (await leggiModello()).validita_giorni }).toEqual({ salvata: v, letta: 15 });
      const r = await strumento('leggi_modello_preventivo', {});
      expect(r.isError).toBe(false);
      expect({ salvata: v, letta: validita(r.json) }).toEqual({ salvata: v, letta: 15 });
    }
  });

  it('R25 #39 POST /api/impostazioni sulla chiave modello_preventivo con validità 0, 16, 7.5 e "7": 200, il modello si salva ma la validità si legge 15 e un preventivo del 2027-03-01 scade il 2027-03-16 (S13, R47)', async () => {
    for (const v of [0, 16, 7.5, '7']) {
      await impostaModello(BASE); // validità 10 prima
      const linee = uid('Linee dalla rotta ');
      expect({ v, status: await postImpostazione('modello_preventivo', { linee_guida: linee, validita_giorni: v }) }).toEqual({ v, status: 200 });
      const m = await leggiModello();
      expect({ v, linee: m.linee_guida, validita: m.validita_giorni }).toEqual({ v, linee, validita: 15 });
      const r = await strumento('leggi_modello_preventivo', {});
      expect(r.isError).toBe(false);
      expect({ v, letta: validita(r.json) }).toEqual({ v, letta: 15 });
      expect({ v, scadenza: await scadenzaCreata('2027-03-01') }).toEqual({ v, scadenza: '2027-03-16' });
    }
  });

  it('R25 #40 le voci del modello salvato non arrivano mai nella bozza: controllo (strumento e funzione), applicaModello con voci vuote e creazione (S14)', async () => {
    const VOCI_MODELLO = { items: [{ descrizione: 'Voce del modello', quantita: 1, prezzo: 777 }] };
    const modello: ModelloPreventivo = { campi_richiesti: [...CAMPI_DEFAULT], sezioni: { voci: VOCI_MODELLO } };
    await impostaModello(modello);
    const bozzaSenzaVoci = { cliente: { nome: 'Ugo Finto', email: 'ugo@esempio.test' }, preventivo: { oggetto: 'Sito senza voci' }, sezioni: {} };

    const r = await strumento('controlla_preventivo', bozzaSenzaVoci);
    expect(r.isError).toBe(false);
    expect(r.json.completo).toBe(false);
    expect(r.json.mancanti.map((m: any) => m.campo)).toContain('sezioni.voci');
    expect(r.testo).not.toContain('Voce del modello');

    const e = controllaPreventivo(bozzaSenzaVoci as PreventivoJson, modello);
    expect(e.mancanti.map((m) => m.campo)).toContain('sezioni.voci');
    expect(JSON.stringify(e.dati)).not.toContain('Voce del modello');

    // anche con voci vuote nella bozza (O17 non vale per le voci)
    const out = applicaModello({ ...bozzaSenzaVoci, sezioni: { voci: { items: [] } } } as PreventivoJson, modello);
    expect(JSON.stringify(out)).not.toContain('Voce del modello');

    const oggetto = uid('Sito con voci proprie ');
    const c = await strumento('crea_preventivo', {
      cliente: { nome: 'Ugo Finto', email: 'ugo@esempio.test' },
      preventivo: { oggetto },
      sezioni: { voci: { items: [{ descrizione: 'Sviluppo', quantita: 1, prezzo: 500 }] } },
      conferma_incompleto: true,
    });
    expect(c.isError).toBe(false);
    const [riga] = await sql`SELECT voci, totale, meta FROM preventivi WHERE oggetto = ${oggetto}`;
    expect(riga.voci).toEqual([{ descrizione: 'Sviluppo', quantita: 1, prezzo: 500 }]);
    expect(Number(riga.totale)).toBe(500);
    expect(JSON.stringify(riga.meta)).not.toContain('Voce del modello');
  });

  it('R25 #41 vuoto: true torna solo con il modello mai cambiato: dopo una modifica della sola validità o dei soli campi richiesti non c\'è; ripulito il modello c\'è di nuovo (S3)', async () => {
    const vuoto = (j: any) => j?.vuoto === true || j?.modello?.vuoto === true;
    for (const args of [{ validita_giorni: 9 }, { campi_richiesti: ['cliente.nome'] }] as Record<string, unknown>[]) {
      await modelloMaiCambiato();
      const prima = await strumento('leggi_modello_preventivo', {});
      expect(prima.isError).toBe(false);
      expect(prima.json.vuoto).toBe(true);
      expect((await strumento('aggiorna_modello_preventivo', args)).isError).toBe(false);
      const dopo = await strumento('leggi_modello_preventivo', {});
      expect(dopo.isError).toBe(false);
      expect({ args, vuoto: vuoto(dopo.json) }).toEqual({ args, vuoto: false });
    }
    await modelloMaiCambiato();
    expect((await strumento('leggi_modello_preventivo', {})).json.vuoto).toBe(true);
  });

  it('R25 #42 leggi_modello_preventivo dopo due aggiornamenti: linee guida, modalità di pagamento e garanzia del primo restano nella risposta, i tempi del secondo si aggiungono (caso A3)', async () => {
    await modelloMaiCambiato();
    expect(
      (await strumento('aggiorna_modello_preventivo', { linee_guida: 'Tono asciutto.', preventivo: { modalita_pagamento: 'Bonifico' }, sezioni: { garanzia: '12 mesi' } })).isError
    ).toBe(false);
    expect((await strumento('aggiorna_modello_preventivo', { sezioni: { tempi: 'Un mese' } })).isError).toBe(false);
    const r = await strumento('leggi_modello_preventivo', {});
    expect(r.isError).toBe(false);
    const j = r.json ?? {};
    const sezioni = j.sezioni ?? j.modello?.sezioni;
    expect(j.linee_guida ?? j.modello?.linee_guida).toBe('Tono asciutto.');
    expect((j.preventivo ?? j.modello?.preventivo)?.modalita_pagamento).toBe('Bonifico');
    expect(sezioni?.garanzia).toBe('12 mesi');
    expect(sezioni?.tempi).toBe('Un mese');
  });
});
