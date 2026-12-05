// Nascosti · R33 · Società: fatturato con centesimi e separato per società, ricollegamento a un altro cliente, altre società intatte, id inesistenti, argomenti fuori schema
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

// ── Aiuti ──
const finisci = async () => {
  while (pendenti.length) await pendenti.shift();
};
let contatore = 0;
const uid = (p: string) => `${p}${++contatore}${Math.random().toString(36).slice(2, 7)}`;
let numeri = 1000;
const nuovoNumero = () => String(++numeri);
let pive = 0;
const nuovaPiva = () => String(80000000000 + ++pive * 1013);
const cent = (x: unknown) => Math.round(Number(x) * 100);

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
  };
}
async function nuovoCliente() {
  const nome = uid('Cliente ');
  const [c] = await sql`INSERT INTO clienti (nome, email) VALUES (${nome}, ${nome.replace(/\s/g, '').toLowerCase() + '@esempio.test'}) RETURNING *`;
  return c as Riga;
}
async function nuovaSocieta(clienteId: number | null = null) {
  const piva = nuovaPiva();
  const [s] = await sql`
    INSERT INTO intestatari (chiave, denominazione, piva, cliente_id)
    VALUES (${'IT' + piva}, ${uid('Societa Finta ')}, ${piva}, ${clienteId}) RETURNING *`;
  return s as Riga;
}
async function fatturaDi(societa: Riga, importo: number, clienteId: number | null = null) {
  const [f] = await sql`
    INSERT INTO fatture (numero, anno, importo, imponibile, data, stato, cliente_nome, cliente_piva, intestatario_id, cliente_id)
    VALUES (${nuovoNumero()}, 2047, ${importo}, ${importo}, '2047-02-02', 'da_pagare', ${societa.denominazione}, ${societa.piva}, ${societa.id}, ${clienteId})
    RETURNING *`;
  return f as Riga;
}
const clienteDellaFattura = async (id: number) => ((await sql`SELECT cliente_id FROM fatture WHERE id = ${id}`)[0] as Riga).cliente_id;
const clienteDellaSocieta = async (id: number) => ((await sql`SELECT cliente_id FROM intestatari WHERE id = ${id}`)[0] as Riga).cliente_id;

const XML_FATTURA = (numero: string, data: string, totale: string, imponibile: string, soc: { piva: string; nome: string }) => `<?xml version="1.0" encoding="UTF-8"?>
<p:FatturaElettronica versione="FPR12" xmlns:p="http://ivaservizi.agenziaentrate.gov.it/docs/xsd/fatture/v1.2">
<FatturaElettronicaHeader>
<DatiTrasmissione><IdTrasmittente><IdPaese>IT</IdPaese><IdCodice>01234567890</IdCodice></IdTrasmittente><ProgressivoInvio>${numero}</ProgressivoInvio><FormatoTrasmissione>FPR12</FormatoTrasmissione><CodiceDestinatario>ABC1234</CodiceDestinatario></DatiTrasmissione>
<CedentePrestatore><DatiAnagrafici><IdFiscaleIVA><IdPaese>IT</IdPaese><IdCodice>01234567890</IdCodice></IdFiscaleIVA><Anagrafica><Nome>Mario</Nome><Cognome>Prova</Cognome></Anagrafica><RegimeFiscale>RF19</RegimeFiscale></DatiAnagrafici><Sede><Indirizzo>Via Finta 1</Indirizzo><CAP>00100</CAP><Comune>Roma</Comune><Provincia>RM</Provincia><Nazione>IT</Nazione></Sede></CedentePrestatore>
<CessionarioCommittente><DatiAnagrafici><IdFiscaleIVA><IdPaese>IT</IdPaese><IdCodice>${soc.piva}</IdCodice></IdFiscaleIVA><Anagrafica><Denominazione>${soc.nome}</Denominazione></Anagrafica></DatiAnagrafici><Sede><Indirizzo>Via Inventata 2</Indirizzo><CAP>20100</CAP><Comune>Milano</Comune><Provincia>MI</Provincia><Nazione>IT</Nazione></Sede></CessionarioCommittente>
</FatturaElettronicaHeader>
<FatturaElettronicaBody>
<DatiGenerali><DatiGeneraliDocumento><TipoDocumento>TD01</TipoDocumento><Divisa>EUR</Divisa><Data>${data}</Data><Numero>${numero}</Numero><ImportoTotaleDocumento>${totale}</ImportoTotaleDocumento><Causale>Sviluppo sito di prova</Causale></DatiGeneraliDocumento></DatiGenerali>
<DatiBeniServizi><DettaglioLinee><NumeroLinea>1</NumeroLinea><Descrizione>Sviluppo sito</Descrizione><Quantita>1.00</Quantita><PrezzoUnitario>${imponibile}</PrezzoUnitario><PrezzoTotale>${imponibile}</PrezzoTotale><AliquotaIVA>0.00</AliquotaIVA><Natura>N2.2</Natura></DettaglioLinee>
<DatiRiepilogo><AliquotaIVA>0.00</AliquotaIVA><Natura>N2.2</Natura><ImponibileImporto>${imponibile}</ImponibileImporto><Imposta>0.00</Imposta><RiferimentoNormativo>Regime forfettario</RiferimentoNormativo></DatiRiepilogo></DatiBeniServizi>
<DatiPagamento><CondizioniPagamento>TP02</CondizioniPagamento><DettaglioPagamento><ModalitaPagamento>MP05</ModalitaPagamento><DataScadenzaPagamento>${data}</DataScadenzaPagamento><ImportoPagamento>${totale}</ImportoPagamento><IBAN>IT00X0000000000000000000000</IBAN></DettaglioPagamento></DatiPagamento>
</FatturaElettronicaBody>
</p:FatturaElettronica>`;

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

