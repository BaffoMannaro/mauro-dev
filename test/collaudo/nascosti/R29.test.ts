// Nascosti · R29 · Importare una fattura: numero+anno come chiave, reimport ripetuti, salva:false, preventivo_id inesistente o chiuso, XML non valido, stato iniziale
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
let numeri = 200;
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
  (await sql`SELECT id, numero, anno, importo, preventivo_id FROM fatture WHERE numero = ${numero} AND anno = ${anno} ORDER BY id`) as Riga[];
const fattureNumero = async (numero: string) => (await sql`SELECT id, anno FROM fatture WHERE numero = ${numero} ORDER BY anno`) as Riga[];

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

let pive = 0;
/** P.IVA finta di 11 cifre, unica nel file. */
const nuovaPiva = () => String(61000000000 + ++pive * 1033);
/** Lo stesso XML del §7 E.2 con il committente (P.IVA e denominazione) scelto dal test. */
const conSocieta = (xml: string, soc: { piva: string; nome: string }) =>
  xml
    .replace('<IdCodice>09876543210</IdCodice>', `<IdCodice>${soc.piva}</IdCodice>`)
    .replace('<Denominazione>Finta Srl</Denominazione>', `<Denominazione>${soc.nome}</Denominazione>`);
/** Blocco della cassa previdenziale (S4), con contributo e imponibile scelti dal test. */
const bloccoCassa = (contributo: string, imponibile: string) =>
  `<DatiCassaPrevidenziale><TipoCassa>TC22</TipoCassa><AlCassa>4.00</AlCassa><ImportoContributoCassa>${contributo}</ImportoContributoCassa><ImponibileCassa>${imponibile}</ImponibileCassa><AliquotaIVA>0.00</AliquotaIVA><Natura>N2.2</Natura></DatiCassaPrevidenziale>`;
/** Inserisce i blocchi dentro DatiGeneraliDocumento, prima di ImportoTotaleDocumento (S4). */
const conCassa = (xml: string, blocchi: string) => xml.replace('<ImportoTotaleDocumento>', `${blocchi}<ImportoTotaleDocumento>`);
/** Toglie l'intero elemento DatiPagamento (facoltativo in FatturaPA, A4-bis). */
const senzaDatiPagamento = (xml: string) => xml.replace(/<DatiPagamento>[\s\S]*?<\/DatiPagamento>/, '');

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

