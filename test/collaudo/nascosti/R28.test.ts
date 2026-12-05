// Nascosti · R28 · Elenco e lettura: limiti 1, 31 e 200, ordine per creazione e non per modifica, cerca con % e _, filtri combinati, aperture per preventivo, fatture collegate e scollegate, nessuna richiesta_tardiva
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

async function prev(o: { oggetto: string; nome?: string; azienda?: string | null; oreFa?: number; stato?: string }) {
  const p = (await inserisciPreventivo({
    cliente: { nome: o.nome ?? 'Cliente Finto', azienda: o.azienda ?? null, email: `${uid('prev')}@esempio.test` },
    oggetto: o.oggetto,
    voci: [{ descrizione: 'Sviluppo', quantita: 1, prezzo: 1000 }],
    scadenza: traGiorni(10),
  })) as Riga;
  await sql`UPDATE preventivi SET created_at = NOW() - (${o.oreFa ?? 0}::int * interval '1 hour'), stato = ${o.stato ?? 'inviato'} WHERE id = ${p.id}`;
  return p;
}
async function visita(preventivoId: number, quando: string) {
  await sql`INSERT INTO preventivi_visite (preventivo_id, visita_id, iniziata_at, ultima_at, durata_s)
    VALUES (${preventivoId}, ${uid('vis')}, ${quando}, ${quando}, 20)`;
}
async function fattura(preventivoId: number | null) {
  const numero = uid('FT');
  const [f] = await sql`INSERT INTO fatture (preventivo_id, numero, anno, importo, imponibile, data, cliente_nome)
    VALUES (${preventivoId}, ${numero}, 2026, 300, 300, '2026-11-10', 'Finta Srl') RETURNING *`;
  return f as Riga;
}
const ids = (lista: any[]) => lista.map((x) => x.id as number);
const oggiRoma = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const piuGiorni = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
async function prevScadenza(oggetto: string, scadenza: string | null) {
  return (await inserisciPreventivo({
    cliente: { nome: 'Cliente Finto', email: `${uid('scad')}@esempio.test` },
    oggetto,
    voci: [{ descrizione: 'Sviluppo', quantita: 1, prezzo: 1000 }],
    ...(scadenza === null ? {} : { scadenza }),
  })) as Riga;
}
const GIORNO = /^\d{4}-\d{2}-\d{2}$/;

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

