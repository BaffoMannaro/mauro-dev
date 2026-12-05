// Visibili · R32 · Fattura e preventivo: collega_fattura_preventivo (collega, scollega, più fatture, stato del preventivo) e preventivi_per_fattura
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

// ── Aiuti ──
const finisci = async () => {
  while (pendenti.length) await pendenti.shift();
};
let contatore = 0;
const uid = (p: string) => `${p}${++contatore}${Math.random().toString(36).slice(2, 7)}`;
let numeri = 700;
const nuovoNumero = () => String(++numeri);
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
async function fotografia() {
  return {
    clienti: await sql`SELECT * FROM clienti ORDER BY id`,
    preventivi: await sql`SELECT * FROM preventivi ORDER BY id`,
    fatture: await sql`SELECT * FROM fatture ORDER BY id`,
    intestatari: await sql`SELECT * FROM intestatari ORDER BY id`,
    pagamenti_fattura: await sql`SELECT * FROM pagamenti_fattura ORDER BY id`,
  };
}
async function nuovoPreventivo(stato = 'inviato') {
  const p = (await inserisciPreventivo({
    cliente: { nome: 'Cliente Finto', email: `${uid('prev')}@esempio.test` },
    oggetto: uid('Lavoro di prova '),
    voci: [{ descrizione: 'Sviluppo', quantita: 1, prezzo: 1000 }],
    scadenza: traGiorni(10),
  })) as Riga;
  if (stato === 'rifiutato') await sql`UPDATE preventivi SET stato = 'rifiutato', rifiutato_at = NOW() WHERE id = ${p.id}`;
  if (stato === 'archiviato') await sql`UPDATE preventivi SET stato = 'archiviato' WHERE id = ${p.id}`;
  if (stato === 'accettato')
    await sql`UPDATE preventivi SET stato = 'accettato', accettato_at = NOW(), accettato_nome = 'Ada', accettato_cognome = 'Finta', accettato_email = 'ada@esempio.test' WHERE id = ${p.id}`;
  return (await sql`SELECT * FROM preventivi WHERE id = ${p.id}`)[0] as Riga;
}
const leggiPreventivo = async (id: number) => (await sql`SELECT * FROM preventivi WHERE id = ${id}`)[0] as Riga;
const leggiFattura = async (id: number) => (await sql`SELECT * FROM fatture WHERE id = ${id}`)[0] as Riga;
async function nuovaFattura(importo = 500, societa = 'Finta Srl', piva = '09876543210') {
  const [f] = await sql`
    INSERT INTO fatture (numero, anno, importo, imponibile, data, stato, cliente_nome, cliente_piva)
    VALUES (${nuovoNumero()}, 2038, ${importo}, ${importo}, '2038-03-10', 'da_pagare', ${societa}, ${piva})
    RETURNING *`;
  return f as Riga;
}
const cent = (x: unknown) => Math.round(Number(x) * 100);
/** XML del contratto §7 E.2; il committente è «Finta Srl» salvo scelta del test. */
const XML_FATTURA = (numero: string, data: string, totale: string, imponibile: string, soc = { piva: '09876543210', nome: 'Finta Srl' }) => `<?xml version="1.0" encoding="UTF-8"?>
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

describe('R32 · fattura e preventivo', () => {
  it('R32 #1 collegando una fattura a un preventivo inviato: la fattura punta al preventivo e il preventivo diventa accettato', async () => {
    const p = await nuovoPreventivo();
    const f = await nuovaFattura();
    const r = await strumento('collega_fattura_preventivo', { fattura_id: f.id, preventivo_id: p.id });
    expect(r.isError).toBe(false);
    expect((await leggiFattura(f.id)).preventivo_id).toBe(p.id);
    expect((await leggiPreventivo(p.id)).stato).toBe('accettato');
  });

  it('R32 #2 collegando a un preventivo rifiutato il collegamento c\'è e lo stato resta rifiutato', async () => {
    const p = await nuovoPreventivo('rifiutato');
    const f = await nuovaFattura();
    const r = await strumento('collega_fattura_preventivo', { fattura_id: f.id, preventivo_id: p.id });
    expect(r.isError).toBe(false);
    expect((await leggiFattura(f.id)).preventivo_id).toBe(p.id);
    expect((await leggiPreventivo(p.id)).stato).toBe('rifiutato');
  });

  it('R32 #3 con preventivo_id null la fattura si scollega', async () => {
    const p = await nuovoPreventivo();
    const f = await nuovaFattura();
    await strumento('collega_fattura_preventivo', { fattura_id: f.id, preventivo_id: p.id });
    const r = await strumento('collega_fattura_preventivo', { fattura_id: f.id, preventivo_id: null });
    expect(r.isError).toBe(false);
    expect((await leggiFattura(f.id)).preventivo_id).toBeNull();
  });

  it('R32 #4 un preventivo può avere più fatture, anche di società diverse', async () => {
    const p = await nuovoPreventivo();
    const f1 = await nuovaFattura(400, 'Prima Finta Srl', '11111111111');
    const f2 = await nuovaFattura(600, 'Seconda Finta Snc', '22222222222');
    expect((await strumento('collega_fattura_preventivo', { fattura_id: f1.id, preventivo_id: p.id })).isError).toBe(false);
    expect((await strumento('collega_fattura_preventivo', { fattura_id: f2.id, preventivo_id: p.id })).isError).toBe(false);
    const collegate = (await sql`SELECT id FROM fatture WHERE preventivo_id = ${p.id} ORDER BY id`) as Riga[];
    expect(collegate.map((x) => x.id)).toEqual([f1.id, f2.id]);
  });

  it('R32 #5 preventivi_per_fattura suggerisce senza cambiare nulla', async () => {
    await nuovoPreventivo();
    const f = await nuovaFattura();
    const prima = await fotografia();
    const r = await strumento('preventivi_per_fattura', { fattura_id: f.id });
    expect(r.isError).toBe(false);
    expect(await fotografia()).toEqual(prima);
  });

  it('R32 #6 collegare una fattura che non esiste: errore con un motivo e nulla cambia', async () => {
    const p = await nuovoPreventivo();
    const prima = await fotografia();
    const r = await strumento('collega_fattura_preventivo', { fattura_id: 999999, preventivo_id: p.id });
    expect(r.isError).toBe(true);
    expect(r.testo.trim().length).toBeGreaterThan(0);
    expect(await fotografia()).toEqual(prima);
  });

  it('R32 #17 collegando, ragione sociale e P.IVA della fattura vanno in cliente_azienda e in meta.cliente.azienda / meta.cliente.piva (risposta O32)', async () => {
    const p = await nuovoPreventivo();
    const f = await nuovaFattura(500, 'Gelsomino Finto Srl', '55566677788');
    const r = await strumento('collega_fattura_preventivo', { fattura_id: f.id, preventivo_id: p.id });
    expect(r.isError).toBe(false);
    const dopo = await leggiPreventivo(p.id);
    expect(dopo.cliente_azienda).toBe('Gelsomino Finto Srl');
    expect(dopo.meta?.cliente?.azienda).toBe('Gelsomino Finto Srl');
    expect(dopo.meta?.cliente?.piva).toBe('55566677788');
  });

  it('R32 #18 il preventivo che diventa accettato collegando una fattura ha accettato_at, firmatario vuoto e nessuna email (risposta O33)', async () => {
    const p = await nuovoPreventivo();
    const f = await nuovaFattura();
    await strumento('collega_fattura_preventivo', { fattura_id: f.id, preventivo_id: p.id });
    const dopo = await leggiPreventivo(p.id);
    expect(dopo.stato).toBe('accettato');
    expect(dopo.accettato_at).toBeInstanceOf(Date);
    expect(Math.abs(Date.now() - (dopo.accettato_at as Date).getTime())).toBeLessThan(10 * 60000);
    expect(dopo.accettato_nome ?? null).toBeNull();
    expect(dopo.accettato_cognome ?? null).toBeNull();
    expect(dopo.accettato_email ?? null).toBeNull();
    expect(rete.chiamate.filter((c) => c.url.startsWith('https://api.resend.com/'))).toHaveLength(0);
  });

  it('R32 #19 scollegando la fattura il preventivo diventato accettato resta accettato (risposta O34)', async () => {
    const p = await nuovoPreventivo();
    const f = await nuovaFattura();
    await strumento('collega_fattura_preventivo', { fattura_id: f.id, preventivo_id: p.id });
    const accettato = await leggiPreventivo(p.id);
    await strumento('collega_fattura_preventivo', { fattura_id: f.id, preventivo_id: null });
    const dopo = await leggiPreventivo(p.id);
    expect(dopo.stato).toBe('accettato');
    expect(dopo.accettato_at).toEqual(accettato.accettato_at);
  });

  it('R32 #20 un preventivo inviato e scaduto diventa accettato collegandogli una fattura (risposta O35)', async () => {
    const p = await nuovoPreventivo();
    await sql`UPDATE preventivi SET scadenza = ${traGiorni(-20)} WHERE id = ${p.id}`;
    const f = await nuovaFattura();
    const r = await strumento('collega_fattura_preventivo', { fattura_id: f.id, preventivo_id: p.id });
    expect(r.isError).toBe(false);
    expect((await leggiPreventivo(p.id)).stato).toBe('accettato');
    expect((await leggiFattura(f.id)).preventivo_id).toBe(p.id);
  });

  it('R32 #27 risposta del collegamento (A6): preventivo 1000 inviato, fattura importata da 600 di «Finta Srl» senza pagamenti → preventivo accettato e fatturazione 1000 / 600 / 0 / 400 / 600', async () => {
    const p = await nuovoPreventivo();
    const imp = await strumento('importa_fattura', { xml: XML_FATTURA(nuovoNumero(), '2038-04-10', '600.00', '600.00') });
    expect(imp.isError).toBe(false);
    const fid = imp.json.id as number;
    const r = await strumento('collega_fattura_preventivo', { fattura_id: fid, preventivo_id: p.id });
    expect(r.isError).toBe(false);
    expect(r.json.collegata).toBe(true);
    expect(r.json.fattura_id).toBe(fid);
    expect(r.json.preventivo.id).toBe(p.id);
    expect(r.json.preventivo.stato).toBe('accettato');
    const fz = r.json.fatturazione;
    expect([fz.totale_preventivo, fz.fatturato, fz.incassato, fz.da_fatturare, fz.da_incassare].map(cent)).toEqual([100000, 60000, 0, 40000, 60000]);
    expect(fz.societa.filter((s: string) => s === 'Finta Srl')).toHaveLength(1);
  });

  it('R32 #28 risposta di preventivi_per_fattura (A7): fattura.id e importo della fattura, collegata_a null se libera e uguale al preventivo dopo il collegamento, suggeriti è un array; il database non cambia', async () => {
    const p = await nuovoPreventivo();
    const imp = await strumento('importa_fattura', { xml: XML_FATTURA(nuovoNumero(), '2038-05-10', '540.50', '540.50') });
    expect(imp.isError).toBe(false);
    const fid = imp.json.id as number;
    const prima = await fotografia();
    const r1 = await strumento('preventivi_per_fattura', { fattura_id: fid });
    expect(r1.isError).toBe(false);
    expect(r1.json.fattura.id).toBe(fid);
    expect(cent(r1.json.fattura.importo)).toBe(54050);
    expect(r1.json.collegata_a).toBeNull();
    expect(Array.isArray(r1.json.suggeriti)).toBe(true);
    expect(await fotografia()).toEqual(prima);
    expect((await strumento('collega_fattura_preventivo', { fattura_id: fid, preventivo_id: p.id })).isError).toBe(false);
    const prima2 = await fotografia();
    const r2 = await strumento('preventivi_per_fattura', { fattura_id: fid });
    expect(r2.isError).toBe(false);
    expect(r2.json.fattura.id).toBe(fid);
    expect(cent(r2.json.fattura.importo)).toBe(54050);
    expect(r2.json.collegata_a).toBe(p.id);
    expect(Array.isArray(r2.json.suggeriti)).toBe(true);
    expect(await fotografia()).toEqual(prima2);
  });
});