describe('R29 · importare una fattura (casi nascosti)', () => {
  it('R29 #7 stesso numero ma anno diverso: sono due fatture distinte', async () => {
    const n = nuovoNumero();
    const r1 = await strumento('importa_fattura', { xml: XML_FATTURA(n, '2035-12-30', '100.00', '100.00') });
    const r2 = await strumento('importa_fattura', { xml: XML_FATTURA(n, '2036-01-02', '100.00', '100.00') });
    expect(r1.isError).toBe(false);
    expect(r2.isError).toBe(false);
    expect((await fattureNumero(n)).map((f) => f.anno)).toEqual([2035, 2036]);
    expect(r2.json.id).not.toBe(r1.json.id);
  });

  it('R29 #8 stesso anno ma numero diverso: sono due fatture distinte', async () => {
    const n1 = nuovoNumero();
    const n2 = nuovoNumero();
    const r1 = await strumento('importa_fattura', { xml: XML_FATTURA(n1, '2035-03-01', '100.00', '100.00') });
    const r2 = await strumento('importa_fattura', { xml: XML_FATTURA(n2, '2035-03-01', '100.00', '100.00') });
    expect(await fattureCon(n1, 2035)).toHaveLength(1);
    expect(await fattureCon(n2, 2035)).toHaveLength(1);
    expect(r2.json.id).not.toBe(r1.json.id);
  });

  it('R29 #9 la stessa fattura importata tre volte resta una sola riga', async () => {
    const n = nuovoNumero();
    const ids: number[] = [];
    for (let i = 0; i < 3; i++) {
      const r = await strumento('importa_fattura', { xml: XML_FATTURA(n, '2035-04-04', '400.00', '400.00'), salva: true });
      expect(r.isError).toBe(false);
      ids.push(r.json.id);
    }
    const righe = await fattureCon(n, 2035);
    expect(righe).toHaveLength(1);
    expect(ids).toEqual([righe[0].id, righe[0].id, righe[0].id]);
  });

  it('R29 #10 salva: false su una fattura già salvata non cambia nulla', async () => {
    const n = nuovoNumero();
    await strumento('importa_fattura', { xml: XML_FATTURA(n, '2035-05-05', '500.00', '500.00') });
    const prima = await fotografia();
    const r = await strumento('importa_fattura', { xml: XML_FATTURA(n, '2035-05-05', '900.00', '900.00'), salva: false });
    expect(r.isError).toBe(false);
    expect(cent(r.json.totale)).toBe(90000);
    expect(await fotografia()).toEqual(prima);
  });

  it('R29 #11 preventivo_id che non esiste: errore e non si salva nulla', async () => {
    const n = nuovoNumero();
    const prima = await fotografia();
    const r = await strumento('importa_fattura', { xml: XML_FATTURA(n, '2035-06-06', '100.00', '100.00'), preventivo_id: 999999 });
    expect(r.isError).toBe(true);
    expect(r.testo.trim().length).toBeGreaterThan(0);
    expect(await fattureCon(n, 2035)).toEqual([]);
    expect(await fotografia()).toEqual(prima);
  });

  it('R29 #12 xml più corto di 50 caratteri o mancante: la chiamata non riesce e nulla cambia', async () => {
    const prima = await fotografia();
    expect(await nonRiesce('importa_fattura', { xml: '<FatturaElettronica/>' })).toBe(true);
    expect(await nonRiesce('importa_fattura', {})).toBe(true);
    expect(await nonRiesce('importa_fattura', { xml: 12345 })).toBe(true);
    expect(await fotografia()).toEqual(prima);
  });

  it('R29 #13 importata con il preventivo_id di un preventivo rifiutato: la fattura si collega e il preventivo resta rifiutato', async () => {
    const p = await nuovoPreventivo();
    await sql`UPDATE preventivi SET stato = 'rifiutato', rifiutato_at = NOW() WHERE id = ${p.id}`;
    const n = nuovoNumero();
    const r = await strumento('importa_fattura', { xml: XML_FATTURA(n, '2035-07-07', '100.00', '100.00'), preventivo_id: p.id });
    expect(r.isError).toBe(false);
    expect((await fattureCon(n, 2035))[0].preventivo_id).toBe(p.id);
    expect((await leggiPreventivo(p.id)).stato).toBe('rifiutato');
  });

  it('R29 #14 un XML ben formato che non è una FatturaPA è un errore e nulla cambia', async () => {
    const prima = await fotografia();
    const r = await strumento('importa_fattura', {
      xml: '<?xml version="1.0" encoding="UTF-8"?><Ordine><Numero>7</Numero><Data>2035-01-01</Data><Totale>100.00</Totale><Cliente>Finta Srl</Cliente></Ordine>',
    });
    expect(r.isError).toBe(true);
    expect(await fotografia()).toEqual(prima);
  });

  it('R29 #15 preventivo_id non intero: la chiamata non riesce e nulla si salva', async () => {
    const n = nuovoNumero();
    const prima = await fotografia();
    expect(await nonRiesce('importa_fattura', { xml: XML_FATTURA(n, '2035-08-08', '100.00', '100.00'), preventivo_id: 'uno' })).toBe(true);
    expect(await fotografia()).toEqual(prima);
  });

  it('R29 #16 prima con salva: false e poi con salva: true: una sola fattura salvata', async () => {
    const n = nuovoNumero();
    await strumento('importa_fattura', { xml: XML_FATTURA(n, '2035-09-09', '120.00', '120.00'), salva: false });
    expect(await fattureCon(n, 2035)).toEqual([]);
    const r = await strumento('importa_fattura', { xml: XML_FATTURA(n, '2035-09-09', '120.00', '120.00'), salva: true });
    const righe = await fattureCon(n, 2035);
    expect(righe).toHaveLength(1);
    expect(r.json.id).toBe(righe[0].id);
    expect(cent(righe[0].importo)).toBe(12000);
  });

  it('R29 #17 una fattura appena importata non ha pagamenti: da_pagare, incassato 0, residuo uguale al totale documento', async () => {
    const r = await strumento('importa_fattura', { xml: XML_FATTURA(nuovoNumero(), '2037-02-02', '1040.00', '1000.00') });
    const l = await strumento('lista_fatture', { anno: 2037 });
    const v = l.json.find((x: any) => x.id === r.json.id);
    expect(v.stato).toBe('da_pagare');
    expect(cent(v.incassato)).toBe(0);
    expect(cent(v.residuo)).toBe(104000);
  });

  it('R29 #18 il collegamento con preventivo_id vale per un preventivo inviato anche con una seconda fattura: entrambe puntano a lui e resta accettato', async () => {
    const p = await nuovoPreventivo();
    const n1 = nuovoNumero();
    const n2 = nuovoNumero();
    await strumento('importa_fattura', { xml: XML_FATTURA(n1, '2035-10-01', '500.00', '500.00'), preventivo_id: p.id });
    await strumento('importa_fattura', { xml: XML_FATTURA(n2, '2035-10-02', '500.00', '500.00'), preventivo_id: p.id });
    expect((await fattureCon(n1, 2035))[0].preventivo_id).toBe(p.id);
    expect((await fattureCon(n2, 2035))[0].preventivo_id).toBe(p.id);
    expect((await leggiPreventivo(p.id)).stato).toBe('accettato');
  });

  it('R29 #22 salva: false con preventivo_id: il preventivo resta inviato e nulla cambia (risposta O25)', async () => {
    const p = await nuovoPreventivo();
    const prima = await fotografia();
    const r = await strumento('importa_fattura', { xml: XML_FATTURA(nuovoNumero(), '2035-11-01', '700.00', '700.00'), salva: false, preventivo_id: p.id });
    expect(r.isError).toBe(false);
    expect(r.json.salvata).toBe(false);
    expect((await leggiPreventivo(p.id)).stato).toBe('inviato');
    expect(await fotografia()).toEqual(prima);
  });

  it('R29 #23 reimportando con un totale uguale alla somma dei pagamenti la fattura si aggiorna e risulta pagata', async () => {
    const n = nuovoNumero();
    const r1 = await strumento('importa_fattura', { xml: XML_FATTURA(n, '2035-11-10', '1000.00', '1000.00') });
    await strumento('registra_pagamento', { fattura_id: r1.json.id, importo: 400, data: '2035-11-12' });
    const r2 = await strumento('importa_fattura', { xml: XML_FATTURA(n, '2035-11-10', '400.00', '400.00') });
    expect(r2.isError).toBe(false);
    const righe = await fattureCon(n, 2035);
    expect(righe).toHaveLength(1);
    expect(cent(righe[0].importo)).toBe(40000);
    const l = await strumento('lista_fatture', { anno: 2035 });
    const v = l.json.find((x: any) => x.id === r1.json.id);
    expect(v.stato).toBe('pagata');
    expect(cent(v.incassato)).toBe(40000);
    expect(cent(v.residuo)).toBe(0);
  });

  it('R29 #24 reimportando con un totale sotto i pagamenti di un centesimo: rifiutato, importo e pagamenti invariati', async () => {
    const n = nuovoNumero();
    const r1 = await strumento('importa_fattura', { xml: XML_FATTURA(n, '2035-11-20', '900.00', '900.00') });
    await strumento('registra_pagamento', { fattura_id: r1.json.id, importo: 400, data: '2035-11-21' });
    const prima = await fotografia();
    const r2 = await strumento('importa_fattura', { xml: XML_FATTURA(n, '2035-11-20', '399.99', '399.99') });
    expect(r2.isError).toBe(true);
    expect(await fotografia()).toEqual(prima);
    expect(cent((await fattureCon(n, 2035))[0].importo)).toBe(90000);
  });

  it('R29 #25 reimportando, due pagamenti registrati restano tutti e due con importi e date', async () => {
    const n = nuovoNumero();
    const r1 = await strumento('importa_fattura', { xml: XML_FATTURA(n, '2035-12-01', '1000.00', '1000.00') });
    await strumento('registra_pagamento', { fattura_id: r1.json.id, importo: 100, data: '2035-12-02' });
    await strumento('registra_pagamento', { fattura_id: r1.json.id, importo: 250.5, data: '2035-12-03' });
    await strumento('importa_fattura', { xml: XML_FATTURA(n, '2035-12-05', '1200.00', '1200.00') });
    const pag = await sql`SELECT importo, to_char(data, 'YYYY-MM-DD') AS data FROM pagamenti_fattura WHERE fattura_id = ${r1.json.id} ORDER BY data`;
    expect(pag.map((p: Riga) => [Number(p.importo), p.data])).toEqual([
      [10000, '2035-12-02'],
      [25050, '2035-12-03'],
    ]);
    const [f] = await sql`SELECT importo, to_char(data, 'YYYY-MM-DD') AS data FROM fatture WHERE id = ${r1.json.id}`;
    expect(cent(f.importo)).toBe(120000);
    expect(f.data).toBe('2035-12-05');
  });

  it('R29 #26 importata con preventivo_id su un preventivo inviato: accettato_at scritto, firmatario vuoto, nessuna email (risposta O33)', async () => {
    const p = await nuovoPreventivo();
    const r = await strumento('importa_fattura', { xml: XML_FATTURA(nuovoNumero(), '2035-12-10', '300.00', '300.00'), preventivo_id: p.id });
    expect(r.isError).toBe(false);
    const dopo = await leggiPreventivo(p.id);
    expect(dopo.stato).toBe('accettato');
    expect(dopo.accettato_at).toBeInstanceOf(Date);
    expect(dopo.accettato_nome ?? null).toBeNull();
    expect(dopo.accettato_email ?? null).toBeNull();
    expect(rete.chiamate.filter((c) => c.url.startsWith('https://api.resend.com/'))).toHaveLength(0);
  });

  it('R29 #27 reimport che porta il totale a 500 con pagamenti 300 (2035-10-20) e 200 (2035-10-15, registrato dopo): colonne stato pagata e pagata_il 2035-10-20; reimport a 800: parziale e pagata_il NULL (P9)', async () => {
    const n = nuovoNumero();
    const r1 = await strumento('importa_fattura', { xml: XML_FATTURA(n, '2035-10-01', '1000.00', '1000.00') });
    expect(r1.isError).toBe(false);
    const id = r1.json.id as number;
    expect((await strumento('registra_pagamento', { fattura_id: id, importo: 300, data: '2035-10-20' })).isError).toBe(false);
    expect((await strumento('registra_pagamento', { fattura_id: id, importo: 200, data: '2035-10-15' })).isError).toBe(false);
    const colonne = async () =>
      (await sql`SELECT stato, to_char(pagata_il, 'YYYY-MM-DD') AS pagata_il FROM fatture WHERE id = ${id}`)[0] as Riga;
    expect(await colonne()).toEqual({ stato: 'parziale', pagata_il: null });
    const r2 = await strumento('importa_fattura', { xml: XML_FATTURA(n, '2035-10-01', '500.00', '500.00') });
    expect(r2.isError).toBe(false);
    expect(await colonne()).toEqual({ stato: 'pagata', pagata_il: '2035-10-20' });
    const r3 = await strumento('importa_fattura', { xml: XML_FATTURA(n, '2035-10-01', '800.00', '800.00') });
    expect(r3.isError).toBe(false);
    expect(await colonne()).toEqual({ stato: 'parziale', pagata_il: null });
  });

  it('R29 #28 reimport che chiude il saldo con un solo pagamento da 250 (2035-09-07) su 600: pagata_il 2035-09-07 anche in lista_fatture (P9)', async () => {
    const n = nuovoNumero();
    const r1 = await strumento('importa_fattura', { xml: XML_FATTURA(n, '2035-09-01', '600.00', '600.00') });
    const id = r1.json.id as number;
    expect((await strumento('registra_pagamento', { fattura_id: id, importo: 250, data: '2035-09-07' })).isError).toBe(false);
    expect((await strumento('importa_fattura', { xml: XML_FATTURA(n, '2035-09-01', '250.00', '250.00') })).isError).toBe(false);
    const [f] = await sql`SELECT stato, to_char(pagata_il, 'YYYY-MM-DD') AS p FROM fatture WHERE id = ${id}`;
    expect(f.stato).toBe('pagata');
    expect(f.p).toBe('2035-09-07');
    const l = await strumento('lista_fatture', { anno: 2035 });
    const v = l.json.find((x: any) => x.id === id);
    expect(v.stato).toBe('pagata');
    expect(String(v.pagata_il).slice(0, 10)).toBe('2035-09-07');
  });

  it('R29 #35 una FatturaPA senza il blocco DatiPagamento si importa: salvata: true e la fattura è nel database (A4-bis)', async () => {
    const n = nuovoNumero();
    const xml = senzaDatiPagamento(XML_FATTURA(n, '2036-02-10', '350.00', '350.00'));
    expect(xml).not.toContain('DatiPagamento');
    const r = await strumento('importa_fattura', { xml });
    expect(r.isError).toBe(false);
    expect(r.json.salvata).toBe(true);
    const righe = await fattureCon(n, 2036);
    expect(righe).toHaveLength(1);
    expect(r.json.id).toBe(righe[0].id);
    expect(cent(righe[0].importo)).toBe(35000);
  });

  it('R29 #36 due blocchi DatiCassaPrevidenziale (30 e 10,50): contributo_inps è la loro somma, 40,50 (S4)', async () => {
    const xml = conCassa(XML_FATTURA(nuovoNumero(), '2036-03-10', '1040.50', '1000.00'), bloccoCassa('30.00', '750.00') + bloccoCassa('10.50', '262.50'));
    const r = await strumento('importa_fattura', { xml });
    expect(r.isError).toBe(false);
    expect(cent(r.json.contributo_inps)).toBe(4050);
    expect(cent(r.json.totale)).toBe(104050);
  });

  it('R29 #37 con salva: false il riepilogo ha lo stesso contributo_inps 40 e nulla si salva (S4, O24)', async () => {
    const n = nuovoNumero();
    const prima = await fotografia();
    const r = await strumento('importa_fattura', { xml: conCassa(XML_FATTURA(n, '2036-04-10', '1040.00', '1000.00'), bloccoCassa('40.00', '1000.00')), salva: false });
    expect(r.isError).toBe(false);
    expect(r.json.salvata).toBe(false);
    expect(r.json.contributo_inps).toBe(40);
    expect(await fotografia()).toEqual(prima);
  });

  it('R29 #38 con salva: false e senza preventivo_id la risposta ha preventivi_suggeriti ed è un array (A5)', async () => {
    const r = await strumento('importa_fattura', { xml: XML_FATTURA(nuovoNumero(), '2036-05-10', '450.00', '450.00'), salva: false });
    expect(r.isError).toBe(false);
    expect('preventivi_suggeriti' in r.json).toBe(true);
    expect(Array.isArray(r.json.preventivi_suggeriti)).toBe(true);
  });

  it('R29 #39 collegata a un preventivo rifiutato: preventivo_collegato è comunque { id, oggetto } e non ci sono preventivi_suggeriti (S5, S6)', async () => {
    const p = await nuovoPreventivo();
    await sql`UPDATE preventivi SET stato = 'rifiutato', rifiutato_at = NOW() WHERE id = ${p.id}`;
    const oggetto = (await leggiPreventivo(p.id)).oggetto as string;
    const r = await strumento('importa_fattura', { xml: XML_FATTURA(nuovoNumero(), '2036-06-10', '300.00', '300.00'), preventivo_id: p.id });
    expect(r.isError).toBe(false);
    expect(r.json.preventivo_collegato).toEqual({ id: p.id, oggetto });
    expect('preventivi_suggeriti' in r.json).toBe(false);
  });

  it('R29 #40 reimportata con preventivo_id una fattura prima libera: la prima risposta ha preventivo_collegato null e i suggeriti, la seconda { id, oggetto } e niente suggeriti (S5, S6)', async () => {
    const p = await nuovoPreventivo();
    const oggetto = (await leggiPreventivo(p.id)).oggetto as string;
    const n = nuovoNumero();
    const r1 = await strumento('importa_fattura', { xml: XML_FATTURA(n, '2036-07-10', '800.00', '800.00') });
    expect(r1.isError).toBe(false);
    expect(r1.json.preventivo_collegato).toBeNull();
    expect(Array.isArray(r1.json.preventivi_suggeriti)).toBe(true);
    const r2 = await strumento('importa_fattura', { xml: XML_FATTURA(n, '2036-07-10', '800.00', '800.00'), preventivo_id: p.id });
    expect(r2.isError).toBe(false);
    expect(r2.json.id).toBe(r1.json.id);
    expect(r2.json.preventivo_collegato).toEqual({ id: p.id, oggetto });
    expect('preventivi_suggeriti' in r2.json).toBe(false);
  });

  it('R29 #41 cliente_collegato: la fattura reimportata dopo aver legato la società a una scheda è vera; scollegata la società, una fattura nuova di quella società è falsa (S10, O36, O37)', async () => {
    const soc = { piva: nuovaPiva(), nome: uid('Legame Srl ') };
    const n = nuovoNumero();
    const r1 = await strumento('importa_fattura', { xml: conSocieta(XML_FATTURA(n, '2036-08-10', '100.00', '100.00'), soc) });
    expect(r1.isError).toBe(false);
    expect(r1.json.cliente_collegato).toBe(false);
    const [cli] = await sql`INSERT INTO clienti (nome, email) VALUES (${uid('Scheda ')}, ${uid('leg') + '@esempio.test'}) RETURNING id`;
    const [f] = await sql`SELECT intestatario_id FROM fatture WHERE id = ${r1.json.id}`;
    expect((await strumento('collega_societa_cliente', { societa_id: f.intestatario_id, cliente_id: cli.id })).isError).toBe(false);
    const r2 = await strumento('importa_fattura', { xml: conSocieta(XML_FATTURA(n, '2036-08-10', '100.00', '100.00'), soc) });
    expect(r2.isError).toBe(false);
    expect(r2.json.id).toBe(r1.json.id);
    expect(r2.json.cliente_collegato).toBe(true);
    expect((await strumento('collega_societa_cliente', { societa_id: f.intestatario_id, cliente_id: null })).isError).toBe(false);
    const r3 = await strumento('importa_fattura', { xml: conSocieta(XML_FATTURA(nuovoNumero(), '2036-08-11', '150.00', '150.00'), soc) });
    expect(r3.isError).toBe(false);
    expect(r3.json.cliente_collegato).toBe(false);
  });

  it('R29 #42 reimportata senza preventivo_id una fattura già collegata: il collegamento resta nel database e preventivo_collegato lo riporta (T6)', async () => {
    const p = await nuovoPreventivo();
    const oggetto = (await leggiPreventivo(p.id)).oggetto as string;
    const n = nuovoNumero();
    const r1 = await strumento('importa_fattura', { xml: XML_FATTURA(n, '2036-09-10', '700.00', '700.00'), preventivo_id: p.id });
    expect(r1.isError).toBe(false);
    const r2 = await strumento('importa_fattura', { xml: XML_FATTURA(n, '2036-09-10', '750.00', '750.00') });
    expect(r2.isError).toBe(false);
    expect(r2.json.id).toBe(r1.json.id);
    expect(r2.json.preventivo_collegato).toEqual({ id: p.id, oggetto });
    const righe = await sql`SELECT preventivo_id, importo FROM fatture WHERE numero = ${n}`;
    expect(righe.length).toBe(1);
    expect(righe[0].preventivo_id).toBe(p.id);
    expect(Number(righe[0].importo)).toBe(750);
  });
});
