// Visibili · R25 · Modello: valori finché non è mai cambiato, aggiornamento solo dei campi passati, validità 1–15, salva/leggi, applicaModello che non tocca la bozza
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
import { applicaModello, leggiModello, salvaModello } from '@/lib/preventivi';
import type { ModelloPreventivo, PreventivoJson } from '@/lib/preventivi';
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

const CAMPI_DEFAULT = [
  'cliente.nome', 'cliente.email', 'preventivo.oggetto', 'sezioni.intro', 'sezioni.descrizione',
  'sezioni.voci', 'sezioni.tranches', 'sezioni.tempi', 'sezioni.esclusioni',
];
async function modelloMaiCambiato() {
  await sql`DELETE FROM impostazioni WHERE chiave = 'modello_preventivo'`;
}
async function impostaModello(m: ModelloPreventivo) {
  await modelloMaiCambiato();
  await salvaModello(m);
}
/** Crea con lo strumento (anche se incompleto) un preventivo con quella data e senza scadenza; restituisce la scadenza salvata. */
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

describe('R25 · modello', () => {
  it('R25 #1 modello mai cambiato: leggi_modello_preventivo riporta i campi richiesti di CAMPI_RICHIESTI_DEFAULT', async () => {
    await modelloMaiCambiato();
    const r = await strumento('leggi_modello_preventivo', {});
    expect(r.isError).toBe(false);
    expect(r.json.campi_richiesti).toEqual(CAMPI_DEFAULT);
  });

  it('R25 #2 modello mai cambiato: validità 15, un preventivo del 2027-03-01 senza scadenza scade il 2027-03-16', async () => {
    await modelloMaiCambiato();
    expect(await scadenzaCreata('2027-03-01')).toBe('2027-03-16');
  });

  it('R25 #3 aggiorna_modello_preventivo con le sole linee guida: validità, campi richiesti e sezioni restano com\'erano', async () => {
    await impostaModello({ linee_guida: 'Tono formale.', validita_giorni: 10, campi_richiesti: ['cliente.nome'], sezioni: { tempi: 'Un mese dalla firma' } });
    const r = await strumento('aggiorna_modello_preventivo', { linee_guida: 'Tono cordiale e frasi brevi.' });
    expect(r.isError).toBe(false);
    const m = await leggiModello();
    expect(m.linee_guida).toBe('Tono cordiale e frasi brevi.');
    expect(m.validita_giorni).toBe(10);
    expect(m.campi_richiesti).toEqual(['cliente.nome']);
    expect(m.sezioni?.tempi).toBe('Un mese dalla firma');
  });

  it('R25 #4 validità 16 (oltre il massimo): rifiutata, il modello e il database non cambiano', async () => {
    await impostaModello({ linee_guida: 'Tono formale.', validita_giorni: 10 });
    const prima = await leggiModello();
    const foto = await fotografia();
    expect(await nonRiesce('aggiorna_modello_preventivo', { validita_giorni: 16 })).toBe(true);
    expect(await leggiModello()).toEqual(prima);
    expect(await fotografia()).toEqual(foto);
  });

  it('R25 #5 validità 7 (nei limiti): accettata, la risposta e il modello salvato hanno 7', async () => {
    await impostaModello({ linee_guida: 'Tono formale.', validita_giorni: 15 });
    const r = await strumento('aggiorna_modello_preventivo', { validita_giorni: 7 });
    expect(r.isError).toBe(false);
    expect(r.json.modello.validita_giorni).toBe(7);
    expect((await leggiModello()).validita_giorni).toBe(7);
    expect((await leggiModello()).linee_guida).toBe('Tono formale.');
  });

  it('R25 #6 salvaModello e leggiModello: quello che si salva si rilegge uguale', async () => {
    const M: ModelloPreventivo = {
      linee_guida: 'Frasi brevi, niente gergo tecnico.',
      validita_giorni: 12,
      campi_richiesti: ['cliente.nome', 'preventivo.oggetto', 'sezioni.voci'],
      preventivo: { iva: false, modalita_pagamento: 'Bonifico', schema_pagamento: '40/60' },
      sezioni: {
        tempi: 'Tre settimane',
        garanzia: 'Dodici mesi',
        esclusioni: ['Testi', 'Foto'],
        tranches: [
          { descrizione: 'Alla firma', percentuale: 40 },
          { descrizione: 'Alla consegna', percentuale: 60 },
        ],
        manutenzione: { descrizione: 'Canone annuo', prezzo: 300 },
      },
    };
    await modelloMaiCambiato();
    await salvaModello(M);
    expect(await leggiModello()).toEqual(M);
  });

  it('R25 #7 applicaModello: quello che la bozza ha resta suo (tempi), le sezioni che non ha arrivano dal modello (garanzia)', () => {
    const bozza: PreventivoJson = {
      cliente: { nome: 'Ada Finta', email: 'ada@esempio.test' },
      preventivo: { oggetto: 'Sito vetrina' },
      sezioni: { tempi: 'Dieci giorni', voci: { items: [{ descrizione: 'Sito', quantita: 1, prezzo: 900 }] } },
    };
    const out = applicaModello(bozza, { sezioni: { tempi: 'Un mese', garanzia: 'Sei mesi' } });
    expect(out.sezioni.tempi).toBe('Dieci giorni');
    expect(out.sezioni.garanzia).toBe('Sei mesi');
    expect(out.sezioni.voci).toEqual({ items: [{ descrizione: 'Sito', quantita: 1, prezzo: 900 }] });
  });

  it('R25 #19 leggi_modello_preventivo riporta la validità: 15 con il modello mai cambiato, 9 dopo averla aggiornata a 9', async () => {
    // risposta O15: chiave `validita_giorni`, a primo livello o dentro `modello`
    const validita = (j: any) => j?.validita_giorni ?? j?.modello?.validita_giorni;
    await modelloMaiCambiato();
    const r1 = await strumento('leggi_modello_preventivo', {});
    expect(r1.isError).toBe(false);
    expect(validita(r1.json)).toBe(15);
    expect((await strumento('aggiorna_modello_preventivo', { validita_giorni: 9 })).isError).toBe(false);
    const r2 = await strumento('leggi_modello_preventivo', {});
    expect(r2.isError).toBe(false);
    expect(validita(r2.json)).toBe(9);
  });

  it('R25 #20 aggiorna_modello_preventivo con sezioni: { garanzia }: la garanzia si aggiunge e i tempi già salvati restano', async () => {
    await impostaModello({ linee_guida: 'Tono formale.', sezioni: { tempi: 'Un mese dalla firma' } });
    const r = await strumento('aggiorna_modello_preventivo', { sezioni: { garanzia: 'Dodici mesi sui difetti' } });
    expect(r.isError).toBe(false);
    const m = await leggiModello();
    expect(m.sezioni?.tempi).toBe('Un mese dalla firma');
    expect(m.sezioni?.garanzia).toBe('Dodici mesi sui difetti');
    expect(m.linee_guida).toBe('Tono formale.');
  });

  it('R25 #21 applicaModello: una sezione vuota della bozza (intro "") conta come assente e si prende dal modello', () => {
    const bozza: PreventivoJson = {
      cliente: { nome: 'Ada Finta', email: 'ada@esempio.test' },
      preventivo: { oggetto: 'Sito vetrina' },
      sezioni: { intro: '', tempi: 'Dieci giorni' },
    };
    const out = applicaModello(bozza, { sezioni: { intro: 'Introduzione del modello.', tempi: 'Un mese' } });
    expect(out.sezioni.intro).toBe('Introduzione del modello.');
    expect(out.sezioni.tempi).toBe('Dieci giorni');
  });

  it('R25 #22 leggiModello di un modello salvato senza validita_giorni restituisce validita_giorni 15 (decisione Q9)', async () => {
    await impostaModello({ linee_guida: 'Modello senza validità.', campi_richiesti: ['cliente.nome'] });
    const m = await leggiModello();
    expect(m.validita_giorni).toBe(15);
    expect(m.linee_guida).toBe('Modello senza validità.');
  });

  it('R25 #34 modello mai cambiato: leggi_modello_preventivo risponde vuoto: true; dopo aggiorna_modello_preventivo la risposta non ha vuoto: true (S3)', async () => {
    await modelloMaiCambiato();
    const r1 = await strumento('leggi_modello_preventivo', {});
    expect(r1.isError).toBe(false);
    expect(r1.json.vuoto).toBe(true);
    expect((await strumento('aggiorna_modello_preventivo', { linee_guida: 'Tono cordiale.' })).isError).toBe(false);
    const r2 = await strumento('leggi_modello_preventivo', {});
    expect(r2.isError).toBe(false);
    expect(r2.json.vuoto === true || r2.json.modello?.vuoto === true).toBe(false);
  });

  it('R25 #35 validità 16 salvata con salvaModello: leggiModello e leggi_modello_preventivo danno 15, un preventivo del 2027-03-01 scade il 2027-03-16 (S13)', async () => {
    await modelloMaiCambiato();
    // S13: la validità fuori 1–15 si legge 15 (se salvaModello la rifiuta, il modello resta mai cambiato: 15 lo stesso)
    await salvaModello({ linee_guida: 'Validità troppo lunga.', validita_giorni: 16 }).catch(() => undefined);
    expect((await leggiModello()).validita_giorni).toBe(15);
    const r = await strumento('leggi_modello_preventivo', {});
    expect(r.isError).toBe(false);
    expect(r.json?.validita_giorni ?? r.json?.modello?.validita_giorni).toBe(15);
    expect(await scadenzaCreata('2027-03-01')).toBe('2027-03-16');
  });

  it('R25 #36 le voci non vengono mai dal modello: applicaModello su una bozza senza voci, con un modello che ne ha, non aggiunge voci (S14)', () => {
    const modello: ModelloPreventivo = {
      sezioni: { voci: { items: [{ descrizione: 'Voce del modello', quantita: 1, prezzo: 777 }] }, garanzia: 'Sei mesi' },
    };
    const bozza: PreventivoJson = {
      cliente: { nome: 'Ada Finta', email: 'ada@esempio.test' },
      preventivo: { oggetto: 'Sito vetrina' },
      sezioni: { tempi: 'Dieci giorni' },
    };
    const out = applicaModello(bozza, modello);
    expect(out.sezioni.voci?.items ?? []).toEqual([]);
    expect(JSON.stringify(out)).not.toContain('Voce del modello');
    expect(out.sezioni.garanzia).toBe('Sei mesi');
  });

  it('R25 #37 leggi_modello_preventivo restituisce nella risposta linee guida, modalità di pagamento e garanzia salvate con aggiorna_modello_preventivo (caso A3)', async () => {
    await modelloMaiCambiato();
    const a = await strumento('aggiorna_modello_preventivo', {
      linee_guida: 'Tono asciutto.',
      preventivo: { modalita_pagamento: 'Bonifico' },
      sezioni: { garanzia: '12 mesi' },
    });
    expect(a.isError).toBe(false);
    const r = await strumento('leggi_modello_preventivo', {});
    expect(r.isError).toBe(false);
    // O15: a primo livello o dentro `modello`
    const j = r.json ?? {};
    expect(j.linee_guida ?? j.modello?.linee_guida).toBe('Tono asciutto.');
    expect((j.preventivo ?? j.modello?.preventivo)?.modalita_pagamento).toBe('Bonifico');
    expect((j.sezioni ?? j.modello?.sezioni)?.garanzia).toBe('12 mesi');
  });
});
