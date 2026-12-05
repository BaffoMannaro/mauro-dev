// Nascosti · R41 · Regole comuni delle rotte admin su tutte le famiglie: non JSON, campi mancanti o sbagliati, id inesistenti/non numerici/con cifre davanti, 401 per famiglia, risposte uguali alla riga, errori senza testo del database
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
import { PATCH as modificaClienteRotta, DELETE as eliminaClienteRotta } from '@/app/api/clienti/[id]/route';
import { POST as canoneRotta } from '@/app/api/clienti/[id]/canone/route';
import {
  POST as aggiungiFatturaScheda,
  PATCH as fattureClientePatch,
  DELETE as togliFatturaScheda,
} from '@/app/api/clienti/[id]/fatture/route';
import { POST as creaPreventivoRotta } from '@/app/api/preventivi/route';
import { POST as resetRotta } from '@/app/api/preventivi/[id]/reset/route';
import { POST as classificaRotta } from '@/app/api/listino/classifica/route';
import { POST as importaFatturaRotta } from '@/app/api/fatture/route';
import { GET as pdfFattura } from '@/app/api/fatture/[id]/pdf/route';
import { POST as invitaRotta } from '@/app/api/clienti/[id]/invita/route';
import { POST as creaAbbonamento } from '@/app/api/abbonamenti/route';
import { PATCH as modificaAbbonamento, DELETE as eliminaAbbonamento } from '@/app/api/abbonamenti/[id]/route';
import { POST as salvaImpostazione } from '@/app/api/impostazioni/route';
import { POST as creaAzione } from '@/app/api/listino/azioni/route';
import { PATCH as modificaAzione, DELETE as eliminaAzione } from '@/app/api/listino/azioni/[id]/route';
import { PATCH as modificaFattura, DELETE as eliminaFattura } from '@/app/api/fatture/[id]/route';
import { GET as leggiPagamenti, POST as nuovoPagamento } from '@/app/api/fatture/[id]/pagamenti/route';
import { PATCH as modificaPreventivoRotta, DELETE as eliminaPreventivoRotta } from '@/app/api/preventivi/[id]/route';

type Riga = Record<string, any>;
const sql = dbSql as unknown as Sql;

const APP = 'https://app.esempio.test';
const ADMIN = { user: { email: 'admin@esempio.test' }, expires: '2099-01-01T00:00:00.000Z' };
const finisci = async () => {
  while (pendenti.length) await pendenti.shift();
};
let contatore = 0;
const uid = (p: string) => `${p}${++contatore}${Math.random().toString(36).slice(2, 7)}`;
const comeJson = (x: unknown) => JSON.parse(JSON.stringify(x));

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

const TRACCE = [
  /relation "/i,
  /syntax error/i,
  /violates/i,
  /duplicate key/i,
  /invalid input syntax/i,
  /\bcolumn\b/i,
  /node_modules/i,
  /\.tsx?:\d+/,
  /\n\s+at\s/,
  /NeonDbError|PGlite/i,
];
const pulito = (testo: string) => TRACCE.every((t) => !t.test(testo));

async function fotografia() {
  return {
    clienti: await sql`SELECT * FROM clienti ORDER BY id`,
    preventivi: await sql`SELECT * FROM preventivi ORDER BY id`,
    fatture: await sql`SELECT * FROM fatture ORDER BY id`,
    intestatari: await sql`SELECT * FROM intestatari ORDER BY id`,
    pagamenti_fattura: await sql`SELECT * FROM pagamenti_fattura ORDER BY id`,
    canoni: await sql`SELECT * FROM canoni ORDER BY id`,
    interventi: await sql`SELECT * FROM interventi ORDER BY id`,
    lavori: await sql`SELECT * FROM lavori ORDER BY id`,
    richieste: await sql`SELECT * FROM richieste ORDER BY id`,
    preventivi_visite: await sql`SELECT * FROM preventivi_visite ORDER BY id`,
    impostazioni: await sql`SELECT * FROM impostazioni ORDER BY chiave`,
    abbonamenti: await sql`SELECT * FROM abbonamenti ORDER BY id`,
    azioni: await sql`SELECT * FROM azioni ORDER BY id`,
    voci_azioni: await sql`SELECT * FROM voci_azioni ORDER BY chiave`,
  };
}

async function nuovoCliente() {
  const nome = uid('Cliente ');
  const [c] = await sql`INSERT INTO clienti (nome, email, portale_attivo) VALUES (${nome}, ${uid('cli') + '@esempio.test'}, true) RETURNING *`;
  return c as Riga;
}
async function nuovoPreventivo() {
  return (await inserisciPreventivo({
    cliente: { nome: 'Cliente Finto', email: `${uid('prev')}@esempio.test` },
    oggetto: uid('Lavoro di prova '),
    voci: [{ descrizione: 'Sviluppo', quantita: 1, prezzo: 1000 }],
    scadenza: new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10),
  })) as Riga;
}
async function nuovoAbbonamento() {
  const [a] = await sql`INSERT INTO abbonamenti (nome, cifra, cadenza, data_inizio) VALUES (${uid('Servizio ')}, 12, 'mensile', '2026-01-01') RETURNING *`;
  return a as Riga;
}
async function nuovaFattura(clienteId: number | null) {
  const [f] = await sql`INSERT INTO fatture (cliente_id, numero, anno, importo, imponibile, data, stato, cliente_nome)
    VALUES (${clienteId}, ${uid('N')}, 2026, 1000, 1000, '2026-11-10', 'da_pagare', 'Finta Srl') RETURNING *`;
  return f as Riga;
}
async function nuovaAzione() {
  const [a] = await sql`INSERT INTO azioni (nome) VALUES (${uid('Azione ')}) RETURNING *`;
  return a as Riga;
}
const corpoAbb = (nome: string) => ({ nome, cifra: 12, cadenza: 'mensile', data_inizio: '2026-01-01', attivo: true });
const corpoCanone = { azione: 'canone', ore_mese: 10, prezzo_mese: 300, tariffa_extra: 50, inizio: '2027-01-01' };

