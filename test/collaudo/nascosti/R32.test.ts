// Nascosti · R32 · Fattura e preventivo: archiviato e accettato restano com'erano, id inesistenti, argomenti fuori schema, spostamenti e scollegamenti parziali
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
let numeri = 800;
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
    await sql`UPDATE preventivi SET stato = 'accettato', accettato_at = NOW() - interval '3 days', accettato_nome = 'Ada', accettato_cognome = 'Finta', accettato_email = 'ada@esempio.test' WHERE id = ${p.id}`;
  return (await sql`SELECT * FROM preventivi WHERE id = ${p.id}`)[0] as Riga;
}
const leggiPreventivo = async (id: number) => (await sql`SELECT * FROM preventivi WHERE id = ${id}`)[0] as Riga;
const leggiFattura = async (id: number) => (await sql`SELECT * FROM fatture WHERE id = ${id}`)[0] as Riga;
const fattureDi = async (preventivoId: number) =>
  ((await sql`SELECT id FROM fatture WHERE preventivo_id = ${preventivoId} ORDER BY id`) as Riga[]).map((x) => x.id);
async function nuovaFattura(importo = 500, societa = 'Finta Srl', piva = '09876543210') {
  const [f] = await sql`
    INSERT INTO fatture (numero, anno, importo, imponibile, data, stato, cliente_nome, cliente_piva)
    VALUES (${nuovoNumero()}, 2039, ${importo}, ${importo}, '2039-03-10', 'da_pagare', ${societa}, ${piva})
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

describe('R32 · fattura e preventivo (casi nascosti)', () => {
  it('R32 #7 collegando a un preventivo archiviato lo stato resta archiviato', async () => {
    const p = await nuovoPreventivo('archiviato');
    const f = await nuovaFattura();
    expect((await strumento('collega_fattura_preventivo', { fattura_id: f.id, preventivo_id: p.id })).isError).toBe(false);
    expect((await leggiFattura(f.id)).preventivo_id).toBe(p.id);
    expect((await leggiPreventivo(p.id)).stato).toBe('archiviato');
  });

  it('R32 #8 collegando a un preventivo già accettato: resta accettato con la stessa data e lo stesso firmatario', async () => {
    const p = await nuovoPreventivo('accettato');
    const f = await nuovaFattura();
    await strumento('collega_fattura_preventivo', { fattura_id: f.id, preventivo_id: p.id });
    const dopo = await leggiPreventivo(p.id);
    expect(dopo.stato).toBe('accettato');
    expect(new Date(dopo.accettato_at).getTime()).toBe(new Date(p.accettato_at).getTime());
    expect([dopo.accettato_nome, dopo.accettato_cognome, dopo.accettato_email]).toEqual(['Ada', 'Finta', 'ada@esempio.test']);
  });

  it('R32 #9 preventivo che non esiste: errore e nulla cambia, la fattura resta senza preventivo', async () => {
    const f = await nuovaFattura();
    const prima = await fotografia();
    const r = await strumento('collega_fattura_preventivo', { fattura_id: f.id, preventivo_id: 999999 });
    expect(r.isError).toBe(true);
    expect(r.testo.trim().length).toBeGreaterThan(0);
    expect(await fotografia()).toEqual(prima);
    expect((await leggiFattura(f.id)).preventivo_id).toBeNull();
  });

  it('R32 #10 argomenti fuori schema (preventivo_id stringa, fattura_id mancante o decimale, preventivo_id assente): la chiamata non riesce e nulla cambia', async () => {
    const p = await nuovoPreventivo();
    const f = await nuovaFattura();
    const prima = await fotografia();
    expect(await nonRiesce('collega_fattura_preventivo', { fattura_id: f.id, preventivo_id: String(p.id) })).toBe(true);
    expect(await nonRiesce('collega_fattura_preventivo', { preventivo_id: p.id })).toBe(true);
    expect(await nonRiesce('collega_fattura_preventivo', { fattura_id: f.id + 0.5, preventivo_id: p.id })).toBe(true);
    expect(await nonRiesce('collega_fattura_preventivo', { fattura_id: f.id })).toBe(true);
    expect(await fotografia()).toEqual(prima);
  });

  it('R32 #11 una fattura collegata a P1 e poi a P2 punta solo a P2; P2 da inviato diventa accettato', async () => {
    const p1 = await nuovoPreventivo();
    const p2 = await nuovoPreventivo();
    const f = await nuovaFattura();
    await strumento('collega_fattura_preventivo', { fattura_id: f.id, preventivo_id: p1.id });
    await strumento('collega_fattura_preventivo', { fattura_id: f.id, preventivo_id: p2.id });
    expect((await leggiFattura(f.id)).preventivo_id).toBe(p2.id);
    expect(await fattureDi(p1.id)).toEqual([]);
    expect((await leggiPreventivo(p2.id)).stato).toBe('accettato');
  });

  it('R32 #12 tre fatture sullo stesso preventivo: scollegandone una restano le altre due', async () => {
    const p = await nuovoPreventivo();
    const f1 = await nuovaFattura(100, 'Alfa Finta Srl', '33333333333');
    const f2 = await nuovaFattura(200, 'Beta Finta Srl', '44444444444');
    const f3 = await nuovaFattura(300, 'Alfa Finta Srl', '33333333333');
    for (const f of [f1, f2, f3]) await strumento('collega_fattura_preventivo', { fattura_id: f.id, preventivo_id: p.id });
    await strumento('collega_fattura_preventivo', { fattura_id: f2.id, preventivo_id: null });
    expect(await fattureDi(p.id)).toEqual([f1.id, f3.id]);
    expect((await leggiFattura(f2.id)).preventivo_id).toBeNull();
  });

  it('R32 #13 collegare e scollegare non tocca i pagamenti della fattura', async () => {
    const p = await nuovoPreventivo();
    const f = await nuovaFattura(1000);
    await strumento('registra_pagamento', { fattura_id: f.id, importo: 300, data: '2039-04-01' });
    const pagPrima = await sql`SELECT * FROM pagamenti_fattura WHERE fattura_id = ${f.id} ORDER BY id`;
    await strumento('collega_fattura_preventivo', { fattura_id: f.id, preventivo_id: p.id });
    await strumento('collega_fattura_preventivo', { fattura_id: f.id, preventivo_id: null });
    expect(await sql`SELECT * FROM pagamenti_fattura WHERE fattura_id = ${f.id} ORDER BY id`).toEqual(pagPrima);
  });

  it('R32 #14 preventivi_per_fattura con una fattura che non esiste: errore e nulla cambia', async () => {
    const prima = await fotografia();
    const r = await strumento('preventivi_per_fattura', { fattura_id: 999999 });
    expect(r.isError).toBe(true);
    expect(await fotografia()).toEqual(prima);
  });

  it('R32 #15 preventivi_per_fattura su una fattura già collegata non cambia nulla', async () => {
    const p = await nuovoPreventivo();
    const f = await nuovaFattura();
    await strumento('collega_fattura_preventivo', { fattura_id: f.id, preventivo_id: p.id });
    const prima = await fotografia();
    const r = await strumento('preventivi_per_fattura', { fattura_id: f.id });
    expect(r.isError).toBe(false);
    expect(await fotografia()).toEqual(prima);
  });

  it('R32 #16 collegare una fattura a un preventivo non cambia lo stato né i dati di un altro preventivo inviato', async () => {
    const p = await nuovoPreventivo();
    const altro = await nuovoPreventivo();
    const f = await nuovaFattura();
    await strumento('collega_fattura_preventivo', { fattura_id: f.id, preventivo_id: p.id });
    expect(await leggiPreventivo(altro.id)).toEqual(altro);
  });

  it('R32 #21 due fatture di società diverse sullo stesso preventivo: ragione sociale e P.IVA sono quelle dell\'ultima collegata (risposta O32)', async () => {
    const p = await nuovoPreventivo();
    const seconda = await nuovaFattura(200, 'Seconda Collegata Snc', '22233344455');
    const prima = await nuovaFattura(100, 'Prima Collegata Srl', '11122233355');
    await strumento('collega_fattura_preventivo', { fattura_id: seconda.id, preventivo_id: p.id });
    await strumento('collega_fattura_preventivo', { fattura_id: prima.id, preventivo_id: p.id });
    const dopo = await leggiPreventivo(p.id);
    expect(dopo.cliente_azienda).toBe('Prima Collegata Srl');
    expect(dopo.meta?.cliente?.azienda).toBe('Prima Collegata Srl');
    expect(dopo.meta?.cliente?.piva).toBe('11122233355');
  });

  it('R32 #22 collegando a un preventivo rifiutato: stato e date restano, nessuna email e nessun accettato_at (risposta O33)', async () => {
    const p = await nuovoPreventivo('rifiutato');
    const f = await nuovaFattura();
    await strumento('collega_fattura_preventivo', { fattura_id: f.id, preventivo_id: p.id });
    const dopo = await leggiPreventivo(p.id);
    expect(dopo.stato).toBe('rifiutato');
    expect(dopo.accettato_at).toBeNull();
    expect(dopo.rifiutato_at).toEqual(p.rifiutato_at);
    expect(rete.chiamate.filter((c) => c.url.startsWith('https://api.resend.com/'))).toHaveLength(0);
  });

  it('R32 #23 un preventivo accettato per collegamento con due fatture: scollegandole tutte e due resta accettato (risposta O34)', async () => {
    const p = await nuovoPreventivo();
    const f1 = await nuovaFattura(100, 'Uno Finto Srl', '66677788899');
    const f2 = await nuovaFattura(200, 'Due Finto Srl', '77788899900');
    await strumento('collega_fattura_preventivo', { fattura_id: f1.id, preventivo_id: p.id });
    await strumento('collega_fattura_preventivo', { fattura_id: f2.id, preventivo_id: p.id });
    await strumento('collega_fattura_preventivo', { fattura_id: f1.id, preventivo_id: null });
    expect((await leggiPreventivo(p.id)).stato).toBe('accettato');
    await strumento('collega_fattura_preventivo', { fattura_id: f2.id, preventivo_id: null });
    expect((await leggiPreventivo(p.id)).stato).toBe('accettato');
    expect(await fattureDi(p.id)).toEqual([]);
  });

  it('R32 #24 spostando la fattura da P1 a P2, P1 resta accettato (risposta O34)', async () => {
    const p1 = await nuovoPreventivo();
    const p2 = await nuovoPreventivo();
    const f = await nuovaFattura();
    await strumento('collega_fattura_preventivo', { fattura_id: f.id, preventivo_id: p1.id });
    await strumento('collega_fattura_preventivo', { fattura_id: f.id, preventivo_id: p2.id });
    expect((await leggiPreventivo(p1.id)).stato).toBe('accettato');
    expect((await leggiPreventivo(p2.id)).stato).toBe('accettato');
  });

  it('R32 #25 un preventivo inviato scaduto da ieri diventa accettato con accettato_at, e la scadenza non cambia (risposta O35)', async () => {
    const p = await nuovoPreventivo();
    const ieri = traGiorni(-1);
    await sql`UPDATE preventivi SET scadenza = ${ieri} WHERE id = ${p.id}`;
    const f = await nuovaFattura();
    await strumento('collega_fattura_preventivo', { fattura_id: f.id, preventivo_id: p.id });
    const [dopo] = await sql`SELECT stato, accettato_at, to_char(scadenza, 'YYYY-MM-DD') AS scadenza FROM preventivi WHERE id = ${p.id}`;
    expect(dopo.stato).toBe('accettato');
    expect(dopo.accettato_at).toBeInstanceOf(Date);
    expect(dopo.scadenza).toBe(ieri);
  });

  it('R32 #26 collegando a un preventivo già accettato la ragione sociale si aggiorna lo stesso, ma firmatario e data restano (risposte O32, O34)', async () => {
    const p = await nuovoPreventivo('accettato');
    const f = await nuovaFattura(300, 'Tiglio Finto Srl', '88899900011');
    await strumento('collega_fattura_preventivo', { fattura_id: f.id, preventivo_id: p.id });
    const dopo = await leggiPreventivo(p.id);
    expect(dopo.cliente_azienda).toBe('Tiglio Finto Srl');
    expect(dopo.meta?.cliente?.piva).toBe('88899900011');
    expect(dopo.accettato_nome).toBe('Ada');
    expect(dopo.accettato_at).toEqual(p.accettato_at);
  });

  it('R32 #29 risposta del collegamento con tre fatture (A6, R49): 600 (incassati 100) e 200 di «Finta Srl», 300 di un\'altra società su un preventivo da 1000 → fatturato 1100, incassato 100, da fatturare 0, da incassare 1000, ogni società una volta', async () => {
    const p = await nuovoPreventivo();
    const altra = { piva: '22233344466', nome: 'Seconda Finta Snc' };
    const f1 = (await strumento('importa_fattura', { xml: XML_FATTURA(nuovoNumero(), '2039-05-01', '600.00', '600.00') })).json.id as number;
    const f2 = (await strumento('importa_fattura', { xml: XML_FATTURA(nuovoNumero(), '2039-05-02', '300.00', '300.00', altra) })).json.id as number;
    const f3 = (await strumento('importa_fattura', { xml: XML_FATTURA(nuovoNumero(), '2039-05-03', '200.00', '200.00') })).json.id as number;
    expect((await strumento('registra_pagamento', { fattura_id: f1, importo: 100, data: '2039-05-10' })).isError).toBe(false);
    expect((await strumento('collega_fattura_preventivo', { fattura_id: f1, preventivo_id: p.id })).isError).toBe(false);
    expect((await strumento('collega_fattura_preventivo', { fattura_id: f2, preventivo_id: p.id })).isError).toBe(false);
    const r = await strumento('collega_fattura_preventivo', { fattura_id: f3, preventivo_id: p.id });
    expect(r.isError).toBe(false);
    expect(r.json.collegata).toBe(true);
    expect(r.json.fattura_id).toBe(f3);
    expect(r.json.preventivo.id).toBe(p.id);
    expect(r.json.preventivo.stato).toBe('accettato');
    const fz = r.json.fatturazione;
    expect([fz.totale_preventivo, fz.fatturato, fz.incassato, fz.da_fatturare, fz.da_incassare].map(cent)).toEqual([100000, 110000, 10000, 0, 100000]);
    expect([...fz.societa].sort()).toEqual(['Finta Srl', 'Seconda Finta Snc']);
  });

  it('R32 #30 preventivi_per_fattura su una fattura spostata da P1 a P2: collegata_a è P2, fattura.importo è il totale 1040 e il database non cambia (A7)', async () => {
    const p1 = await nuovoPreventivo();
    const p2 = await nuovoPreventivo();
    const fid = (await strumento('importa_fattura', { xml: XML_FATTURA(nuovoNumero(), '2039-06-01', '1040.00', '1000.00') })).json.id as number;
    await strumento('collega_fattura_preventivo', { fattura_id: fid, preventivo_id: p1.id });
    await strumento('collega_fattura_preventivo', { fattura_id: fid, preventivo_id: p2.id });
    const prima = await fotografia();
    const r = await strumento('preventivi_per_fattura', { fattura_id: fid });
    expect(r.isError).toBe(false);
    expect(r.json.fattura.id).toBe(fid);
    expect(cent(r.json.fattura.importo)).toBe(104000);
    expect(r.json.collegata_a).toBe(p2.id);
    expect(Array.isArray(r.json.suggeriti)).toBe(true);
    expect(await fotografia()).toEqual(prima);
  });
});
