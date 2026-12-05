// Visibili · R30 · Stato derivato dai pagamenti: registra_pagamento ed elimina_pagamento, stato, incassato, residuo e pagata_il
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
let numeri = 300;
const nuovoNumero = () => String(++numeri);
/** Euro → centesimi interi, per confronti esatti al centesimo. */
const cent = (x: unknown) => Math.round(Number(x) * 100);
const oggiRoma = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
/** «Oggi»: il giorno sul calendario di Roma (P14). */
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
    clienti: await sql`SELECT * FROM clienti ORDER BY id`,
    preventivi: await sql`SELECT * FROM preventivi ORDER BY id`,
    fatture: await sql`SELECT * FROM fatture ORDER BY id`,
    intestatari: await sql`SELECT * FROM intestatari ORDER BY id`,
    pagamenti_fattura: await sql`SELECT * FROM pagamenti_fattura ORDER BY id`,
  };
}

/** Fattura inserita con SQL: `importo` = totale documento. */
async function nuovaFattura(importo: number, data = '2031-01-15') {
  const [f] = await sql`
    INSERT INTO fatture (numero, anno, importo, imponibile, data, stato, cliente_nome, cliente_piva)
    VALUES (${nuovoNumero()}, ${Number(data.slice(0, 4))}, ${importo}, ${importo}, ${data}, 'da_pagare', ${uid('Societa Finta ')}, '09876543210')
    RETURNING *`;
  return f as Riga;
}
const pagamentiDi = async (fatturaId: number) =>
  (await sql`SELECT id, to_char(data, 'YYYY-MM-DD') AS data, importo FROM pagamenti_fattura WHERE fattura_id = ${fatturaId} ORDER BY id`) as Riga[];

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