/** Corpo valido di POST /api/preventivi (contratto §3.3); `extra` sostituisce i campi. */
const corpoPreventivo = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  cliente: { nome: 'Cliente Finto', email: `${uid('rotta')}@esempio.test` },
  oggetto: uid('Sito di prova '),
  voci: [{ descrizione: 'Sito vetrina', quantita: 1, prezzo: 1000 }],
  ...extra,
});
async function creaPreventivoRifiutato(body: Record<string, unknown>, nome: string) {
  const r = await chiama(() => creaPreventivoRotta(richiesta(`${APP}/api/preventivi`, { method: 'POST', body })));
  expect(e4xx(r), nome).toBe(true);
}
/** POST /api/preventivi che deve riuscire: 200, una sola riga con quell'oggetto, e la risposta è quella riga. */
async function creaPreventivoOk(body: Record<string, unknown>, nome: string) {
  const r = await chiama(() => creaPreventivoRotta(richiesta(`${APP}/api/preventivi`, { method: 'POST', body })));
  expect(r?.status, nome).toBe(200);
  const corpo = await r!.json();
  const righe = await sql`SELECT * FROM preventivi WHERE oggetto = ${String(body.oggetto)}`;
  expect(righe.length, nome).toBe(1);
  expect(corpo.id, nome).toBe(righe[0].id);
  return righe[0] as Riga;
}
const patchPreventivo = (id: number, body: unknown) =>
  chiama(() => modificaPreventivoRotta(richiesta(`${APP}/api/preventivi/${id}`, { method: 'PATCH', body }), parametri({ id: String(id) })));
const resetPreventivo = (id: number, body: unknown) =>
  chiama(() => resetRotta(richiesta(`${APP}/api/preventivi/${id}/reset`, { method: 'POST', body }), parametri({ id: String(id) })));
/** Preventivo accettato con firmatario e date, e `visite` aperture del link. */
async function preventivoAccettato(visite: number) {
  const P = await nuovoPreventivo();
  await sql`UPDATE preventivi SET stato = 'accettato', accettato_at = '2026-11-20T10:00:00.000Z', accettato_nome = 'Ada',
    accettato_cognome = 'Finta', accettato_email = 'ada.firma@esempio.test', accettato_ip = '127.0.0.1', accettato_ua = 'Mozilla/5.0' WHERE id = ${P.id}`;
  for (let i = 0; i < visite; i++) await sql`INSERT INTO preventivi_visite (preventivo_id, visita_id) VALUES (${P.id}, ${uid('visita-')})`;
  return P;
}

/** Parole di un errore del database sul carattere nullo (requisiti, nota del giudice, settimo passaggio). */
const PAROLE_DB = /UTF8|0x00|invalid byte sequence|\bbyte\b|unicode|encoding|syntax|\bcolumn\b|relation/i;
const senzaTestoDb = (testo: string) => pulito(testo) && !PAROLE_DB.test(testo);
/** Un valore che il database non può salvare: una risposta di errore (non un'eccezione) senza testo del database. */
async function erroreSenzaTestoDb(nome: string, f: () => Promise<Response>) {
  const r = await chiama(f);
  expect(r, `${nome}: eccezione non gestita al posto di una risposta`).not.toBe(null);
  expect(r!.status, nome).toBeGreaterThanOrEqual(400);
  expect(r!.status, nome).toBeLessThan(600);
  const testo = await r!.text();
  expect(senzaTestoDb(testo), `${nome}: ${testo}`).toBe(true);
}

/** XML FatturaPA finto del contratto §7 E.2. */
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
beforeEach(() => {
  sessione.valore = null;
  rete = fetchFinto();
  vi.stubGlobal('fetch', rete.f);
});
afterEach(async () => {
  await finisci();
});

