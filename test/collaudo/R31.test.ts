// Visibili · R31 · Compatibilità dello stato: aggiorna_stato_fattura (pagata / da_pagare), lista_fatture con filtri, pdf_fattura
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
import { NextRequest } from 'next/server';
import { GET as pdfFattura } from '@/app/api/fatture/[id]/pdf/route';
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
let numeri = 500;
const nuovoNumero = () => String(++numeri);
const cent = (x: unknown) => Math.round(Number(x) * 100);
const oggiRoma = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
/** «Oggi» è il giorno sul calendario di Roma (P14). */
const oggiAmmessi = () => [oggiRoma()];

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
    fatture: await sql`SELECT * FROM fatture ORDER BY id`,
    pagamenti_fattura: await sql`SELECT * FROM pagamenti_fattura ORDER BY id`,
  };
}
async function nuovaFattura(importo: number, data = '2033-01-15', clienteNome?: string) {
  const [f] = await sql`
    INSERT INTO fatture (numero, anno, importo, imponibile, data, stato, cliente_nome, cliente_piva)
    VALUES (${nuovoNumero()}, ${Number(data.slice(0, 4))}, ${importo}, ${importo}, ${data}, 'da_pagare', ${clienteNome ?? uid('Societa Finta ')}, '09876543210')
    RETURNING *`;
  return f as Riga;
}
const pagamentiDi = async (fatturaId: number) =>
  (await sql`SELECT id, to_char(data, 'YYYY-MM-DD') AS data, importo FROM pagamenti_fattura WHERE fattura_id = ${fatturaId} ORDER BY id`) as Riga[];
const traGiorni = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
async function nuovoPreventivo() {
  const p = (await inserisciPreventivo({
    cliente: { nome: 'Cliente Finto', email: `${uid('prev')}@esempio.test` },
    oggetto: uid('Lavoro di prova '),
    voci: [{ descrizione: 'Sviluppo', quantita: 1, prezzo: 1000 }],
    scadenza: traGiorni(10),
  })) as Riga;
  return (await sql`SELECT id, oggetto FROM preventivi WHERE id = ${p.id}`)[0] as Riga;
}
const conLogo = async (id: number) => ((await sql`SELECT con_logo FROM fatture WHERE id = ${id}`)[0] as Riga).con_logo;
/** Richiesta a una rotta (contratto §1.8), senza sessione né cookie. */
function richiesta(url: string) {
  return new NextRequest(url, { method: 'GET', headers: { 'user-agent': 'Mozilla/5.0 (Macintosh) Chrome/130', host: new URL(url).host } });
}
const parametri = <T extends Record<string, string>>(p: T) => ({ params: Promise.resolve(p) });