describe('R33 · società (casi nascosti)', () => {
  it('R33 #7 fatturato con i centesimi: 0,10 + 0,20 + 100 = 100,30', async () => {
    const s = await nuovaSocieta();
    await fatturaDi(s, 0.1);
    await fatturaDi(s, 0.2);
    await fatturaDi(s, 100);
    const v = (await strumento('lista_societa', {})).json.find((x: any) => x.id === s.id);
    expect(cent(v.fatturato)).toBe(10030);
  });

  it('R33 #8 il fatturato di una società non comprende le fatture di un\'altra società dello stesso cliente', async () => {
    const c = await nuovoCliente();
    const s1 = await nuovaSocieta(c.id);
    const s2 = await nuovaSocieta(c.id);
    await fatturaDi(s1, 1000, c.id);
    await fatturaDi(s2, 250, c.id);
    await fatturaDi(s2, 250, c.id);
    const lista = (await strumento('lista_societa', {})).json;
    expect(cent(lista.find((x: any) => x.id === s1.id).fatturato)).toBe(100000);
    expect(cent(lista.find((x: any) => x.id === s2.id).fatturato)).toBe(50000);
    expect(lista.find((x: any) => x.id === s2.id).cliente_id).toBe(c.id);
  });

  it('R33 #9 ricollegare una società da A a B con aggiorna_fatture: le fatture passano a B', async () => {
    const a = await nuovoCliente();
    const b = await nuovoCliente();
    const s = await nuovaSocieta(a.id);
    const f = await fatturaDi(s, 100, a.id);
    const r = await strumento('collega_societa_cliente', { societa_id: s.id, cliente_id: b.id, aggiorna_fatture: true });
    expect(r.isError).toBe(false);
    expect(await clienteDellaSocieta(s.id)).toBe(b.id);
    expect(await clienteDellaFattura(f.id)).toBe(b.id);
  });

  it('R33 #10 collegare una società non tocca le fatture né il cliente di un\'altra società', async () => {
    const a = await nuovoCliente();
    const b = await nuovoCliente();
    const s1 = await nuovaSocieta();
    const s2 = await nuovaSocieta(a.id);
    await fatturaDi(s1, 100);
    const f2 = await fatturaDi(s2, 100, a.id);
    const f3 = await fatturaDi(s2, 100);
    await strumento('collega_societa_cliente', { societa_id: s1.id, cliente_id: b.id });
    expect(await clienteDellaSocieta(s2.id)).toBe(a.id);
    expect(await clienteDellaFattura(f2.id)).toBe(a.id);
    expect(await clienteDellaFattura(f3.id)).toBeNull();
  });

  it('R33 #11 collegare a un cliente che non esiste: errore e nulla cambia', async () => {
    const s = await nuovaSocieta();
    await fatturaDi(s, 100);
    const prima = await fotografia();
    const r = await strumento('collega_societa_cliente', { societa_id: s.id, cliente_id: 999999 });
    expect(r.isError).toBe(true);
    expect(r.testo.trim().length).toBeGreaterThan(0);
    expect(await fotografia()).toEqual(prima);
  });

  it('R33 #12 argomenti fuori schema (societa_id stringa, cliente_id assente, aggiorna_fatture stringa): la chiamata non riesce e nulla cambia', async () => {
    const c = await nuovoCliente();
    const s = await nuovaSocieta();
    const prima = await fotografia();
    expect(await nonRiesce('collega_societa_cliente', { societa_id: String(s.id), cliente_id: c.id })).toBe(true);
    expect(await nonRiesce('collega_societa_cliente', { societa_id: s.id })).toBe(true);
    expect(await nonRiesce('collega_societa_cliente', { societa_id: s.id, cliente_id: c.id, aggiorna_fatture: 'no' })).toBe(true);
    expect(await fotografia()).toEqual(prima);
  });

  it('R33 #13 lista_societa non cambia nulla nel database', async () => {
    const s = await nuovaSocieta();
    await fatturaDi(s, 100);
    const prima = await fotografia();
    await strumento('lista_societa', {});
    expect(await fotografia()).toEqual(prima);
  });

  it('R33 #14 con aggiorna_fatture: false le fatture importate dopo vanno comunque al cliente della società', async () => {
    const c = await nuovoCliente();
    const soc = { piva: nuovaPiva(), nome: uid('Dopo Finta Srl ') };
    const r1 = await strumento('importa_fattura', { xml: XML_FATTURA(nuovoNumero(), '2047-05-01', '100.00', '100.00', soc) });
    const societaId = ((await sql`SELECT intestatario_id FROM fatture WHERE id = ${r1.json.id}`)[0] as Riga).intestatario_id;
    await strumento('collega_societa_cliente', { societa_id: societaId, cliente_id: c.id, aggiorna_fatture: false });
    expect(await clienteDellaFattura(r1.json.id)).toBeNull();
    const r2 = await strumento('importa_fattura', { xml: XML_FATTURA(nuovoNumero(), '2047-06-01', '300.00', '300.00', soc) });
    expect(await clienteDellaFattura(r2.json.id)).toBe(c.id);
  });

  it('R33 #15 il fatturato in lista_societa conta anche le fatture importate per quella società', async () => {
    const soc = { piva: nuovaPiva(), nome: uid('Somma Finta Srl ') };
    const r1 = await strumento('importa_fattura', { xml: XML_FATTURA(nuovoNumero(), '2047-07-01', '1040.00', '1000.00', soc) });
    await strumento('importa_fattura', { xml: XML_FATTURA(nuovoNumero(), '2047-08-01', '520.00', '500.00', soc) });
    const societaId = ((await sql`SELECT intestatario_id FROM fatture WHERE id = ${r1.json.id}`)[0] as Riga).intestatario_id;
    const v = (await strumento('lista_societa', {})).json.find((x: any) => x.id === societaId);
    expect(cent(v.fatturato)).toBe(156000);
  });

  it('R33 #20 scollegando con aggiorna_fatture: true esplicito anche le fatture con un cliente diverso dalla società passano a NULL; quelle di un\'altra società no (risposta O36)', async () => {
    const a = await nuovoCliente();
    const b = await nuovoCliente();
    const s = await nuovaSocieta(a.id);
    const altra = await nuovaSocieta(a.id);
    const f1 = await fatturaDi(s, 100, a.id);
    const f2 = await fatturaDi(s, 100, b.id);
    const f3 = await fatturaDi(altra, 100, a.id);
    const r = await strumento('collega_societa_cliente', { societa_id: s.id, cliente_id: null, aggiorna_fatture: true });
    expect(r.isError).toBe(false);
    expect(await clienteDellaFattura(f1.id)).toBeNull();
    expect(await clienteDellaFattura(f2.id)).toBeNull();
    expect(await clienteDellaFattura(f3.id)).toBe(a.id);
    expect(await clienteDellaSocieta(altra.id)).toBe(a.id);
  });

  it('R33 #21 scollegando con aggiorna_fatture: false le fatture già salvate restano al cliente (risposta O36)', async () => {
    const c = await nuovoCliente();
    const s = await nuovaSocieta(c.id);
    const f = await fatturaDi(s, 100, c.id);
    await strumento('collega_societa_cliente', { societa_id: s.id, cliente_id: null, aggiorna_fatture: false });
    expect(await clienteDellaSocieta(s.id)).toBeNull();
    expect(await clienteDellaFattura(f.id)).toBe(c.id);
  });

  it('R33 #22 dopo lo scollegamento lista_societa riporta la società senza cliente', async () => {
    const c = await nuovoCliente();
    const s = await nuovaSocieta(c.id);
    await fatturaDi(s, 100, c.id);
    await strumento('collega_societa_cliente', { societa_id: s.id, cliente_id: null });
    const v = (await strumento('lista_societa', {})).json.find((x: any) => x.id === s.id);
    expect(v.cliente_id ?? null).toBeNull();
    expect(cent(v.fatturato)).toBe(10000);
  });

  it('R33 #23 cerca su una parte della denominazione e del nome del cliente, con maiuscole mescolate (risposta O37)', async () => {
    const tag = uid('Cardamomo');
    const piva = nuovaPiva();
    const [s1] = await sql`INSERT INTO intestatari (chiave, denominazione, piva) VALUES (${'IT' + piva}, ${'Officina ' + tag + ' Srl'}, ${piva}) RETURNING *`;
    const tagC = uid('Zafferano');
    const [c] = await sql`INSERT INTO clienti (nome, email) VALUES (${'Bottega ' + tagC}, ${uid('zaf') + '@esempio.test'}) RETURNING *`;
    const s2 = await nuovaSocieta(c.id);
    const mescola = (t: string) => t.split('').map((ch, i) => (i % 2 ? ch.toUpperCase() : ch.toLowerCase())).join('');
    expect((await strumento('lista_societa', { cerca: mescola(tag) })).json.map((x: any) => x.id)).toEqual([s1.id]);
    expect((await strumento('lista_societa', { cerca: mescola(tagC) })).json.map((x: any) => x.id)).toEqual([s2.id]);
  });

  it('R33 #24 cerca su una parte della P.IVA trova la società; un testo che non c\'è dà un elenco vuoto (risposta O37)', async () => {
    const s = await nuovaSocieta();
    const r = await strumento('lista_societa', { cerca: s.piva.slice(3, 11) });
    expect(r.json.map((x: any) => x.id)).toContain(s.id);
    const vuoto = await strumento('lista_societa', { cerca: uid('NessunaSocietaCosi') });
    expect(vuoto.isError).toBe(false);
    expect(vuoto.json).toEqual([]);
  });

  it('R33 #25 una società senza fatture e senza cliente compare con fatturato 0 anche cercandola (risposta O37)', async () => {
    const s = await nuovaSocieta();
    const r = await strumento('lista_societa', { cerca: s.denominazione });
    expect(r.json.map((x: any) => x.id)).toEqual([s.id]);
    expect(cent(r.json[0].fatturato)).toBe(0);
  });

  it('R33 #27 risposta di collega_societa_cliente per una società senza fatture: fatture_aggiornate: 0, con la denominazione e il cliente_id passato (A8)', async () => {
    const c = await nuovoCliente();
    const s = await nuovaSocieta();
    const r = await strumento('collega_societa_cliente', { societa_id: s.id, cliente_id: c.id });
    expect(r.isError).toBe(false);
    expect(r.json).toEqual({ societa: s.denominazione, cliente_id: c.id, fatture_aggiornate: 0 });
  });

  it('R33 #28 risposta di collega_societa_cliente con tre fatture della società e una di un\'altra società: fatture_aggiornate: 3 e la fattura dell\'altra società resta com\'era (A8)', async () => {
    const c = await nuovoCliente();
    const s = await nuovaSocieta();
    const altra = await nuovaSocieta();
    await fatturaDi(s, 100);
    await fatturaDi(s, 200);
    await fatturaDi(s, 300);
    const fAltra = await fatturaDi(altra, 400);
    const r = await strumento('collega_societa_cliente', { societa_id: s.id, cliente_id: c.id, aggiorna_fatture: true });
    expect(r.isError).toBe(false);
    expect(r.json).toEqual({ societa: s.denominazione, cliente_id: c.id, fatture_aggiornate: 3 });
    expect(await clienteDellaFattura(fAltra.id)).toBeNull();
  });
});
