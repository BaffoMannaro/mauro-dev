// Visibili · R29 · Importare una fattura: importa_fattura salva, aggiorna per numero+anno, salva:false, preventivo_id, testo non FatturaPA, link al PDF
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
const APP = 'https://app.esempio.test';
const finisci = async () => {
  while (pendenti.length) await pendenti.shift();
};
let contatore = 0;
const uid = (p: string) => `${p}${++contatore}${Math.random().toString(36).slice(2, 7)}`;
let numeri = 100;
const nuovoNumero = () => String(++numeri);
const cent = (x: unknown) => Math.round(Number(x) * 100);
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
async function nuovoPreventivo() {
  const p = (await inserisciPreventivo({
    cliente: { nome: 'Cliente Finto', email: `${uid('prev')}@esempio.test` },
    oggetto: uid('Lavoro di prova '),
    voci: [{ descrizione: 'Sviluppo', quantita: 1, prezzo: 1000 }],
    scadenza: traGiorni(10),
  })) as Riga;
  return p;
}
const leggiPreventivo = async (id: number) => (await sql`SELECT * FROM preventivi WHERE id = ${id}`)[0] as Riga;
const fattureCon = async (numero: string, anno: number) =>
  (await sql`SELECT id, numero, anno, importo, to_char(data, 'YYYY-MM-DD') AS data, preventivo_id FROM fatture WHERE numero = ${numero} AND anno = ${anno} ORDER BY id`) as Riga[];

const XML_FATTURA = (numero: string, data: string, totale: string, imponibile: string) => `<?xml version="1.0" encoding="UTF-8"?>
<p:FatturaElettronica versione="FPR12" xmlns:p="http://ivaservizi.agenziaentrate.gov.it/docs/xsd/fatture/v1.2">
<FatturaElettronicaHeader>
<DatiTrasmissione><IdTrasmittente><IdPaese>IT</IdPaese><IdCodice>01234567890</IdCodice></IdTrasmittente><ProgressivoInvio>${numero}</ProgressivoInvio><FormatoTrasmissione>FPR12</FormatoTrasmissione><CodiceDestinatario>ABC1234</CodiceDestinatario></DatiTrasmissione>
<CedentePrestatore><DatiAnagrafici><IdFiscaleIVA><IdPaese>IT</IdPaese><IdCodice>01234567890</IdCodice></IdFiscaleIVA><Anagrafica><Nome>Mario</Nome><Cognome>Prova</Cognome></Anagrafica><RegimeFiscale>RF19</RegimeFiscale></DatiAnagrafici><Sede><Indirizzo>Via Finta 1</Indirizzo><CAP>00100</CAP><Comune>Roma</Comune><Provincia>RM</Provincia><Nazione>IT</Nazione></Sede></CedentePrestatore>
<CessionarioCommittente><DatiAnagrafici><IdFiscaleIVA><IdPaese>IT</IdPaese><IdCodice>09876543210</IdCodice></IdFiscaleIVA><Anagrafica><Denominazione>Finta Srl</Denominazione></Anagrafica></DatiAnagrafici><Sede><Indirizzo>Via Inventata 2</Indirizzo><CAP>20100</CAP><Comune>Milano</Comune><Provincia>MI</Provincia><Nazione>IT</Nazione></Sede></CessionarioCommittente>
</FatturaElettronicaHeader>
<FatturaElettronicaBody>
<DatiGenerali><DatiGeneraliDocumento><TipoDocumento>TD01</TipoDocumento><Divisa>EUR</Divisa><Data>${data}</Data><Numero>${numero}</Numero><ImportoTotaleDocumento>${totale}</ImportoTotaleDocumento><Causale>Sviluppo sito di prova</Causale></DatiGeneraliDocumento></DatiGenerali>
<DatiBeniServizi><DettaglioLinee><NumeroLinea>1</NumeroLinea><Descrizione>Sviluppo sito</Descrizione><Quantita>1.00</Quantita><PrezzoUnitario>${imponibile}</PrezzoUnitario><PrezzoTotale>${imponibile}</PrezzoTotale><AliquotaIVA>0.00</AliquotaIVA><Natura>N2.2</Natura></DettaglioLinee>
<DatiRiepilogo><AliquotaIVA>0.00</AliquotaIVA><Natura>N2.2</Natura><ImponibileImporto>${imponibile}</ImponibileImporto><Imposta>0.00</Imposta><RiferimentoNormativo>Regime forfettario</RiferimentoNormativo></DatiRiepilogo></DatiBeniServizi>
<DatiPagamento><CondizioniPagamento>TP02</CondizioniPagamento><DettaglioPagamento><ModalitaPagamento>MP05</ModalitaPagamento><DataScadenzaPagamento>${data}</DataScadenzaPagamento><ImportoPagamento>${totale}</ImportoPagamento><IBAN>IT00X0000000000000000000000</IBAN></DettaglioPagamento></DatiPagamento>
</FatturaElettronicaBody>
</p:FatturaElettronica>`;

