// Nascosti · R22 · Creazione: token sempre diversi, modello che completa o no la bozza, bozza che vince sul modello, più campi mancanti, ripetizioni senza effetti, argomenti fuori schema, ordine delle voci, altri preventivi intatti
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
import { inserisciPreventivo } from '@/lib/preventivi';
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

const DESCRIZIONE_LUNGA =
  'Obiettivo: raccogliere contatti dalla campagna di primavera. Pagine: una landing con modulo, una pagina di ringraziamento. Il cliente fornisce testi, logo e foto; noi curiamo grafica, sviluppo, collegamento del modulo alla posta e pubblicazione.';
function bozzaCompleta(mail: string) {
  return {
    cliente: { nome: 'Elio Finto', email: mail, azienda: 'Prove Snc' },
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

describe('R22 · creazione con crea_preventivo (casi nascosti)', () => {
  it('R22 #7 due creazioni della stessa bozza (email diverse): due preventivi con token diversi, entrambi di almeno 22 caratteri', async () => {
    const m1 = `${uid('r22n')}@esempio.test`;
    const m2 = `${uid('r22n')}@esempio.test`;
    expect((await strumento('crea_preventivo', bozzaCompleta(m1))).isError).toBe(false);
    expect((await strumento('crea_preventivo', bozzaCompleta(m2))).isError).toBe(false);
    const [p1] = await righeDi(m1);
    const [p2] = await righeDi(m2);
    expect(p1.token).toMatch(/^[A-Za-z0-9_-]{22,}$/);
    expect(p2.token).toMatch(/^[A-Za-z0-9_-]{22,}$/);
    expect(p1.token).not.toBe(p2.token);
  });

  it('R22 #8 bozza senza tranches e modello con tranches 30/70: con usa_modello true si crea con le tranches del modello; con false è incompleta e non si crea', async () => {
    const TRANCHES = [
      { descrizione: 'Acconto alla firma', percentuale: 30 },
      { descrizione: 'Saldo alla consegna', percentuale: 70 },
    ];
    expect((await strumento('aggiorna_modello_preventivo', { sezioni: { tranches: TRANCHES } })).isError).toBe(false);

    const mSi = `${uid('r22n')}@esempio.test`;
    const bSi = bozzaCompleta(mSi);
    delete bSi.sezioni.tranches;
    const rSi = await strumento('crea_preventivo', { ...bSi, usa_modello: true });
    expect(rSi.isError).toBe(false);
    const righeSi = await righeDi(mSi);
    expect(righeSi.length).toBe(1);
    expect(righeSi[0].meta.sezioni.tranches).toEqual(TRANCHES);

    const mNo = `${uid('r22n')}@esempio.test`;
    const bNo = bozzaCompleta(mNo);
    delete bNo.sezioni.tranches;
    const rNo = await strumento('crea_preventivo', { ...bNo, usa_modello: false });
    expect(rNo.isError).toBe(true);
    expect((await righeDi(mNo)).length).toBe(0);
  });

  it('R22 #9 con usa_modello true la garanzia della bozza resta sua anche se il modello ne ha un\'altra', async () => {
    const G_MODELLO = 'Garanzia del modello: dodici mesi su tutti i difetti di sviluppo segnalati per iscritto.';
    const G_BOZZA = 'Garanzia della bozza: sei mesi sui difetti, esclusi i contenuti caricati dal cliente.';
    expect((await strumento('aggiorna_modello_preventivo', { sezioni: { garanzia: G_MODELLO } })).isError).toBe(false);
    const mail = `${uid('r22n')}@esempio.test`;
    const b = bozzaCompleta(mail);
    b.sezioni.garanzia = G_BOZZA;
    const r = await strumento('crea_preventivo', { ...b, usa_modello: true });
    expect(r.isError).toBe(false);
    const [p] = await righeDi(mail);
    expect(p.meta.sezioni.garanzia).toBe(G_BOZZA);
  });

  it('R22 #10 bozza senza intro né esclusioni: isError, database identico, due mancanti ciascuno con la sua domanda', async () => {
    const mail = `${uid('r22n')}@esempio.test`;
    const b = bozzaCompleta(mail);
    delete b.sezioni.intro;
    delete b.sezioni.esclusioni;
    const prima = await fotografia();
    const r = await strumento('crea_preventivo', { ...b, usa_modello: false });
    expect(r.isError).toBe(true);
    expect(await fotografia()).toEqual(prima);
    const o = oggettoDalTesto(r.testo);
    expect(o.mancanti.length).toBe(2);
    // risposta O9: il campo è esattamente il testo di campi_richiesti
    expect(o.mancanti.map((x: any) => x.campo).sort()).toEqual(['sezioni.esclusioni', 'sezioni.intro']);
    for (const x of o.mancanti) expect(String(x.domanda).trim().length).toBeGreaterThan(0);
  });

  it('R22 #11 bozza incompleta chiamata due volte e poi con conferma_incompleto: false esplicito: nessun preventivo, database identico', async () => {
    const mail = `${uid('r22n')}@esempio.test`;
    const b = bozzaCompleta(mail);
    delete b.sezioni.tempi;
    const prima = await fotografia();
    expect((await strumento('crea_preventivo', { ...b, usa_modello: false })).isError).toBe(true);
    expect((await strumento('crea_preventivo', { ...b, usa_modello: false })).isError).toBe(true);
    expect((await strumento('crea_preventivo', { ...b, usa_modello: false, conferma_incompleto: false })).isError).toBe(true);
    expect(await fotografia()).toEqual(prima);
  });

  it('R22 #12 argomenti fuori schema (voci vuote, quantità 0, email del cliente mancante): non riesce e il database resta identico', async () => {
    const prima = await fotografia();
    const b1 = bozzaCompleta(`${uid('r22n')}@esempio.test`);
    b1.sezioni.voci = { items: [] };
    expect(await nonRiesce('crea_preventivo', { ...b1, conferma_incompleto: true })).toBe(true);
    const b2 = bozzaCompleta(`${uid('r22n')}@esempio.test`);
    b2.sezioni.voci = { items: [{ descrizione: 'Landing page', quantita: 0, prezzo: 800 }] };
    expect(await nonRiesce('crea_preventivo', { ...b2, conferma_incompleto: true })).toBe(true);
    const b3 = bozzaCompleta('x@esempio.test');
    const senzaEmail = { ...b3, cliente: { nome: 'Elio Finto', azienda: 'Prove Snc' }, conferma_incompleto: true };
    expect(await nonRiesce('crea_preventivo', senzaEmail)).toBe(true);
    expect(await fotografia()).toEqual(prima);
  });

  it('R22 #13 conferma_incompleto su una bozza con solo cliente, oggetto e voci: si crea, inviato, con cliente, oggetto e voci della bozza', async () => {
    const mail = `${uid('r22n')}@esempio.test`;
    const items = [{ descrizione: 'Restyling logo', quantita: 2, prezzo: 120 }];
    const r = await strumento('crea_preventivo', {
      cliente: { nome: 'Fulvia Finta', email: mail, azienda: 'Minima Sas' },
      preventivo: { oggetto: 'Restyling minimo' },
      sezioni: { voci: { items } },
      usa_modello: false,
      conferma_incompleto: true,
    });
    expect(r.isError).toBe(false);
    const righe = await righeDi(mail);
    expect(righe.length).toBe(1);
    expect(righe[0].stato).toBe('inviato');
    expect(righe[0].cliente_nome).toBe('Fulvia Finta');
    expect(righe[0].cliente_azienda).toBe('Minima Sas');
    expect(righe[0].oggetto).toBe('Restyling minimo');
    expect(righe[0].voci).toEqual(items);
    expect(righe[0].meta.sezioni.voci.items).toEqual(items);
  });

  it('R22 #14 più voci: la colonna voci le riporta tutte nello stesso ordine della bozza', async () => {
    const mail = `${uid('r22n')}@esempio.test`;
    const b = bozzaCompleta(mail);
    const items = [
      { descrizione: 'Zeta: pubblicazione', quantita: 1, prezzo: 90 },
      { descrizione: 'Alfa: progettazione', quantita: 3, prezzo: 120 },
      { descrizione: 'Media: sviluppo', quantita: 1.5, prezzo: 400 },
    ];
    b.sezioni.voci = { items };
    const r = await strumento('crea_preventivo', { ...b, usa_modello: false });
    expect(r.isError).toBe(false);
    const [p] = await righeDi(mail);
    expect(p.voci).toEqual(items);
  });

  it('R22 #15 la creazione aggiunge una sola riga e non tocca i preventivi che c\'erano', async () => {
    await inserisciPreventivo({
      cliente: { nome: 'Gino Finto', email: `${uid('r22n')}@esempio.test` },
      oggetto: 'Preventivo che esisteva già',
      voci: [{ descrizione: 'Sviluppo', quantita: 1, prezzo: 1000 }],
      scadenza: traGiorni(5),
    });
    const prima = (await sql`SELECT * FROM preventivi ORDER BY id`) as Riga[];
    const mail = `${uid('r22n')}@esempio.test`;
    const r = await strumento('crea_preventivo', bozzaCompleta(mail));
    expect(r.isError).toBe(false);
    const dopo = (await sql`SELECT * FROM preventivi ORDER BY id`) as Riga[];
    expect(dopo.length).toBe(prima.length + 1);
    expect(dopo.slice(0, prima.length)).toEqual(prima);
    expect(dopo[dopo.length - 1].cliente_email).toBe(mail);
  });

  const scadenzaDi = async (mail: string) => {
    const righe = await sql`SELECT to_char(scadenza, 'YYYY-MM-DD') AS s FROM preventivi WHERE cliente_email = ${mail}`;
    expect(righe).toHaveLength(1);
    return righe[0].s as string;
  };
  const senzaScadenza = (mail: string, data: string) => {
    const b = bozzaCompleta(mail);
    return { ...b, preventivo: { oggetto: 'Landing page di prova', data, iva: false, modalita_pagamento: 'Bonifico' } };
  };

  it('R22 #18 validità del modello 3: con usa_modello false vale 15 (2027-05-10 → 2027-05-25), con true vale 3 (→ 2027-05-13)', async () => {
    expect((await strumento('aggiorna_modello_preventivo', { validita_giorni: 3 })).isError).toBe(false);
    const mNo = `${uid('r22n')}@esempio.test`;
    expect((await strumento('crea_preventivo', { ...senzaScadenza(mNo, '2027-05-10'), usa_modello: false })).isError).toBe(false);
    expect(await scadenzaDi(mNo)).toBe('2027-05-25');
    const mSi = `${uid('r22n')}@esempio.test`;
    expect((await strumento('crea_preventivo', { ...senzaScadenza(mSi, '2027-05-10'), usa_modello: true })).isError).toBe(false);
    expect(await scadenzaDi(mSi)).toBe('2027-05-13');
  });

  it('R22 #19 usa_modello false e modello mai cambiato, data 2027-12-20 senza scadenza: 2028-01-04', async () => {
    const mail = `${uid('r22n')}@esempio.test`;
    expect((await strumento('crea_preventivo', { ...senzaScadenza(mail, '2027-12-20'), usa_modello: false })).isError).toBe(false);
    expect(await scadenzaDi(mail)).toBe('2028-01-04');
  });

  it('R22 #20 intro di soli spazi (usa_modello false): isError, nulla creato, un solo mancante «sezioni.intro»', async () => {
    const mail = `${uid('r22n')}@esempio.test`;
    const b = bozzaCompleta(mail);
    b.sezioni.intro = '    ';
    const prima = await fotografia();
    const r = await strumento('crea_preventivo', { ...b, usa_modello: false });
    expect(r.isError).toBe(true);
    expect(await fotografia()).toEqual(prima);
    const o = oggettoDalTesto(r.testo);
    expect(o.mancanti.map((x: any) => x.campo)).toEqual(['sezioni.intro']);
  });

  it('R22 #21 usa_modello true: tempi "" ed esclusioni [] della bozza si prendono dal modello e il preventivo si crea', async () => {
    const TEMPI = 'Quattro settimane dalla firma, con una revisione intermedia concordata con il cliente.';
    const ESCLUSIONI = ['Hosting', 'Dominio', 'Traduzioni'];
    expect((await strumento('aggiorna_modello_preventivo', { sezioni: { tempi: TEMPI, esclusioni: ESCLUSIONI } })).isError).toBe(false);
    const mail = `${uid('r22n')}@esempio.test`;
    const b = bozzaCompleta(mail);
    b.sezioni.tempi = '';
    b.sezioni.esclusioni = [];
    const r = await strumento('crea_preventivo', { ...b, usa_modello: true });
    expect(r.isError).toBe(false);
    const [p] = await righeDi(mail);
    expect(p.meta.sezioni.tempi).toBe(TEMPI);
    expect(p.meta.sezioni.esclusioni).toEqual(ESCLUSIONI);
  });

  it('R22 #22 usa_modello false: tranches [] non si prendono dal modello, mancano (sezioni.tranches) e non si crea nulla', async () => {
    expect(
      (await strumento('aggiorna_modello_preventivo', { sezioni: { tranches: [{ descrizione: 'Unica', percentuale: 100 }] } })).isError
    ).toBe(false);
    const mail = `${uid('r22n')}@esempio.test`;
    const b = bozzaCompleta(mail);
    b.sezioni.tranches = [];
    const r = await strumento('crea_preventivo', { ...b, usa_modello: false });
    expect(r.isError).toBe(true);
    expect((await righeDi(mail)).length).toBe(0);
    const o = oggettoDalTesto(r.testo);
    expect(o.mancanti.map((x: any) => x.campo)).toEqual(['sezioni.tranches']);
  });

  it('R22 #25 email del cliente vuota, anche con conferma_incompleto: true (S18): errore e database identico', async () => {
    const b = bozzaCompleta(`${uid('r22n')}@esempio.test`);
    const prima = await fotografia();
    expect(await nonRiesce('crea_preventivo', { ...b, cliente: { ...b.cliente, email: '' }, conferma_incompleto: true })).toBe(true);
    expect(await fotografia()).toEqual(prima);
  });

  it('R22 #26 oggetto vuoto, anche con conferma_incompleto: true e usa_modello false (S18): errore e database identico', async () => {
    const mail = `${uid('r22n')}@esempio.test`;
    const b = bozzaCompleta(mail);
    const prima = await fotografia();
    expect(await nonRiesce('crea_preventivo', { ...b, preventivo: { ...b.preventivo, oggetto: '' }, conferma_incompleto: true })).toBe(true);
    expect(await nonRiesce('crea_preventivo', { ...b, preventivo: { ...b.preventivo, oggetto: '' }, usa_modello: false, conferma_incompleto: true })).toBe(true);
    expect(await fotografia()).toEqual(prima);
    expect((await righeDi(mail)).length).toBe(0);
  });

  it('R22 #27 colonne note e iva (S12): note "" → NULL; iva assente → false (non il predefinito true della colonna); iva false → false; iva true con una nota → true e la nota', async () => {
    const crea = async (preventivo: Record<string, unknown>, note?: string) => {
      const mail = `${uid('r22n')}@esempio.test`;
      const b = bozzaCompleta(mail);
      if (note !== undefined) b.sezioni.note = note;
      const r = await strumento('crea_preventivo', { ...b, preventivo, usa_modello: false, conferma_incompleto: true });
      expect(r.isError).toBe(false);
      const righe = await righeDi(mail);
      expect(righe.length).toBe(1);
      return { note: righe[0].note, iva: righe[0].iva };
    };
    const base = { oggetto: 'Landing page di prova', scadenza: traGiorni(10), modalita_pagamento: 'Bonifico' };
    expect(await crea({ ...base, iva: true }, '')).toEqual({ note: null, iva: true });
    expect(await crea(base)).toEqual({ note: null, iva: false });
    expect(await crea({ ...base, iva: false }, 'Consegna dei sorgenti su richiesta.')).toEqual({ note: 'Consegna dei sorgenti su richiesta.', iva: false });
    expect(await crea({ ...base, iva: true }, 'Prezzi IVA esclusa.')).toEqual({ note: 'Prezzi IVA esclusa.', iva: true });
  });

  it('R22 #28 nome, email o oggetto di soli spazi, anche con conferma_incompleto: true (S18, T2): errore e database identico', async () => {
    const mail = `${uid('r22n')}@esempio.test`;
    const b = bozzaCompleta(mail);
    const prima = await fotografia();
    expect(await nonRiesce('crea_preventivo', { ...b, cliente: { ...b.cliente, nome: '   ' }, conferma_incompleto: true })).toBe(true);
    expect(await nonRiesce('crea_preventivo', { ...b, cliente: { ...b.cliente, email: '   ' }, conferma_incompleto: true })).toBe(true);
    expect(
      await nonRiesce('crea_preventivo', { ...b, preventivo: { ...b.preventivo, oggetto: ' \t ' }, usa_modello: false, conferma_incompleto: true })
    ).toBe(true);
    expect(await fotografia()).toEqual(prima);
    expect((await righeDi(mail)).length).toBe(0);
  });
});
