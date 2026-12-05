// Nascosti · R44 · Fatture dalle rotte admin: numero e anno, stati del preventivo collegato, centesimi e bordi del totale, id inesistenti e corpi non validi, da_pagare su più pagamenti, PDF con logo=0, anteprima che non aggiorna, scheda inesistente, risposta uguale al database
/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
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
import { POST as importaRotta } from '@/app/api/fatture/route';
import { PATCH as modificaFattura, DELETE as eliminaFattura } from '@/app/api/fatture/[id]/route';
import { GET as leggiPagamenti, POST as nuovoPagamento } from '@/app/api/fatture/[id]/pagamenti/route';
import { DELETE as eliminaPagamento } from '@/app/api/fatture/[id]/pagamenti/[pagamentoId]/route';
import { GET as pdfFattura } from '@/app/api/fatture/[id]/pdf/route';
import { POST as anteprimaPdf } from '@/app/api/fatture/pdf/route';
import { POST as fattureSchedaPost, PATCH as fattureSchedaPatch, DELETE as fattureSchedaDelete } from '@/app/api/clienti/[id]/fatture/route';
import { GET as fattureDelPreventivo } from '@/app/api/preventivi/[id]/fatture/route';

type Riga = Record<string, any>;
const sql = dbSql as unknown as Sql;

// ── Aiuti ──
const APP = 'https://app.esempio.test';
const ADMIN = { user: { email: 'admin@esempio.test' }, expires: '2099-01-01T00:00:00.000Z' };
const finisci = async () => {
  while (pendenti.length) await pendenti.shift();
};
let contatore = 0;
const uid = (p: string) => `${p}${++contatore}${Math.random().toString(36).slice(2, 7)}`;
const traGiorni = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const oggiRoma = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

function fetchFinto() {
  const chiamate: { url: string; body: unknown }[] = [];
  const f = async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    let body: unknown = init?.body;
    try {
      body = typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body;
    } catch {
      /* testo */
    }
    chiamate.push({ url, body });
    if (url.startsWith('https://api.resend.com/')) return Response.json({ id: `em_${chiamate.length}` });
    if (url.startsWith('https://api.pdfshift.io/')) return new Response(new Uint8Array([37, 80, 68, 70]), { status: 200 });
    return new Response('non trovato', { status: 404 });
  };
  return { f, chiamate };
}
let rete = fetchFinto();
const chiamatePdf = () => rete.chiamate.filter((c) => c.url.startsWith('https://api.pdfshift.io/')).length;

