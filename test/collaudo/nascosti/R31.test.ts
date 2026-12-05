// Nascosti · R31 · Compatibilità dello stato: centesimi, altre fatture intatte, argomenti fuori schema, filtri combinati e vuoti, link PDF distinti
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
let numeri = 600;
const nuovoNumero = () => String(++numeri);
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
async function nuovaFattura(importo: number, data = '2034-01-15', clienteNome?: string) {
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

describe('R31 · compatibilità dello stato (casi nascosti)', () => {
  it('R31 #10 «pagata» su 100,10 con un acconto di 33,33: il pagamento aggiunto è 66,77 esatti', async () => {
    const f = await nuovaFattura(100.1);
    await strumento('registra_pagamento', { fattura_id: f.id, importo: 33.33, data: '2027-01-10' });
    const r = await strumento('aggiorna_stato_fattura', { id: f.id, stato: 'pagata', pagata_il: '2027-01-31' });
    expect(r.json.stato).toBe('pagata');
    expect(cent(r.json.incassato)).toBe(10010);
    expect((await pagamentiDi(f.id)).map((p) => [p.data, Number(p.importo)])).toEqual([
      ['2027-01-10', 3333],
      ['2027-01-31', 6677],
    ]);
  });

  it('R31 #11 «da_pagare» su una fattura non tocca i pagamenti di un\'altra', async () => {
    const a = await nuovaFattura(500);
    const b = await nuovaFattura(500);
    await strumento('registra_pagamento', { fattura_id: a.id, importo: 100, data: '2027-01-10' });
    await strumento('registra_pagamento', { fattura_id: b.id, importo: 200, data: '2027-01-11' });
    await strumento('registra_pagamento', { fattura_id: b.id, importo: 50, data: '2027-01-12' });
    await strumento('aggiorna_stato_fattura', { id: a.id, stato: 'da_pagare' });
    expect(await pagamentiDi(a.id)).toEqual([]);
    expect((await pagamentiDi(b.id)).map((p) => Number(p.importo))).toEqual([20000, 5000]);
  });

  it('R31 #12 «da_pagare» su una fattura senza pagamenti: resta da_pagare con residuo uguale al totale', async () => {
    const f = await nuovaFattura(80.5);
    const r = await strumento('aggiorna_stato_fattura', { id: f.id, stato: 'da_pagare' });
    expect(r.isError).toBe(false);
    expect(r.json.stato).toBe('da_pagare');
    expect(cent(r.json.residuo)).toBe(8050);
    expect(cent(r.json.incassato)).toBe(0);
    expect(await pagamentiDi(f.id)).toEqual([]);
  });

  it('R31 #13 stato fuori elenco («parziale», «annullata», «PAGATA»): la chiamata non riesce e nulla cambia', async () => {
    const f = await nuovaFattura(100);
    const prima = await fotografia();
    for (const stato of ['parziale', 'annullata', 'PAGATA', '']) {
      expect(await nonRiesce('aggiorna_stato_fattura', { id: f.id, stato })).toBe(true);
    }
    expect(await fotografia()).toEqual(prima);
  });

  it('R31 #14 pagata_il in formato sbagliato: la chiamata non riesce e nessun pagamento si registra', async () => {
    const f = await nuovaFattura(100);
    const prima = await fotografia();
    expect(await nonRiesce('aggiorna_stato_fattura', { id: f.id, stato: 'pagata', pagata_il: '05/02/2027' })).toBe(true);
    expect(await nonRiesce('aggiorna_stato_fattura', { id: f.id, stato: 'pagata', pagata_il: '2027-2-5' })).toBe(true);
    expect(await fotografia()).toEqual(prima);
  });

  it('R31 #15 «da_pagare» su un id inesistente: errore e nulla cambia', async () => {
    const f = await nuovaFattura(100);
    await strumento('registra_pagamento', { fattura_id: f.id, importo: 10, data: '2027-01-10' });
    const prima = await fotografia();
    const r = await strumento('aggiorna_stato_fattura', { id: 999999, stato: 'da_pagare' });
    expect(r.isError).toBe(true);
    expect(await fotografia()).toEqual(prima);
  });

  it('R31 #16 dopo «da_pagare» un nuovo «pagata» registra di nuovo un solo pagamento pari a tutto il totale', async () => {
    const f = await nuovaFattura(1040);
    await strumento('registra_pagamento', { fattura_id: f.id, importo: 400, data: '2027-01-10' });
    await strumento('aggiorna_stato_fattura', { id: f.id, stato: 'da_pagare' });
    const r = await strumento('aggiorna_stato_fattura', { id: f.id, stato: 'pagata', pagata_il: '2027-03-03' });
    expect(r.json.stato).toBe('pagata');
    expect(r.json.pagata_il).toBe('2027-03-03');
    expect((await pagamentiDi(f.id)).map((p) => [p.data, Number(p.importo)])).toEqual([['2027-03-03', 104000]]);
  });

  it('R31 #17 lista_fatture con anno e stato insieme; un anno senza fatture dà un elenco vuoto', async () => {
    const x = await nuovaFattura(100, '2042-01-10');
    const y = await nuovaFattura(100, '2043-01-10');
    await strumento('registra_pagamento', { fattura_id: x.id, importo: 100, data: '2042-01-20' });
    await strumento('registra_pagamento', { fattura_id: y.id, importo: 100, data: '2043-01-20' });
    const r = await strumento('lista_fatture', { anno: 2042, stato: 'pagata' });
    expect(r.json.map((v: any) => v.id)).toEqual([x.id]);
    const nessuna = await strumento('lista_fatture', { anno: 2042, stato: 'da_pagare' });
    expect(nessuna.json).toEqual([]);
    const vuoto = await strumento('lista_fatture', { anno: 2061 });
    expect(vuoto.isError).toBe(false);
    expect(vuoto.json).toEqual([]);
  });

  it('R31 #18 lista_fatture con i filtri non cambia nulla nel database', async () => {
    await nuovaFattura(100, '2044-01-10');
    const prima = await fotografia();
    await strumento('lista_fatture', {});
    await strumento('lista_fatture', { anno: 2044, stato: 'da_pagare', cerca: 'Societa' });
    expect(await fotografia()).toEqual(prima);
  });

  it('R31 #19 lista_fatture con uno stato fuori elenco: la chiamata non riesce', async () => {
    expect(await nonRiesce('lista_fatture', { stato: 'annullata' })).toBe(true);
    expect(await nonRiesce('lista_fatture', { anno: 'duemila' })).toBe(true);
  });

  it('R31 #20 lista_fatture: una fattura pagata con due pagamenti mostra residuo 0, pagata_il e i due pagamenti con i loro importi', async () => {
    const f = await nuovaFattura(150, '2045-04-01');
    const r1 = await strumento('registra_pagamento', { fattura_id: f.id, importo: 100, data: '2045-04-10' });
    const r2 = await strumento('registra_pagamento', { fattura_id: f.id, importo: 50, data: '2045-04-20' });
    const r = await strumento('lista_fatture', { anno: 2045 });
    const v = r.json.find((x: any) => x.id === f.id);
    expect(v.stato).toBe('pagata');
    expect(v.pagata_il).toBe('2045-04-20');
    expect(cent(v.residuo)).toBe(0);
    expect(cent(v.incassato)).toBe(15000);
    const id2 = r2.json.pagamenti.find((p: any) => p.id !== r1.json.pagamenti[0].id).id;
    expect(
      v.pagamenti.map((p: any) => [p.id, p.data, cent(p.importo)]).sort((a: any[], b: any[]) => a[0] - b[0])
    ).toEqual([
      [r1.json.pagamenti[0].id, '2045-04-10', 10000],
      [id2, '2045-04-20', 5000],
    ]);
  });

  it('R31 #21 lista_fatture con un testo che non corrisponde a nessun cliente dà un elenco vuoto', async () => {
    await nuovaFattura(100, '2034-02-02');
    const r = await strumento('lista_fatture', { cerca: uid('NessunoCosi') });
    expect(r.isError).toBe(false);
    expect(r.json).toEqual([]);
  });

  it('R31 #22 pdf_fattura dà a due fatture due link diversi, ciascuno con il proprio id', async () => {
    const a = await nuovaFattura(100);
    const b = await nuovaFattura(100);
    const la = (await strumento('pdf_fattura', { id: a.id })).json.link_pdf as string;
    const lb = (await strumento('pdf_fattura', { id: b.id })).json.link_pdf as string;
    expect(la.startsWith(`${APP}/api/fatture/${a.id}/pdf`)).toBe(true);
    expect(lb.startsWith(`${APP}/api/fatture/${b.id}/pdf`)).toBe(true);
    expect(la).not.toBe(lb);
  });

  it('R31 #23 pdf_fattura con id non intero o mancante: la chiamata non riesce', async () => {
    expect(await nonRiesce('pdf_fattura', { id: 'uno' })).toBe(true);
    expect(await nonRiesce('pdf_fattura', {})).toBe(true);
  });

  it('R31 #27 «pagata» ripetuto due volte: il secondo non aggiunge pagamenti né cambia pagata_il: la fattura ha due pagamenti (decisione Q3)', async () => {
    const f = await nuovaFattura(1040);
    await strumento('registra_pagamento', { fattura_id: f.id, importo: 400, data: '2027-06-01' });
    const r1 = await strumento('aggiorna_stato_fattura', { id: f.id, stato: 'pagata', pagata_il: '2027-06-10' });
    expect(r1.json.pagata_il).toBe('2027-06-10');
    const prima = await fotografia();
    const r2 = await strumento('aggiorna_stato_fattura', { id: f.id, stato: 'pagata', pagata_il: '2027-07-20' });
    expect(r2.isError).toBe(false);
    expect(await fotografia()).toEqual(prima);
    expect((await pagamentiDi(f.id)).map((p) => [p.data, Number(p.importo)])).toEqual([
      ['2027-06-01', 40000],
      ['2027-06-10', 64000],
    ]);
  });

  it('R31 #28 «pagata» senza pagata_il su una fattura già pagata da un solo pagamento: nessun pagamento nuovo, data e importo restano, database identico (decisioni Q3, Q12)', async () => {
    const f = await nuovaFattura(200);
    await strumento('registra_pagamento', { fattura_id: f.id, importo: 200, data: '2027-08-08' });
    const prima = await fotografia();
    const r = await strumento('aggiorna_stato_fattura', { id: f.id, stato: 'pagata' });
    expect(r.isError).toBe(false);
    expect(r.json.stato).toBe('pagata');
    expect(r.json.pagata_il).toBe('2027-08-08');
    expect((await pagamentiDi(f.id)).map((p) => [p.data, Number(p.importo)])).toEqual([['2027-08-08', 20000]]);
    expect(await fotografia()).toEqual(prima);
  });

  it('R31 #29 a parità di data della fattura viene prima l\'id più alto (risposta O30)', async () => {
    const a = await nuovaFattura(100, '2048-05-05');
    const b = await nuovaFattura(100, '2048-05-05');
    const c = await nuovaFattura(100, '2048-05-05');
    const r = await strumento('lista_fatture', { anno: 2048 });
    expect(r.json.map((x: any) => x.id)).toEqual([c.id, b.id, a.id]);
  });

  it('R31 #30 ordine misto: date diverse inserite alla rinfusa e due fatture dello stesso giorno (risposta O30)', async () => {
    const x = await nuovaFattura(100, '2049-06-01');
    const y = await nuovaFattura(100, '2049-12-31');
    const z = await nuovaFattura(100, '2049-06-01');
    const w = await nuovaFattura(100, '2049-01-01');
    const r = await strumento('lista_fatture', { anno: 2049 });
    expect(r.json.map((v: any) => v.id)).toEqual([y.id, z.id, x.id, w.id]);
  });

  it('R31 #31 cerca su una parte del nome della scheda con maiuscole diverse trova la fattura della scheda (risposta O31)', async () => {
    const tag = uid('Melograno');
    const [cli] = await sql`INSERT INTO clienti (nome, email) VALUES (${'Studio ' + tag + ' Associati'}, ${uid('mel') + '@esempio.test'}) RETURNING id`;
    const f = await nuovaFattura(100, '2034-03-03', uid('Ragione Diversa '));
    await sql`UPDATE fatture SET cliente_id = ${cli.id} WHERE id = ${f.id}`;
    const r = await strumento('lista_fatture', { cerca: tag.toUpperCase() });
    expect(r.json.map((v: any) => v.id)).toEqual([f.id]);
  });

  it('R31 #32 cerca su una parte del committente in minuscolo trova la fattura anche senza scheda (risposta O31)', async () => {
    const tag = uid('Pervinca');
    const f = await nuovaFattura(100, '2034-04-04', `${tag} SRL`);
    const r = await strumento('lista_fatture', { cerca: tag.toLowerCase() });
    expect(r.json.map((v: any) => v.id)).toEqual([f.id]);
  });

  it('R31 #33 cerca sul nome della scheda trova anche la fattura con cliente_id NULL legata alla scheda dall\'intestatario; non quella di un intestatario senza scheda (P10)', async () => {
    const tag = uid('Tamerice');
    const [cli] = await sql`INSERT INTO clienti (nome, email) VALUES (${'Bottega ' + tag}, ${uid('tam') + '@esempio.test'}) RETURNING id`;
    const [ins] = await sql`INSERT INTO intestatari (chiave, denominazione, piva, cliente_id) VALUES (${uid('CH')}, ${uid('Intestataria ')}, '01111111111', ${cli.id}) RETURNING id`;
    const [orfano] = await sql`INSERT INTO intestatari (chiave, denominazione, piva) VALUES (${uid('CH')}, ${uid('Senza Scheda ')}, '02222222222') RETURNING id`;
    const legata = await nuovaFattura(100, '2034-05-05', uid('Committente Uno '));
    const slegata = await nuovaFattura(100, '2034-05-06', uid('Committente Due '));
    await sql`UPDATE fatture SET cliente_id = NULL, intestatario_id = ${ins.id} WHERE id = ${legata.id}`;
    await sql`UPDATE fatture SET cliente_id = NULL, intestatario_id = ${orfano.id} WHERE id = ${slegata.id}`;
    const r = await strumento('lista_fatture', { cerca: tag.toLowerCase() });
    expect(r.isError).toBe(false);
    expect(r.json.map((v: any) => v.id)).toEqual([legata.id]);
  });

  it('R31 #36 filtro stato su fatture con e senza XML: un acconto su ciascuna, entrambe «parziale»; quella saldata senza XML solo con «pagata» (decisione Q1)', async () => {
    const XML_MINIMO =
      '<FatturaElettronica><FatturaElettronicaHeader><CedentePrestatore/><CessionarioCommittente/></FatturaElettronicaHeader><FatturaElettronicaBody><DatiBeniServizi><DettaglioLinee><NumeroLinea>1</NumeroLinea><Descrizione>Lavoro di prova</Descrizione><PrezzoTotale>300</PrezzoTotale></DettaglioLinee></DatiBeniServizi></FatturaElettronicaBody></FatturaElettronica>';
    const conXml = await nuovaFattura(300, '2051-02-01');
    await sql`UPDATE fatture SET xml = ${XML_MINIMO} WHERE id = ${conXml.id}`;
    const senzaXml = await nuovaFattura(500, '2051-03-01');
    const saldata = await nuovaFattura(80, '2051-04-01');
    await strumento('registra_pagamento', { fattura_id: conXml.id, importo: 100, data: '2051-02-10' });
    await strumento('registra_pagamento', { fattura_id: senzaXml.id, importo: 120, data: '2051-03-10' });
    await strumento('registra_pagamento', { fattura_id: saldata.id, importo: 80, data: '2051-04-10' });
    const parziali = await strumento('lista_fatture', { anno: 2051, stato: 'parziale' });
    expect(parziali.json.map((v: any) => v.id)).toEqual([senzaXml.id, conXml.id]);
    const sx = parziali.json.find((v: any) => v.id === senzaXml.id);
    expect(cent(sx.incassato)).toBe(12000);
    expect(cent(sx.residuo)).toBe(38000);
    const pagate = await strumento('lista_fatture', { anno: 2051, stato: 'pagata' });
    expect(pagate.json.map((v: any) => v.id)).toEqual([saldata.id]);
  });

  it('R31 #37 «pagata» su una fattura saldata da un solo pagamento, con pagata_il uguale alla sua data: riuscito, nessun pagamento nuovo, database identico (decisione Q3)', async () => {
    const f = await nuovaFattura(640);
    await strumento('registra_pagamento', { fattura_id: f.id, importo: 640, data: '2027-09-09' });
    const prima = await fotografia();
    const r = await strumento('aggiorna_stato_fattura', { id: f.id, stato: 'pagata', pagata_il: '2027-09-09' });
    expect(r.isError).toBe(false);
    expect(r.json.stato).toBe('pagata');
    expect(r.json.pagata_il).toBe('2027-09-09');
    expect(await fotografia()).toEqual(prima);
  });

  it('R31 #38 «pagata» su una fattura saldata da tre pagamenti: nessun pagamento nuovo, pagata_il resta la data che chiude il saldo (decisione Q3)', async () => {
    const f = await nuovaFattura(300);
    await strumento('registra_pagamento', { fattura_id: f.id, importo: 100, data: '2027-10-01' });
    await strumento('registra_pagamento', { fattura_id: f.id, importo: 100, data: '2027-10-02' });
    await strumento('registra_pagamento', { fattura_id: f.id, importo: 100, data: '2027-10-03' });
    const prima = await fotografia();
    const r = await strumento('aggiorna_stato_fattura', { id: f.id, stato: 'pagata', pagata_il: '2027-12-31' });
    expect(r.isError).toBe(false);
    expect(await fotografia()).toEqual(prima);
    const [col] = await sql`SELECT to_char(pagata_il, 'YYYY-MM-DD') AS p FROM fatture WHERE id = ${f.id}`;
    expect(col.p).toBe('2027-10-03');
  });

  it('R31 #39 «pagata» con pagata_il precedente su una fattura saldata da un solo pagamento: il pagamento si sposta indietro, importo e numero di pagamenti restano (decisione Q12)', async () => {
    const f = await nuovaFattura(350.5);
    const r0 = await strumento('registra_pagamento', { fattura_id: f.id, importo: 350.5, data: '2027-11-20' });
    const idPag = r0.json.pagamenti[0].id;
    const r = await strumento('aggiorna_stato_fattura', { id: f.id, stato: 'pagata', pagata_il: '2027-11-02' });
    expect(r.isError).toBe(false);
    expect(r.json.stato).toBe('pagata');
    expect(r.json.pagata_il).toBe('2027-11-02');
    expect(cent(r.json.residuo)).toBe(0);
    const pag = await pagamentiDi(f.id);
    expect(pag.map((p) => [p.id, p.data, Number(p.importo)])).toEqual([[idPag, '2027-11-02', 35050]]);
    const [col] = await sql`SELECT stato, to_char(pagata_il, 'YYYY-MM-DD') AS p FROM fatture WHERE id = ${f.id}`;
    expect([col.stato, col.p]).toEqual(['pagata', '2027-11-02']);
  });

  it('R31 #40 Q12 su una fattura non tocca un\'altra fattura saldata da un solo pagamento, e lo spostamento ripetuto segue l\'ultima data mandata (decisione Q12)', async () => {
    const a = await nuovaFattura(90);
    const b = await nuovaFattura(90);
    await strumento('registra_pagamento', { fattura_id: a.id, importo: 90, data: '2028-01-05' });
    await strumento('registra_pagamento', { fattura_id: b.id, importo: 90, data: '2028-01-05' });
    await strumento('aggiorna_stato_fattura', { id: a.id, stato: 'pagata', pagata_il: '2028-02-29' });
    await strumento('aggiorna_stato_fattura', { id: a.id, stato: 'pagata', pagata_il: '2028-03-01' });
    expect((await pagamentiDi(a.id)).map((p) => [p.data, Number(p.importo)])).toEqual([['2028-03-01', 9000]]);
    expect((await pagamentiDi(b.id)).map((p) => [p.data, Number(p.importo)])).toEqual([['2028-01-05', 9000]]);
    const righe = await sql`SELECT id, to_char(pagata_il, 'YYYY-MM-DD') AS p FROM fatture WHERE id IN (${a.id}, ${b.id}) ORDER BY id`;
    expect(righe.map((x: Riga) => x.p)).toEqual(['2028-03-01', '2028-01-05']);
  });

  it('R31 #41 «pagata» con pagata_il diversa su una fattura saldata da due pagamenti: nessuno si sposta (Q12 vale solo con un pagamento)', async () => {
    const f = await nuovaFattura(100);
    await strumento('registra_pagamento', { fattura_id: f.id, importo: 60, data: '2028-04-01' });
    await strumento('registra_pagamento', { fattura_id: f.id, importo: 40, data: '2028-04-15' });
    const prima = await fotografia();
    const r = await strumento('aggiorna_stato_fattura', { id: f.id, stato: 'pagata', pagata_il: '2028-04-02' });
    expect(r.isError).toBe(false);
    expect(r.json.pagata_il).toBe('2028-04-15');
    expect(await fotografia()).toEqual(prima);
  });

  it('R31 #47 cliente_collegato in lista_fatture per i quattro casi di E27-E28: cliente_id → vero; NULL con società legata a una scheda → vero; NULL con società senza scheda → falso; NULL senza società → falso (S10)', async () => {
    const [cli] = await sql`INSERT INTO clienti (nome, email) VALUES (${uid('Scheda Quattro ')}, ${uid('qua') + '@esempio.test'}) RETURNING id`;
    const [legata] = await sql`INSERT INTO intestatari (chiave, denominazione, piva, cliente_id) VALUES (${uid('CH')}, ${uid('Legata ')}, '04444444444', ${cli.id}) RETURNING id`;
    const [orfana] = await sql`INSERT INTO intestatari (chiave, denominazione, piva) VALUES (${uid('CH')}, ${uid('Orfana ')}, '05555555555') RETURNING id`;
    const conCliente = await nuovaFattura(100, '2057-01-10');
    const daSocieta = await nuovaFattura(100, '2057-02-10');
    const daOrfana = await nuovaFattura(100, '2057-03-10');
    const nessuna = await nuovaFattura(100, '2057-04-10');
    await sql`UPDATE fatture SET cliente_id = ${cli.id} WHERE id = ${conCliente.id}`;
    await sql`UPDATE fatture SET cliente_id = NULL, intestatario_id = ${legata.id} WHERE id = ${daSocieta.id}`;
    await sql`UPDATE fatture SET cliente_id = NULL, intestatario_id = ${orfana.id} WHERE id = ${daOrfana.id}`;
    const r = await strumento('lista_fatture', { anno: 2057 });
    expect(r.isError).toBe(false);
    const collegato = (id: number) => r.json.find((x: any) => x.id === id).cliente_collegato;
    expect([collegato(conCliente.id), collegato(daSocieta.id), collegato(daOrfana.id), collegato(nessuna.id)]).toEqual([true, true, false, false]);
  });

  it('R31 #48 lista_fatture: due fatture sullo stesso preventivo hanno entrambe preventivo { id, oggetto }; scollegata una, quella ha preventivo null (S6)', async () => {
    const p = await nuovoPreventivo();
    const a = await nuovaFattura(100, '2058-01-10');
    const b = await nuovaFattura(200, '2058-02-10');
    await sql`UPDATE fatture SET preventivo_id = ${p.id} WHERE id IN (${a.id}, ${b.id})`;
    const r1 = await strumento('lista_fatture', { anno: 2058 });
    expect(r1.json.map((x: any) => [x.id, x.preventivo])).toEqual([
      [b.id, { id: p.id, oggetto: p.oggetto }],
      [a.id, { id: p.id, oggetto: p.oggetto }],
    ]);
    await sql`UPDATE fatture SET preventivo_id = NULL WHERE id = ${a.id}`;
    const r2 = await strumento('lista_fatture', { anno: 2058 });
    expect(r2.json.map((x: any) => [x.id, x.preventivo])).toEqual([
      [b.id, { id: p.id, oggetto: p.oggetto }],
      [a.id, null],
    ]);
  });

  it('R31 #49 pdf_fattura con con_logo: true su una fattura senza logo lo salva vero e non tocca un\'altra fattura; senza con_logo una preferenza falsa resta falsa (S7)', async () => {
    const id = await fatturaImportata('2054-02-10');
    const altra = await fatturaImportata('2054-02-11');
    await sql`UPDATE fatture SET con_logo = false WHERE id IN (${id}, ${altra})`;
    expect((await strumento('pdf_fattura', { id: altra })).isError).toBe(false);
    expect(await conLogo(altra)).toBe(false);
    expect((await strumento('pdf_fattura', { id, con_logo: true })).isError).toBe(false);
    expect(await conLogo(id)).toBe(true);
    expect(await conLogo(altra)).toBe(false);
    expect((await strumento('pdf_fattura', { id })).isError).toBe(false);
    expect(await conLogo(id)).toBe(true);
  });

  it('R31 #50 il link_pdf di importa_fattura si apre senza sessione (200, application/pdf); con l\'id di un\'altra fattura nell\'URL è 401 (caso 36)', async () => {
    const altro = await fatturaImportata('2054-03-10');
    const r = await strumento('importa_fattura', { xml: XML_FATTURA(nuovoNumero(), '2054-03-11', '250.00', '250.00') });
    expect(r.isError).toBe(false);
    const id = r.json.id as number;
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

  it('R31 #51 il link al PDF di pdf_fattura con l\'id di una fattura che non esiste: 4xx (401 o 404), nessun PDF e PDFShift mai chiamato (T9)', async () => {
    const id = await fatturaImportata('2054-04-10');
    const r = await strumento('pdf_fattura', { id });
    expect(r.isError).toBe(false);
    const link = String(r.json.link_pdf);
    expect(link.startsWith(`${APP}/api/fatture/${id}/pdf`)).toBe(true);
    const linkFinto = link.replace(`/api/fatture/${id}/pdf`, '/api/fatture/999999/pdf');
    rete = fetchFinto();
    vi.stubGlobal('fetch', rete.f);
    const res = await pdfFattura(richiesta(linkFinto), parametri({ id: '999999' })).catch(() => null);
    expect(res).not.toBeNull();
    expect(res!.status >= 400 && res!.status < 500).toBe(true);
    expect(res!.headers.get('content-type') ?? '').not.toContain('application/pdf');
    expect(rete.chiamate.filter((c) => c.url.startsWith('https://api.pdfshift.io/')).length).toBe(0);
  });
});