/** Giorno come nel contratto §7 E.1. */
const OGGI = new Date().toISOString().slice(0, 10);
let pive = 0;
/** P.IVA finta di 11 cifre, unica nel file. */
const nuovaPiva = () => String(60000000000 + ++pive * 1031);
/** Lo stesso XML del §7 E.2 con il committente (P.IVA e denominazione) scelto dal test. */
const conSocieta = (xml: string, soc: { piva: string; nome: string }) =>
  xml
    .replace('<IdCodice>09876543210</IdCodice>', `<IdCodice>${soc.piva}</IdCodice>`)
    .replace('<Denominazione>Finta Srl</Denominazione>', `<Denominazione>${soc.nome}</Denominazione>`);
/** Blocco della cassa previdenziale di S4 (contributo 40 su 1000). */
const BLOCCO_CASSA =
  '<DatiCassaPrevidenziale><TipoCassa>TC22</TipoCassa><AlCassa>4.00</AlCassa><ImportoContributoCassa>40.00</ImportoContributoCassa><ImponibileCassa>1000.00</ImponibileCassa><AliquotaIVA>0.00</AliquotaIVA><Natura>N2.2</Natura></DatiCassaPrevidenziale>';
/** Inserisce i blocchi dentro DatiGeneraliDocumento, prima di ImportoTotaleDocumento (S4). */
const conCassa = (xml: string, blocchi = BLOCCO_CASSA) => xml.replace('<ImportoTotaleDocumento>', `${blocchi}<ImportoTotaleDocumento>`);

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