describe('R41 · regole comuni delle rotte admin (casi nascosti)', () => {
  it('R41 #8 corpo non JSON su abbonamenti, impostazioni, azioni, pagamenti, canone e fatture della scheda: 4xx e nulla cambia', async () => {
    const A = await nuovoCliente();
    const F = await nuovaFattura(A.id);
    sessione.valore = ADMIN;
    const prima = await fotografia();
    const nonJson = '{"nome": "rotto"';
    const casi: [string, () => Promise<Response>][] = [
      ['abbonamenti', () => creaAbbonamento(richiesta(`${APP}/api/abbonamenti`, { method: 'POST', body: nonJson }))],
      ['impostazioni', () => salvaImpostazione(richiesta(`${APP}/api/impostazioni`, { method: 'POST', body: nonJson }))],
      ['azioni', () => creaAzione(richiesta(`${APP}/api/listino/azioni`, { method: 'POST', body: nonJson }))],
      [
        'pagamenti',
        () => nuovoPagamento(richiesta(`${APP}/api/fatture/${F.id}/pagamenti`, { method: 'POST', body: nonJson }), parametri({ id: String(F.id) })),
      ],
      ['canone', () => canoneRotta(richiesta(`${APP}/api/clienti/${A.id}/canone`, { method: 'POST', body: nonJson }), parametri({ id: String(A.id) }))],
      [
        'fatture della scheda',
        () => fattureClientePatch(richiesta(`${APP}/api/clienti/${A.id}/fatture`, { method: 'PATCH', body: nonJson }), parametri({ id: String(A.id) })),
      ],
      [
        'PATCH cliente',
        () => modificaClienteRotta(richiesta(`${APP}/api/clienti/${A.id}`, { method: 'PATCH', body: nonJson }), parametri({ id: String(A.id) })),
      ],
    ];
    for (const [nome, f] of casi) {
      const r = await chiama(f);
      expect(e4xx(r), nome).toBe(true);
    }
    expect(await fotografia()).toEqual(prima);
  });

  it('R41 #9 abbonamenti: ogni campo obbligatorio mancante e la cifra non numerica sono rifiutati', async () => {
    sessione.valore = ADMIN;
    const prima = await fotografia();
    const completo = { nome: 'Dominio finto', cifra: 15, cadenza: 'annuale', data_inizio: '2026-02-01' };
    const corpi: Record<string, unknown>[] = [
      { cifra: 15, cadenza: 'annuale', data_inizio: '2026-02-01' },
      { nome: 'Dominio finto', cadenza: 'annuale', data_inizio: '2026-02-01' },
      { nome: 'Dominio finto', cifra: 15, data_inizio: '2026-02-01' },
      { nome: 'Dominio finto', cifra: 15, cadenza: 'annuale' },
      { ...completo, cifra: 'quindici' },
      { ...completo, nome: 7 },
    ];
    for (const body of corpi) {
      const r = await chiama(() => creaAbbonamento(richiesta(`${APP}/api/abbonamenti`, { method: 'POST', body })));
      expect(e4xx(r), JSON.stringify(body)).toBe(true);
    }
    expect(await fotografia()).toEqual(prima);
  });

  it('R41 #10 impostazioni senza chiave o con chiave numerica, azioni senza nome o con nome numerico: 4xx, nulla cambia', async () => {
    sessione.valore = ADMIN;
    const prima = await fotografia();
    const casi: [string, () => Promise<Response>][] = [
      ['imp senza chiave', () => salvaImpostazione(richiesta(`${APP}/api/impostazioni`, { method: 'POST', body: { valore: { a: 1 } } }))],
      ['imp chiave numero', () => salvaImpostazione(richiesta(`${APP}/api/impostazioni`, { method: 'POST', body: { chiave: 5, valore: 1 } }))],
      ['azione senza nome', () => creaAzione(richiesta(`${APP}/api/listino/azioni`, { method: 'POST', body: { categoria: 'Siti' } }))],
      ['azione nome numero', () => creaAzione(richiesta(`${APP}/api/listino/azioni`, { method: 'POST', body: { nome: 42 } }))],
    ];
    for (const [nome, f] of casi) {
      const r = await chiama(f);
      expect(e4xx(r), nome).toBe(true);
    }
    expect(await fotografia()).toEqual(prima);
  });

  it('R41 #11 pagamento senza importo o con importo testuale: 4xx e nessun pagamento', async () => {
    const F = await nuovaFattura(null);
    sessione.valore = ADMIN;
    const prima = await fotografia();
    for (const body of [{ data: '2026-11-20' }, { importo: 'cento', data: '2026-11-20' }]) {
      const r = await chiama(() =>
        nuovoPagamento(richiesta(`${APP}/api/fatture/${F.id}/pagamenti`, { method: 'POST', body }), parametri({ id: String(F.id) }))
      );
      expect(e4xx(r), JSON.stringify(body)).toBe(true);
    }
    expect(await fotografia()).toEqual(prima);
    expect((await sql`SELECT COUNT(*)::int AS n FROM pagamenti_fattura WHERE fattura_id = ${F.id}`)[0].n).toBe(0);
  });

  it('R41 #12 id inesistenti (999999, 0, -1) su tutte le famiglie: 4xx e nulla cambia', async () => {
    const A = await nuovoCliente();
    sessione.valore = ADMIN;
    const prima = await fotografia();
    for (const id of ['999999', '0', '-1']) {
      const casi: [string, () => Promise<Response>][] = [
        ['PATCH cliente', () => modificaClienteRotta(richiesta(`${APP}/api/clienti/${id}`, { method: 'PATCH', body: { note: 'x' } }), parametri({ id }))],
        ['DELETE cliente', () => eliminaClienteRotta(richiesta(`${APP}/api/clienti/${id}`, { method: 'DELETE' }), parametri({ id }))],
        ['canone', () => canoneRotta(richiesta(`${APP}/api/clienti/${id}/canone`, { method: 'POST', body: corpoCanone }), parametri({ id }))],
        ['GET pagamenti', () => leggiPagamenti(richiesta(`${APP}/api/fatture/${id}/pagamenti`), parametri({ id }))],
        [
          'POST pagamenti',
          () => nuovoPagamento(richiesta(`${APP}/api/fatture/${id}/pagamenti`, { method: 'POST', body: { importo: 10, data: '2026-11-20' } }), parametri({ id })),
        ],
        ['PATCH fattura', () => modificaFattura(richiesta(`${APP}/api/fatture/${id}`, { method: 'PATCH', body: { con_logo: false } }), parametri({ id }))],
        ['DELETE fattura', () => eliminaFattura(richiesta(`${APP}/api/fatture/${id}`, { method: 'DELETE' }), parametri({ id }))],
        ['PATCH abbonamento', () => modificaAbbonamento(richiesta(`${APP}/api/abbonamenti/${id}`, { method: 'PATCH', body: corpoAbb('Nuovo') }), parametri({ id }))],
        ['DELETE abbonamento', () => eliminaAbbonamento(richiesta(`${APP}/api/abbonamenti/${id}`, { method: 'DELETE' }), parametri({ id }))],
        ['PATCH azione', () => modificaAzione(richiesta(`${APP}/api/listino/azioni/${id}`, { method: 'PATCH', body: { nome: 'Rinominata' } }), parametri({ id }))],
        ['DELETE azione', () => eliminaAzione(richiesta(`${APP}/api/listino/azioni/${id}`, { method: 'DELETE' }), parametri({ id }))],
        [
          'PATCH preventivo',
          () => modificaPreventivoRotta(richiesta(`${APP}/api/preventivi/${id}`, { method: 'PATCH', body: { stato: 'archiviato' } }), parametri({ id })),
        ],
        ['DELETE preventivo', () => eliminaPreventivoRotta(richiesta(`${APP}/api/preventivi/${id}`, { method: 'DELETE' }), parametri({ id }))],
      ];
      for (const [nome, f] of casi) {
        const r = await chiama(f);
        expect(e4xx(r), `${nome} ${id}`).toBe(true);
      }
    }
    expect(await fotografia()).toEqual(prima);
    expect((await sql`SELECT COUNT(*)::int AS n FROM canoni WHERE cliente_id = ${A.id}`)[0].n).toBe(0);
  });

  it('R41 #13 id non numerici con le cifre di una riga vera davanti («12abc»): 4xx e la riga vera non cambia', async () => {
    const A = await nuovoCliente();
    const P = await nuovoPreventivo();
    const F = await nuovaFattura(A.id);
    const X = await nuovoAbbonamento();
    const Z = await nuovaAzione();
    sessione.valore = ADMIN;
    const prima = await fotografia();
    const casi: [string, () => Promise<Response>][] = [
      [
        'PATCH cliente',
        () => modificaClienteRotta(richiesta(`${APP}/api/clienti/${A.id}abc`, { method: 'PATCH', body: { note: 'cambiata' } }), parametri({ id: `${A.id}abc` })),
      ],
      ['DELETE preventivo', () => eliminaPreventivoRotta(richiesta(`${APP}/api/preventivi/${P.id}abc`, { method: 'DELETE' }), parametri({ id: `${P.id}abc` }))],
      ['DELETE fattura', () => eliminaFattura(richiesta(`${APP}/api/fatture/${F.id}abc`, { method: 'DELETE' }), parametri({ id: `${F.id}abc` }))],
      [
        'PATCH abbonamento',
        () => modificaAbbonamento(richiesta(`${APP}/api/abbonamenti/${X.id}x`, { method: 'PATCH', body: corpoAbb('Cambiato') }), parametri({ id: `${X.id}x` })),
      ],
      ['DELETE azione', () => eliminaAzione(richiesta(`${APP}/api/listino/azioni/${Z.id}z`, { method: 'DELETE' }), parametri({ id: `${Z.id}z` }))],
      ['PATCH azione', () => modificaAzione(richiesta(`${APP}/api/listino/azioni/abc`, { method: 'PATCH', body: { nome: 'Zeta' } }), parametri({ id: 'abc' }))],
    ];
    for (const [nome, f] of casi) {
      const r = await chiama(f);
      expect(e4xx(r), nome).toBe(true);
    }
    expect(await fotografia()).toEqual(prima);
  });

  it('R41 #14 senza sessione admin, un caso per famiglia: 401 e nulla cambia', async () => {
    const A = await nuovoCliente();
    const P = await nuovoPreventivo();
    const F = await nuovaFattura(A.id);
    const X = await nuovoAbbonamento();
    const prima = await fotografia();
    const casi: [string, () => Promise<Response>][] = [
      ['abbonamenti', () => creaAbbonamento(richiesta(`${APP}/api/abbonamenti`, { method: 'POST', body: corpoAbb('Intruso') }))],
      ['DELETE abbonamento', () => eliminaAbbonamento(richiesta(`${APP}/api/abbonamenti/${X.id}`, { method: 'DELETE' }), parametri({ id: String(X.id) }))],
      ['impostazioni', () => salvaImpostazione(richiesta(`${APP}/api/impostazioni`, { method: 'POST', body: { chiave: 'intrusa', valore: 1 } }))],
      ['azioni', () => creaAzione(richiesta(`${APP}/api/listino/azioni`, { method: 'POST', body: { nome: 'Intrusa' } }))],
      ['DELETE fattura', () => eliminaFattura(richiesta(`${APP}/api/fatture/${F.id}`, { method: 'DELETE' }), parametri({ id: String(F.id) }))],
      ['GET pagamenti', () => leggiPagamenti(richiesta(`${APP}/api/fatture/${F.id}/pagamenti`), parametri({ id: String(F.id) }))],
      ['canone', () => canoneRotta(richiesta(`${APP}/api/clienti/${A.id}/canone`, { method: 'POST', body: corpoCanone }), parametri({ id: String(A.id) }))],
      [
        'PATCH preventivo',
        () => modificaPreventivoRotta(richiesta(`${APP}/api/preventivi/${P.id}`, { method: 'PATCH', body: { stato: 'archiviato' } }), parametri({ id: String(P.id) })),
      ],
      [
        'PATCH cliente',
        () => modificaClienteRotta(richiesta(`${APP}/api/clienti/${A.id}`, { method: 'PATCH', body: { note: 'intruso' } }), parametri({ id: String(A.id) })),
      ],
    ];
    for (const [nome, f] of casi) {
      const r = await chiama(f);
      expect(r?.status, nome).toBe(401);
    }
    expect(await fotografia()).toEqual(prima);
  });

  it('R41 #15 nessuna risposta di errore contiene testo del database o uno stack, su tutte le famiglie', async () => {
    sessione.valore = ADMIN;
    const casi: [string, () => Promise<Response>][] = [
      ['PATCH azione abc', () => modificaAzione(richiesta(`${APP}/api/listino/azioni/abc`, { method: 'PATCH', body: { nome: 'x' } }), parametri({ id: 'abc' }))],
      ['DELETE fattura abc', () => eliminaFattura(richiesta(`${APP}/api/fatture/abc`, { method: 'DELETE' }), parametri({ id: 'abc' }))],
      ['GET pagamenti abc', () => leggiPagamenti(richiesta(`${APP}/api/fatture/abc/pagamenti`), parametri({ id: 'abc' }))],
      [
        'POST pagamenti abc',
        () => nuovoPagamento(richiesta(`${APP}/api/fatture/abc/pagamenti`, { method: 'POST', body: { importo: 10 } }), parametri({ id: 'abc' })),
      ],
      [
        'PATCH preventivo abc',
        () => modificaPreventivoRotta(richiesta(`${APP}/api/preventivi/abc`, { method: 'PATCH', body: { stato: 'archiviato' } }), parametri({ id: 'abc' })),
      ],
      ['DELETE cliente abc', () => eliminaClienteRotta(richiesta(`${APP}/api/clienti/abc`, { method: 'DELETE' }), parametri({ id: 'abc' }))],
      ['canone abc', () => canoneRotta(richiesta(`${APP}/api/clienti/abc/canone`, { method: 'POST', body: corpoCanone }), parametri({ id: 'abc' }))],
      ['impostazioni non JSON', () => salvaImpostazione(richiesta(`${APP}/api/impostazioni`, { method: 'POST', body: 'chiave=valore' }))],
      [
        'abbonamento cifra testo',
        () => creaAbbonamento(richiesta(`${APP}/api/abbonamenti`, { method: 'POST', body: { ...corpoAbb('Testo'), cifra: 'dieci' } })),
      ],
      [
        'canone ore testo',
        async () => {
          const A = await nuovoCliente();
          return canoneRotta(
            richiesta(`${APP}/api/clienti/${A.id}/canone`, { method: 'POST', body: { ...corpoCanone, ore_mese: 'dieci' } }),
            parametri({ id: String(A.id) })
          );
        },
      ],
    ];
    for (const [nome, f] of casi) {
      const r = await chiama(f);
      expect(e4xx(r), nome).toBe(true);
      const testo = await r!.text();
      expect(pulito(testo), `${nome}: ${testo}`).toBe(true);
    }
  });

  it('R41 #16 PATCH /api/clienti/[id] valido: 200 e la risposta è la riga riletta', async () => {
    const A = await nuovoCliente();
    sessione.valore = ADMIN;
    const r = await chiama(() =>
      modificaClienteRotta(
        richiesta(`${APP}/api/clienti/${A.id}`, { method: 'PATCH', body: { telefono: '0298765432', note: 'Cliente storico' } }),
        parametri({ id: String(A.id) })
      )
    );
    expect(r?.status).toBe(200);
    const corpo = await r!.json();
    const [riga] = await sql`SELECT * FROM clienti WHERE id = ${A.id}`;
    expect(riga.telefono).toBe('0298765432');
    expect(riga.note).toBe('Cliente storico');
    expect(corpo).toMatchObject(comeJson(riga));
  });

  it('R41 #17 POST /api/listino/azioni valido: la risposta è l\'azione riletta', async () => {
    sessione.valore = ADMIN;
    const nome = uid('Landing page ');
    const r = await chiama(() =>
      creaAzione(richiesta(`${APP}/api/listino/azioni`, { method: 'POST', body: { nome, categoria: 'Siti', unita: 'pagina', note: null } }))
    );
    expect(r?.status).toBe(200);
    const corpo = await r!.json();
    const righe = await sql`SELECT id, nome, categoria, unita, note FROM azioni WHERE nome = ${nome}`;
    expect(righe.length).toBe(1);
    expect(righe[0]).toEqual({ id: corpo.id, nome, categoria: 'Siti', unita: 'pagina', note: null });
    expect(corpo).toMatchObject(comeJson(righe[0]));
  });

  it('R41 #18 PATCH /api/abbonamenti/[id] valido: la risposta coincide con la riga riletta', async () => {
    const X = await nuovoAbbonamento();
    sessione.valore = ADMIN;
    const r = await chiama(() =>
      modificaAbbonamento(
        richiesta(`${APP}/api/abbonamenti/${X.id}`, {
          method: 'PATCH',
          body: { nome: 'Server finto', cifra: 25.5, cadenza: 'annuale', data_inizio: '2026-03-01', attivo: false, note: 'disdetto' },
        }),
        parametri({ id: String(X.id) })
      )
    );
    expect(r?.status).toBe(200);
    const corpo = await r!.json();
    const [riga] = await sql`SELECT * FROM abbonamenti WHERE id = ${X.id}`;
    expect(riga.nome).toBe('Server finto');
    expect(Number(riga.cifra)).toBe(25.5);
    expect(riga.attivo).toBe(false);
    expect(corpo).toMatchObject(comeJson(riga));
  });

  it('R41 #19 canone con un campo del tipo sbagliato o senza campo obbligatorio: 4xx e nessun canone', async () => {
    const A = await nuovoCliente();
    sessione.valore = ADMIN;
    const prima = await fotografia();
    const { inizio: _inizio, ...senzaInizio } = corpoCanone;
    void _inizio;
    const corpi: Record<string, unknown>[] = [{ ...corpoCanone, ore_mese: 'dieci' }, senzaInizio, { ...corpoCanone, prezzo_mese: 'trecento' }];
    for (const body of corpi) {
      const r = await chiama(() => canoneRotta(richiesta(`${APP}/api/clienti/${A.id}/canone`, { method: 'POST', body }), parametri({ id: String(A.id) })));
      expect(e4xx(r), JSON.stringify(body)).toBe(true);
    }
    expect(await fotografia()).toEqual(prima);
  });

  it('R41 #20 PATCH /api/clienti/[id]/fatture senza fattura_id o con fattura_id testuale: 4xx e la fattura non cambia', async () => {
    const A = await nuovoCliente();
    await nuovaFattura(A.id);
    sessione.valore = ADMIN;
    const prima = await fotografia();
    for (const body of [{ stato: 'pagata', pagata_il: '2026-11-30' }, { fattura_id: 'uno', stato: 'pagata' }]) {
      const r = await chiama(() =>
        fattureClientePatch(richiesta(`${APP}/api/clienti/${A.id}/fatture`, { method: 'PATCH', body }), parametri({ id: String(A.id) }))
      );
      expect(e4xx(r), JSON.stringify(body)).toBe(true);
    }
    expect(await fotografia()).toEqual(prima);
  });

  it('R41 #21 un numero mandato come stringa numerica è un tipo sbagliato: cifra \'10\' in POST e PATCH abbonamenti → 4xx, nulla cambia, nessun testo del database (risposta O73)', async () => {
    const X = await nuovoAbbonamento();
    sessione.valore = ADMIN;
    const prima = await fotografia();
    const casi: [string, () => Promise<Response>][] = [
      ['POST cifra \'10\'', () => creaAbbonamento(richiesta(`${APP}/api/abbonamenti`, { method: 'POST', body: { ...corpoAbb(uid('Stringa ')), cifra: '10' } }))],
      [
        'PATCH cifra \'10\'',
        () => modificaAbbonamento(richiesta(`${APP}/api/abbonamenti/${X.id}`, { method: 'PATCH', body: { ...corpoAbb(X.nome), cifra: '10' } }), parametri({ id: String(X.id) })),
      ],
    ];
    for (const [nome, f] of casi) {
      const r = await chiama(f);
      expect(e4xx(r), nome).toBe(true);
      expect(pulito(await r!.text()), nome).toBe(true);
    }
    expect(await fotografia()).toEqual(prima);
  });

  it('R41 #34 POST /api/preventivi con due voci, la prima valida e la seconda con prezzo \'150\': 4xx e nessuna riga nuova (caso preventivi POST 2)', async () => {
    sessione.valore = ADMIN;
    const prima = await fotografia();
    await creaPreventivoRifiutato(
      corpoPreventivo({
        voci: [
          { descrizione: 'Sito vetrina', quantita: 1, prezzo: 1000 },
          { descrizione: 'Hosting', quantita: 1, prezzo: '150' },
        ],
      }),
      'seconda voce sbagliata'
    );
    expect(await fotografia()).toEqual(prima);
  });

  it('R41 #35 POST /api/preventivi con cliente null, senza nome, senza email o con email numero: 4xx e nessuna riga nuova (caso preventivi POST 3)', async () => {
    sessione.valore = ADMIN;
    const prima = await fotografia();
    const clienti: [string, unknown][] = [
      ['cliente null', null],
      ['senza nome', { email: `${uid('senza-nome')}@esempio.test` }],
      ['senza email', { nome: 'Cliente Finto' }],
      ['email 42', { nome: 'Cliente Finto', email: 42 }],
    ];
    for (const [nome, cliente] of clienti) await creaPreventivoRifiutato(corpoPreventivo({ cliente }), nome);
    expect(await fotografia()).toEqual(prima);
  });

  it('R41 #36 POST /api/preventivi: note 123 e scadenza 20270316 (numero) → 4xx e nulla cambia; note null → 200 e colonna note NULL (casi preventivi POST 5 e 6)', async () => {
    sessione.valore = ADMIN;
    const prima = await fotografia();
    await creaPreventivoRifiutato(corpoPreventivo({ note: 123 }), 'note 123');
    await creaPreventivoRifiutato(corpoPreventivo({ scadenza: 20270316 }), 'scadenza numero');
    expect(await fotografia()).toEqual(prima);
    const riga = await creaPreventivoOk(corpoPreventivo({ note: null }), 'note null');
    expect(riga.note).toBe(null);
  });

  it('R41 #37 POST /api/preventivi: iva \'si\' → 4xx e nulla cambia; iva true → 200 e colonna vera; iva false → 200 e colonna falsa (caso preventivi POST 7)', async () => {
    sessione.valore = ADMIN;
    const prima = await fotografia();
    await creaPreventivoRifiutato(corpoPreventivo({ iva: 'si' }), 'iva testo');
    expect(await fotografia()).toEqual(prima);
    expect((await creaPreventivoOk(corpoPreventivo({ iva: true }), 'iva true')).iva).toBe(true);
    expect((await creaPreventivoOk(corpoPreventivo({ iva: false }), 'iva false')).iva).toBe(false);
  });

  it('R41 #38 POST /api/preventivi: meta testo, numero o elenco → 4xx; senza meta o con un meta completo → 200 (caso preventivi POST 8)', async () => {
    sessione.valore = ADMIN;
    const prima = await fotografia();
    for (const meta of ['testo', 123, []]) await creaPreventivoRifiutato(corpoPreventivo({ meta }), `meta ${JSON.stringify(meta)}`);
    expect(await fotografia()).toEqual(prima);

    const senza = await creaPreventivoOk(corpoPreventivo(), 'senza meta');
    expect(senza.stato).toBe('inviato');

    const oggetto = uid('Sito con meta ');
    const email = `${uid('meta')}@esempio.test`;
    const completo = await creaPreventivoOk(
      corpoPreventivo({
        cliente: { nome: 'Cliente Finto', email },
        oggetto,
        meta: {
          cliente: { nome: 'Cliente Finto', email },
          preventivo: { oggetto },
          sezioni: { intro: 'Introduzione di prova', voci: { items: [{ descrizione: 'Sito vetrina', quantita: 1, prezzo: 1000 }] } },
        },
      }),
      'meta completo'
    );
    expect(completo.cliente_email).toBe(email);
    expect(Number(completo.totale)).toBe(1000);
  });

  it('R41 #39 PATCH /api/preventivi/[id] con lavoro_inizio 123, lavoro_fine 123 da solo, o stato archiviato con lavoro_fine 123: 4xx, nulla cambia e lo stato resta (caso preventivi PATCH 3)', async () => {
    const P = await nuovoPreventivo();
    sessione.valore = ADMIN;
    const prima = await fotografia();
    for (const body of [{ lavoro_inizio: 123 }, { lavoro_fine: 123 }, { stato: 'archiviato', lavoro_fine: 123 }]) {
      expect(e4xx(await patchPreventivo(P.id, body)), JSON.stringify(body)).toBe(true);
    }
    expect(await fotografia()).toEqual(prima);
    expect((await sql`SELECT stato FROM preventivi WHERE id = ${P.id}`)[0].stato).toBe('inviato');
  });

  it('R41 #40 PATCH /api/preventivi/[id] con tranches_stato \'x\' o {}: 4xx e nulla cambia (caso preventivi PATCH 4)', async () => {
    const P = await nuovoPreventivo();
    sessione.valore = ADMIN;
    const prima = await fotografia();
    for (const body of [{ tranches_stato: 'x' }, { tranches_stato: {} }]) {
      expect(e4xx(await patchPreventivo(P.id, body)), JSON.stringify(body)).toBe(true);
    }
    expect(await fotografia()).toEqual(prima);
  });

  it('R41 #41 PATCH /api/preventivi/[id] con stato inviato su un preventivo già inviato: 200 e riga intera uguale, updated_at compreso (caso preventivi PATCH 6, H2)', async () => {
    const P = await nuovoPreventivo();
    sessione.valore = ADMIN;
    const prima = await fotografia();
    const [rigaPrima] = await sql`SELECT * FROM preventivi WHERE id = ${P.id}`;
    const r = await patchPreventivo(P.id, { stato: 'inviato' });
    expect(r?.status).toBe(200);
    const [rigaDopo] = await sql`SELECT * FROM preventivi WHERE id = ${P.id}`;
    expect(rigaDopo).toEqual(rigaPrima);
    expect(await fotografia()).toEqual(prima);
  });

  it('R41 #42 POST /api/preventivi/[id]/reset con un corpo non JSON o con il JSON null: 4xx e nulla cambia (caso preventivi reset 3)', async () => {
    const P = await preventivoAccettato(1);
    sessione.valore = ADMIN;
    const prima = await fotografia();
    for (const body of ['{non json', 'null']) {
      expect(e4xx(await resetPreventivo(P.id, body)), body).toBe(true);
    }
    expect(await fotografia()).toEqual(prima);
  });

  it('R41 #43 reset di un preventivo accettato con { accettazione: true, aperture: \'si\' }: 4xx, resta accettato con firmatario e date (caso preventivi reset 4)', async () => {
    const P = await preventivoAccettato(0);
    sessione.valore = ADMIN;
    const prima = await fotografia();
    expect(e4xx(await resetPreventivo(P.id, { accettazione: true, aperture: 'si' }))).toBe(true);
    expect(await fotografia()).toEqual(prima);
    const [riga] = await sql`SELECT stato, accettato_nome, accettato_cognome, accettato_email, accettato_at IS NOT NULL AS data FROM preventivi WHERE id = ${P.id}`;
    expect(riga).toEqual({ stato: 'accettato', accettato_nome: 'Ada', accettato_cognome: 'Finta', accettato_email: 'ada.firma@esempio.test', data: true });
  });

  it('R41 #44 reset di un preventivo con 2 aperture con { aperture: true, accettazione: \'si\' }: 4xx e le aperture sono ancora 2 (caso preventivi reset 5)', async () => {
    const P = await preventivoAccettato(2);
    sessione.valore = ADMIN;
    const prima = await fotografia();
    expect(e4xx(await resetPreventivo(P.id, { aperture: true, accettazione: 'si' }))).toBe(true);
    expect(await fotografia()).toEqual(prima);
    expect((await sql`SELECT COUNT(*)::int AS n FROM preventivi_visite WHERE preventivo_id = ${P.id}`)[0].n).toBe(2);
  });

  it('R41 #45 PATCH /api/preventivi/[id] con stato archiviato e null in tranches_stato, lavoro_inizio e lavoro_fine: 200, archiviato, gli altri tre campi non cambiano (S17)', async () => {
    const P = await nuovoPreventivo();
    const TRANCHES = [
      { percentuale: 30, pagato: true },
      { percentuale: 70, pagato: false },
    ];
    await sql`UPDATE preventivi SET tranches_stato = ${JSON.stringify(TRANCHES)}::jsonb, lavoro_inizio = '2027-04-01', lavoro_fine = '2027-04-30' WHERE id = ${P.id}`;
    sessione.valore = ADMIN;
    const r = await patchPreventivo(P.id, { stato: 'archiviato', tranches_stato: null, lavoro_inizio: null, lavoro_fine: null });
    expect(r?.status).toBe(200);
    const [riga] = await sql`SELECT stato, tranches_stato, to_char(lavoro_inizio, 'YYYY-MM-DD') AS li, to_char(lavoro_fine, 'YYYY-MM-DD') AS lf
      FROM preventivi WHERE id = ${P.id}`;
    expect(riga).toEqual({ stato: 'archiviato', tranches_stato: TRANCHES, li: '2027-04-01', lf: '2027-04-30' });
  });

  it('R41 #46 corpo non JSON a DELETE /api/clienti/[id]/fatture e a PATCH /api/listino/azioni/[id]: 4xx, la fattura e l\'azione restano (casi clienti 2 e 3)', async () => {
    const A = await nuovoCliente();
    const F = await nuovaFattura(A.id);
    const Z = await nuovaAzione();
    sessione.valore = ADMIN;
    const prima = await fotografia();
    const casi: [string, () => Promise<Response>][] = [
      [
        'DELETE fatture della scheda',
        () => togliFatturaScheda(richiesta(`${APP}/api/clienti/${A.id}/fatture`, { method: 'DELETE', body: 'non json' }), parametri({ id: String(A.id) })),
      ],
      ['PATCH azione', () => modificaAzione(richiesta(`${APP}/api/listino/azioni/${Z.id}`, { method: 'PATCH', body: 'non json' }), parametri({ id: String(Z.id) }))],
    ];
    for (const [nome, f] of casi) expect(e4xx(await chiama(f)), nome).toBe(true);
    expect(await fotografia()).toEqual(prima);
    expect((await sql`SELECT COUNT(*)::int AS n FROM fatture WHERE id = ${F.id}`)[0].n).toBe(1);
  });

  it('R41 #47 POST /api/clienti/[id]/fatture con numero, pdf_url o note numeri, importo \'abc\' o \'5\': 4xx e nessuna fattura nuova (casi clienti 5 e 6)', async () => {
    const A = await nuovoCliente();
    sessione.valore = ADMIN;
    const prima = await fotografia();
    for (const body of [{ numero: 123 }, { pdf_url: 123 }, { note: 123 }, { importo: 'abc' }, { importo: '5' }]) {
      const r = await chiama(() =>
        aggiungiFatturaScheda(richiesta(`${APP}/api/clienti/${A.id}/fatture`, { method: 'POST', body }), parametri({ id: String(A.id) }))
      );
      expect(e4xx(r), JSON.stringify(body)).toBe(true);
    }
    expect(await fotografia()).toEqual(prima);
  });

  it('R41 #48 POST /api/fatture/[id]/pagamenti con metodo 123 o nota 123: 4xx e nessun pagamento nuovo (caso clienti 7)', async () => {
    const F = await nuovaFattura(null);
    sessione.valore = ADMIN;
    const prima = await fotografia();
    for (const body of [{ importo: 100, metodo: 123 }, { importo: 100, nota: 123 }]) {
      const r = await chiama(() =>
        nuovoPagamento(richiesta(`${APP}/api/fatture/${F.id}/pagamenti`, { method: 'POST', body }), parametri({ id: String(F.id) }))
      );
      expect(e4xx(r), JSON.stringify(body)).toBe(true);
    }
    expect(await fotografia()).toEqual(prima);
  });

  it('R41 #49 azioni del listino con categoria, unita o note numeri: POST → 4xx e nessuna azione nuova; PATCH → 4xx e l\'azione resta com\'era (casi clienti 8 e 9)', async () => {
    const [Z] = await sql`INSERT INTO azioni (nome, categoria, unita, note) VALUES (${uid('Azione piena ')}, 'Siti', 'pagina', 'nota di prova') RETURNING *`;
    sessione.valore = ADMIN;
    const prima = await fotografia();
    for (const campo of ['categoria', 'unita', 'note']) {
      const post = await chiama(() => creaAzione(richiesta(`${APP}/api/listino/azioni`, { method: 'POST', body: { nome: uid('Nuova azione '), [campo]: 5 } })));
      expect(e4xx(post), `POST ${campo}`).toBe(true);
      const patch = await chiama(() =>
        modificaAzione(richiesta(`${APP}/api/listino/azioni/${Z.id}`, { method: 'PATCH', body: { [campo]: 5 } }), parametri({ id: String(Z.id) }))
      );
      expect(e4xx(patch), `PATCH ${campo}`).toBe(true);
    }
    expect(await fotografia()).toEqual(prima);
    const [dopo] = await sql`SELECT categoria, unita, note FROM azioni WHERE id = ${Z.id}`;
    expect(dopo).toEqual({ categoria: 'Siti', unita: 'pagina', note: 'nota di prova' });
  });

  it('R41 #50 PATCH /api/listino/azioni/[id] con unisci_in \'abc\' o 0: 4xx, l\'azione resta e le sue voci non si spostano (caso clienti 10)', async () => {
    const Z = await nuovaAzione();
    await nuovaAzione();
    const chiave = uid('voce di prova ').toLowerCase();
    await sql`INSERT INTO voci_azioni (chiave, azione_id) VALUES (${chiave}, ${Z.id})`;
    sessione.valore = ADMIN;
    const prima = await fotografia();
    for (const unisci_in of ['abc', 0]) {
      const r = await chiama(() =>
        modificaAzione(richiesta(`${APP}/api/listino/azioni/${Z.id}`, { method: 'PATCH', body: { unisci_in } }), parametri({ id: String(Z.id) }))
      );
      expect(e4xx(r), String(unisci_in)).toBe(true);
    }
    expect(await fotografia()).toEqual(prima);
    expect((await sql`SELECT azione_id FROM voci_azioni WHERE chiave = ${chiave}`)[0].azione_id).toBe(Z.id);
  });

  it('R41 #51 POST /api/clienti/[id]/canone con id, preventivo_id, richiesta_id, fuori_canone, sito, siti o ore_stimate del tipo sbagliato: 4xx e nulla cambia (caso clienti 11)', async () => {
    const A = await nuovoCliente();
    const P = await nuovoPreventivo();
    const [L] = await sql`INSERT INTO lavori (cliente_id, titolo, preventivo_id, ore_stimate) VALUES (${A.id}, 'Lavoro collegato', ${P.id}, 3) RETURNING *`;
    sessione.valore = ADMIN;
    const prima = await fotografia();
    const intervento = { azione: 'intervento', data: '2026-11-20', ore: '1:00', descrizione: 'x' };
    const corpi: Record<string, unknown>[] = [
      { azione: 'lavoro', id: 0, titolo: 'X' },
      { azione: 'lavoro', id: 'abc', titolo: 'X' },
      { azione: 'lavoro', id: L.id, preventivo_id: 'abc' },
      { ...intervento, richiesta_id: 0 },
      { ...intervento, fuori_canone: 'si' },
      { azione: 'lavoro', titolo: 'X', sito: 123 },
      { ...corpoCanone, siti: 'www.esempio.test' },
      { ...corpoCanone, siti: 5 },
      { azione: 'lavoro', id: L.id, ore_stimate: 'abc' },
    ];
    for (const body of corpi) {
      const r = await chiama(() => canoneRotta(richiesta(`${APP}/api/clienti/${A.id}/canone`, { method: 'POST', body }), parametri({ id: String(A.id) })));
      expect(e4xx(r), JSON.stringify(body)).toBe(true);
    }
    expect(await fotografia()).toEqual(prima);
    const [lav] = await sql`SELECT preventivo_id, ore_stimate FROM lavori WHERE id = ${L.id}`;
    expect(lav.preventivo_id).toBe(P.id);
    expect(Number(lav.ore_stimate)).toBe(3);
    expect((await sql`SELECT COUNT(*)::int AS n FROM lavori WHERE cliente_id = ${A.id}`)[0].n).toBe(1);
  });

  it('R41 #52 GET /api/fatture/abc/pdf con la sessione admin: 4xx, non un\'eccezione né 500 (caso clienti 12)', async () => {
    sessione.valore = ADMIN;
    const r = await chiama(() => pdfFattura(richiesta(`${APP}/api/fatture/abc/pdf`), parametri({ id: 'abc' })));
    expect(r, 'eccezione non gestita').not.toBe(null);
    expect(e4xx(r), String(r?.status)).toBe(true);
  });

  it('R41 #53 carattere nullo nel metodo di un pagamento e nel nome di un\'azione (POST e PATCH): risposta di errore senza testo del database e nulla cambia (casi clienti 15 e 16)', async () => {
    const F = await nuovaFattura(null);
    const Z = await nuovaAzione();
    sessione.valore = ADMIN;
    const prima = await fotografia();
    await erroreSenzaTestoDb('pagamento metodo \\u0000', () =>
      nuovoPagamento(
        richiesta(`${APP}/api/fatture/${F.id}/pagamenti`, { method: 'POST', body: { importo: 10, metodo: 'a\u0000b' } }),
        parametri({ id: String(F.id) })
      )
    );
    await erroreSenzaTestoDb('POST azione \\u0000', () => creaAzione(richiesta(`${APP}/api/listino/azioni`, { method: 'POST', body: { nome: 'a\u0000b' } })));
    await erroreSenzaTestoDb('PATCH azione \\u0000', () =>
      modificaAzione(richiesta(`${APP}/api/listino/azioni/${Z.id}`, { method: 'PATCH', body: { nome: 'a\u0000b' } }), parametri({ id: String(Z.id) }))
    );
    expect(await fotografia()).toEqual(prima);
  });

  it('R41 #54 POST /api/listino/classifica con una descrizione che contiene il carattere nullo: o 4xx e nulla cambia, o 200 e la descrizione salvata ripulita; mai testo del database (caso clienti 17, T18)', async () => {
    const Z = await nuovaAzione();
    sessione.valore = ADMIN;
    const prima = await fotografia();
    const r = await chiama(() =>
      classificaRotta(richiesta(`${APP}/api/listino/classifica`, { method: 'POST', body: { descrizioni: ['a\u0000b'], azione_id: Z.id } }))
    );
    expect(r, 'eccezione non gestita al posto di una risposta').not.toBe(null);
    const testo = await r!.text();
    expect(senzaTestoDb(testo), testo).toBe(true);
    if (r!.status === 200) {
      // Lettura «ripulita e salvata»: nessuna riga del listino contiene il carattere nullo.
      expect(JSON.stringify(await sql`SELECT * FROM voci_azioni`)).not.toContain('\\u0000');
    } else {
      expect(e4xx(r), String(r!.status)).toBe(true);
      expect(await fotografia()).toEqual(prima);
    }
  });

  it('R41 #55 POST /api/fatture con un XML valido la cui denominazione del committente contiene il carattere nullo: risposta di errore senza testo del database e nulla cambia (caso clienti 18)', async () => {
    sessione.valore = ADMIN;
    const prima = await fotografia();
    const xml = XML_FATTURA(uid('NUL'), '2026-11-10', '1000.00', '1000.00').replace('<Denominazione>Finta Srl</Denominazione>', '<Denominazione>Finta\u0000Srl</Denominazione>');
    expect(xml.includes('Finta\u0000Srl')).toBe(true);
    await erroreSenzaTestoDb('fattura \\u0000', () => importaFatturaRotta(richiesta(`${APP}/api/fatture`, { method: 'POST', body: { xml } })));
    expect(await fotografia()).toEqual(prima);
  });

  it('R41 #56 POST /api/clienti/[id]/invita con l\'id di una scheda che non esiste → 404, con id \'abc\' → 4xx; nulla cambia (caso clienti 38)', async () => {
    await nuovoCliente();
    sessione.valore = ADMIN;
    const prima = await fotografia();
    const r1 = await chiama(() => invitaRotta(richiesta(`${APP}/api/clienti/999999/invita`, { method: 'POST' }), parametri({ id: '999999' })));
    expect(r1?.status).toBe(404);
    const r2 = await chiama(() => invitaRotta(richiesta(`${APP}/api/clienti/abc/invita`, { method: 'POST' }), parametri({ id: 'abc' })));
    expect(e4xx(r2)).toBe(true);
    expect(await fotografia()).toEqual(prima);
  });
});
