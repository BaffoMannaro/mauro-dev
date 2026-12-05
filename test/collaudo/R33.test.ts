// Visibili · R33 · Società: lista_societa (dati fiscali, cliente, fatturato) e collega_societa_cliente (aggiorna_fatture, null, fatture importate dopo)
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
let numeri = 900;
const nuovoNumero = () => String(++numeri);
let pive = 0;
/** P.IVA finta di 11 cifre, unica nel file. */
const nuovaPiva = () => String(70000000000 + ++pive * 1009);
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
    VALUES (${nuovoNumero()}, 2046, ${importo}, ${importo}, '2046-02-02', 'da_pagare', ${societa.denominazione}, ${societa.piva}, ${societa.id}, ${clienteId})
    RETURNING *`;
  return f as Riga;
}
const clienteDellaFattura = async (id: number) => ((await sql`SELECT cliente_id FROM fatture WHERE id = ${id}`)[0] as Riga).cliente_id;
const clienteDellaSocieta = async (id: number) => ((await sql`SELECT cliente_id FROM intestatari WHERE id = ${id}`)[0] as Riga).cliente_id;

/** XML del contratto §7 E.2, con il committente (P.IVA e denominazione) scelto dal test. */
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

describe('R33 · società', () => {
  it('R33 #1 lista_societa: denominazione, P.IVA, cliente legato e fatturato = somma dei totali delle sue fatture (300 + 450,50)', async () => {
    const c = await nuovoCliente();
    const s = await nuovaSocieta(c.id);
    await fatturaDi(s, 300, c.id);
    await fatturaDi(s, 450.5, c.id);
    const r = await strumento('lista_societa', {});
    expect(r.isError).toBe(false);
    const v = r.json.find((x: any) => x.id === s.id);
    expect(v.denominazione).toBe(s.denominazione);
    expect(v.piva).toBe(s.piva);
    expect(v.cliente_id).toBe(c.id);
    expect(v.cliente).toBe(c.nome);
    expect(cent(v.fatturato)).toBe(75050);
  });

  it('R33 #2 collega_societa_cliente lega la società al cliente e, per default, sposta a quel cliente anche le fatture già salvate', async () => {
    const c = await nuovoCliente();
    const s = await nuovaSocieta();
    const f1 = await fatturaDi(s, 100);
    const f2 = await fatturaDi(s, 200);
    const r = await strumento('collega_societa_cliente', { societa_id: s.id, cliente_id: c.id });
    expect(r.isError).toBe(false);
    expect(await clienteDellaSocieta(s.id)).toBe(c.id);
    expect(await clienteDellaFattura(f1.id)).toBe(c.id);
    expect(await clienteDellaFattura(f2.id)).toBe(c.id);
  });

  it('R33 #3 con aggiorna_fatture: false la società si lega ma le fatture già salvate restano come sono', async () => {
    const vecchio = await nuovoCliente();
    const c = await nuovoCliente();
    const s = await nuovaSocieta();
    const f1 = await fatturaDi(s, 100, vecchio.id);
    const f2 = await fatturaDi(s, 200);
    const r = await strumento('collega_societa_cliente', { societa_id: s.id, cliente_id: c.id, aggiorna_fatture: false });
    expect(r.isError).toBe(false);
    expect(await clienteDellaSocieta(s.id)).toBe(c.id);
    expect(await clienteDellaFattura(f1.id)).toBe(vecchio.id);
    expect(await clienteDellaFattura(f2.id)).toBeNull();
  });

  it('R33 #4 con cliente_id null la società si scollega', async () => {
    const c = await nuovoCliente();
    const s = await nuovaSocieta(c.id);
    const r = await strumento('collega_societa_cliente', { societa_id: s.id, cliente_id: null, aggiorna_fatture: false });
    expect(r.isError).toBe(false);
    expect(await clienteDellaSocieta(s.id)).toBeNull();
  });

  it('R33 #5 le fatture importate dopo il collegamento vanno al cliente della società', async () => {
    const c = await nuovoCliente();
    const soc = { piva: nuovaPiva(), nome: uid('Importata Finta Srl ') };
    const r1 = await strumento('importa_fattura', { xml: XML_FATTURA(nuovoNumero(), '2046-05-01', '100.00', '100.00', soc) });
    expect(r1.isError).toBe(false);
    const societaId = ((await sql`SELECT intestatario_id FROM fatture WHERE id = ${r1.json.id}`)[0] as Riga).intestatario_id;
    expect((await strumento('collega_societa_cliente', { societa_id: societaId, cliente_id: c.id })).isError).toBe(false);
    const r2 = await strumento('importa_fattura', { xml: XML_FATTURA(nuovoNumero(), '2046-06-01', '200.00', '200.00', soc) });
    expect(r2.isError).toBe(false);
    expect(await clienteDellaFattura(r2.json.id)).toBe(c.id);
    expect(await clienteDellaFattura(r1.json.id)).toBe(c.id);
  });

  it('R33 #6 collegare una società che non esiste: errore con un motivo e nulla cambia', async () => {
    const c = await nuovoCliente();
    const prima = await fotografia();
    const r = await strumento('collega_societa_cliente', { societa_id: 999999, cliente_id: c.id });
    expect(r.isError).toBe(true);
    expect(r.testo.trim().length).toBeGreaterThan(0);
    expect(await fotografia()).toEqual(prima);
  });

  it('R33 #16 scollegando con cliente_id null e aggiorna_fatture predefinito, le fatture già salvate passano a cliente_id NULL (risposta O36)', async () => {
    const c = await nuovoCliente();
    const s = await nuovaSocieta(c.id);
    const f1 = await fatturaDi(s, 100, c.id);
    const f2 = await fatturaDi(s, 200, c.id);
    const r = await strumento('collega_societa_cliente', { societa_id: s.id, cliente_id: null });
    expect(r.isError).toBe(false);
    expect(await clienteDellaSocieta(s.id)).toBeNull();
    expect(await clienteDellaFattura(f1.id)).toBeNull();
    expect(await clienteDellaFattura(f2.id)).toBeNull();
  });

  it('R33 #17 dopo lo scollegamento una fattura importata per quella società resta senza cliente (risposta O37)', async () => {
    const c = await nuovoCliente();
    const soc = { piva: nuovaPiva(), nome: uid('Scollegata Finta Srl ') };
    const r1 = await strumento('importa_fattura', { xml: XML_FATTURA(nuovoNumero(), '2046-07-01', '100.00', '100.00', soc) });
    const societaId = ((await sql`SELECT intestatario_id FROM fatture WHERE id = ${r1.json.id}`)[0] as Riga).intestatario_id;
    await strumento('collega_societa_cliente', { societa_id: societaId, cliente_id: c.id });
    await strumento('collega_societa_cliente', { societa_id: societaId, cliente_id: null });
    const r2 = await strumento('importa_fattura', { xml: XML_FATTURA(nuovoNumero(), '2046-08-01', '200.00', '200.00', soc) });
    expect(r2.isError).toBe(false);
    expect(await clienteDellaFattura(r2.json.id)).toBeNull();
  });

  it('R33 #18 una società senza fatture compare in lista_societa con fatturato 0 (risposta O37)', async () => {
    const s = await nuovaSocieta();
    const r = await strumento('lista_societa', {});
    const v = r.json.find((x: any) => x.id === s.id);
    expect(v).not.toBeUndefined();
    expect(v.denominazione).toBe(s.denominazione);
    expect(cent(v.fatturato)).toBe(0);
  });

  it('R33 #19 cerca di lista_societa filtra per denominazione, P.IVA o nome del cliente, senza maiuscole (risposta O37)', async () => {
    const c = await nuovoCliente();
    const s1 = await nuovaSocieta();
    const s2 = await nuovaSocieta();
    const s3 = await nuovaSocieta(c.id);
    const perNome = (await strumento('lista_societa', { cerca: s1.denominazione.toUpperCase() })).json.map((x: any) => x.id);
    expect(perNome).toEqual([s1.id]);
    const perPiva = (await strumento('lista_societa', { cerca: s2.piva })).json.map((x: any) => x.id);
    expect(perPiva).toEqual([s2.id]);
    const perCliente = (await strumento('lista_societa', { cerca: c.nome.toLowerCase() })).json.map((x: any) => x.id);
    expect(perCliente).toEqual([s3.id]);
  });

  it('R33 #26 risposta di collega_societa_cliente (A8): società con 2 fatture legata a una scheda → { societa, cliente_id, fatture_aggiornate: 2 }; rifatto con aggiorna_fatture: false verso un\'altra scheda → fatture_aggiornate: 0', async () => {
    const c1 = await nuovoCliente();
    const c2 = await nuovoCliente();
    const s = await nuovaSocieta();
    await fatturaDi(s, 100);
    await fatturaDi(s, 200);
    const r1 = await strumento('collega_societa_cliente', { societa_id: s.id, cliente_id: c1.id });
    expect(r1.isError).toBe(false);
    expect(r1.json).toEqual({ societa: s.denominazione, cliente_id: c1.id, fatture_aggiornate: 2 });
    const r2 = await strumento('collega_societa_cliente', { societa_id: s.id, cliente_id: c2.id, aggiorna_fatture: false });
    expect(r2.isError).toBe(false);
    expect(r2.json).toEqual({ societa: s.denominazione, cliente_id: c2.id, fatture_aggiornate: 0 });
  });
});