/** XML FatturaPA finto del contratto §7 E.2 (i test del PDF usano una fattura importata). */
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
/** Fattura importata con importa_fattura (ha l'XML, quindi il PDF). */
async function fatturaImportata(data: string, totale = '600.00') {
  const r = await strumento('importa_fattura', { xml: XML_FATTURA(nuovoNumero(), data, totale, totale) });
  expect(r.isError).toBe(false);
  return r.json.id as number;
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

describe('R31 · compatibilità dello stato', () => {
  it('R31 #1 «pagata» su una fattura senza pagamenti registra UN pagamento pari al totale alla data pagata_il', async () => {
    const f = await nuovaFattura(1040);
    const r = await strumento('aggiorna_stato_fattura', { id: f.id, stato: 'pagata', pagata_il: '2027-02-05' });
    expect(r.isError).toBe(false);
    expect(r.json.stato).toBe('pagata');
    expect(r.json.pagata_il).toBe('2027-02-05');
    expect(cent(r.json.incassato)).toBe(104000);
    expect(cent(r.json.residuo)).toBe(0);
    expect((await pagamentiDi(f.id)).map((p) => [p.data, Number(p.importo)])).toEqual([['2027-02-05', 104000]]);
  });

  it('R31 #2 «pagata» su una fattura con un acconto di 400 su 1040 aggiunge un solo pagamento di 640', async () => {
    const f = await nuovaFattura(1040);
    await strumento('registra_pagamento', { fattura_id: f.id, importo: 400, data: '2027-01-10' });
    const r = await strumento('aggiorna_stato_fattura', { id: f.id, stato: 'pagata', pagata_il: '2027-02-05' });
    expect(r.json.stato).toBe('pagata');
    expect(r.json.pagamenti).toHaveLength(2);
    expect((await pagamentiDi(f.id)).map((p) => [p.data, Number(p.importo)])).toEqual([
      ['2027-01-10', 40000],
      ['2027-02-05', 64000],
    ]);
  });

  it('R31 #3 «pagata» senza pagata_il: il pagamento ha la data di oggi', async () => {
    const f = await nuovaFattura(300);
    const r = await strumento('aggiorna_stato_fattura', { id: f.id, stato: 'pagata' });
    expect(r.isError).toBe(false);
    const righe = await pagamentiDi(f.id);
    expect(righe).toHaveLength(1);
    expect(Number(righe[0].importo)).toBe(30000);
    expect(oggiAmmessi()).toContain(righe[0].data);
    expect(oggiAmmessi()).toContain(r.json.pagata_il);
  });

  it('R31 #4 «da_pagare» elimina TUTTI i pagamenti: da_pagare, incassato 0, residuo uguale al totale', async () => {
    const f = await nuovaFattura(1040);
    await strumento('registra_pagamento', { fattura_id: f.id, importo: 400, data: '2027-01-10' });
    await strumento('registra_pagamento', { fattura_id: f.id, importo: 100, data: '2027-01-20' });
    const r = await strumento('aggiorna_stato_fattura', { id: f.id, stato: 'da_pagare' });
    expect(r.isError).toBe(false);
    expect(r.json.stato).toBe('da_pagare');
    expect(cent(r.json.incassato)).toBe(0);
    expect(cent(r.json.residuo)).toBe(104000);
    expect(r.json.pagata_il).toBeNull();
    expect(await pagamentiDi(f.id)).toEqual([]);
  });

  it('R31 #5 lista_fatture filtrata per anno: dalla più recente, con incassato, residuo, stato e pagamenti (id, data, importo)', async () => {
    const a = await nuovaFattura(100, '2040-01-10');
    const b = await nuovaFattura(200, '2040-02-10');
    const c = await nuovaFattura(300, '2040-03-10');
    const pag = await strumento('registra_pagamento', { fattura_id: b.id, importo: 50, data: '2040-02-20' });
    const r = await strumento('lista_fatture', { anno: 2040 });
    expect(r.isError).toBe(false);
    expect(r.json.map((x: any) => x.id)).toEqual([c.id, b.id, a.id]);
    const vb = r.json.find((x: any) => x.id === b.id);
    expect(vb.stato).toBe('parziale');
    expect(cent(vb.incassato)).toBe(5000);
    expect(cent(vb.residuo)).toBe(15000);
    expect(vb.pagamenti).toHaveLength(1);
    expect(vb.pagamenti[0].id).toBe(pag.json.pagamenti[0].id);
    expect(vb.pagamenti[0].data).toBe('2040-02-20');
    expect(cent(vb.pagamenti[0].importo)).toBe(5000);
    const va = r.json.find((x: any) => x.id === a.id);
    expect(va.stato).toBe('da_pagare');
    expect(cent(va.residuo)).toBe(10000);
  });

  it('R31 #6 lista_fatture con il filtro stato tiene solo le fatture in quello stato', async () => {
    const d = await nuovaFattura(100, '2041-01-10');
    const p = await nuovaFattura(100, '2041-02-10');
    const s = await nuovaFattura(100, '2041-03-10');
    await strumento('registra_pagamento', { fattura_id: p.id, importo: 40, data: '2041-02-11' });
    await strumento('registra_pagamento', { fattura_id: s.id, importo: 100, data: '2041-03-11' });
    const parziali = await strumento('lista_fatture', { anno: 2041, stato: 'parziale' });
    expect(parziali.json.map((x: any) => x.id)).toEqual([p.id]);
    const pagate = await strumento('lista_fatture', { anno: 2041, stato: 'pagata' });
    expect(pagate.json.map((x: any) => x.id)).toEqual([s.id]);
    const daPagare = await strumento('lista_fatture', { anno: 2041, stato: 'da_pagare' });
    expect(daPagare.json.map((x: any) => x.id)).toEqual([d.id]);
  });

  it('R31 #7 lista_fatture con cerca tiene solo le fatture di quel cliente', async () => {
    const nome = uid('Zebulonia Srl ');
    const mia = await nuovaFattura(100, '2033-05-05', nome);
    await nuovaFattura(100, '2033-05-06');
    const r = await strumento('lista_fatture', { cerca: nome });
    expect(r.isError).toBe(false);
    expect(r.json.map((x: any) => x.id)).toEqual([mia.id]);
  });

  it('R31 #8 pdf_fattura dà il link al PDF di una fattura che esiste; per un id inesistente è un errore', async () => {
    const f = await nuovaFattura(100);
    const r = await strumento('pdf_fattura', { id: f.id });
    expect(r.isError).toBe(false);
    expect(r.json.id).toBe(f.id);
    expect(String(r.json.link_pdf).startsWith(`${APP}/api/fatture/${f.id}/pdf`)).toBe(true);
    const e = await strumento('pdf_fattura', { id: 999999 });
    expect(e.isError).toBe(true);
    expect(e.testo.trim().length).toBeGreaterThan(0);
  });

  it('R31 #9 aggiorna_stato_fattura su una fattura che non esiste: errore e nulla cambia', async () => {
    const prima = await fotografia();
    const r = await strumento('aggiorna_stato_fattura', { id: 999999, stato: 'pagata', pagata_il: '2027-02-05' });
    expect(r.isError).toBe(true);
    expect(r.testo.trim().length).toBeGreaterThan(0);
    expect(await fotografia()).toEqual(prima);
  });

  it('R31 #24 «pagata» su una fattura già saldata con due pagamenti non crea pagamenti, non cambia nulla e risponde come riuscito (decisione Q3)', async () => {
    const f = await nuovaFattura(500);
    await strumento('registra_pagamento', { fattura_id: f.id, importo: 300, data: '2027-04-04' });
    await strumento('registra_pagamento', { fattura_id: f.id, importo: 200, data: '2027-04-20' });
    const prima = await fotografia();
    const r = await strumento('aggiorna_stato_fattura', { id: f.id, stato: 'pagata', pagata_il: '2027-05-05' });
    expect(r.isError).toBe(false);
    expect(await fotografia()).toEqual(prima);
    expect((await pagamentiDi(f.id)).map((p) => [p.data, Number(p.importo)])).toEqual([
      ['2027-04-04', 30000],
      ['2027-04-20', 20000],
    ]);
  });

  it('R31 #25 lista_fatture ordina per data della fattura, non per inserimento: fatture inserite in ordine inverso (risposta O30)', async () => {
    const marzo = await nuovaFattura(100, '2046-03-10');
    const gennaio = await nuovaFattura(100, '2046-01-10');
    const febbraio = await nuovaFattura(100, '2046-02-10');
    const r = await strumento('lista_fatture', { anno: 2046 });
    expect(r.json.map((x: any) => x.id)).toEqual([marzo.id, febbraio.id, gennaio.id]);
  });

  it('R31 #26 cerca trova sia il committente della fattura sia il nome della scheda, senza distinguere le maiuscole (risposta O31)', async () => {
    const committente = uid('Quarzolino Srl ');
    const daCommittente = await nuovaFattura(100, '2047-01-10', committente);
    const nomeScheda = uid('Bergamotto ');
    const [cli] = await sql`INSERT INTO clienti (nome, email) VALUES (${nomeScheda}, ${uid('berg') + '@esempio.test'}) RETURNING id`;
    const daScheda = await nuovaFattura(100, '2047-02-10', uid('Altra Ragione '));
    await sql`UPDATE fatture SET cliente_id = ${cli.id} WHERE id = ${daScheda.id}`;
    const r1 = await strumento('lista_fatture', { cerca: committente.toUpperCase() });
    expect(r1.json.map((x: any) => x.id)).toEqual([daCommittente.id]);
    const r2 = await strumento('lista_fatture', { cerca: nomeScheda.toLowerCase() });
    expect(r2.json.map((x: any) => x.id)).toEqual([daScheda.id]);
  });

  it('R31 #34 cerca sul nome della scheda trova la fattura senza cliente_id il cui intestatario è legato alla scheda (P10)', async () => {
    const nomeScheda = uid('Corbezzolo ');
    const [cli] = await sql`INSERT INTO clienti (nome, email) VALUES (${nomeScheda}, ${uid('corb') + '@esempio.test'}) RETURNING id`;
    const [ins] = await sql`INSERT INTO intestatari (chiave, denominazione, piva, cliente_id) VALUES (${uid('CH')}, ${uid('Ditta ')}, '03333333333', ${cli.id}) RETURNING id`;
    const f = await nuovaFattura(100, '2047-03-10', uid('Altro Nome '));
    await sql`UPDATE fatture SET cliente_id = NULL, intestatario_id = ${ins.id} WHERE id = ${f.id}`;
    const r = await strumento('lista_fatture', { cerca: nomeScheda.trim() });
    expect(r.isError).toBe(false);
    expect(r.json.map((x: any) => x.id)).toEqual([f.id]);
  });

  it('R31 #35 lista_fatture elenca anche le fatture senza XML (aggiunte a mano) insieme a quelle con XML, in ordine di data (decisione Q1)', async () => {
    const XML_MINIMO =
      '<FatturaElettronica><FatturaElettronicaHeader><CedentePrestatore/><CessionarioCommittente/></FatturaElettronicaHeader><FatturaElettronicaBody><DatiBeniServizi><DettaglioLinee><NumeroLinea>1</NumeroLinea><Descrizione>Lavoro di prova</Descrizione><PrezzoTotale>300</PrezzoTotale></DettaglioLinee></DatiBeniServizi></FatturaElettronicaBody></FatturaElettronica>';
    const conXml = await nuovaFattura(300, '2049-02-10');
    await sql`UPDATE fatture SET xml = ${XML_MINIMO} WHERE id = ${conXml.id}`;
    const senzaXml = await nuovaFattura(450, '2049-03-10');
    const r = await strumento('lista_fatture', { anno: 2049 });
    expect(r.isError).toBe(false);
    expect(r.json.map((x: any) => x.id)).toEqual([senzaXml.id, conXml.id]);
    const manuale = r.json.find((x: any) => x.id === senzaXml.id);
    expect(manuale.stato).toBe('da_pagare');
    expect(cent(manuale.incassato)).toBe(0);
    expect(cent(manuale.residuo)).toBe(45000);
  });

  it('R31 #42 «pagata» con una pagata_il diversa su una fattura saldata da UN solo pagamento: quel pagamento si sposta alla data mandata, nessun pagamento nuovo (decisione Q12)', async () => {
    const f = await nuovaFattura(500);
    await strumento('registra_pagamento', { fattura_id: f.id, importo: 500, data: '2027-04-04' });
    const r = await strumento('aggiorna_stato_fattura', { id: f.id, stato: 'pagata', pagata_il: '2027-05-05' });
    expect(r.isError).toBe(false);
    expect(r.json.stato).toBe('pagata');
    expect(r.json.pagata_il).toBe('2027-05-05');
    expect((await pagamentiDi(f.id)).map((p) => [p.data, Number(p.importo)])).toEqual([['2027-05-05', 50000]]);
    const [col] = await sql`SELECT to_char(pagata_il, 'YYYY-MM-DD') AS p FROM fatture WHERE id = ${f.id}`;
    expect(col.p).toBe('2027-05-05');
  });

  it('R31 #43 lista_fatture: preventivo è { id, oggetto } del preventivo collegato, null per la fattura non collegata (S6)', async () => {
    const p = await nuovoPreventivo();
    const collegata = await nuovaFattura(100, '2055-01-10');
    await sql`UPDATE fatture SET preventivo_id = ${p.id} WHERE id = ${collegata.id}`;
    const libera = await nuovaFattura(100, '2055-02-10');
    const r = await strumento('lista_fatture', { anno: 2055 });
    expect(r.isError).toBe(false);
    expect(r.json.map((x: any) => x.id)).toEqual([libera.id, collegata.id]);
    expect(r.json.find((x: any) => x.id === collegata.id).preventivo).toEqual({ id: p.id, oggetto: p.oggetto });
    expect(r.json.find((x: any) => x.id === libera.id).preventivo).toBeNull();
  });

  it('R31 #44 lista_fatture: cliente_collegato vero per la fattura con cliente_id, falso per quella senza scheda né società (S10)', async () => {
    const [cli] = await sql`INSERT INTO clienti (nome, email) VALUES (${uid('Scheda Lista ')}, ${uid('lis') + '@esempio.test'}) RETURNING id`;
    const conScheda = await nuovaFattura(100, '2056-01-10');
    await sql`UPDATE fatture SET cliente_id = ${cli.id} WHERE id = ${conScheda.id}`;
    const senza = await nuovaFattura(100, '2056-02-10');
    const r = await strumento('lista_fatture', { anno: 2056 });
    expect(r.isError).toBe(false);
    expect(r.json.find((x: any) => x.id === conScheda.id).cliente_collegato).toBe(true);
    expect(r.json.find((x: any) => x.id === senza.id).cliente_collegato).toBe(false);
  });

  it('R31 #45 pdf_fattura con con_logo salva la preferenza in fatture.con_logo; senza con_logo la preferenza non cambia (S7)', async () => {
    const id = await fatturaImportata('2053-02-10');
    await sql`UPDATE fatture SET con_logo = true WHERE id = ${id}`;
    expect((await strumento('pdf_fattura', { id, con_logo: false })).isError).toBe(false);
    expect(await conLogo(id)).toBe(false);
    expect((await strumento('pdf_fattura', { id })).isError).toBe(false);
    expect(await conLogo(id)).toBe(false);
    expect((await strumento('pdf_fattura', { id, con_logo: true })).isError).toBe(false);
    expect(await conLogo(id)).toBe(true);
  });

  it('R31 #46 il link al PDF dato da pdf_fattura si apre senza sessione (200, application/pdf); lo stesso link con l\'id di un\'altra fattura è 401 (caso 36)', async () => {
    const id = await fatturaImportata('2053-03-10');
    const altro = await fatturaImportata('2053-03-11');
    const r = await strumento('pdf_fattura', { id });
    expect(r.isError).toBe(false);
    const link = String(r.json.link_pdf);
    expect(link.startsWith(`${APP}/api/fatture/${id}/pdf`)).toBe(true);
    const res = await pdfFattura(richiesta(link), parametri({ id: String(id) }));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/pdf');
    const linkAltro = link.replace(`/api/fatture/${id}/pdf`, `/api/fatture/${altro}/pdf`);
    expect(linkAltro).not.toBe(link);
    const res2 = await pdfFattura(richiesta(linkAltro), parametri({ id: String(altro) }));
    expect(res2.status).toBe(401);
  });
});
