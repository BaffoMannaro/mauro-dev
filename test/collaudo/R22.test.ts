// Visibili · R22 · Creazione con crea_preventivo: un preventivo inviato con token nuovo, campi e voci dalla bozza, meta, link; bozza incompleta rifiutata con le domande; conferma_incompleto; usa_modello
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

// Testi lunghi e concreti (R24), come nel contratto §7 E.1 ed E.3 n.4.
const DESCRIZIONE_LUNGA =
  'Obiettivo: raccogliere contatti dalla campagna di primavera. Pagine: una landing con modulo, una pagina di ringraziamento. Il cliente fornisce testi, logo e foto; noi curiamo grafica, sviluppo, collegamento del modulo alla posta e pubblicazione.';
function bozzaCompleta(mail: string) {
  return {
    cliente: { nome: 'Dario Finto', email: mail, azienda: 'Prove Snc' },
    preventivo: { oggetto: 'Landing page di prova', scadenza: traGiorni(10), iva: false, modalita_pagamento: 'Bonifico' },
    sezioni: {
      intro: 'Grazie per la call di ieri: ecco la proposta per la landing page.',
      descrizione: DESCRIZIONE_LUNGA,
      voci: { items: [{ descrizione: 'Landing page', quantita: 1, prezzo: 800 }] },
      tranches: [
        { descrizione: 'Alla firma', percentuale: 50 },
        { descrizione: 'Alla consegna', percentuale: 50 },
      ],
      tempi: 'Due settimane dalla firma',
      esclusioni: ['Testi', 'Foto'],
    } as Record<string, any>,
  };
}
const righeDi = async (mail: string) => (await sql`SELECT * FROM preventivi WHERE cliente_email = ${mail}`) as Riga[];
const tuttiPreventivi = async () => (await sql`SELECT * FROM preventivi ORDER BY id`) as Riga[];
/** La chiamata non riesce: isError true oppure un errore lanciato da callTool. */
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
/** Il testo di errore è una frase seguita da un oggetto { mancanti, da_migliorare } (contratto §7 E.3 n.3). */
const oggettoDalTesto = (t: string) => JSON.parse(t.slice(t.indexOf('{')));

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

