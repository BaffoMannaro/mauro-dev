// Visibili · R18 · Risposte ed errori degli strumenti: un blocco text JSON, id inesistenti e argomenti fuori schema danno errore senza cambiare nulla, gli strumenti di sola lettura non scrivono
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
type Grezzo = { content: { type: string; text: string }[]; isError?: boolean };
type Esito = { isError: boolean; testo: string; json: any };
async function grezzo(name: string, args: Record<string, unknown> = {}): Promise<Grezzo> {
  const r = (await client.callTool({ name, arguments: args })) as Grezzo;
  await finisci();
  return r;
}
async function strumento(name: string, args: Record<string, unknown> = {}): Promise<Esito> {
  const r = await grezzo(name, args);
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
/** Id che non esiste: isError true, un testo che spiega, nessuna modifica. */
async function erroreSenzaModifiche(name: string, args: Record<string, unknown>) {
  const prima = await fotografia();
  const r = await strumento(name, args);
  expect(r.isError, `${name} ${JSON.stringify(args)}`).toBe(true);
  expect(r.testo.trim().length, `${name}: testo dell'errore`).toBeGreaterThan(0);
  expect(await fotografia(), `${name}: database`).toEqual(prima);
}
/** Argomenti fuori schema: la chiamata non riesce e non cambia nulla. */
async function fuoriSchema(name: string, args: Record<string, unknown>) {
  const prima = await fotografia();
  expect(await nonRiesce(name, args), `${name} ${JSON.stringify(args)}`).toBe(true);
  expect(await fotografia(), `${name}: database`).toEqual(prima);
}

async function nuovoCliente() {
  const nome = uid('Cliente ');
  const [c] = await sql`INSERT INTO clienti (nome, email, fonte, portale_attivo) VALUES (${nome}, ${uid('cli') + '@esempio.test'}, 'diretto', true) RETURNING *`;
  return c as Riga;
}
async function nuovoPreventivo(clienteId: number | null = null) {
  const p = (await inserisciPreventivo({
    cliente: { nome: 'Cliente Finto', email: `${uid('prev')}@esempio.test` },
    oggetto: uid('Lavoro di prova '),
    voci: [{ descrizione: 'Sviluppo', quantita: 1, prezzo: 1000 }],
    scadenza: traGiorni(10),
  })) as Riga;
  if (clienteId !== null) await sql`UPDATE preventivi SET cliente_id = ${clienteId} WHERE id = ${p.id}`;
  return p;
}
async function nuovaFattura(clienteId: number | null, importo = 1000) {
  const [f] = await sql`INSERT INTO fatture (cliente_id, numero, anno, importo, imponibile, data, stato, cliente_nome, cliente_piva)
    VALUES (${clienteId}, ${uid('F')}, 2026, ${importo}, ${importo}, '2026-11-10', 'da_pagare', 'Finta Srl', '09876543210') RETURNING *`;
  return f as Riga;
}

const NON_ESISTE = 999999;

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

describe('R18 · risposte ed errori degli strumenti', () => {
  it('R18 #1 uno strumento che riesce risponde con isError assente o false e un solo blocco text con JSON', async () => {
    const c = await nuovoCliente();
    const p = await nuovoPreventivo(c.id);
    const chiamate: [string, Record<string, unknown>][] = [
      ['lista_preventivi', {}],
      ['leggi_preventivo', { id: p.id }],
      ['lista_clienti', {}],
    ];
    for (const [nome, args] of chiamate) {
      const r = await grezzo(nome, args);
      expect(r.isError === undefined || r.isError === false, nome).toBe(true);
      expect(r.content.length, nome).toBe(1);
      expect(r.content[0].type, nome).toBe('text');
      expect(() => JSON.parse(r.content[0].text), nome).not.toThrow();
    }
    const letto = await strumento('leggi_preventivo', { id: p.id });
    expect(letto.json.id).toBe(p.id);
  });

  it('R18 #2 leggi_preventivo con un id che non esiste: isError true con un testo e nulla cambia', async () => {
    await nuovoPreventivo();
    await erroreSenzaModifiche('leggi_preventivo', { id: NON_ESISTE });
  });

  it('R18 #3 modifica_preventivo e reset_preventivo con un preventivo che non esiste: errore, nessuna riga nuova', async () => {
    await nuovoPreventivo();
    await erroreSenzaModifiche('modifica_preventivo', { id: NON_ESISTE, sezioni: { tempi: 'Tre settimane' } });
    await erroreSenzaModifiche('reset_preventivo', { id: NON_ESISTE, accettazione: true, aperture: true });
  });

  it('R18 #4 registra_pagamento su una fattura che non esiste: errore e nessun pagamento salvato', async () => {
    await nuovaFattura(null);
    await erroreSenzaModifiche('registra_pagamento', { fattura_id: NON_ESISTE, importo: 50, data: '2026-11-20' });
    const [n] = await sql`SELECT COUNT(*)::int AS n FROM pagamenti_fattura WHERE fattura_id = ${NON_ESISTE}`;
    expect(n.n).toBe(0);
  });

  it('R18 #5 elimina_pagamento con un pagamento che non esiste: errore e gli altri pagamenti restano', async () => {
    const f = await nuovaFattura(null);
    await sql`INSERT INTO pagamenti_fattura (fattura_id, data, importo) VALUES (${f.id}, '2026-11-15', 30000)`;
    await erroreSenzaModifiche('elimina_pagamento', { pagamento_id: NON_ESISTE });
    const [n] = await sql`SELECT COUNT(*)::int AS n FROM pagamenti_fattura WHERE fattura_id = ${f.id}`;
    expect(n.n).toBe(1);
  });

  it('R18 #6 lista_preventivi con limite 0, limite 201, limite come testo, stato fuori elenco, e leggi_preventivo senza id: non riescono e nulla cambia', async () => {
    await nuovoPreventivo();
    await fuoriSchema('lista_preventivi', { limite: 0 });
    await fuoriSchema('lista_preventivi', { limite: 201 });
    await fuoriSchema('lista_preventivi', { limite: '5' });
    await fuoriSchema('lista_preventivi', { stato: 'pippo' });
    await fuoriSchema('leggi_preventivo', {});
  });

  it('R18 #7 aggiorna_modello_preventivo con validita_giorni 0 o 16: non riesce e il modello salvato non cambia', async () => {
    await fuoriSchema('aggiorna_modello_preventivo', { validita_giorni: 0 });
    await fuoriSchema('aggiorna_modello_preventivo', { validita_giorni: 16, linee_guida: 'Non deve essere salvato' });
  });

  it('R18 #8 gli strumenti di sola lettura non cambiano nulla nel database', async () => {
    const c = await nuovoCliente();
    const p = await nuovoPreventivo(c.id);
    const f = await nuovaFattura(c.id);
    await sql`INSERT INTO canoni (cliente_id, ore_mese, prezzo_mese, tariffa_extra, inizio) VALUES (${c.id}, 4, 200, 50, '2026-01-01')`;
    const chiamate: [string, Record<string, unknown>][] = [
      ['lista_preventivi', {}],
      ['leggi_preventivo', { id: p.id }],
      ['controlla_preventivo', { cliente: { nome: 'Bozza Finta', email: 'bozza@esempio.test' } }],
      ['leggi_modello_preventivo', {}],
      ['lista_fatture', {}],
      ['preventivi_per_fattura', { fattura_id: f.id }],
      ['lista_societa', {}],
      ['statistiche', { anno: 2026 }],
      ['lista_clienti', {}],
      ['listino', {}],
      ['voci_lavori', {}],
      ['leggi_canone', { cliente_id: c.id }],
    ];
    for (const [nome, args] of chiamate) {
      const prima = await fotografia();
      const r = await strumento(nome, args);
      expect(r.isError, nome).toBe(false);
      expect(await fotografia(), nome).toEqual(prima);
    }
  });

  it('R18 #23 segnali delle risposte riuscite (S2): crea_preventivo → creato: true; modifica_preventivo e aggiorna_modello_preventivo → aggiornato: true', async () => {
    const mail = `${uid('s2v')}@esempio.test`;
    const c = await strumento('crea_preventivo', {
      cliente: { nome: 'Sara Finta', email: mail },
      preventivo: { oggetto: 'Prova dei segnali' },
      sezioni: { voci: { items: [{ descrizione: 'Sviluppo', quantita: 1, prezzo: 500 }] } },
      usa_modello: false,
      conferma_incompleto: true,
    });
    expect(c.isError).toBe(false);
    expect(c.json.creato).toBe(true);
    const righe = (await sql`SELECT id FROM preventivi WHERE cliente_email = ${mail}`) as Riga[];
    expect(righe.length).toBe(1);
    expect(c.json.id).toBe(righe[0].id);

    const m = await strumento('modifica_preventivo', { id: righe[0].id, sezioni: { tempi: 'Tre settimane dalla firma' } });
    expect(m.isError).toBe(false);
    expect(m.json.aggiornato).toBe(true);

    const a = await strumento('aggiorna_modello_preventivo', { linee_guida: 'Tono asciutto e frasi brevi.' });
    expect(a.isError).toBe(false);
    expect(a.json.aggiornato).toBe(true);
    await sql`DELETE FROM impostazioni WHERE chiave = 'modello_preventivo'`; // il modello torna «mai cambiato»
  });

  it('R18 #24 link fissi (A11, contratto §7 E.3): statistiche e imposta_dati_fiscali → gestionale /statistiche, listino → gestionale /listino, leggi_canone → pagina_cliente /canone', async () => {
    const c = await nuovoCliente();
    await sql`INSERT INTO canoni (cliente_id, ore_mese, prezzo_mese, tariffa_extra, inizio) VALUES (${c.id}, 4, 200, 50, '2026-01-01')`;
    const st = await strumento('statistiche', { anno: 2026 });
    expect(st.isError).toBe(false);
    expect(st.json.gestionale).toBe('https://app.esempio.test/statistiche');
    const df = await strumento('imposta_dati_fiscali', { anno: 2025, imposta: 1000, acconti_imposta: 500, contributi: 2000, acconti_contributi: 1000 });
    expect(df.isError).toBe(false);
    expect(df.json.gestionale).toBe('https://app.esempio.test/statistiche');
    const li = await strumento('listino', {});
    expect(li.isError).toBe(false);
    expect(li.json.gestionale).toBe('https://app.esempio.test/listino');
    const lc = await strumento('leggi_canone', { cliente_id: c.id });
    expect(lc.isError).toBe(false);
    expect(lc.json.pagina_cliente).toBe('https://area.esempio.test/canone');
  });
});