describe('R28 · elenco e lettura (casi nascosti)', () => {
  it('R28 #8 limite 1 dà solo il più recente; limite 200 con tre preventivi li dà tutti e tre in ordine', async () => {
    const m = uid('Bordi');
    const vecchio = await prev({ oggetto: `${m} v`, oreFa: 30 });
    const nuovo = await prev({ oggetto: `${m} n`, oreFa: 10 });
    const medio = await prev({ oggetto: `${m} m`, oreFa: 20 });
    const uno = await strumento('lista_preventivi', { cerca: m, limite: 1 });
    expect(ids(uno.json)).toEqual([nuovo.id]);
    const tutti = await strumento('lista_preventivi', { cerca: m, limite: 200 });
    expect(ids(tutti.json)).toEqual([nuovo.id, medio.id, vecchio.id]);
  });

  it('R28 #9 l\'ordine segue la data di creazione anche se il più vecchio è stato modificato per ultimo', async () => {
    const m = uid('Modificato');
    const vecchio = await prev({ oggetto: `${m} vecchio`, oreFa: 100 });
    const recente = await prev({ oggetto: `${m} recente`, oreFa: 2 });
    await sql`UPDATE preventivi SET updated_at = NOW() + interval '1 hour' WHERE id = ${vecchio.id}`;
    const r = await strumento('lista_preventivi', { cerca: m });
    expect(ids(r.json)).toEqual([recente.id, vecchio.id]);
  });

  it('R28 #10 cerca prende % e _ come caratteri del testo, non come jolly', async () => {
    const m = uid('Jolly');
    const conPercento = await prev({ oggetto: `${m} sconto 50% incluso`, oreFa: 1 });
    await prev({ oggetto: `${m} sconto 500 incluso`, oreFa: 2 });
    const conTrattino = await prev({ oggetto: `${m} file a_b`, oreFa: 3 });
    await prev({ oggetto: `${m} file axb`, oreFa: 4 });
    const r = await strumento('lista_preventivi', { cerca: `${m} sconto 50%` });
    expect(ids(r.json)).toEqual([conPercento.id]);
    const r2 = await strumento('lista_preventivi', { cerca: `${m} file a_b` });
    expect(ids(r2.json)).toEqual([conTrattino.id]);
  });

  it('R28 #11 ciascuno dei quattro stati, con cerca: un solo preventivo per stato', async () => {
    const m = uid('Quattro');
    const per: Record<string, number> = {};
    let ore = 1;
    for (const stato of ['inviato', 'accettato', 'rifiutato', 'archiviato']) {
      per[stato] = (await prev({ oggetto: `${m} ${stato}`, stato, oreFa: ore++ })).id;
    }
    for (const stato of ['inviato', 'accettato', 'rifiutato', 'archiviato']) {
      const r = await strumento('lista_preventivi', { cerca: m, stato });
      expect(ids(r.json), stato).toEqual([per[stato]]);
    }
  });

  it('R28 #12 cerca senza corrispondenze dà un elenco vuoto; cerca a maiuscole miste trova l\'azienda', async () => {
    const m = uid('Vuoto');
    const r = await strumento('lista_preventivi', { cerca: `${m} inesistente` });
    expect(r.isError).toBe(false);
    expect(r.json).toEqual([]);
    const az = uid('MiStA');
    const p = await prev({ oggetto: 'Oggetto neutro', azienda: `Studio ${az.toLowerCase()} Associati`, oreFa: 1 });
    const r2 = await strumento('lista_preventivi', { cerca: `sTuDiO ${az.toUpperCase()}` });
    expect(ids(r2.json)).toEqual([p.id]);
  });

  it('R28 #13 le aperture contano solo quelle del preventivo e l\'ultima è la sua, anche se un altro preventivo è stato aperto dopo', async () => {
    const m = uid('Visite');
    const a = await prev({ oggetto: `${m} a`, oreFa: 1 });
    const b = await prev({ oggetto: `${m} b`, oreFa: 2 });
    await visita(a.id, '2026-09-05T12:00:00Z');
    await visita(a.id, '2026-09-01T12:00:00Z');
    await visita(b.id, '2026-11-25T12:00:00Z');
    await visita(b.id, '2026-11-24T12:00:00Z');
    await visita(b.id, '2026-11-23T12:00:00Z');
    await visita(b.id, '2026-11-22T12:00:00Z');
    const r = await strumento('lista_preventivi', { cerca: m });
    const ra = r.json.find((x: any) => x.id === a.id);
    const rb = r.json.find((x: any) => x.id === b.id);
    expect(ra.aperture_link).toBe(2);
    expect(rb.aperture_link).toBe(4);
    expect(new Date(ra.ultima_apertura).toISOString()).toBe('2026-09-05T12:00:00.000Z');
    expect(new Date(rb.ultima_apertura).toISOString()).toBe('2026-11-25T12:00:00.000Z');
  });

  it('R28 #14 leggi_preventivo elenca solo le fatture collegate a quel preventivo; una fattura scollegata sparisce', async () => {
    const p = await prev({ oggetto: uid('Fatture ') });
    const altro = await prev({ oggetto: uid('Altro ') });
    const f1 = await fattura(p.id);
    const f2 = await fattura(p.id);
    const f3 = await fattura(altro.id);
    const r = await strumento('leggi_preventivo', { id: p.id });
    expect(r.json.fatture.length).toBe(2);
    const testo = JSON.stringify(r.json.fatture);
    expect(testo).toContain(f1.numero);
    expect(testo).toContain(f2.numero);
    expect(testo).not.toContain(f3.numero);
    await sql`UPDATE fatture SET preventivo_id = NULL WHERE id = ${f1.id}`;
    const r2 = await strumento('leggi_preventivo', { id: p.id });
    expect(r2.json.fatture.length).toBe(1);
    expect(JSON.stringify(r2.json.fatture)).not.toContain(f1.numero);
  });

  it('R28 #15 una richiesta_tardiva salvata con esito non compare né in leggi_preventivo né in lista_preventivi', async () => {
    const m = uid('Tardiva');
    const p = await prev({ oggetto: `${m} chiuso`, stato: 'rifiutato' });
    const rt = { nome: 'Ugo', cognome: 'Finto', email: 'ugo@esempio.test', messaggio: 'Messaggio-segreto-tardivo', ip: '10.0.0.1', ua: 'Prova', inviata_at: '2026-11-01T10:00:00.000Z', esito: 'rifiutata', esito_at: '2026-11-02T10:00:00.000Z' };
    await sql`UPDATE preventivi SET richiesta_tardiva = ${JSON.stringify(rt)}::jsonb WHERE id = ${p.id}`;
    const letto = await strumento('leggi_preventivo', { id: p.id });
    expect(letto.isError).toBe(false);
    expect(letto.testo).not.toContain('richiesta_tardiva');
    expect(letto.testo).not.toContain('Messaggio-segreto-tardivo');
    const lista = await strumento('lista_preventivi', { cerca: m });
    expect(ids(lista.json)).toEqual([p.id]);
    expect(lista.testo).not.toContain('richiesta_tardiva');
    expect(lista.testo).not.toContain('Messaggio-segreto-tardivo');
  });

  it('R28 #16 limite 31 su 33 preventivi: esattamente 31, oltre il predefinito, i più recenti', async () => {
    const m = uid('TrentUno');
    const creati: Riga[] = [];
    for (let i = 1; i <= 33; i++) creati.push(await prev({ oggetto: `${m} n${i}`, oreFa: i }));
    const r = await strumento('lista_preventivi', { cerca: m, limite: 31 });
    expect(r.json.length).toBe(31);
    expect(ids(r.json)).not.toContain(creati[31].id);
    expect(ids(r.json)).not.toContain(creati[32].id);
    expect(ids(r.json)[30]).toBe(creati[30].id);
  });

  it('R28 #18 ultima_apertura è ultima_at della visita più recente, non iniziata_at', async () => {
    const m = uid('UltimaAt');
    const p = await prev({ oggetto: `${m} p`, oreFa: 1 });
    await sql`INSERT INTO preventivi_visite (preventivo_id, visita_id, iniziata_at, ultima_at, durata_s)
      VALUES (${p.id}, ${uid('vis')}, '2026-10-01T08:00:00Z', '2026-10-01T08:05:00Z', 300)`;
    await sql`INSERT INTO preventivi_visite (preventivo_id, visita_id, iniziata_at, ultima_at, durata_s)
      VALUES (${p.id}, ${uid('vis')}, '2026-11-15T09:00:00Z', '2026-11-15T09:47:30Z', 2850)`;
    const r = await strumento('lista_preventivi', { cerca: m });
    const x = r.json.find((y: any) => y.id === p.id);
    expect(x.aperture_link).toBe(2);
    expect(new Date(x.ultima_apertura).toISOString()).toBe('2026-11-15T09:47:30.000Z');
  });

  it('R28 #19 a parità di data di creazione viene prima l\'id più alto, anche con limite 1', async () => {
    const m = uid('Pari');
    const a = await prev({ oggetto: `${m} a` });
    const b = await prev({ oggetto: `${m} b` });
    const c = await prev({ oggetto: `${m} c` });
    await sql`UPDATE preventivi SET created_at = '2026-06-01T10:00:00Z' WHERE id IN (${a.id}, ${b.id}, ${c.id})`;
    const r = await strumento('lista_preventivi', { cerca: m });
    expect(ids(r.json)).toEqual([c.id, b.id, a.id]);
    const uno = await strumento('lista_preventivi', { cerca: m, limite: 1 });
    expect(ids(uno.json)).toEqual([c.id]);
  });

  it('R28 #20 leggi_preventivo: campi di due fatture (una pagata, una da pagare) con importo = totale documento e non imponibile', async () => {
    const p = await prev({ oggetto: uid('Due fatture ') });
    const n1 = uid('FT');
    const n2 = uid('FT');
    const [f1] = await sql`INSERT INTO fatture (preventivo_id, numero, anno, importo, imponibile, contributo, data, stato, pagata_il, cliente_nome)
      VALUES (${p.id}, ${n1}, 2026, 520, 500, 20, '2026-03-05', 'pagata', '2026-03-20', 'Finta Srl') RETURNING id`;
    await sql`INSERT INTO pagamenti_fattura (fattura_id, data, importo) VALUES (${f1.id}, '2026-03-20', 52000)`;
    const [f2] = await sql`INSERT INTO fatture (preventivo_id, numero, anno, importo, imponibile, contributo, data, cliente_nome)
      VALUES (${p.id}, ${n2}, 2026, 260, 250, 10, '2026-07-09', 'Finta Srl') RETURNING id`;
    const r = await strumento('leggi_preventivo', { id: p.id });
    const per = new Map<number, any>(r.json.fatture.map((x: any) => [x.id, x]));
    expect([...per.keys()].sort((x, y) => x - y)).toEqual([f1.id, f2.id].sort((x, y) => x - y));
    const x1 = per.get(f1.id);
    const x2 = per.get(f2.id);
    expect(x1.numero).toBe(n1);
    expect(String(x1.data).slice(0, 10)).toBe('2026-03-05');
    expect(Number(x1.importo)).toBe(520);
    expect(x1.stato).toBe('pagata');
    expect(x2.numero).toBe(n2);
    expect(String(x2.data).slice(0, 10)).toBe('2026-07-09');
    expect(Number(x2.importo)).toBe(260);
    expect(x2.stato).toBe('da_pagare');
  });

  it('R28 #24 creato_il è una stringa AAAA-MM-GG, non un timestamp con l\'ora (A2, R18, contratto §7 E.3 n. 1 e 2): lista_preventivi e leggi_preventivo', async () => {
    const m = uid('Formato');
    const a = await prev({ oggetto: `${m} a`, oreFa: 1 });
    const b = await prev({ oggetto: `${m} b`, oreFa: 30 });
    const c = await prev({ oggetto: `${m} c` });
    await sql`UPDATE preventivi SET created_at = '2026-03-01T23:30:00Z' WHERE id = ${c.id}`;
    const lista = await strumento('lista_preventivi', { cerca: m });
    expect(lista.isError).toBe(false);
    expect(lista.json.length).toBe(3);
    for (const x of lista.json) {
      expect(typeof x.creato_il, String(x.id)).toBe('string');
      expect(x.creato_il, String(x.id)).toMatch(GIORNO);
    }
    for (const p of [a, b, c]) {
      const r = await strumento('leggi_preventivo', { id: p.id });
      expect(r.isError).toBe(false);
      expect(typeof r.json.creato_il).toBe('string');
      expect(r.json.creato_il).toMatch(GIORNO);
    }
  });

  it('R28 #25 scaduto ai bordi (A1, R18, E3): inviato con scadenza oggi (Roma) → false, ieri → true; rifiutato e archiviato con scadenza passata → false', async () => {
    const m = uid('Bordo');
    const oggi = await prevScadenza(`${m} oggi`, oggiRoma());
    const ieri = await prevScadenza(`${m} ieri`, piuGiorni(oggiRoma(), -1));
    const rifiutato = await prevScadenza(`${m} rif`, piuGiorni(oggiRoma(), -5));
    const archiviato = await prevScadenza(`${m} arc`, piuGiorni(oggiRoma(), -5));
    await sql`UPDATE preventivi SET stato = 'rifiutato' WHERE id = ${rifiutato.id}`;
    await sql`UPDATE preventivi SET stato = 'archiviato' WHERE id = ${archiviato.id}`;
    const attesi: Record<string, boolean> = {
      [oggi.id]: false,
      [ieri.id]: true,
      [rifiutato.id]: false,
      [archiviato.id]: false,
    };
    const lista = await strumento('lista_preventivi', { cerca: m });
    expect(lista.isError).toBe(false);
    expect(Object.fromEntries(lista.json.map((x: any) => [String(x.id), x.scaduto]))).toEqual(attesi);
    const letti: Record<string, unknown> = {};
    for (const p of [oggi, ieri, rifiutato, archiviato]) letti[String(p.id)] = (await strumento('leggi_preventivo', { id: p.id })).json.scaduto;
    expect(letti).toEqual(attesi);
  });

  it('R28 #26 creato_il sul calendario di Roma (S11): estate 2026-07-14T22:30:00Z → 2026-07-15; 2026-03-02T22:59:00Z (23:59 a Roma) → 2026-03-02; 2026-10-31T23:30:00Z (00:30 a Roma, ora solare) → 2026-11-01', async () => {
    const m = uid('RomaN');
    const casi: [string, string][] = [
      ['2026-07-14T22:30:00Z', '2026-07-15'],
      ['2026-03-02T22:59:00Z', '2026-03-02'],
      ['2026-10-31T23:30:00Z', '2026-11-01'],
    ];
    const attesi: Record<string, string> = {};
    for (const [i, [quando, giorno]] of casi.entries()) {
      const p = await prev({ oggetto: `${m} ${i}` });
      await sql`UPDATE preventivi SET created_at = ${quando} WHERE id = ${p.id}`;
      attesi[String(p.id)] = giorno;
    }
    const lista = await strumento('lista_preventivi', { cerca: m });
    expect(lista.isError).toBe(false);
    expect(Object.fromEntries(lista.json.map((x: any) => [String(x.id), x.creato_il]))).toEqual(attesi);
    const letti: Record<string, unknown> = {};
    for (const id of Object.keys(attesi)) letti[id] = (await strumento('leggi_preventivo', { id: Number(id) })).json.creato_il;
    expect(letti).toEqual(attesi);
  });

  it('R28 #27 cliente segue l\'azienda della colonna (S1): senza azienda è il nome; dopo aver scritto cliente_azienda è l\'azienda; anche con il filtro stato', async () => {
    const m = uid('S1n');
    const p = await prev({ oggetto: `${m} p`, nome: 'Lia Finta', azienda: null, stato: 'accettato' });
    const prima = await strumento('lista_preventivi', { cerca: m, stato: 'accettato' });
    expect(prima.json.map((x: any) => x.cliente)).toEqual(['Lia Finta']);
    expect((await strumento('leggi_preventivo', { id: p.id })).json.cliente).toBe('Lia Finta');
    await sql`UPDATE preventivi SET cliente_azienda = 'Gamma Snc' WHERE id = ${p.id}`;
    const dopo = await strumento('lista_preventivi', { cerca: m, stato: 'accettato' });
    expect(dopo.json.map((x: any) => x.cliente)).toEqual(['Gamma Snc']);
    expect((await strumento('leggi_preventivo', { id: p.id })).json.cliente).toBe('Gamma Snc');
  });

  it('R28 #28 cliente_azienda uguale a "" vale «nessuna azienda» (T3): cliente è il nome, in lista_preventivi e in leggi_preventivo', async () => {
    const m = uid('T3n');
    const p = await prev({ oggetto: `${m} p`, nome: 'Rino Finto', azienda: null, stato: 'inviato' });
    await sql`UPDATE preventivi SET cliente_azienda = '' WHERE id = ${p.id}`;
    const lista = await strumento('lista_preventivi', { cerca: m });
    expect(lista.isError).toBe(false);
    expect(lista.json.map((x: any) => x.cliente)).toEqual(['Rino Finto']);
    expect((await strumento('leggi_preventivo', { id: p.id })).json.cliente).toBe('Rino Finto');
  });
});