describe('R22 · creazione con crea_preventivo', () => {
  it('R22 #1 bozza completa: un solo preventivo, stato inviato, campi e voci presi dalla bozza, totale 800', async () => {
    const mail = `${uid('r22v')}@esempio.test`;
    const r = await strumento('crea_preventivo', bozzaCompleta(mail));
    expect(r.isError).toBe(false);
    const righe = await righeDi(mail);
    expect(righe.length).toBe(1);
    const p = righe[0];
    expect(p.stato).toBe('inviato');
    expect(p.cliente_nome).toBe('Dario Finto');
    expect(p.cliente_email).toBe(mail);
    expect(p.cliente_azienda).toBe('Prove Snc');
    expect(p.oggetto).toBe('Landing page di prova');
    expect(p.voci).toEqual([{ descrizione: 'Landing page', quantita: 1, prezzo: 800 }]);
    expect(Number(p.totale)).toBe(800);
  });

  it('R22 #2 token nuovo di almeno 22 caratteri [A-Za-z0-9_-] e link pubblico e PDF con quel token nella risposta', async () => {
    const mail = `${uid('r22v')}@esempio.test`;
    const r = await strumento('crea_preventivo', bozzaCompleta(mail));
    expect(r.isError).toBe(false);
    const [p] = await righeDi(mail);
    expect(p.token).toMatch(/^[A-Za-z0-9_-]{22,}$/);
    expect(r.json.link_pubblico).toBe(`https://sito.esempio.test/p/${p.token}`);
    expect(r.json.link_pdf).toBe(`https://sito.esempio.test/api/p/${p.token}/pdf`);
  });

  it('R22 #3 meta contiene il JSON completo della bozza (usa_modello: false)', async () => {
    const mail = `${uid('r22v')}@esempio.test`;
    const b = bozzaCompleta(mail);
    const r = await strumento('crea_preventivo', { ...b, usa_modello: false });
    expect(r.isError).toBe(false);
    const [p] = await righeDi(mail);
    expect(p.meta.cliente).toEqual(b.cliente);
    expect(p.meta.preventivo).toMatchObject(b.preventivo);
    expect(p.meta.sezioni).toEqual(b.sezioni);
  });

  it('R22 #4 bozza senza tempi (usa_modello: false): isError, nessun preventivo creato, una domanda per il campo mancante', async () => {
    const mail = `${uid('r22v')}@esempio.test`;
    const b = bozzaCompleta(mail);
    delete b.sezioni.tempi;
    const r = await strumento('crea_preventivo', { ...b, usa_modello: false });
    expect(r.isError).toBe(true);
    expect((await righeDi(mail)).length).toBe(0);
    const o = oggettoDalTesto(r.testo);
    expect(o.mancanti.length).toBe(1);
    expect(o.mancanti[0].campo).toBe('sezioni.tempi'); // risposta O9
    expect(typeof o.mancanti[0].domanda).toBe('string');
    expect(o.mancanti[0].domanda.trim().length).toBeGreaterThan(0);
  });

  it('R22 #5 la stessa bozza senza tempi con conferma_incompleto: true viene creata (un preventivo inviato)', async () => {
    const mail = `${uid('r22v')}@esempio.test`;
    const b = bozzaCompleta(mail);
    delete b.sezioni.tempi;
    const r = await strumento('crea_preventivo', { ...b, usa_modello: false, conferma_incompleto: true });
    expect(r.isError).toBe(false);
    const righe = await righeDi(mail);
    expect(righe.length).toBe(1);
    expect(righe[0].stato).toBe('inviato');
  });

  it('R22 #6 usa_modello: la garanzia del modello entra nel meta con true (predefinito) e non entra con false', async () => {
    const GARANZIA = 'Garanzia di dodici mesi sui difetti di sviluppo, con correzione gratuita entro cinque giorni lavorativi.';
    const m = await strumento('aggiorna_modello_preventivo', { sezioni: { garanzia: GARANZIA } });
    expect(m.isError).toBe(false);

    const mailSi = `${uid('r22v')}@esempio.test`;
    const rSi = await strumento('crea_preventivo', bozzaCompleta(mailSi));
    expect(rSi.isError).toBe(false);
    const [pSi] = await righeDi(mailSi);
    expect(pSi.meta.sezioni.garanzia).toBe(GARANZIA);

    const mailNo = `${uid('r22v')}@esempio.test`;
    const rNo = await strumento('crea_preventivo', { ...bozzaCompleta(mailNo), usa_modello: false });
    expect(rNo.isError).toBe(false);
    const [pNo] = await righeDi(mailNo);
    expect(pNo.meta.sezioni.garanzia).toBeUndefined();
  });

  it('R22 #16 usa_modello: false e nessuna scadenza: vale la validità predefinita 15 anche se il modello ha 7 (data 2027-03-01 → 2027-03-16)', async () => {
    expect((await strumento('aggiorna_modello_preventivo', { validita_giorni: 7 })).isError).toBe(false);
    const mail = `${uid('r22v')}@esempio.test`;
    const b = bozzaCompleta(mail);
    const r = await strumento('crea_preventivo', {
      ...b,
      preventivo: { oggetto: 'Landing page di prova', data: '2027-03-01', iva: false, modalita_pagamento: 'Bonifico' },
      usa_modello: false,
    });
    expect(r.isError).toBe(false);
    const righe = await sql`SELECT to_char(scadenza, 'YYYY-MM-DD') AS s FROM preventivi WHERE cliente_email = ${mail}`;
    expect(righe).toHaveLength(1);
    expect(righe[0].s).toBe('2027-03-16');
  });

  it('R22 #17 usa_modello true: una sezione vuota della bozza (garanzia "") si prende dal modello', async () => {
    const GARANZIA = 'Garanzia di sei mesi sui difetti di sviluppo, con correzione gratuita entro tre giorni lavorativi.';
    expect((await strumento('aggiorna_modello_preventivo', { sezioni: { garanzia: GARANZIA } })).isError).toBe(false);
    const mail = `${uid('r22v')}@esempio.test`;
    const b = bozzaCompleta(mail);
    b.sezioni.garanzia = '';
    const r = await strumento('crea_preventivo', b);
    expect(r.isError).toBe(false);
    const [p] = await righeDi(mail);
    expect(p.meta.sezioni.garanzia).toBe(GARANZIA);
  });

  it('R22 #23 le colonne seguono i dati (S12): sezioni.note va nella colonna note e preventivo.iva nella colonna iva (true → true, false → false)', async () => {
    const NOTA = 'Hosting escluso: il cliente usa il suo spazio già attivo.';
    const mailSi = `${uid('r22v')}@esempio.test`;
    const bSi = bozzaCompleta(mailSi);
    bSi.sezioni.note = NOTA;
    const rSi = await strumento('crea_preventivo', { ...bSi, preventivo: { ...bSi.preventivo, iva: true }, usa_modello: false, conferma_incompleto: true });
    expect(rSi.isError).toBe(false);
    const righeSi = await righeDi(mailSi);
    expect(righeSi.length).toBe(1);
    expect(righeSi[0].note).toBe(NOTA);
    expect(righeSi[0].iva).toBe(true);

    const mailNo = `${uid('r22v')}@esempio.test`;
    const bNo = bozzaCompleta(mailNo); // preventivo.iva: false, nessuna nota
    const rNo = await strumento('crea_preventivo', { ...bNo, usa_modello: false, conferma_incompleto: true });
    expect(rNo.isError).toBe(false);
    const righeNo = await righeDi(mailNo);
    expect(righeNo.length).toBe(1);
    expect(righeNo[0].note).toBeNull();
    expect(righeNo[0].iva).toBe(false);
  });

  it('R22 #24 nome del cliente vuoto, anche con conferma_incompleto: true (S18): errore e nessun preventivo creato', async () => {
    const mail = `${uid('r22v')}@esempio.test`;
    const b = bozzaCompleta(mail);
    const prima = await tuttiPreventivi();
    expect(await nonRiesce('crea_preventivo', { ...b, cliente: { ...b.cliente, nome: '' }, conferma_incompleto: true })).toBe(true);
    expect(await righeDi(mail)).toEqual([]);
    expect(await tuttiPreventivi()).toEqual(prima);
  });
});
