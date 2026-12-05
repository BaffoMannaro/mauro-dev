// Visibili · R28 · Elenco e lettura dei preventivi: ordine per data di creazione, limite (predefinito 30), filtri stato e cerca, aperture del link; leggi_preventivo con sezioni, fatture e aperture, senza richiesta_tardiva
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

/** Preventivo creato `oreFa` ore fa, con i campi di ricerca indicati. */
async function prev(o: { oggetto: string; nome?: string; azienda?: string | null; oreFa?: number; stato?: string; meta?: unknown }) {
  const p = (await inserisciPreventivo({
    cliente: { nome: o.nome ?? 'Cliente Finto', azienda: o.azienda ?? null, email: `${uid('prev')}@esempio.test` },
    oggetto: o.oggetto,
    voci: [{ descrizione: 'Sviluppo', quantita: 1, prezzo: 1000 }],
    scadenza: traGiorni(10),
    meta: o.meta,
  })) as Riga;
  await sql`UPDATE preventivi SET created_at = NOW() - (${o.oreFa ?? 0}::int * interval '1 hour'), stato = ${o.stato ?? 'inviato'} WHERE id = ${p.id}`;
  return p;
}
async function visita(preventivoId: number, quando: string, pdf = false) {
  await sql`INSERT INTO preventivi_visite (preventivo_id, visita_id, iniziata_at, ultima_at, durata_s, pdf)
    VALUES (${preventivoId}, ${uid('vis')}, ${quando}, ${quando}, 30, ${pdf})`;
}
const ids = (lista: any[]) => lista.map((x) => x.id as number);
const oggiRoma = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
/** Aggiunge n giorni di calendario a una data 'AAAA-MM-GG'. */
const piuGiorni = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
/** Preventivo con la scadenza indicata (null = senza scadenza): inserisciPreventivo la salva com'è (P2). */
async function prevScadenza(oggetto: string, scadenza: string | null) {
  return (await inserisciPreventivo({
    cliente: { nome: 'Cliente Finto', email: `${uid('scad')}@esempio.test` },
    oggetto,
    voci: [{ descrizione: 'Sviluppo', quantita: 1, prezzo: 1000 }],
    ...(scadenza === null ? {} : { scadenza }),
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

describe('R28 · elenco e lettura', () => {
  it('R28 #1 lista_preventivi elenca dal più recente per data di creazione, non per id', async () => {
    const m = uid('Ordine');
    const p1 = await prev({ oggetto: `${m} uno`, oreFa: 24 });
    const p2 = await prev({ oggetto: `${m} due`, oreFa: 72 });
    const p3 = await prev({ oggetto: `${m} tre`, oreFa: 48 });
    const r = await strumento('lista_preventivi', { cerca: m });
    expect(r.isError).toBe(false);
    expect(ids(r.json)).toEqual([p1.id, p3.id, p2.id]);
  });

  it('R28 #2 limite 2 su cinque preventivi: i due più recenti', async () => {
    const m = uid('Limite');
    const p: Riga[] = [];
    for (const ore of [5, 1, 4, 2, 3]) p.push(await prev({ oggetto: `${m} ${ore}`, oreFa: ore }));
    const r = await strumento('lista_preventivi', { cerca: m, limite: 2 });
    expect(ids(r.json)).toEqual([p[1].id, p[3].id]);
  });

  it('R28 #3 senza limite ne restituisce al massimo 30: su 31 manca solo il più vecchio', async () => {
    const m = uid('Trenta');
    const creati: Riga[] = [];
    for (let i = 1; i <= 31; i++) creati.push(await prev({ oggetto: `${m} n${i}`, oreFa: i }));
    const r = await strumento('lista_preventivi', { cerca: m });
    expect(r.json.length).toBe(30);
    expect(ids(r.json)).not.toContain(creati[30].id);
    expect(ids(r.json)[0]).toBe(creati[0].id);
    expect(ids(r.json)[29]).toBe(creati[29].id);
  });

  it('R28 #4 il filtro stato tiene solo quello stato', async () => {
    const m = uid('Stato');
    const inv = await prev({ oggetto: `${m} a`, stato: 'inviato', oreFa: 1 });
    const acc1 = await prev({ oggetto: `${m} b`, stato: 'accettato', oreFa: 2 });
    await prev({ oggetto: `${m} c`, stato: 'rifiutato', oreFa: 3 });
    const acc2 = await prev({ oggetto: `${m} d`, stato: 'accettato', oreFa: 4 });
    const r = await strumento('lista_preventivi', { cerca: m, stato: 'accettato' });
    expect(ids(r.json)).toEqual([acc1.id, acc2.id]);
    const r2 = await strumento('lista_preventivi', { cerca: m, stato: 'inviato' });
    expect(ids(r2.json)).toEqual([inv.id]);
  });

  it('R28 #5 cerca trova il testo nel nome del cliente, nell\'azienda o nell\'oggetto, senza distinguere maiuscole e minuscole', async () => {
    const m = uid('cerca').toLowerCase();
    const perNome = await prev({ oggetto: 'Sito qualunque', nome: `Ada ${m} Finta`, oreFa: 1 });
    const perAzienda = await prev({ oggetto: 'Altro sito', azienda: `${m.toUpperCase()} Srl`, oreFa: 2 });
    const perOggetto = await prev({ oggetto: `Restyling ${m}`, oreFa: 3 });
    await prev({ oggetto: 'Nessun legame', oreFa: 4 });
    const r = await strumento('lista_preventivi', { cerca: m.toUpperCase() });
    expect(ids(r.json)).toEqual([perNome.id, perAzienda.id, perOggetto.id]);
    const r2 = await strumento('lista_preventivi', { cerca: m });
    expect(ids(r2.json)).toEqual([perNome.id, perAzienda.id, perOggetto.id]);
  });

  it('R28 #6 per ogni preventivo dice quante volte è stato aperto il link e quando l\'ultima volta (ultima_at come timestamp ISO; null se mai aperto)', async () => {
    const m = uid('Aperture');
    const aperto = await prev({ oggetto: `${m} aperto`, oreFa: 1 });
    const mai = await prev({ oggetto: `${m} mai`, oreFa: 2 });
    await visita(aperto.id, '2026-10-15T12:00:00Z');
    await visita(aperto.id, '2026-11-20T12:00:00Z');
    await visita(aperto.id, '2026-11-01T12:00:00Z');
    const r = await strumento('lista_preventivi', { cerca: m });
    const a = r.json.find((x: any) => x.id === aperto.id);
    const z = r.json.find((x: any) => x.id === mai.id);
    expect(a.aperture_link).toBe(3);
    expect(typeof a.ultima_apertura).toBe('string');
    expect(a.ultima_apertura).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);
    expect(new Date(a.ultima_apertura).toISOString()).toBe('2026-11-20T12:00:00.000Z');
    expect(z.aperture_link).toBe(0);
    expect(z.ultima_apertura).toBeNull();
  });

  it('R28 #7 leggi_preventivo: sezioni, fatture collegate e aperture del link, senza richiesta_tardiva', async () => {
    const meta = {
      cliente: { nome: 'Lia Finta', email: 'lia@esempio.test' },
      preventivo: { oggetto: 'Sito con sezioni' },
      sezioni: {
        intro: 'Introduzione di prova',
        voci: { items: [{ descrizione: 'Sviluppo', quantita: 1, prezzo: 1000 }] },
        tranches: [{ descrizione: 'Alla firma', percentuale: 100 }],
        tempi: 'Due settimane',
      },
    };
    const p = await prev({ oggetto: 'Sito con sezioni', meta });
    await sql`UPDATE preventivi SET richiesta_tardiva = ${JSON.stringify({ nome: 'Ugo', cognome: 'Finto', email: 'ugo@esempio.test', messaggio: null, ip: null, ua: null, inviata_at: '2026-11-01T10:00:00.000Z' })}::jsonb WHERE id = ${p.id}`;
    const numero = uid('FT');
    await sql`INSERT INTO fatture (preventivo_id, numero, anno, importo, imponibile, data, cliente_nome)
      VALUES (${p.id}, ${numero}, 2026, 500, 500, '2026-11-10', 'Finta Srl')`;
    await visita(p.id, '2026-11-02T12:00:00Z', true);
    await visita(p.id, '2026-11-03T12:00:00Z');
    const r = await strumento('leggi_preventivo', { id: p.id });
    expect(r.isError).toBe(false);
    expect(r.json.id).toBe(p.id);
    expect(r.json.dati).toMatchObject(meta);
    expect(r.json.fatture.length).toBe(1);
    expect(JSON.stringify(r.json.fatture)).toContain(numero);
    expect(r.json.aperture_link.riepilogo.aperture).toBe(2);
    expect(r.json.aperture_link.visite.length).toBe(2);
    expect(r.testo).not.toContain('richiesta_tardiva');
  });

  it('R28 #17 leggi_preventivo: ogni fattura collegata ha id, numero, data, importo (totale documento) e stato', async () => {
    const p = await prev({ oggetto: uid('Campi fattura ') });
    const numero = uid('FT');
    const [f] = await sql`INSERT INTO fatture (preventivo_id, numero, anno, importo, imponibile, contributo, data, cliente_nome)
      VALUES (${p.id}, ${numero}, 2026, 1040, 1000, 40, '2026-11-10', 'Finta Srl') RETURNING id`;
    const r = await strumento('leggi_preventivo', { id: p.id });
    expect(r.isError).toBe(false);
    expect(r.json.fatture.length).toBe(1);
    const x = r.json.fatture[0];
    expect(x.id).toBe(f.id);
    expect(x.numero).toBe(numero);
    expect(String(x.data).slice(0, 10)).toBe('2026-11-10');
    expect(Number(x.importo)).toBe(1040);
    expect(x.stato).toBe('da_pagare');
  });

  it('R28 #21 campo scaduto in lista_preventivi e leggi_preventivo (A1, R18, E3, E4): inviato scaduto 5 giorni fa → true; inviato con scadenza fra 5 giorni → false; accettato scaduto → false; inviato senza scadenza → false', async () => {
    const m = uid('Scaduto');
    const scaduto = await prevScadenza(`${m} a`, piuGiorni(oggiRoma(), -5));
    const valido = await prevScadenza(`${m} b`, piuGiorni(oggiRoma(), 5));
    const accettato = await prevScadenza(`${m} c`, piuGiorni(oggiRoma(), -5));
    await sql`UPDATE preventivi SET stato = 'accettato' WHERE id = ${accettato.id}`;
    const senza = await prevScadenza(`${m} d`, null);
    const attesi: Record<string, boolean> = {
      [scaduto.id]: true,
      [valido.id]: false,
      [accettato.id]: false,
      [senza.id]: false,
    };
    const lista = await strumento('lista_preventivi', { cerca: m });
    expect(lista.isError).toBe(false);
    expect(Object.fromEntries(lista.json.map((x: any) => [String(x.id), x.scaduto]))).toEqual(attesi);
    const letti: Record<string, unknown> = {};
    for (const p of [scaduto, valido, accettato, senza]) {
      const r = await strumento('leggi_preventivo', { id: p.id });
      expect(r.isError).toBe(false);
      letti[String(p.id)] = r.json.scaduto;
    }
    expect(letti).toEqual(attesi);
  });

  it('R28 #22 cliente nelle risposte è l\'azienda se c\'è, altrimenti il nome (S1): lista_preventivi e leggi_preventivo', async () => {
    const m = uid('S1');
    const conAzienda = await prev({ oggetto: `${m} a`, nome: 'Ada Finta', azienda: 'Beta Srl', oreFa: 1 });
    const senzaAzienda = await prev({ oggetto: `${m} b`, nome: 'Ugo Finto', oreFa: 2 });
    const lista = await strumento('lista_preventivi', { cerca: m });
    expect(lista.isError).toBe(false);
    expect(lista.json.map((x: any) => [x.id, x.cliente])).toEqual([
      [conAzienda.id, 'Beta Srl'],
      [senzaAzienda.id, 'Ugo Finto'],
    ]);
    const a = await strumento('leggi_preventivo', { id: conAzienda.id });
    expect(a.json.cliente).toBe('Beta Srl');
    const b = await strumento('leggi_preventivo', { id: senzaAzienda.id });
    expect(b.json.cliente).toBe('Ugo Finto');
  });

  it('R28 #23 creato_il è il giorno di creazione sul calendario di Roma (S11): creato alle 00:30 di Roma del 2 marzo 2026 (2026-03-01T23:30:00Z) → 2026-03-02', async () => {
    const m = uid('Roma');
    const p = await prev({ oggetto: `${m} notte` });
    await sql`UPDATE preventivi SET created_at = '2026-03-01T23:30:00Z' WHERE id = ${p.id}`;
    const lista = await strumento('lista_preventivi', { cerca: m });
    expect(lista.isError).toBe(false);
    expect(lista.json.map((x: any) => [x.id, x.creato_il])).toEqual([[p.id, '2026-03-02']]);
    const letto = await strumento('leggi_preventivo', { id: p.id });
    expect(letto.isError).toBe(false);
    expect(letto.json.creato_il).toBe('2026-03-02');
  });
});