describe('R29 · importare una fattura', () => {
  it('R29 #1 senza «salva» la fattura si salva: numero, anno, data e totale documento dall\'XML; la risposta ha id e riepilogo', async () => {
    const n = nuovoNumero();
    const r = await strumento('importa_fattura', { xml: XML_FATTURA(n, '2031-04-15', '1040.00', '1000.00') });
    expect(r.isError).toBe(false);
    const righe = await fattureCon(n, 2031);
    expect(righe).toHaveLength(1);
    expect(righe[0].data).toBe('2031-04-15');
    expect(cent(righe[0].importo)).toBe(104000);
    expect(r.json.id).toBe(righe[0].id);
    expect(r.json.numero).toBe(n);
    expect(cent(r.json.totale)).toBe(104000);
  });

  it('R29 #2 la stessa fattura (stesso numero e anno) importata di nuovo la aggiorna: resta una sola riga con lo stesso id', async () => {
    const n = nuovoNumero();
    const r1 = await strumento('importa_fattura', { xml: XML_FATTURA(n, '2031-05-10', '600.00', '600.00') });
    const r2 = await strumento('importa_fattura', { xml: XML_FATTURA(n, '2031-05-10', '600.00', '600.00') });
    expect(r1.isError).toBe(false);
    expect(r2.isError).toBe(false);
    const righe = await fattureCon(n, 2031);
    expect(righe).toHaveLength(1);
    expect(r2.json.id).toBe(r1.json.id);
  });

  it('R29 #3 con salva: false non si salva nulla ma la risposta ha lo stesso il riepilogo', async () => {
    const n = nuovoNumero();
    const prima = await fotografia();
    const r = await strumento('importa_fattura', { xml: XML_FATTURA(n, '2031-06-01', '250.00', '250.00'), salva: false });
    expect(r.isError).toBe(false);
    expect(r.json.numero).toBe(n);
    expect(cent(r.json.totale)).toBe(25000);
    expect(await fotografia()).toEqual(prima);
  });

  it('R29 #4 con preventivo_id la fattura si collega al preventivo, che da inviato diventa accettato', async () => {
    const p = await nuovoPreventivo();
    const n = nuovoNumero();
    const r = await strumento('importa_fattura', { xml: XML_FATTURA(n, '2031-07-01', '1000.00', '1000.00'), preventivo_id: p.id });
    expect(r.isError).toBe(false);
    const [f] = await fattureCon(n, 2031);
    expect(f.preventivo_id).toBe(p.id);
    expect((await leggiPreventivo(p.id)).stato).toBe('accettato');
  });

  it('R29 #5 un testo che non è una FatturaPA è un errore con un motivo e nulla cambia', async () => {
    const prima = await fotografia();
    const r = await strumento('importa_fattura', {
      xml: 'Questa non è una fattura elettronica: è solo un testo abbastanza lungo da passare la lunghezza minima.',
    });
    expect(r.isError).toBe(true);
    expect(r.testo.trim().length).toBeGreaterThan(0);
    expect(await fotografia()).toEqual(prima);
  });

  it('R29 #6 la risposta ha il link al PDF della fattura salvata', async () => {
    const r = await strumento('importa_fattura', { xml: XML_FATTURA(nuovoNumero(), '2031-08-01', '300.00', '300.00') });
    expect(r.isError).toBe(false);
    expect(String(r.json.link_pdf).startsWith(`${APP}/api/fatture/${r.json.id}/pdf`)).toBe(true);
  });

  it('R29 #19 reimportando con totale e data nuovi la riga prende i valori nuovi e il pagamento già registrato resta (risposta O23)', async () => {
    const n = nuovoNumero();
    const r1 = await strumento('importa_fattura', { xml: XML_FATTURA(n, '2031-09-01', '600.00', '600.00') });
    const pag = await strumento('registra_pagamento', { fattura_id: r1.json.id, importo: 200, data: '2031-09-10' });
    expect(pag.isError).toBe(false);
    const r2 = await strumento('importa_fattura', { xml: XML_FATTURA(n, '2031-09-20', '800.00', '800.00') });
    expect(r2.isError).toBe(false);
    const righe = await fattureCon(n, 2031);
    expect(righe).toHaveLength(1);
    expect(righe[0].id).toBe(r1.json.id);
    expect(cent(righe[0].importo)).toBe(80000);
    expect(righe[0].data).toBe('2031-09-20');
    const [x] = await sql`SELECT xml FROM fatture WHERE id = ${r1.json.id}`;
    expect(String(x.xml)).toContain('<ImportoTotaleDocumento>800.00</ImportoTotaleDocumento>');
    const pagamenti = await sql`SELECT importo, to_char(data, 'YYYY-MM-DD') AS data FROM pagamenti_fattura WHERE fattura_id = ${r1.json.id}`;
    expect(pagamenti.map((p: Riga) => [Number(p.importo), p.data])).toEqual([[20000, '2031-09-10']]);
  });

  it('R29 #20 con salva: false la risposta dice salvata: false (risposta O24)', async () => {
    const r = await strumento('importa_fattura', { xml: XML_FATTURA(nuovoNumero(), '2031-10-01', '410.00', '410.00'), salva: false });
    expect(r.isError).toBe(false);
    expect(r.json.salvata).toBe(false);
  });

  it('R29 #21 reimportare con un totale sotto la somma dei pagamenti è rifiutato e nulla cambia (risposta O23)', async () => {
    const n = nuovoNumero();
    const r1 = await strumento('importa_fattura', { xml: XML_FATTURA(n, '2031-11-01', '1000.00', '1000.00') });
    await strumento('registra_pagamento', { fattura_id: r1.json.id, importo: 500, data: '2031-11-05' });
    const prima = await fotografia();
    const r2 = await strumento('importa_fattura', { xml: XML_FATTURA(n, '2031-11-01', '300.00', '300.00') });
    expect(r2.isError).toBe(true);
    expect(await fotografia()).toEqual(prima);
  });

  it('R29 #29 il riepilogo della fattura importata (A4): società con denominazione, P.IVA e indirizzo dall\'XML, una riga «Sviluppo sito» da 600, scadenza dall\'XML', async () => {
    const r = await strumento('importa_fattura', { xml: XML_FATTURA(nuovoNumero(), OGGI, '600.00', '600.00') });
    expect(r.isError).toBe(false);
    expect(r.json.societa.denominazione).toBe('Finta Srl');
    expect(String(r.json.societa.piva)).toContain('09876543210');
    expect(typeof r.json.societa.indirizzo).toBe('string');
    expect(r.json.societa.indirizzo).toContain('Via Inventata 2');
    expect(r.json.societa.indirizzo).toContain('Milano');
    expect(r.json.righe).toEqual([{ descrizione: 'Sviluppo sito', importo: 600 }]);
    expect(r.json.scadenza).toBe(OGGI);
  });

  it('R29 #30 contributo_inps è la somma dei contributi della cassa dell\'XML: 40 con il blocco DatiCassaPrevidenziale (totale 1040), 0 senza (S4)', async () => {
    const con = await strumento('importa_fattura', { xml: conCassa(XML_FATTURA(nuovoNumero(), '2031-12-10', '1040.00', '1000.00')) });
    expect(con.isError).toBe(false);
    expect(con.json.contributo_inps).toBe(40);
    expect(cent(con.json.totale)).toBe(104000);
    const senza = await strumento('importa_fattura', { xml: XML_FATTURA(nuovoNumero(), '2031-12-11', '1040.00', '1000.00') });
    expect(senza.isError).toBe(false);
    expect(senza.json.contributo_inps).toBe(0);
  });

  it('R29 #31 senza preventivo_id la risposta ha preventivi_suggeriti ed è un array (A5)', async () => {
    const r = await strumento('importa_fattura', { xml: XML_FATTURA(nuovoNumero(), '2031-12-12', '500.00', '500.00') });
    expect(r.isError).toBe(false);
    expect('preventivi_suggeriti' in r.json).toBe(true);
    expect(Array.isArray(r.json.preventivi_suggeriti)).toBe(true);
  });

  it('R29 #32 con preventivo_id passato la risposta non ha preventivi_suggeriti (S5)', async () => {
    const p = await nuovoPreventivo();
    const r = await strumento('importa_fattura', { xml: XML_FATTURA(nuovoNumero(), '2031-12-13', '500.00', '500.00'), preventivo_id: p.id });
    expect(r.isError).toBe(false);
    expect('preventivi_suggeriti' in r.json).toBe(false);
  });

  it('R29 #33 preventivo_collegato è { id, oggetto } del preventivo collegato, null se la fattura non è collegata (S6)', async () => {
    const p = await nuovoPreventivo();
    const oggetto = (await leggiPreventivo(p.id)).oggetto as string;
    const r = await strumento('importa_fattura', { xml: XML_FATTURA(nuovoNumero(), '2031-12-14', '700.00', '700.00'), preventivo_id: p.id });
    expect(r.isError).toBe(false);
    expect(r.json.preventivo_collegato).toEqual({ id: p.id, oggetto });
    const libera = await strumento('importa_fattura', { xml: XML_FATTURA(nuovoNumero(), '2031-12-15', '700.00', '700.00') });
    expect(libera.isError).toBe(false);
    expect(libera.json.preventivo_collegato).toBeNull();
  });

  it('R29 #34 cliente_collegato falso per una società senza scheda; vero per la fattura importata dopo aver legato la società a una scheda (S10)', async () => {
    const soc = { piva: nuovaPiva(), nome: uid('Collegabile Srl ') };
    const r1 = await strumento('importa_fattura', { xml: conSocieta(XML_FATTURA(nuovoNumero(), '2031-12-16', '100.00', '100.00'), soc) });
    expect(r1.isError).toBe(false);
    expect(r1.json.cliente_collegato).toBe(false);
    const [cli] = await sql`INSERT INTO clienti (nome, email) VALUES (${uid('Scheda ')}, ${uid('sch') + '@esempio.test'}) RETURNING id`;
    const [f] = await sql`SELECT intestatario_id FROM fatture WHERE id = ${r1.json.id}`;
    expect((await strumento('collega_societa_cliente', { societa_id: f.intestatario_id, cliente_id: cli.id })).isError).toBe(false);
    const r2 = await strumento('importa_fattura', { xml: conSocieta(XML_FATTURA(nuovoNumero(), '2031-12-17', '200.00', '200.00'), soc) });
    expect(r2.isError).toBe(false);
    expect(r2.json.cliente_collegato).toBe(true);
  });
});