describe('R30 · stato derivato dai pagamenti', () => {
  it('R30 #1 primo pagamento di 400 su un totale di 1040: parziale, incassato 400, residuo 640, pagata_il vuota; salvato in centesimi', async () => {
    const f = await nuovaFattura(1040);
    const r = await strumento('registra_pagamento', { fattura_id: f.id, importo: 400, data: '2027-01-10' });
    expect(r.isError).toBe(false);
    expect(r.json.stato).toBe('parziale');
    expect(cent(r.json.incassato)).toBe(40000);
    expect(cent(r.json.residuo)).toBe(64000);
    expect(r.json.pagata_il).toBeNull();
    expect(r.json.pagamenti).toHaveLength(1);
    expect(cent(r.json.pagamenti[0].importo)).toBe(40000);
    expect(r.json.pagamenti[0].data).toBe('2027-01-10');
    const righe = await pagamentiDi(f.id);
    expect(righe.map((p) => [p.data, Number(p.importo)])).toEqual([['2027-01-10', 40000]]);
  });

  it('R30 #2 esempio del requisito: 400 poi 640 → pagata il 2027-02-05; un terzo pagamento di 1 è rifiutato; eliminando quello da 640 → parziale, residuo 640, pagata_il vuota', async () => {
    const f = await nuovaFattura(1040);
    await strumento('registra_pagamento', { fattura_id: f.id, importo: 400, data: '2027-01-10' });
    const r2 = await strumento('registra_pagamento', { fattura_id: f.id, importo: 640, data: '2027-02-05' });
    expect(r2.isError).toBe(false);
    expect(r2.json.stato).toBe('pagata');
    expect(r2.json.pagata_il).toBe('2027-02-05');
    expect(cent(r2.json.incassato)).toBe(104000);
    expect(cent(r2.json.residuo)).toBe(0);
    expect(r2.json.pagamenti).toHaveLength(2);

    const prima = await fotografia();
    const r3 = await strumento('registra_pagamento', { fattura_id: f.id, importo: 1, data: '2027-02-06' });
    expect(r3.isError).toBe(true);
    expect(await fotografia()).toEqual(prima);

    const id640 = (await pagamentiDi(f.id)).find((p) => Number(p.importo) === 64000)!.id;
    const r4 = await strumento('elimina_pagamento', { pagamento_id: id640 });
    expect(r4.isError).toBe(false);
    expect(r4.json.stato).toBe('parziale');
    expect(cent(r4.json.residuo)).toBe(64000);
    expect(cent(r4.json.incassato)).toBe(40000);
    expect(r4.json.pagata_il).toBeNull();
    expect((await pagamentiDi(f.id)).map((p) => Number(p.importo))).toEqual([40000]);
  });

  it('R30 #3 un pagamento che supererebbe il totale è rifiutato con il residuo nel messaggio e non si salva nulla', async () => {
    const f = await nuovaFattura(1040);
    await strumento('registra_pagamento', { fattura_id: f.id, importo: 400, data: '2027-01-10' });
    const prima = await fotografia();
    const r = await strumento('registra_pagamento', { fattura_id: f.id, importo: 641, data: '2027-01-20' });
    expect(r.isError).toBe(true);
    expect(r.testo).toMatch(/640/);
    expect(await fotografia()).toEqual(prima);
  });

  it('R30 #4 togliendo l\'unico pagamento la fattura torna da_pagare, incassato 0 e residuo uguale al totale', async () => {
    const f = await nuovaFattura(750);
    const r1 = await strumento('registra_pagamento', { fattura_id: f.id, importo: 250, data: '2027-03-01' });
    const pid = r1.json.pagamenti[0].id;
    const r2 = await strumento('elimina_pagamento', { pagamento_id: pid });
    expect(r2.isError).toBe(false);
    expect(r2.json.stato).toBe('da_pagare');
    expect(cent(r2.json.incassato)).toBe(0);
    expect(cent(r2.json.residuo)).toBe(75000);
    expect(r2.json.pagata_il).toBeNull();
    expect(r2.json.pagamenti ?? []).toEqual([]);
    expect(await pagamentiDi(f.id)).toEqual([]);
  });

  it('R30 #5 il riferimento è il totale documento con la rivalsa INPS: imponibile 1000, totale 1040; 1000 pagati lasciano 40 di residuo', async () => {
    const imp = await strumento('importa_fattura', { xml: XML_FATTURA(nuovoNumero(), '2031-06-10', '1040.00', '1000.00') });
    expect(imp.isError).toBe(false);
    const id = imp.json.id;
    const r1 = await strumento('registra_pagamento', { fattura_id: id, importo: 1000, data: '2031-06-20' });
    expect(r1.isError).toBe(false);
    expect(r1.json.stato).toBe('parziale');
    expect(cent(r1.json.residuo)).toBe(4000);
    const r2 = await strumento('registra_pagamento', { fattura_id: id, importo: 40, data: '2031-06-25' });
    expect(r2.json.stato).toBe('pagata');
    expect(r2.json.pagata_il).toBe('2031-06-25');
    expect(cent(r2.json.residuo)).toBe(0);
  });

  it('R30 #6 senza data il pagamento ha la data di oggi', async () => {
    const f = await nuovaFattura(500);
    const r = await strumento('registra_pagamento', { fattura_id: f.id, importo: 100 });
    expect(r.isError).toBe(false);
    const righe = await pagamentiDi(f.id);
    expect(righe).toHaveLength(1);
    expect(oggiAmmessi()).toContain(righe[0].data);
    expect(oggiAmmessi()).toContain(r.json.pagamenti[0].data);
  });

  it('R30 #7 pagamento su una fattura che non esiste: errore con un motivo e nulla cambia', async () => {
    const prima = await fotografia();
    const r = await strumento('registra_pagamento', { fattura_id: 999999, importo: 10, data: '2027-01-10' });
    expect(r.isError).toBe(true);
    expect(r.testo.trim().length).toBeGreaterThan(0);
    expect(await fotografia()).toEqual(prima);
  });

  it('R30 #27 fatture.stato e fatture.pagata_il nel database seguono ogni pagamento dell\'esempio (risposta O27)', async () => {
    const f = await nuovaFattura(1040);
    const colonne = async () =>
      (await sql`SELECT stato, to_char(pagata_il, 'YYYY-MM-DD') AS pagata_il FROM fatture WHERE id = ${f.id}`)[0] as Riga;
    await strumento('registra_pagamento', { fattura_id: f.id, importo: 400, data: '2027-01-10' });
    expect(await colonne()).toEqual({ stato: 'parziale', pagata_il: null });
    const r2 = await strumento('registra_pagamento', { fattura_id: f.id, importo: 640, data: '2027-02-05' });
    expect(await colonne()).toEqual({ stato: 'pagata', pagata_il: '2027-02-05' });
    const id640 = r2.json.pagamenti.find((p: any) => cent(p.importo) === 64000).id;
    await strumento('elimina_pagamento', { pagamento_id: id640 });
    expect(await colonne()).toEqual({ stato: 'parziale', pagata_il: null });
  });

  it('R30 #28 pagamenti registrati fuori ordine di data: pagata_il è il giorno in cui la somma, in ordine di data, arriva al totale (risposta O26)', async () => {
    const f = await nuovaFattura(1040);
    await strumento('registra_pagamento', { fattura_id: f.id, importo: 600, data: '2027-03-01' });
    const r = await strumento('registra_pagamento', { fattura_id: f.id, importo: 440, data: '2027-02-01' });
    expect(r.isError).toBe(false);
    expect(r.json.stato).toBe('pagata');
    expect(r.json.pagata_il).toBe('2027-03-01');
    const [riga] = await sql`SELECT to_char(pagata_il, 'YYYY-MM-DD') AS pagata_il FROM fatture WHERE id = ${f.id}`;
    expect(riga.pagata_il).toBe('2027-03-01');
  });
});
