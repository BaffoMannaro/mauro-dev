// Visibili · R44 · Fatture dalle rotte admin: importazione e reimport, collegamento al preventivo, pagamenti (R30), stato (R31), cancellazione, PDF e anteprima, fatture a mano della scheda, 401 senza admin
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
const DATA = '2027-03-15';
const idp = (id: number | string) => parametri({ id: String(id) });
const importa = (corpo: unknown) => chiama(() => importaRotta(richiesta(`${APP}/api/fatture`, { method: 'POST', body: corpo })));
/** Importa una fattura con totale = imponibile (nessuna rivalsa) e restituisce id, numero e risposta. */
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

describe('R44 · fatture dalle rotte admin', () => {
  it('R44 #1 POST /api/fatture importa l\'XML: 200, risposta con totale, stato da_pagare, incassato 0, residuo pieno, nessun pagamento; una riga nel database uguale alla risposta', async () => {
    sessione.valore = ADMIN;
    const numero = uid('F');
    const r = await importa({ xml: XML_FATTURA(numero, DATA, '1000.00', '1000.00') });
    expect(r?.status).toBe(200);
    const j = await json(r);
    expect(j.numero).toBe(numero);
    expect(j.anno).toBe(2027);
    expect(j.importo).toBe(1000);
    expect(j.stato).toBe('da_pagare');
    expect(j.incassato).toBe(0);
    expect(j.residuo).toBe(1000);
    expect(j.pagamenti).toEqual([]);
    const righe = (await sql`SELECT id, anno, importo, to_char(data, 'YYYY-MM-DD') AS data FROM fatture WHERE numero = ${numero}`) as Riga[];
    expect(righe.length).toBe(1);
    expect(righe[0].id).toBe(j.id);
    expect(righe[0].anno).toBe(2027);
    expect(Number(righe[0].importo)).toBe(1000);
    expect(righe[0].data).toBe('2027-03-15');
  });

  it('R44 #2 lo stesso numero e lo stesso anno importati di nuovo aggiornano la fattura: stesso id, una riga sola, totale nuovo', async () => {
    sessione.valore = ADMIN;
    const f = await nuovaFattura('1000.00', '2027-04-01');
    const r = await importa({ xml: XML_FATTURA(f.numero, '2027-04-20', '1200.00', '1200.00') });
    expect(r?.status).toBe(200);
    const j = await json(r);
    expect(j.id).toBe(f.id);
    const righe = (await sql`SELECT id, importo FROM fatture WHERE numero = ${f.numero} AND anno = 2027`) as Riga[];
    expect(righe.length).toBe(1);
    expect(righe[0].id).toBe(f.id);
    expect(Number(righe[0].importo)).toBe(1200);
  });

  it('R44 #3 con preventivo_id la fattura si collega e il preventivo inviato diventa accettato', async () => {
    sessione.valore = ADMIN;
    const p = await nuovoPreventivo();
    expect(p.stato).toBe('inviato');
    const r = await importa({ xml: XML_FATTURA(uid('F'), DATA, '800.00', '800.00'), preventivo_id: p.id });
    expect(r?.status).toBe(200);
    const j = await json(r);
    expect(j.preventivo_id).toBe(p.id);
    expect((await rigaFattura(Number(j.id)))!.preventivo_id).toBe(p.id);
    const [dopo] = (await sql`SELECT stato FROM preventivi WHERE id = ${p.id}`) as Riga[];
    expect(dopo.stato).toBe('accettato');
  });

  it('R44 #4 pagamenti come nell\'esempio di R30: 400 → parziale residuo 640; 640 → pagata il 2027-02-05; terzo di 1 rifiutato; tolto il 640 → parziale, pagata_il vuota', async () => {
    sessione.valore = ADMIN;
    const f = await nuovaFattura('1040.00');
    const r1 = await paga(f.id, { importo: 400, data: '2027-01-10' });
    expect(r1?.status).toBe(200);
    const s1 = await json(r1);
    expect(s1.stato).toBe('parziale');
    expect(s1.incassato).toBe(400);
    expect(s1.residuo).toBe(640);
    expect(s1.pagata_il).toBeNull();
    expect(await pagamentiDb(f.id)).toEqual([['2027-01-10', 40000]]);

    const r2 = await paga(f.id, { importo: 640, data: '2027-02-05' });
    expect(r2?.status).toBe(200);
    const s2 = await json(r2);
    expect(s2.stato).toBe('pagata');
    expect(s2.pagata_il).toBe('2027-02-05');
    expect(s2.incassato).toBe(1040);
    expect(s2.residuo).toBe(0);
    expect(s2.pagamenti.map((p: Riga) => [p.data, p.importo])).toEqual([
      ['2027-01-10', 400],
      ['2027-02-05', 640],
    ]);

    const prima = await fotografia();
    const r3 = await paga(f.id, { importo: 1, data: '2027-02-06' });
    expect(e4xx(r3)).toBe(true);
    expect(await fotografia()).toEqual(prima);

    const id640 = s2.pagamenti.find((p: Riga) => p.importo === 640).id;
    const r4 = await togliPagamento(f.id, id640);
    expect(r4?.status).toBe(200);
    const s4 = await json(r4);
    expect(s4.stato).toBe('parziale');
    expect(s4.incassato).toBe(400);
    expect(s4.residuo).toBe(640);
    expect(s4.pagata_il).toBeNull();
    const riga = await rigaFattura(f.id);
    expect(riga!.stato).toBe('parziale');
    expect(riga!.pagata_il).toBeNull();
  });

  it('R44 #5 un pagamento che supera il totale è rifiutato con il residuo nel messaggio e non si salva nulla', async () => {
    sessione.valore = ADMIN;
    const f = await nuovaFattura('1040.00');
    expect((await paga(f.id, { importo: 400, data: '2027-01-10' }))?.status).toBe(200);
    const prima = await fotografia();
    const r = await paga(f.id, { importo: 700, data: '2027-01-11' });
    expect(e4xx(r)).toBe(true);
    expect(JSON.stringify(await json(r))).toMatch(/640/);
    expect(await fotografia()).toEqual(prima);
  });

  it('R44 #6 PATCH stato pagata registra un pagamento pari al residuo alla data pagata_il; da_pagare li toglie tutti', async () => {
    sessione.valore = ADMIN;
    const f = await nuovaFattura('1040.00');
    expect((await paga(f.id, { importo: 400, data: '2027-01-10' }))?.status).toBe(200);
    const r1 = await patchFattura(f.id, { stato: 'pagata', pagata_il: '2027-04-01' });
    expect(r1?.status).toBe(200);
    expect(await pagamentiDb(f.id)).toEqual([
      ['2027-01-10', 40000],
      ['2027-04-01', 64000],
    ]);
    let riga = await rigaFattura(f.id);
    expect(riga!.stato).toBe('pagata');
    expect(riga!.pagata_il).toBe('2027-04-01');

    const r2 = await patchFattura(f.id, { stato: 'da_pagare' });
    expect(r2?.status).toBe(200);
    expect(await pagamentiDb(f.id)).toEqual([]);
    riga = await rigaFattura(f.id);
    expect(riga!.stato).toBe('da_pagare');
    expect(riga!.pagata_il).toBeNull();
    const s = await json(await statoPagamenti(f.id));
    expect(s.incassato).toBe(0);
    expect(s.residuo).toBe(1040);
    expect(s.stato).toBe('da_pagare');
  });

  it('R44 #7 PATCH preventivo_id collega, preventivo_id null scollega, con_logo false si salva', async () => {
    sessione.valore = ADMIN;
    const f = await nuovaFattura();
    const p = await nuovoPreventivo();
    expect((await patchFattura(f.id, { preventivo_id: p.id }))?.status).toBe(200);
    expect((await rigaFattura(f.id))!.preventivo_id).toBe(p.id);
    expect((await patchFattura(f.id, { preventivo_id: null }))?.status).toBe(200);
    expect((await rigaFattura(f.id))!.preventivo_id).toBeNull();
    expect((await patchFattura(f.id, { con_logo: false }))?.status).toBe(200);
    expect((await rigaFattura(f.id))!.con_logo).toBe(false);
  });

  it('R44 #8 DELETE /api/fatture/[id] toglie la fattura e i suoi pagamenti', async () => {
    sessione.valore = ADMIN;
    const f = await nuovaFattura();
    expect((await paga(f.id, { importo: 100, data: '2027-01-10' }))?.status).toBe(200);
    expect((await paga(f.id, { importo: 200, data: '2027-01-20' }))?.status).toBe(200);
    const r = await deleteFattura(f.id);
    expect(r?.status).toBe(200);
    expect(await rigaFattura(f.id)).toBeUndefined();
    expect(await pagamentiDb(f.id)).toEqual([]);
  });

  it('R44 #9 un pagamento di un\'altra fattura nell\'URL non si cancella: 4xx e nulla cambia', async () => {
    sessione.valore = ADMIN;
    const a = await nuovaFattura();
    const b = await nuovaFattura();
    const sb = await json(await paga(b.id, { importo: 300, data: '2027-01-10' }));
    const pagB = sb.pagamenti[0].id;
    const prima = await fotografia();
    const r = await togliPagamento(a.id, pagB);
    expect(e4xx(r)).toBe(true);
    expect(await fotografia()).toEqual(prima);
    expect(await pagamentiDb(b.id)).toEqual([['2027-01-10', 30000]]);
  });

  it('R44 #10 GET /api/fatture/[id]/pdf con sessione admin: 200 application/pdf e una sola chiamata a PDFShift', async () => {
    sessione.valore = ADMIN;
    const f = await nuovaFattura();
    rete = fetchFinto();
    vi.stubGlobal('fetch', rete.f);
    const r = await chiama(() => pdfFattura(richiesta(`${APP}/api/fatture/${f.id}/pdf`), idp(f.id)));
    expect(r?.status).toBe(200);
    expect((r!.headers.get('content-type') ?? '').split(';')[0].trim()).toBe('application/pdf');
    expect(chiamatePdf()).toBe(1);
  });

  it('R44 #11 POST /api/fatture/pdf fa l\'anteprima senza salvare nulla; un testo che non è una FatturaPA è rifiutato', async () => {
    sessione.valore = ADMIN;
    const numero = uid('F');
    const prima = await fotografia();
    const r = await chiama(() =>
      anteprimaPdf(richiesta(`${APP}/api/fatture/pdf`, { method: 'POST', body: XML_FATTURA(numero, DATA, '500.00', '500.00'), headers: { 'content-type': 'application/xml' } }))
    );
    expect(r?.status).toBe(200);
    expect((r!.headers.get('content-type') ?? '').split(';')[0].trim()).toBe('application/pdf');
    expect(await fotografia()).toEqual(prima);

    const r2 = await chiama(() =>
      anteprimaPdf(
        richiesta(`${APP}/api/fatture/pdf`, {
          method: 'POST',
          body: 'Questo è un testo qualunque e non una fattura elettronica FatturaPA.',
          headers: { 'content-type': 'text/plain' },
        })
      )
    );
    expect(e4xx(r2)).toBe(true);
    expect(await fotografia()).toEqual(prima);
  });

  it('R44 #12 /api/clienti/[id]/fatture: POST aggiunge la fattura alla scheda, PATCH pagata registra il pagamento del residuo, DELETE la toglie', async () => {
    sessione.valore = ADMIN;
    const c = await nuovoCliente();
    const numero = uid('M');
    const r1 = await schedaFatture('POST', c.id, { numero, importo: 500, data: '2027-05-10' });
    expect(r1?.status).toBe(200);
    expect((await json(r1)).ok).toBe(true);
    const righe = (await sql`SELECT id FROM fatture WHERE numero = ${numero}`) as Riga[];
    expect(righe.length).toBe(1);
    const id = Number(righe[0].id);
    const riga = await rigaFattura(id);
    expect(riga!.cliente_id).toBe(c.id);
    expect(Number(riga!.importo)).toBe(500);
    expect(riga!.data).toBe('2027-05-10');

    const r2 = await schedaFatture('PATCH', c.id, { fattura_id: id, stato: 'pagata', pagata_il: '2027-05-20' });
    expect(r2?.status).toBe(200);
    expect(await pagamentiDb(id)).toEqual([['2027-05-20', 50000]]);
    expect((await rigaFattura(id))!.stato).toBe('pagata');

    const r3 = await schedaFatture('DELETE', c.id, { fattura_id: id });
    expect(r3?.status).toBe(200);
    expect(await rigaFattura(id)).toBeUndefined();
  });

  it('R44 #13 da /api/clienti/[A]/fatture una fattura della scheda B non si cambia né si toglie', async () => {
    sessione.valore = ADMIN;
    const A = await nuovoCliente();
    const B = await nuovoCliente();
    const numero = uid('M');
    expect((await schedaFatture('POST', B.id, { numero, importo: 300, data: '2027-06-01' }))?.status).toBe(200);
    const [fb] = (await sql`SELECT id FROM fatture WHERE numero = ${numero}`) as Riga[];
    const prima = await fotografia();
    await schedaFatture('PATCH', A.id, { fattura_id: fb.id, stato: 'pagata', pagata_il: '2027-06-02' });
    await schedaFatture('DELETE', A.id, { fattura_id: fb.id });
    expect(await fotografia()).toEqual(prima);
  });

  it('R44 #14 senza sessione admin le rotte delle fatture rispondono 401 e non cambiano nulla', async () => {
    sessione.valore = ADMIN;
    const f = await nuovaFattura();
    const c = await nuovoCliente();
    sessione.valore = null;
    rete = fetchFinto();
    vi.stubGlobal('fetch', rete.f);
    const prima = await fotografia();
    const risposte = [
      await importa({ xml: XML_FATTURA(uid('F'), DATA, '100.00', '100.00') }),
      await patchFattura(f.id, { stato: 'pagata' }),
      await deleteFattura(f.id),
      await paga(f.id, { importo: 10, data: '2027-01-10' }),
      await statoPagamenti(f.id),
      await chiama(() => pdfFattura(richiesta(`${APP}/api/fatture/${f.id}/pdf`), idp(f.id))),
      await chiama(() =>
        anteprimaPdf(richiesta(`${APP}/api/fatture/pdf`, { method: 'POST', body: XML_FATTURA(uid('F'), DATA, '1.00', '1.00'), headers: { 'content-type': 'application/xml' } }))
      ),
      await schedaFatture('POST', c.id, { numero: uid('M'), importo: 10, data: '2027-01-01' }),
    ];
    expect(risposte.map((r) => r?.status)).toEqual([401, 401, 401, 401, 401, 401, 401, 401]);
    expect(await fotografia()).toEqual(prima);
    expect(chiamatePdf()).toBe(0);
  });

  it('R44 #35 POST /api/fatture con un preventivo_id che non esiste: 4xx e nessuna fattura salvata (risposta O69)', async () => {
    sessione.valore = ADMIN;
    const numero = uid('F');
    const prima = await fotografia();
    const r = await importa({ xml: XML_FATTURA(numero, DATA, '300.00', '300.00'), preventivo_id: 999999 });
    expect(e4xx(r)).toBe(true);
    expect(await fotografia()).toEqual(prima);
    expect(await sql`SELECT id FROM fatture WHERE numero = ${numero}`).toEqual([]);
  });

  it('R44 #36 un pagamento di 0 o negativo è rifiutato con 4xx e nulla cambia (risposta O70)', async () => {
    sessione.valore = ADMIN;
    const f = await nuovaFattura('500.00');
    const prima = await fotografia();
    const r0 = await paga(f.id, { importo: 0, data: '2027-01-10' });
    const rNeg = await paga(f.id, { importo: -50, data: '2027-01-10' });
    expect([e4xx(r0), e4xx(rNeg)]).toEqual([true, true]);
    expect(await fotografia()).toEqual(prima);
  });

  it('R44 #37 PATCH con stato «parziale» o un altro valore, da /api/fatture/[id] e da /api/clienti/[id]/fatture: 4xx e nulla cambia (risposta O71)', async () => {
    sessione.valore = ADMIN;
    const f = await nuovaFattura('500.00');
    const c = await nuovoCliente();
    const numero = uid('M');
    expect((await schedaFatture('POST', c.id, { numero, importo: 200, data: '2027-07-01' }))?.status).toBe(200);
    const [fs] = (await sql`SELECT id FROM fatture WHERE numero = ${numero}`) as Riga[];
    const prima = await fotografia();
    const risposte = [
      await patchFattura(f.id, { stato: 'parziale' }),
      await patchFattura(f.id, { stato: 'annullata' }),
      await schedaFatture('PATCH', c.id, { fattura_id: fs.id, stato: 'parziale' }),
      await schedaFatture('PATCH', c.id, { fattura_id: fs.id, stato: 'qualunque' }),
    ];
    expect(risposte.map(e4xx)).toEqual([true, true, true, true]);
    expect(await fotografia()).toEqual(prima);
  });

  it('R44 #38 reimportando con un totale nuovo i pagamenti restano e la risposta li riporta; con un totale sotto i pagamenti è 4xx e nulla cambia (risposta O23)', async () => {
    sessione.valore = ADMIN;
    const f = await nuovaFattura('1000.00', '2027-08-01');
    expect((await paga(f.id, { importo: 300, data: '2027-08-05' }))?.status).toBe(200);
    const r = await importa({ xml: XML_FATTURA(f.numero, '2027-08-10', '1200.00', '1200.00') });
    expect(r?.status).toBe(200);
    const j = await json(r);
    expect(j.id).toBe(f.id);
    expect(j.importo).toBe(1200);
    expect(j.incassato).toBe(300);
    expect(j.residuo).toBe(900);
    // Nella risposta di POST /api/fatture i pagamenti sono in centesimi, campo importo_cent (decisione Q4)
    expect(j.pagamenti.map((p: Riga) => [p.data, p.importo_cent])).toEqual([['2027-08-05', 30000]]);
    expect(await pagamentiDb(f.id)).toEqual([['2027-08-05', 30000]]);
    expect((await rigaFattura(f.id))!.data).toBe('2027-08-10');

    const prima = await fotografia();
    const r2 = await importa({ xml: XML_FATTURA(f.numero, '2027-08-10', '200.00', '200.00') });
    expect(e4xx(r2)).toBe(true);
    expect(await fotografia()).toEqual(prima);
  });

  it('R44 #51 POST /api/clienti/[id]/fatture con {} e con { data: \'2027-01-10\' }: 200 e ogni volta una fattura nuova della scheda, da_pagare, numero e importo vuoti, nessun pagamento (caso fatture 30, S20)', async () => {
    sessione.valore = ADMIN;
    const c = await nuovoCliente();
    const r1 = await schedaFatture('POST', c.id, {});
    expect(r1?.status).toBe(200);
    let fatture = await fattureScheda(c.id);
    expect(fatture.length).toBe(1);
    // T12: numero vuoto = NULL oppure ''.
    expect([null, '']).toContain(fatture[0].numero);
    expect({ importo: fatture[0].importo, stato: fatture[0].stato }).toEqual({ importo: null, stato: 'da_pagare' });
    expect(await pagamentiDb(fatture[0].id)).toEqual([]);

    const r2 = await schedaFatture('POST', c.id, { data: '2027-01-10' });
    expect(r2?.status).toBe(200);
    fatture = await fattureScheda(c.id);
    expect(fatture.length).toBe(2);
    expect([null, '']).toContain(fatture[1].numero);
    expect({ importo: fatture[1].importo, stato: fatture[1].stato, data: fatture[1].data }).toEqual({
      importo: null,
      stato: 'da_pagare',
      data: '2027-01-10',
    });
    expect(await pagamentiDb(fatture[1].id)).toEqual([]);
  });

  it('R44 #52 POST /api/clienti/[id]/fatture con { importo: 100, stato: \'pagata\', pagata_il: \'2027-01-10\' } senza data: pagata, un pagamento di 100 il 2027-01-10, pagata_il 2027-01-10 (caso fatture 33, R30, R31)', async () => {
    sessione.valore = ADMIN;
    const c = await nuovoCliente();
    const r = await schedaFatture('POST', c.id, { importo: 100, stato: 'pagata', pagata_il: '2027-01-10' });
    expect(r?.status).toBe(200);
    const fatture = await fattureScheda(c.id);
    expect(fatture.length).toBe(1);
    expect(Number(fatture[0].importo)).toBe(100);
    expect(fatture[0].stato).toBe('pagata');
    expect(fatture[0].pagata_il).toBe('2027-01-10');
    expect(await pagamentiDb(fatture[0].id)).toEqual([['2027-01-10', 10000]]);
  });

  it('R44 #53 POST /api/fatture/[id]/pagamenti con metodo «bonifico» e nota «acconto»: la risposta e il database li riportano (caso fatture 34)', async () => {
    sessione.valore = ADMIN;
    const f = await nuovaFattura('500.00');
    const r = await paga(f.id, { importo: 100, data: '2027-03-20', metodo: 'bonifico', nota: 'acconto' });
    expect(r?.status).toBe(200);
    const s = await json(r);
    expect(s.pagamenti.map((p: Riga) => ({ data: p.data, importo: p.importo, metodo: p.metodo, nota: p.nota }))).toEqual([
      { data: '2027-03-20', importo: 100, metodo: 'bonifico', nota: 'acconto' },
    ]);
    const righe = await sql`SELECT to_char(data, 'YYYY-MM-DD') AS data, importo, metodo, nota FROM pagamenti_fattura WHERE fattura_id = ${f.id}`;
    expect(righe.map((p: Riga) => ({ ...p, importo: Number(p.importo) }))).toEqual([{ data: '2027-03-20', importo: 10000, metodo: 'bonifico', nota: 'acconto' }]);
  });

  it('R44 #54 PATCH /api/fatture/[id] con il solo con_logo false, poi con il solo preventivo_id: nessun pagamento, stato ancora da_pagare (caso fatture 35, R30)', async () => {
    sessione.valore = ADMIN;
    const f = await nuovaFattura('700.00');
    const p = await nuovoPreventivo();
    expect((await patchFattura(f.id, { con_logo: false }))?.status).toBe(200);
    let riga = await rigaFattura(f.id);
    expect({ con_logo: riga!.con_logo, stato: riga!.stato, pagata_il: riga!.pagata_il }).toEqual({ con_logo: false, stato: 'da_pagare', pagata_il: null });
    expect(await pagamentiDb(f.id)).toEqual([]);

    expect((await patchFattura(f.id, { preventivo_id: p.id }))?.status).toBe(200);
    riga = await rigaFattura(f.id);
    expect({ preventivo_id: riga!.preventivo_id, stato: riga!.stato, con_logo: riga!.con_logo }).toEqual({ preventivo_id: p.id, stato: 'da_pagare', con_logo: false });
    expect(await pagamentiDb(f.id)).toEqual([]);
  });

  it('R44 #55 fattura aggiunta a mano: importo 0 ammesso, numero salvato senza gli spazi ai lati; importo negativo → 4xx e nulla si salva (S20)', async () => {
    sessione.valore = ADMIN;
    const c = await nuovoCliente();
    const numero = uid('M');
    const r = await schedaFatture('POST', c.id, { numero: `  ${numero}  `, importo: 0, data: '2027-04-02' });
    expect(r?.status).toBe(200);
    const fatture = await fattureScheda(c.id);
    expect(fatture.map((x) => ({ numero: x.numero, importo: Number(x.importo), data: x.data }))).toEqual([{ numero, importo: 0, data: '2027-04-02' }]);

    const prima = await fotografia();
    const rNeg = await schedaFatture('POST', c.id, { numero: uid('M'), importo: -10, data: '2027-04-02' });
    expect(e4xx(rNeg)).toBe(true);
    expect(await fotografia()).toEqual(prima);
  });

  it('R44 #56 segnare pagata una fattura senza importo, da PATCH /api/fatture/[id] e da PATCH /api/clienti/[id]/fatture: 4xx e nulla cambia (S21)', async () => {
    sessione.valore = ADMIN;
    const c = await nuovoCliente();
    const numero = uid('M');
    expect((await schedaFatture('POST', c.id, { numero, data: '2027-04-03' }))?.status).toBe(200);
    const [f] = await fattureScheda(c.id);
    expect(f.importo).toBeNull();
    const prima = await fotografia();
    const r1 = await patchFattura(f.id, { stato: 'pagata', pagata_il: '2027-04-10' });
    const r2 = await schedaFatture('PATCH', c.id, { fattura_id: f.id, stato: 'pagata', pagata_il: '2027-04-10' });
    expect([e4xx(r1), e4xx(r2)]).toEqual([true, true]);
    expect(await fotografia()).toEqual(prima);
  });

  it('R44 #57 cancellando l\'ultima fattura collegata a un preventivo, il preventivo torna alla società della fattura collegata prima (S22, O32)', async () => {
    sessione.valore = ADMIN;
    const p = await nuovoPreventivo();
    const r1 = await importa({ xml: XML_FATTURA(uid('F'), DATA, '400.00', '400.00'), preventivo_id: p.id });
    expect(r1?.status).toBe(200);
    const r2 = await importa({ xml: XML_ALTRA(uid('F'), DATA, '300.00', 'Altra Finta Srl', '01122334455'), preventivo_id: p.id });
    expect(r2?.status).toBe(200);
    const f2 = Number((await json(r2)).id);
    expect((await sql`SELECT cliente_azienda FROM preventivi WHERE id = ${p.id}`)[0].cliente_azienda).toBe('Altra Finta Srl');

    expect((await deleteFattura(f2))?.status).toBe(200);
    expect((await sql`SELECT cliente_azienda FROM preventivi WHERE id = ${p.id}`)[0].cliente_azienda).toBe('Finta Srl');
    const rf = await chiama(() => fattureDelPreventivo(richiesta(`${APP}/api/preventivi/${p.id}/fatture`), idp(p.id)));
    expect(rf?.status).toBe(200);
    expect((await json(rf)).riepilogo.societa).toEqual(['Finta Srl']);
  });

  it('R44 #58 logo del PDF nell\'HTML mandato a PDFShift: ?logo=0 e ?logo=1 danno HTML diversi; senza parametro vale con_logo della fattura (vero → come ?logo=1, falso → come ?logo=0); l\'anteprima senza parametro è come ?logo=1 (S23)', async () => {
    sessione.valore = ADMIN;
    const f = await nuovaFattura('600.00');
    const senzaLogo = await corpoPdfFattura(f.id, '?logo=0');
    const conLogo = await corpoPdfFattura(f.id, '?logo=1');
    expect(senzaLogo).not.toBe(conLogo);
    expect(await corpoPdfFattura(f.id, '')).toBe(conLogo);

    expect((await patchFattura(f.id, { con_logo: false }))?.status).toBe(200);
    expect(await corpoPdfFattura(f.id, '?logo=0')).toBe(senzaLogo);
    expect(await corpoPdfFattura(f.id, '?logo=1')).toBe(conLogo);
    expect(await corpoPdfFattura(f.id, '')).toBe(senzaLogo);

    // Anteprima POST /api/fatture/pdf senza parametro: con il logo
    const xml = XML_FATTURA(uid('F'), DATA, '600.00', '600.00');
    const anteprimaCon = await corpoPdfAnteprima(xml, '?logo=1');
    expect(await corpoPdfAnteprima(xml, '?logo=0')).not.toBe(anteprimaCon);
    expect(await corpoPdfAnteprima(xml, '')).toBe(anteprimaCon);
  });

  it('R44 #59 PATCH /api/clienti/[id]/fatture senza stato (solo fattura_id, o con pagata_il): 4xx e nulla cambia (S25)', async () => {
    sessione.valore = ADMIN;
    const c = await nuovoCliente();
    expect((await schedaFatture('POST', c.id, { numero: uid('M'), importo: 300, data: '2027-04-04' }))?.status).toBe(200);
    const [f] = await fattureScheda(c.id);
    const prima = await fotografia();
    const r1 = await schedaFatture('PATCH', c.id, { fattura_id: f.id });
    const r2 = await schedaFatture('PATCH', c.id, { fattura_id: f.id, pagata_il: '2027-04-10' });
    expect([e4xx(r1), e4xx(r2)]).toEqual([true, true]);
    expect(await fotografia()).toEqual(prima);
  });

  it('R44 #60 fattura creata già pagata senza pagata_il: un pagamento di saldo e pagata_il alla data della fattura (S27)', async () => {
    sessione.valore = ADMIN;
    const c = await nuovoCliente();
    const r = await schedaFatture('POST', c.id, { numero: uid('M'), importo: 250, data: '2027-02-10', stato: 'pagata' });
    expect(r?.status).toBe(200);
    const [f] = await fattureScheda(c.id);
    expect({ stato: f.stato, pagata_il: f.pagata_il, data: f.data }).toEqual({ stato: 'pagata', pagata_il: '2027-02-10', data: '2027-02-10' });
    expect(await pagamentiDb(f.id)).toEqual([['2027-02-10', 25000]]);
  });
});