function richiesta(
  url: string,
  { method = 'GET', body, headers = {}, cookie }: { method?: string; body?: unknown; headers?: Record<string, string>; cookie?: string } = {}
) {
  const h: Record<string, string> = { 'user-agent': 'Mozilla/5.0 (Macintosh) Chrome/130', host: new URL(url).host, ...headers };
  if (cookie) h.cookie = cookie;
  if (body !== undefined && !h['content-type']) h['content-type'] = 'application/json';
  return new NextRequest(url, { method, headers: h, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
}
const parametri = <T extends Record<string, string>>(p: T) => ({ params: Promise.resolve(p) });
async function chiama(f: () => Promise<Response>) {
  const r = await f().catch(() => null);
  await finisci();
  return r;
}
const e4xx = (r: Response | null) => r !== null && r.status >= 400 && r.status <= 499;
const json = async (r: Response | null) => (r ? ((await r.json().catch(() => null)) as any) : null);
/** Testo che non deve mai comparire in una risposta di errore (R41): errori del database o stack. */
const TRACCE = /violates|syntax error|relation "|duplicate key|invalid input syntax|\n\s+at |node_modules|\.ts:\d+/i;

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
  const mail = `${nome.replace(/\s/g, '').toLowerCase()}@esempio.test`;
  const [c] = await sql`INSERT INTO clienti (nome, email, portale_attivo) VALUES (${nome}, ${mail}, true) RETURNING *`;
  return c as Riga;
}
async function nuovoPreventivo() {
  const p = (await inserisciPreventivo({
    cliente: { nome: 'Cliente Finto', email: `${uid('prev')}@esempio.test` },
    oggetto: uid('Lavoro di prova '),
    voci: [{ descrizione: 'Sviluppo', quantita: 1, prezzo: 1000 }],
    scadenza: traGiorni(10),
  })) as Riga;
  const [r] = await sql`SELECT * FROM preventivi WHERE id = ${p.id}`;
  return r as Riga;
}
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

// ── Aiuti delle fatture ──
const DATA = '2028-03-15';
const idp = (id: number | string) => parametri({ id: String(id) });
const importa = (corpo: unknown) => chiama(() => importaRotta(richiesta(`${APP}/api/fatture`, { method: 'POST', body: corpo })));
async function nuovaFattura(totale = '1000.00', data = DATA, numero = uid('F')) {
  const r = await importa({ xml: XML_FATTURA(numero, data, totale, totale) });
  expect(r?.status).toBe(200);
  const j = await json(r);
  return { id: Number(j.id), numero, risposta: j as Riga };
}
const paga = (id: number | string, body: unknown) =>
  chiama(() => nuovoPagamento(richiesta(`${APP}/api/fatture/${id}/pagamenti`, { method: 'POST', body }), idp(id)));
const statoPagamenti = (id: number | string) => chiama(() => leggiPagamenti(richiesta(`${APP}/api/fatture/${id}/pagamenti`), idp(id)));
const togliPagamento = (id: number | string, pid: number | string) =>
  chiama(() =>
    eliminaPagamento(richiesta(`${APP}/api/fatture/${id}/pagamenti/${pid}`, { method: 'DELETE' }), parametri({ id: String(id), pagamentoId: String(pid) }))
  );
const patchFattura = (id: number | string, body: unknown) => chiama(() => modificaFattura(richiesta(`${APP}/api/fatture/${id}`, { method: 'PATCH', body }), idp(id)));
const deleteFattura = (id: number | string) => chiama(() => eliminaFattura(richiesta(`${APP}/api/fatture/${id}`, { method: 'DELETE' }), idp(id)));
const schedaFatture = (metodo: 'POST' | 'PATCH' | 'DELETE', schedaId: number, body: unknown) => {
  const h = metodo === 'POST' ? fattureSchedaPost : metodo === 'PATCH' ? fattureSchedaPatch : fattureSchedaDelete;
  return chiama(() => h(richiesta(`${APP}/api/clienti/${schedaId}/fatture`, { method: metodo, body }), idp(schedaId)));
};
async function rigaFattura(id: number) {
  const [r] = await sql`SELECT id, numero, anno, importo, stato, to_char(data, 'YYYY-MM-DD') AS data, to_char(pagata_il, 'YYYY-MM-DD') AS pagata_il,
    preventivo_id, con_logo, cliente_id FROM fatture WHERE id = ${id}`;
  return r as Riga | undefined;
}
async function pagamentiDb(id: number) {
  const righe = (await sql`SELECT id, to_char(data, 'YYYY-MM-DD') AS data, importo FROM pagamenti_fattura WHERE fattura_id = ${id} ORDER BY id`) as Riga[];
  return righe.map((p) => [p.data, Number(p.importo)]);
}
/** Lo stesso XML del contratto con un altro committente (denominazione e P.IVA). */
const XML_ALTRA = (numero: string, data: string, totale: string, denominazione: string, piva: string) =>
  XML_FATTURA(numero, data, totale, totale)
    .replace('<Denominazione>Finta Srl</Denominazione>', `<Denominazione>${denominazione}</Denominazione>`)
    .replace('<IdCodice>09876543210</IdCodice>', `<IdCodice>${piva}</IdCodice>`);
/** Fatture della scheda (aggiunte a mano), dalla più vecchia. */
const fattureScheda = async (schedaId: number) =>
  (await sql`SELECT id, numero, importo, stato, to_char(data, 'YYYY-MM-DD') AS data, to_char(pagata_il, 'YYYY-MM-DD') AS pagata_il,
    preventivo_id, pdf_url, note FROM fatture WHERE cliente_id = ${schedaId} ORDER BY id`) as Riga[];
/** Corpo mandato a PDFShift (contiene l'HTML del PDF), come testo confrontabile. */
const corpiPdf = () => rete.chiamate.filter((c) => c.url.startsWith('https://api.pdfshift.io/')).map((c) => JSON.stringify(c.body));
async function corpoPdfFattura(id: number, query: string) {
  rete = fetchFinto();
  vi.stubGlobal('fetch', rete.f);
  const r = await chiama(() => pdfFattura(richiesta(`${APP}/api/fatture/${id}/pdf${query}`), idp(id)));
  expect(r?.status, query).toBe(200);
  const corpi = corpiPdf();
  expect(corpi.length, query).toBe(1);
  return corpi[0];
}
async function corpoPdfAnteprima(xml: string, query: string) {
  rete = fetchFinto();
  vi.stubGlobal('fetch', rete.f);
  const r = await chiama(() =>
    anteprimaPdf(richiesta(`${APP}/api/fatture/pdf${query}`, { method: 'POST', body: xml, headers: { 'content-type': 'application/xml' } }))
  );
  expect(r?.status, query).toBe(200);
  const corpi = corpiPdf();
  expect(corpi.length, query).toBe(1);
  return corpi[0];
}
const aziendaDi = async (preventivoId: number) => (await sql`SELECT cliente_azienda FROM preventivi WHERE id = ${preventivoId}`)[0].cliente_azienda as string | null;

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
beforeEach(() => {
  sessione.valore = null;
  rete = fetchFinto();
  vi.stubGlobal('fetch', rete.f);
});
afterEach(async () => {
  await finisci();
});

describe('R44 · fatture dalle rotte admin (casi nascosti)', () => {
  it('R44 #15 stesso numero in due anni diversi: due fatture distinte, nessuna sovrascritta', async () => {
    sessione.valore = ADMIN;
    const numero = uid('F');
    const a = await nuovaFattura('700.00', '2028-02-01', numero);
    const b = await nuovaFattura('900.00', '2029-02-01', numero);
    expect(b.id).not.toBe(a.id);
    const righe = (await sql`SELECT anno, importo FROM fatture WHERE numero = ${numero} ORDER BY anno`) as Riga[];
    expect(righe.map((r) => [r.anno, Number(r.importo)])).toEqual([
      [2028, 700],
      [2029, 900],
    ]);
  });

  it('R44 #16 stesso anno ma numero diverso: due fatture; il reimport della prima tocca solo la prima', async () => {
    sessione.valore = ADMIN;
    const a = await nuovaFattura('100.00', '2028-05-01');
    const b = await nuovaFattura('200.00', '2028-05-02');
    expect(b.id).not.toBe(a.id);
    expect((await importa({ xml: XML_FATTURA(a.numero, '2028-05-03', '150.00', '150.00') }))?.status).toBe(200);
    expect(Number((await rigaFattura(a.id))!.importo)).toBe(150);
    expect(Number((await rigaFattura(b.id))!.importo)).toBe(200);
    const n = (await sql`SELECT COUNT(*)::int AS n FROM fatture WHERE numero IN (${a.numero}, ${b.numero})`) as Riga[];
    expect(n[0].n).toBe(2);
  });

  it('R44 #17 importata con il preventivo_id di un preventivo rifiutato o accettato: si collega ma lo stato e le date del preventivo non cambiano', async () => {
    sessione.valore = ADMIN;
    const pr = await nuovoPreventivo();
    await sql`UPDATE preventivi SET stato = 'rifiutato', rifiutato_at = NOW() - interval '2 days' WHERE id = ${pr.id}`;
    const pa = await nuovoPreventivo();
    await sql`UPDATE preventivi SET stato = 'accettato', accettato_at = NOW() - interval '3 days' WHERE id = ${pa.id}`;
    const [primaR] = (await sql`SELECT stato, rifiutato_at, accettato_at FROM preventivi WHERE id = ${pr.id}`) as Riga[];
    const [primaA] = (await sql`SELECT stato, rifiutato_at, accettato_at FROM preventivi WHERE id = ${pa.id}`) as Riga[];

    const r1 = await importa({ xml: XML_FATTURA(uid('F'), DATA, '300.00', '300.00'), preventivo_id: pr.id });
    const r2 = await importa({ xml: XML_FATTURA(uid('F'), DATA, '400.00', '400.00'), preventivo_id: pa.id });
    expect(r1?.status).toBe(200);
    expect(r2?.status).toBe(200);
    expect((await rigaFattura(Number((await json(r1)).id)))!.preventivo_id).toBe(pr.id);
    expect((await rigaFattura(Number((await json(r2)).id)))!.preventivo_id).toBe(pa.id);
    const [dopoR] = (await sql`SELECT stato, rifiutato_at, accettato_at FROM preventivi WHERE id = ${pr.id}`) as Riga[];
    const [dopoA] = (await sql`SELECT stato, rifiutato_at, accettato_at FROM preventivi WHERE id = ${pa.id}`) as Riga[];
    expect(dopoR).toEqual(primaR);
    expect(dopoA).toEqual(primaA);
    expect(dopoR.stato).toBe('rifiutato');
    expect(dopoA.stato).toBe('accettato');
  });

  it('R44 #18 XML che non è una FatturaPA, xml mancante, corpo non JSON: 4xx, nulla cambia, nessun errore del database nella risposta', async () => {
    sessione.valore = ADMIN;
    const prima = await fotografia();
    const corpi: unknown[] = [
      { xml: '<nota>questo non è una fattura elettronica, è solo un testo di prova abbastanza lungo</nota>' },
      { xml: 'testo semplice senza nessun tag, lungo più di cinquanta caratteri per sicurezza' },
      {},
      { con_logo: true },
      'non json {',
      { xml: 12345 },
    ];
    for (const corpo of corpi) {
      const r = await importa(corpo);
      expect(e4xx(r)).toBe(true);
      expect(await r!.text()).not.toMatch(TRACCE);
    }
    expect(await fotografia()).toEqual(prima);
  });

  it('R44 #19 tre rate da 33,37 + 33,37 + 33,36 su 100,10: pagata, residuo 0, incassato 100,1, centesimi esatti nel database', async () => {
    sessione.valore = ADMIN;
    const f = await nuovaFattura('100.10');
    expect((await paga(f.id, { importo: 33.37, data: '2028-04-01' }))?.status).toBe(200);
    const s2 = await json(await paga(f.id, { importo: 33.37, data: '2028-04-02' }));
    expect(s2.stato).toBe('parziale');
    expect(s2.residuo).toBe(33.36);
    const r3 = await paga(f.id, { importo: 33.36, data: '2028-04-03' });
    expect(r3?.status).toBe(200);
    const s3 = await json(r3);
    expect(s3.stato).toBe('pagata');
    expect(s3.residuo).toBe(0);
    expect(s3.incassato).toBe(100.1);
    expect(s3.pagata_il).toBe('2028-04-03');
    expect(await pagamentiDb(f.id)).toEqual([
      ['2028-04-01', 3337],
      ['2028-04-02', 3337],
      ['2028-04-03', 3336],
    ]);
  });

  it('R44 #20 bordo del totale: 99,99 su 100 → parziale con residuo 0,01; 0,02 rifiutato; 0,01 → pagata', async () => {
    sessione.valore = ADMIN;
    const f = await nuovaFattura('100.00');
    const s1 = await json(await paga(f.id, { importo: 99.99, data: '2028-06-01' }));
    expect(s1.stato).toBe('parziale');
    expect(s1.residuo).toBe(0.01);
    const prima = await fotografia();
    const r2 = await paga(f.id, { importo: 0.02, data: '2028-06-02' });
    expect(e4xx(r2)).toBe(true);
    expect(await fotografia()).toEqual(prima);
    const s3 = await json(await paga(f.id, { importo: 0.01, data: '2028-06-03' }));
    expect(s3.stato).toBe('pagata');
    expect(s3.pagata_il).toBe('2028-06-03');
    expect(s3.residuo).toBe(0);
  });

  it('R44 #21 pagamento con importo di tipo stringa o corpo non JSON: 4xx e nulla cambia', async () => {
    sessione.valore = ADMIN;
    const f = await nuovaFattura();
    const prima = await fotografia();
    const r1 = await paga(f.id, { importo: '100', data: '2028-01-10' });
    const r2 = await paga(f.id, 'importo=100');
    const r3 = await paga(f.id, { data: '2028-01-10' });
    expect([e4xx(r1), e4xx(r2), e4xx(r3)]).toEqual([true, true, true]);
    expect(await fotografia()).toEqual(prima);
  });

  it('R44 #22 pagamenti su una fattura che non esiste o con id non numerico: 4xx e nulla cambia', async () => {
    sessione.valore = ADMIN;
    const prima = await fotografia();
    const risposte = [
      await paga(999999, { importo: 10, data: '2028-01-10' }),
      await paga('abc', { importo: 10, data: '2028-01-10' }),
      await statoPagamenti(999999),
      await statoPagamenti('abc'),
    ];
    expect(risposte.map(e4xx)).toEqual([true, true, true, true]);
    expect(await fotografia()).toEqual(prima);
  });

  it('R44 #23 cancellare un pagamento inesistente o già cancellato: 4xx e nulla cambia', async () => {
    sessione.valore = ADMIN;
    const f = await nuovaFattura();
    const s = await json(await paga(f.id, { importo: 250, data: '2028-02-10' }));
    const pid = s.pagamenti[0].id;
    expect((await togliPagamento(f.id, pid))?.status).toBe(200);
    const prima = await fotografia();
    expect(e4xx(await togliPagamento(f.id, pid))).toBe(true);
    expect(e4xx(await togliPagamento(f.id, 999999))).toBe(true);
    expect(e4xx(await togliPagamento(f.id, 'xyz'))).toBe(true);
    expect(await fotografia()).toEqual(prima);
  });

  it('R44 #24 cancellare una fattura non tocca i pagamenti di un\'altra; una fattura inesistente dà 4xx', async () => {
    sessione.valore = ADMIN;
    const a = await nuovaFattura();
    const b = await nuovaFattura();
    await paga(a.id, { importo: 100, data: '2028-01-10' });
    await paga(b.id, { importo: 300, data: '2028-01-11' });
    expect((await deleteFattura(a.id))?.status).toBe(200);
    expect(await pagamentiDb(a.id)).toEqual([]);
    expect(await pagamentiDb(b.id)).toEqual([['2028-01-11', 30000]]);
    const prima = await fotografia();
    expect(e4xx(await deleteFattura(999999))).toBe(true);
    expect(e4xx(await deleteFattura(a.id))).toBe(true);
    expect(await fotografia()).toEqual(prima);
  });

  it('R44 #25 PATCH pagata senza pagata_il e senza pagamenti: un pagamento di tutto il totale con la data di oggi', async () => {
    sessione.valore = ADMIN;
    const f = await nuovaFattura('1000.00');
    expect((await patchFattura(f.id, { stato: 'pagata' }))?.status).toBe(200);
    const pag = await pagamentiDb(f.id);
    expect(pag.length).toBe(1);
    expect(pag[0][1]).toBe(100000);
    expect(pag[0][0]).toBe(oggiRoma()); // calendario di Roma (P14)
    const riga = await rigaFattura(f.id);
    expect(riga!.stato).toBe('pagata');
    expect(riga!.pagata_il).toBe(pag[0][0]);
  });

  it('R44 #26 PATCH da_pagare toglie tutti e tre i pagamenti parziali della fattura e nessuno di un\'altra', async () => {
    sessione.valore = ADMIN;
    const a = await nuovaFattura('1000.00');
    const b = await nuovaFattura('1000.00');
    await paga(a.id, { importo: 100, data: '2028-01-01' });
    await paga(a.id, { importo: 200, data: '2028-01-02' });
    await paga(a.id, { importo: 300, data: '2028-01-03' });
    await paga(b.id, { importo: 50, data: '2028-01-04' });
    expect((await patchFattura(a.id, { stato: 'da_pagare' }))?.status).toBe(200);
    expect(await pagamentiDb(a.id)).toEqual([]);
    expect((await rigaFattura(a.id))!.stato).toBe('da_pagare');
    expect(await pagamentiDb(b.id)).toEqual([['2028-01-04', 5000]]);
    expect((await rigaFattura(b.id))!.stato).toBe('parziale');
  });

  it('R44 #27 PATCH preventivo_id sposta il collegamento su un altro preventivo, che da inviato diventa accettato; con_logo torna true', async () => {
    sessione.valore = ADMIN;
    const f = await nuovaFattura();
    const p1 = await nuovoPreventivo();
    const p2 = await nuovoPreventivo();
    await patchFattura(f.id, { preventivo_id: p1.id, con_logo: false });
    expect((await patchFattura(f.id, { preventivo_id: p2.id }))?.status).toBe(200);
    const riga = await rigaFattura(f.id);
    expect(riga!.preventivo_id).toBe(p2.id);
    expect(riga!.con_logo).toBe(false);
    const [q2] = (await sql`SELECT stato FROM preventivi WHERE id = ${p2.id}`) as Riga[];
    expect(q2.stato).toBe('accettato');
    expect((await patchFattura(f.id, { con_logo: true }))?.status).toBe(200);
    expect((await rigaFattura(f.id))!.con_logo).toBe(true);
    expect((await rigaFattura(f.id))!.preventivo_id).toBe(p2.id);
  });

  it('R44 #28 PDF con logo=0: 200 application/pdf e una chiamata a PDFShift; PDF di una fattura inesistente: 4xx', async () => {
    sessione.valore = ADMIN;
    const f = await nuovaFattura();
    rete = fetchFinto();
    vi.stubGlobal('fetch', rete.f);
    const r = await chiama(() => pdfFattura(richiesta(`${APP}/api/fatture/${f.id}/pdf?logo=0`), idp(f.id)));
    expect(r?.status).toBe(200);
    expect((r!.headers.get('content-type') ?? '').split(';')[0].trim()).toBe('application/pdf');
    expect(chiamatePdf()).toBe(1);
    const r2 = await chiama(() => pdfFattura(richiesta(`${APP}/api/fatture/999999/pdf`), idp(999999)));
    expect(e4xx(r2)).toBe(true);
  });

  it('R44 #29 l\'anteprima di un XML con numero e anno di una fattura già salvata non la aggiorna', async () => {
    sessione.valore = ADMIN;
    const f = await nuovaFattura('600.00', '2028-07-01');
    const prima = await fotografia();
    const r = await chiama(() =>
      anteprimaPdf(
        richiesta(`${APP}/api/fatture/pdf`, { method: 'POST', body: XML_FATTURA(f.numero, '2028-07-02', '999.00', '999.00'), headers: { 'content-type': 'application/xml' } })
      )
    );
    expect(r?.status).toBe(200);
    expect(await fotografia()).toEqual(prima);
    expect(Number((await rigaFattura(f.id))!.importo)).toBe(600);
  });

  it('R44 #30 /api/clienti/[id]/fatture su una scheda che non esiste o con id non numerico: 4xx e nulla cambia', async () => {
    sessione.valore = ADMIN;
    const prima = await fotografia();
    const r1 = await schedaFatture('POST', 999999, { numero: uid('M'), importo: 100, data: '2028-01-01' });
    const r2 = await chiama(() =>
      fattureSchedaPost(richiesta(`${APP}/api/clienti/abc/fatture`, { method: 'POST', body: { numero: uid('M'), importo: 100, data: '2028-01-01' } }), idp('abc'))
    );
    expect([e4xx(r1), e4xx(r2)]).toEqual([true, true]);
    expect(await fotografia()).toEqual(prima);
  });

  it('R44 #31 /api/clienti/[id]/fatture PATCH da_pagare toglie i pagamenti registrati sulla fattura della scheda', async () => {
    sessione.valore = ADMIN;
    const c = await nuovoCliente();
    const numero = uid('M');
    expect((await schedaFatture('POST', c.id, { numero, importo: 500, data: '2028-08-01' }))?.status).toBe(200);
    const [fr] = (await sql`SELECT id FROM fatture WHERE numero = ${numero}`) as Riga[];
    const id = Number(fr.id);
    expect((await paga(id, { importo: 200, data: '2028-08-02' }))?.status).toBe(200);
    expect((await paga(id, { importo: 100, data: '2028-08-03' }))?.status).toBe(200);
    expect((await schedaFatture('PATCH', c.id, { fattura_id: id, stato: 'da_pagare' }))?.status).toBe(200);
    expect(await pagamentiDb(id)).toEqual([]);
    expect((await rigaFattura(id))!.stato).toBe('da_pagare');
    const s = await json(await statoPagamenti(id));
    expect(s.residuo).toBe(500);
  });

  it('R44 #32 GET dei pagamenti riporta quello che c\'è nel database: id, date e importi in euro', async () => {
    sessione.valore = ADMIN;
    const f = await nuovaFattura('1000.00');
    await paga(f.id, { importo: 120.5, data: '2028-09-01', metodo: 'bonifico' });
    await paga(f.id, { importo: 79.5, data: '2028-09-15' });
    const r = await statoPagamenti(f.id);
    expect(r?.status).toBe(200);
    const s = await json(r);
    const db = (await sql`SELECT id, to_char(data, 'YYYY-MM-DD') AS data, importo FROM pagamenti_fattura WHERE fattura_id = ${f.id} ORDER BY id`) as Riga[];
    expect(s.pagamenti.map((p: Riga) => [p.id, p.data, p.importo]).sort((x: number[], y: number[]) => x[0] - y[0])).toEqual([
      [db[0].id, '2028-09-01', 120.5],
      [db[1].id, '2028-09-15', 79.5],
    ]);
    expect(db.map((p) => Number(p.importo))).toEqual([12050, 7950]);
    expect(s.totale).toBe(1000);
    expect(s.incassato).toBe(200);
    expect(s.residuo).toBe(800);
    expect(s.stato).toBe('parziale');
  });

  it('R44 #33 importata con con_logo false: la risposta e la riga del database coincidono (id, numero, anno, importo, con_logo, preventivo_id)', async () => {
    sessione.valore = ADMIN;
    const numero = uid('F');
    const r = await importa({ xml: XML_FATTURA(numero, '2028-10-10', '450.00', '450.00'), con_logo: false });
    expect(r?.status).toBe(200);
    const j = await json(r);
    const riga = await rigaFattura(Number(j.id));
    expect(riga!.numero).toBe(numero);
    expect(j.numero).toBe(numero);
    expect(riga!.anno).toBe(2028);
    expect(j.anno).toBe(2028);
    expect(Number(riga!.importo)).toBe(450);
    expect(j.importo).toBe(450);
    expect(riga!.con_logo).toBe(false);
    expect(j.con_logo).toBe(false);
    expect(riga!.preventivo_id).toBeNull();
    expect(j.preventivo_id).toBeNull();
  });

  it('R44 #34 PATCH con corpo non JSON, con con_logo di tipo sbagliato o su una fattura inesistente: 4xx e nulla cambia', async () => {
    sessione.valore = ADMIN;
    const f = await nuovaFattura();
    const prima = await fotografia();
    const risposte = [
      await patchFattura(f.id, 'stato=pagata'),
      await patchFattura(f.id, { con_logo: 'no' }),
      await patchFattura(999999, { con_logo: false }),
      await patchFattura('abc', { con_logo: false }),
    ];
    expect(risposte.map(e4xx)).toEqual([true, true, true, true]);
    for (const r of risposte) expect(await r!.text()).not.toMatch(TRACCE);
    expect(await fotografia()).toEqual(prima);
  });

  it('R44 #39 reimport di una fattura esistente con un preventivo_id inesistente: 4xx, la fattura resta com\'era e senza collegamento (risposta O69)', async () => {
    sessione.valore = ADMIN;
    const f = await nuovaFattura('400.00', '2028-04-01');
    const prima = await fotografia();
    const r = await importa({ xml: XML_FATTURA(f.numero, '2028-04-02', '450.00', '450.00'), preventivo_id: 999999 });
    expect(e4xx(r)).toBe(true);
    expect(await r!.text()).not.toMatch(TRACCE);
    expect(await fotografia()).toEqual(prima);
    expect((await rigaFattura(f.id))!.preventivo_id).toBeNull();
  });

  it('R44 #40 importi non positivi ai bordi (0, -0.01, -1040) su una fattura con un acconto: 4xx, pagamenti invariati (risposta O70)', async () => {
    sessione.valore = ADMIN;
    const f = await nuovaFattura('1040.00');
    expect((await paga(f.id, { importo: 400, data: '2028-01-10' }))?.status).toBe(200);
    const prima = await fotografia();
    const risposte = [
      await paga(f.id, { importo: 0 }),
      await paga(f.id, { importo: -0.01, data: '2028-01-11' }),
      await paga(f.id, { importo: -1040, data: '2028-01-12' }),
    ];
    expect(risposte.map(e4xx)).toEqual([true, true, true]);
    expect(await fotografia()).toEqual(prima);
    expect(await pagamentiDb(f.id)).toEqual([['2028-01-10', 40000]]);
  });

  it('R44 #41 PATCH con stato «PAGATA», «» o «da pagare», insieme a con_logo: 4xx e nemmeno con_logo cambia (risposta O71)', async () => {
    sessione.valore = ADMIN;
    const f = await nuovaFattura('300.00');
    const prima = await fotografia();
    const risposte = [
      await patchFattura(f.id, { stato: 'PAGATA', con_logo: false }),
      await patchFattura(f.id, { stato: '', con_logo: false }),
      await patchFattura(f.id, { stato: 'da pagare', con_logo: false }),
    ];
    expect(risposte.map(e4xx)).toEqual([true, true, true]);
    expect(await fotografia()).toEqual(prima);
    expect((await rigaFattura(f.id))!.con_logo).toBe(true);
  });

  it('R44 #42 /api/clienti/[id]/fatture PATCH con stato «parziale» su una fattura con un acconto: 4xx, l\'acconto resta (risposta O71)', async () => {
    sessione.valore = ADMIN;
    const c = await nuovoCliente();
    const numero = uid('M');
    expect((await schedaFatture('POST', c.id, { numero, importo: 600, data: '2028-07-01' }))?.status).toBe(200);
    const [fs] = (await sql`SELECT id FROM fatture WHERE numero = ${numero}`) as Riga[];
    expect((await paga(fs.id, { importo: 100, data: '2028-07-02' }))?.status).toBe(200);
    const prima = await fotografia();
    const r = await schedaFatture('PATCH', c.id, { fattura_id: fs.id, stato: 'parziale' });
    expect(e4xx(r)).toBe(true);
    expect(await fotografia()).toEqual(prima);
  });

  it('R44 #43 pagamenti dalla rotta registrati fuori ordine di data: pagata_il è il giorno in cui la somma, in ordine di data, arriva al totale (risposta O26)', async () => {
    sessione.valore = ADMIN;
    const f = await nuovaFattura('1040.00');
    expect((await paga(f.id, { importo: 600, data: '2028-03-01' }))?.status).toBe(200);
    const r = await paga(f.id, { importo: 440, data: '2028-02-01' });
    expect(r?.status).toBe(200);
    const s = await json(r);
    expect(s.stato).toBe('pagata');
    expect(s.pagata_il).toBe('2028-03-01');
    const riga = await rigaFattura(f.id);
    expect(riga!.stato).toBe('pagata');
    expect(riga!.pagata_il).toBe('2028-03-01');
  });

  it('R44 #44 PATCH stato pagata su una fattura già saldata: 200 e nulla cambia, da entrambe le rotte (due pagamenti; un pagamento con la stessa data) (decisione Q3)', async () => {
    sessione.valore = ADMIN;
    const f = await nuovaFattura('250.00');
    expect((await paga(f.id, { importo: 100, data: '2028-05-05' }))?.status).toBe(200);
    expect((await paga(f.id, { importo: 150, data: '2028-05-15' }))?.status).toBe(200);
    const c = await nuovoCliente();
    const numero = uid('M');
    expect((await schedaFatture('POST', c.id, { numero, importo: 80, data: '2028-05-06' }))?.status).toBe(200);
    const [fs] = (await sql`SELECT id FROM fatture WHERE numero = ${numero}`) as Riga[];
    expect((await schedaFatture('PATCH', c.id, { fattura_id: fs.id, stato: 'pagata', pagata_il: '2028-05-07' }))?.status).toBe(200);
    const prima = await fotografia();
    // f: due pagamenti → nessun pagamento nuovo e nessuna data cambiata
    const r1 = await patchFattura(f.id, { stato: 'pagata', pagata_il: '2028-06-01' });
    // fs: un solo pagamento, pagata_il uguale alla sua data → nulla da cambiare
    const r2 = await schedaFatture('PATCH', c.id, { fattura_id: fs.id, stato: 'pagata', pagata_il: '2028-05-07' });
    expect([r1?.status, r2?.status]).toEqual([200, 200]);
    expect(await fotografia()).toEqual(prima);
    expect(await pagamentiDb(f.id)).toEqual([
      ['2028-05-05', 10000],
      ['2028-05-15', 15000],
    ]);
    expect(await pagamentiDb(fs.id)).toEqual([['2028-05-07', 8000]]);
  });

  it('R44 #45 PATCH preventivo_id null: il preventivo diventato accettato per il collegamento resta accettato (risposta O34)', async () => {
    sessione.valore = ADMIN;
    const p = await nuovoPreventivo();
    const f = await nuovaFattura();
    expect((await patchFattura(f.id, { preventivo_id: p.id }))?.status).toBe(200);
    expect((await patchFattura(f.id, { preventivo_id: null }))?.status).toBe(200);
    const [dopo] = (await sql`SELECT stato FROM preventivi WHERE id = ${p.id}`) as Riga[];
    expect(dopo.stato).toBe('accettato');
    expect((await rigaFattura(f.id))!.preventivo_id).toBeNull();
  });

  it('R44 #46 reimport con totale sotto i pagamenti di un centesimo: 4xx, nulla cambia; con totale uguale ai pagamenti: 200 e pagata (risposta O23)', async () => {
    sessione.valore = ADMIN;
    const f = await nuovaFattura('900.00', '2028-09-01');
    expect((await paga(f.id, { importo: 500, data: '2028-09-02' }))?.status).toBe(200);
    const prima = await fotografia();
    const r1 = await importa({ xml: XML_FATTURA(f.numero, '2028-09-01', '499.99', '499.99') });
    expect(e4xx(r1)).toBe(true);
    expect(await r1!.text()).not.toMatch(TRACCE);
    expect(await fotografia()).toEqual(prima);
    const r2 = await importa({ xml: XML_FATTURA(f.numero, '2028-09-01', '500.00', '500.00') });
    expect(r2?.status).toBe(200);
    const j = await json(r2);
    expect(j.importo).toBe(500);
    expect(j.residuo).toBe(0);
    expect(j.stato).toBe('pagata');
    expect(await pagamentiDb(f.id)).toEqual([['2028-09-02', 50000]]);
  });

  it('R44 #47 reimport con due pagamenti con i centesimi: nella risposta di POST /api/fatture i pagamenti hanno importo_cent in centesimi (decisione Q4)', async () => {
    sessione.valore = ADMIN;
    const f = await nuovaFattura('1000.00', '2028-11-01');
    expect((await paga(f.id, { importo: 120.5, data: '2028-11-02' }))?.status).toBe(200);
    expect((await paga(f.id, { importo: 79.45, data: '2028-11-03' }))?.status).toBe(200);
    const r = await importa({ xml: XML_FATTURA(f.numero, '2028-11-01', '1000.00', '1000.00') });
    expect(r?.status).toBe(200);
    const j = await json(r);
    const pag = (j.pagamenti as Riga[]).map((p) => [p.data, p.importo_cent]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    expect(pag).toEqual([
      ['2028-11-02', 12050],
      ['2028-11-03', 7945],
    ]);
    // incassato e residuo restano in euro
    expect(j.incassato).toBe(199.95);
    expect(j.residuo).toBe(800.05);
  });

  it('R44 #48 GET dei pagamenti resta in euro (campo importo), mentre POST /api/fatture risponde in centesimi (importo_cent) per gli stessi pagamenti (decisione Q4)', async () => {
    sessione.valore = ADMIN;
    const f = await nuovaFattura('500.00', '2028-12-01');
    expect((await paga(f.id, { importo: 33.33, data: '2028-12-02' }))?.status).toBe(200);
    const s = await json(await statoPagamenti(f.id));
    expect(s.pagamenti.map((p: Riga) => p.importo)).toEqual([33.33]);
    const j = await json(await importa({ xml: XML_FATTURA(f.numero, '2028-12-01', '500.00', '500.00') }));
    expect(j.pagamenti.map((p: Riga) => p.importo_cent)).toEqual([3333]);
  });

  it('R44 #49 PATCH pagata con una pagata_il diversa su una fattura saldata da un solo pagamento, da entrambe le rotte: il pagamento si sposta alla data mandata, nessuno nuovo (decisione Q12)', async () => {
    sessione.valore = ADMIN;
    const f = await nuovaFattura('420.00', '2028-02-01');
    expect((await paga(f.id, { importo: 420, data: '2028-02-20' }))?.status).toBe(200);
    const c = await nuovoCliente();
    const numero = uid('M');
    expect((await schedaFatture('POST', c.id, { numero, importo: 75.5, data: '2028-02-02' }))?.status).toBe(200);
    const [fs] = (await sql`SELECT id FROM fatture WHERE numero = ${numero}`) as Riga[];
    expect((await paga(fs.id, { importo: 75.5, data: '2028-02-10' }))?.status).toBe(200);
    // rotta /api/fatture/[id]: spostamento in avanti
    expect((await patchFattura(f.id, { stato: 'pagata', pagata_il: '2028-03-31' }))?.status).toBe(200);
    // rotta della scheda: spostamento indietro
    expect((await schedaFatture('PATCH', c.id, { fattura_id: fs.id, stato: 'pagata', pagata_il: '2028-02-03' }))?.status).toBe(200);
    expect(await pagamentiDb(f.id)).toEqual([['2028-03-31', 42000]]);
    expect(await pagamentiDb(fs.id)).toEqual([['2028-02-03', 7550]]);
    const a = await rigaFattura(f.id);
    const b = await rigaFattura(fs.id);
    expect([a!.stato, a!.pagata_il]).toEqual(['pagata', '2028-03-31']);
    expect([b!.stato, b!.pagata_il]).toEqual(['pagata', '2028-02-03']);
  });

  it('R44 #50 PATCH pagata senza pagata_il su una fattura saldata da un solo pagamento: 200, il pagamento resta alla sua data e nulla cambia (decisione Q12)', async () => {
    sessione.valore = ADMIN;
    const f = await nuovaFattura('310.00', '2028-04-01');
    expect((await paga(f.id, { importo: 310, data: '2028-04-09' }))?.status).toBe(200);
    const prima = await fotografia();
    const r = await patchFattura(f.id, { stato: 'pagata' });
    expect(r?.status).toBe(200);
    expect(await fotografia()).toEqual(prima);
    expect(await pagamentiDb(f.id)).toEqual([['2028-04-09', 31000]]);
    expect((await rigaFattura(f.id))!.pagata_il).toBe('2028-04-09');
  });

  it('R44 #61 POST /api/clienti/[id]/fatture con preventivo_id di un preventivo esistente: la fattura nuova è collegata a quel preventivo (caso fatture 31)', async () => {
    sessione.valore = ADMIN;
    const c = await nuovoCliente();
    const p = await nuovoPreventivo();
    const r = await schedaFatture('POST', c.id, { numero: uid('M'), importo: 400, data: '2028-05-02', preventivo_id: p.id });
    expect(r?.status).toBe(200);
    const fatture = await fattureScheda(c.id);
    expect(fatture.map((x) => x.preventivo_id)).toEqual([p.id]);
  });

  it('R44 #62 POST /api/clienti/[id]/fatture con pdf_url e note: si salvano; un POST senza questi campi li lascia NULL (caso fatture 32)', async () => {
    sessione.valore = ADMIN;
    const c = await nuovoCliente();
    expect((await schedaFatture('POST', c.id, { numero: uid('M'), importo: 120, data: '2028-05-03', pdf_url: 'https://esempio.test/f.pdf', note: 'nota' }))?.status).toBe(200);
    expect((await schedaFatture('POST', c.id, { numero: uid('M'), importo: 130, data: '2028-05-04' }))?.status).toBe(200);
    const fatture = await fattureScheda(c.id);
    expect(fatture.map((x) => ({ pdf_url: x.pdf_url, note: x.note }))).toEqual([
      { pdf_url: 'https://esempio.test/f.pdf', note: 'nota' },
      { pdf_url: null, note: null },
    ]);
  });

  it('R44 #63 fattura a mano: importo -0.01 e -1000 → 4xx e nulla si salva; senza importo si salva con importo NULL; spazi solo prima o solo dopo il numero tolti (S20)', async () => {
    sessione.valore = ADMIN;
    const c = await nuovoCliente();
    const prima = await fotografia();
    for (const importo of [-0.01, -1000]) {
      const r = await schedaFatture('POST', c.id, { numero: uid('M'), importo, data: '2028-05-05' });
      expect(e4xx(r), String(importo)).toBe(true);
    }
    expect(await fotografia()).toEqual(prima);

    const n1 = uid('M');
    const n2 = uid('M');
    expect((await schedaFatture('POST', c.id, { numero: `   ${n1}`, data: '2028-05-05' }))?.status).toBe(200);
    expect((await schedaFatture('POST', c.id, { numero: `${n2}   `, importo: 80, data: '2028-05-06' }))?.status).toBe(200);
    const fatture = await fattureScheda(c.id);
    expect(fatture.map((x) => ({ numero: x.numero, importo: x.importo === null ? null : Number(x.importo) }))).toEqual([
      { numero: n1, importo: null },
      { numero: n2, importo: 80 },
    ]);
  });

  it('R44 #64 fattura senza importo segnata pagata senza pagata_il, da tutte e due le rotte: 4xx, nessun pagamento e nulla cambia (S21)', async () => {
    sessione.valore = ADMIN;
    const c = await nuovoCliente();
    expect((await schedaFatture('POST', c.id, {}))?.status).toBe(200);
    const [f] = await fattureScheda(c.id);
    expect(f.importo).toBeNull();
    const prima = await fotografia();
    const r1 = await patchFattura(f.id, { stato: 'pagata' });
    const r2 = await schedaFatture('PATCH', c.id, { fattura_id: f.id, stato: 'pagata' });
    expect([e4xx(r1), e4xx(r2)]).toEqual([true, true]);
    expect(await fotografia()).toEqual(prima);
    expect(await pagamentiDb(f.id)).toEqual([]);
  });

  it('R44 #65 tre fatture di tre società collegate allo stesso preventivo: tolta l\'ultima torna la seconda; tolta poi la prima (non l\'ultima) la seconda resta (S22, O32)', async () => {
    sessione.valore = ADMIN;
    const p = await nuovoPreventivo();
    const r1 = await importa({ xml: XML_FATTURA(uid('F'), DATA, '100.00', '100.00'), preventivo_id: p.id });
    const r2 = await importa({ xml: XML_ALTRA(uid('F'), DATA, '200.00', 'Seconda Finta Srl', '02233445566'), preventivo_id: p.id });
    const r3 = await importa({ xml: XML_ALTRA(uid('F'), DATA, '300.00', 'Terza Finta Srl', '03344556677'), preventivo_id: p.id });
    expect([r1?.status, r2?.status, r3?.status]).toEqual([200, 200, 200]);
    const [f1, , f3] = [Number((await json(r1)).id), Number((await json(r2)).id), Number((await json(r3)).id)];
    expect(await aziendaDi(p.id)).toBe('Terza Finta Srl');

    const societa = async () => {
      const r = await chiama(() => fattureDelPreventivo(richiesta(`${APP}/api/preventivi/${p.id}/fatture`), idp(p.id)));
      expect(r?.status).toBe(200);
      return ((await json(r)).riepilogo.societa as string[]).slice().sort();
    };
    expect((await deleteFattura(f3))?.status).toBe(200);
    expect(await aziendaDi(p.id)).toBe('Seconda Finta Srl');
    expect(await societa()).toEqual(['Finta Srl', 'Seconda Finta Srl']);

    expect((await deleteFattura(f1))?.status).toBe(200);
    expect(await aziendaDi(p.id)).toBe('Seconda Finta Srl');
    expect(await societa()).toEqual(['Seconda Finta Srl']);
  });

  it('R44 #66 logo: fattura importata con con_logo false, senza parametro è come ?logo=0; l\'anteprima con ?logo=0 è diversa da quella senza parametro (S23)', async () => {
    sessione.valore = ADMIN;
    const r = await importa({ xml: XML_FATTURA(uid('F'), DATA, '450.00', '450.00'), con_logo: false });
    expect(r?.status).toBe(200);
    const id = Number((await json(r)).id);
    const senzaLogo = await corpoPdfFattura(id, '?logo=0');
    const conLogo = await corpoPdfFattura(id, '?logo=1');
    expect(senzaLogo).not.toBe(conLogo);
    expect(await corpoPdfFattura(id, '')).toBe(senzaLogo);

    const xml = XML_FATTURA(uid('F'), DATA, '450.00', '450.00');
    const anteprima = await corpoPdfAnteprima(xml, '');
    expect(await corpoPdfAnteprima(xml, '?logo=0')).not.toBe(anteprima);
    expect(await corpoPdfAnteprima(xml, '?logo=1')).toBe(anteprima);
  });

  it('R44 #67 PATCH /api/clienti/[id]/fatture con stato null o senza stato su una fattura con un acconto: 4xx, l\'acconto resta e nulla cambia (S25)', async () => {
    sessione.valore = ADMIN;
    const c = await nuovoCliente();
    expect((await schedaFatture('POST', c.id, { numero: uid('M'), importo: 300, data: '2028-05-07' }))?.status).toBe(200);
    const [f] = await fattureScheda(c.id);
    expect((await paga(f.id, { importo: 100, data: '2028-05-08' }))?.status).toBe(200);
    const prima = await fotografia();
    const risposte = [
      await schedaFatture('PATCH', c.id, { fattura_id: f.id, stato: null }),
      await schedaFatture('PATCH', c.id, { fattura_id: f.id, pagata_il: '2028-05-09' }),
      await schedaFatture('PATCH', c.id, { fattura_id: f.id }),
    ];
    expect(risposte.map(e4xx)).toEqual([true, true, true]);
    expect(await fotografia()).toEqual(prima);
    expect(await pagamentiDb(f.id)).toEqual([['2028-05-08', 10000]]);
  });

  it('R44 #68 fattura creata già pagata: senza pagata_il il saldo di 99,99 va alla data della fattura (S27); con pagata_il va a quella data (caso fatture 33)', async () => {
    sessione.valore = ADMIN;
    const c = await nuovoCliente();
    expect((await schedaFatture('POST', c.id, { numero: uid('M'), importo: 99.99, data: '2028-03-03', stato: 'pagata' }))?.status).toBe(200);
    expect((await schedaFatture('POST', c.id, { numero: uid('M'), importo: 50, data: '2028-03-03', stato: 'pagata', pagata_il: '2028-03-20' }))?.status).toBe(200);
    const [a, b] = await fattureScheda(c.id);
    expect({ stato: a.stato, pagata_il: a.pagata_il }).toEqual({ stato: 'pagata', pagata_il: '2028-03-03' });
    expect(await pagamentiDb(a.id)).toEqual([['2028-03-03', 9999]]);
    expect({ stato: b.stato, pagata_il: b.pagata_il, data: b.data }).toEqual({ stato: 'pagata', pagata_il: '2028-03-20', data: '2028-03-03' });
    expect(await pagamentiDb(b.id)).toEqual([['2028-03-20', 5000]]);
  });

  it('R44 #69 PATCH /api/fatture/[id] con il solo con_logo o il solo preventivo_id su una fattura parziale: i pagamenti restano quelli e lo stato resta parziale (caso fatture 35, R30)', async () => {
    sessione.valore = ADMIN;
    const f = await nuovaFattura('700.00');
    const p = await nuovoPreventivo();
    expect((await paga(f.id, { importo: 100, data: '2028-03-16' }))?.status).toBe(200);
    expect((await patchFattura(f.id, { con_logo: false }))?.status).toBe(200);
    expect(await pagamentiDb(f.id)).toEqual([['2028-03-16', 10000]]);
    expect((await rigaFattura(f.id))!.stato).toBe('parziale');
    expect((await patchFattura(f.id, { preventivo_id: p.id }))?.status).toBe(200);
    expect(await pagamentiDb(f.id)).toEqual([['2028-03-16', 10000]]);
    const riga = await rigaFattura(f.id);
    expect({ stato: riga!.stato, preventivo_id: riga!.preventivo_id, con_logo: riga!.con_logo, pagata_il: riga!.pagata_il }).toEqual({
      stato: 'parziale',
      preventivo_id: p.id,
      con_logo: false,
      pagata_il: null,
    });
  });

  it('R44 #70 pagamento senza metodo e senza nota: metodo e nota null nella risposta e nel database (caso fatture 34)', async () => {
    sessione.valore = ADMIN;
    const f = await nuovaFattura('500.00');
    const r = await paga(f.id, { importo: 50, data: '2028-03-17' });
    expect(r?.status).toBe(200);
    const s = await json(r);
    expect(s.pagamenti.map((p: Riga) => ({ importo: p.importo, metodo: p.metodo, nota: p.nota }))).toEqual([{ importo: 50, metodo: null, nota: null }]);
    const righe = await sql`SELECT metodo, nota FROM pagamenti_fattura WHERE fattura_id = ${f.id}`;
    expect(righe).toEqual([{ metodo: null, nota: null }]);
  });

  it('R44 #71 due POST {} sulla stessa scheda: due fatture distinte senza numero né importo, nessun pagamento; un\'altra scheda non riceve nulla (caso fatture 30)', async () => {
    sessione.valore = ADMIN;
    const A = await nuovoCliente();
    const B = await nuovoCliente();
    expect((await schedaFatture('POST', A.id, {}))?.status).toBe(200);
    expect((await schedaFatture('POST', A.id, {}))?.status).toBe(200);
    const fatture = await fattureScheda(A.id);
    // T12: numero vuoto = NULL oppure ''.
    expect(fatture.map((x) => ({ numero: x.numero === '' ? null : x.numero, importo: x.importo, stato: x.stato }))).toEqual([
      { numero: null, importo: null, stato: 'da_pagare' },
      { numero: null, importo: null, stato: 'da_pagare' },
    ]);
    expect(fatture[0].id).not.toBe(fatture[1].id);
    for (const x of fatture) expect(await pagamentiDb(x.id)).toEqual([]);
    expect(await fattureScheda(B.id)).toEqual([]);
  });

  it('R44 #72 cancellando l\'ultima fattura collegata, anche meta.cliente.azienda e meta.cliente.piva tornano a quelli della fattura collegata prima (S22, O32, T11)', async () => {
    sessione.valore = ADMIN;
    const p = await nuovoPreventivo();
    const r1 = await importa({ xml: XML_FATTURA(uid('F'), DATA, '100.00', '100.00'), preventivo_id: p.id });
    const r2 = await importa({ xml: XML_ALTRA(uid('F'), DATA, '200.00', 'Quarta Finta Srl', '04455667788'), preventivo_id: p.id });
    expect([r1?.status, r2?.status]).toEqual([200, 200]);
    const metaCliente = async () => {
      const [riga] = await sql`SELECT meta FROM preventivi WHERE id = ${p.id}`;
      const c = (riga.meta ?? {}).cliente ?? {};
      return { azienda: c.azienda, piva: c.piva };
    };
    const primaDi = await metaCliente();
    expect(primaDi.azienda).toBe('Quarta Finta Srl');
    expect(String(primaDi.piva)).toContain('04455667788');
    expect((await deleteFattura(Number((await json(r2)).id)))?.status).toBe(200);
    const dopo = await metaCliente();
    expect(dopo.azienda).toBe('Finta Srl');
    expect(String(dopo.piva)).toContain('09876543210');
    expect(await aziendaDi(p.id)).toBe('Finta Srl');
  });
});
