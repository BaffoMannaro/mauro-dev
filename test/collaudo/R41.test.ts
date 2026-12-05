// Visibili · R41 · Regole comuni delle rotte admin: 200 con la riga scritta, corpo non JSON / campo mancante / tipo sbagliato / id inesistente o non numerico → 4xx senza cambiare nulla, errori senza testo del database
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
import { POST as creaCliente } from '@/app/api/clienti/route';
import { GET as leggiClienteRotta, PATCH as modificaClienteRotta } from '@/app/api/clienti/[id]/route';
import { POST as creaAbbonamento } from '@/app/api/abbonamenti/route';
import { PATCH as modificaAbbonamento } from '@/app/api/abbonamenti/[id]/route';
import { PATCH as modificaPreventivoRotta, DELETE as eliminaPreventivoRotta } from '@/app/api/preventivi/[id]/route';
import { POST as creaPreventivoRotta } from '@/app/api/preventivi/route';
import { POST as resetRotta } from '@/app/api/preventivi/[id]/reset/route';
import {
  POST as aggiungiFatturaScheda,
  PATCH as statoFatturaScheda,
  DELETE as togliFatturaScheda,
} from '@/app/api/clienti/[id]/fatture/route';
import { PATCH as modificaFattura, DELETE as eliminaFattura } from '@/app/api/fatture/[id]/route';
import { POST as unisciSchede } from '@/app/api/clienti/[id]/merge/route';
import { POST as canoneRotta } from '@/app/api/clienti/[id]/canone/route';
import { POST as invitaRotta } from '@/app/api/clienti/[id]/invita/route';
import { GET as entra } from '@/app/entra/route';
import { CLIENT_COOKIE } from '@/lib/client-auth';
import { clienteDallaRichiesta } from '@/lib/portale-session';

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

/** Segni di un errore del database o di uno stack nel corpo di una risposta. */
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
  const p = (await inserisciPreventivo({
    cliente: { nome: 'Cliente Finto', email: `${uid('prev')}@esempio.test` },
    oggetto: uid('Lavoro di prova '),
    voci: [{ descrizione: 'Sviluppo', quantita: 1, prezzo: 1000 }],
    scadenza: new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10),
  })) as Riga;
  return p;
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

/** Corpo valido di POST /api/preventivi (contratto §3.3); `extra` sostituisce i campi. */
const corpoPreventivo = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  cliente: { nome: 'Cliente Finto', email: `${uid('rotta')}@esempio.test` },
  oggetto: uid('Sito di prova '),
  voci: [{ descrizione: 'Sito vetrina', quantita: 1, prezzo: 1000 }],
  ...extra,
});
/** POST /api/preventivi che deve riuscire: 200, una sola riga con quell'oggetto, e la risposta è quella riga. */
async function creaPreventivoOk(body: Record<string, unknown>) {
  const r = await chiama(() => creaPreventivoRotta(richiesta(`${APP}/api/preventivi`, { method: 'POST', body })));
  expect(r?.status, JSON.stringify(body)).toBe(200);
  const corpo = await r!.json();
  const righe = await sql`SELECT * FROM preventivi WHERE oggetto = ${String(body.oggetto)}`;
  expect(righe.length).toBe(1);
  expect(corpo.id).toBe(righe[0].id);
  return righe[0] as Riga;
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

/** Il preventivo con id 1 esiste (S16), accettato con il firmatario, senza date di lavoro. */
async function preventivoUno() {
  const [c] = await sql`SELECT id FROM preventivi WHERE id = 1`;
  if (!c) {
    const p = await nuovoPreventivo();
    if (p.id !== 1) await sql`UPDATE preventivi SET id = 1 WHERE id = ${p.id}`;
  }
  await sql`UPDATE preventivi SET stato = 'accettato', accettato_at = '2026-11-20T10:00:00.000Z', accettato_nome = 'Ada',
    accettato_cognome = 'Finta', accettato_email = 'ada.firma@esempio.test', lavoro_inizio = NULL, lavoro_fine = NULL WHERE id = 1`;
}
const cookieDi = (res: Response) => res.headers.get('set-cookie')?.match(new RegExp(`${CLIENT_COOKIE}=([^;]*)`))?.[1] ?? '';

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

describe('R41 · regole comuni delle rotte admin', () => {
  it('R41 #1 POST /api/clienti con dati validi: 200 e la risposta è la riga scritta nel database', async () => {
    sessione.valore = ADMIN;
    const nome = uid('Ada Finta ');
    const r = await chiama(() =>
      creaCliente(
        richiesta(`${APP}/api/clienti`, {
          method: 'POST',
          body: { nome, email: 'ada.r41@esempio.test', telefono: '0612345678', data_inizio: '2026-05-04', fonte: 'cream' },
        })
      )
    );
    expect(r?.status).toBe(200);
    const corpo = await r!.json();
    const righe = await sql`SELECT *, to_char(data_inizio, 'YYYY-MM-DD') AS di FROM clienti WHERE nome = ${nome}`;
    expect(righe.length).toBe(1);
    const riga = righe[0] as Riga;
    expect(riga.email).toBe('ada.r41@esempio.test');
    expect(riga.telefono).toBe('0612345678');
    expect(riga.fonte).toBe('cream');
    expect(riga.di).toBe('2026-05-04');
    delete riga.di;
    expect(corpo).toMatchObject(comeJson(riga));
  });

  it('R41 #2 POST /api/abbonamenti con dati validi: 200 e la risposta coincide con la riga riletta', async () => {
    sessione.valore = ADMIN;
    const nome = uid('Hosting finto ');
    const r = await chiama(() =>
      creaAbbonamento(
        richiesta(`${APP}/api/abbonamenti`, { method: 'POST', body: { nome, cifra: 10, cadenza: 'mensile', data_inizio: '2026-12-01' } })
      )
    );
    expect(r?.status).toBe(200);
    const corpo = await r!.json();
    const righe = await sql`SELECT * FROM abbonamenti WHERE nome = ${nome}`;
    expect(righe.length).toBe(1);
    expect(Number(righe[0].cifra)).toBe(10);
    expect(righe[0].cadenza).toBe('mensile');
    expect(corpo).toMatchObject(comeJson(righe[0]));
  });

  it('R41 #3 un corpo che non è JSON è rifiutato con 4xx e non cambia nulla', async () => {
    await nuovoCliente();
    sessione.valore = ADMIN;
    const prima = await fotografia();
    const r = await chiama(() => creaCliente(richiesta(`${APP}/api/clienti`, { method: 'POST', body: '{nome: non json' })));
    expect(e4xx(r)).toBe(true);
    expect(await fotografia()).toEqual(prima);
  });

  it('R41 #4 campo obbligatorio mancante o del tipo sbagliato: 4xx e nessuna riga nuova', async () => {
    sessione.valore = ADMIN;
    const prima = await fotografia();
    const senzaNome = await chiama(() => creaCliente(richiesta(`${APP}/api/clienti`, { method: 'POST', body: { email: 'senza.nome@esempio.test' } })));
    expect(e4xx(senzaNome)).toBe(true);
    const nomeNumero = await chiama(() => creaCliente(richiesta(`${APP}/api/clienti`, { method: 'POST', body: { nome: 123 } })));
    expect(e4xx(nomeNumero)).toBe(true);
    const cifraTesto = await chiama(() =>
      creaAbbonamento(
        richiesta(`${APP}/api/abbonamenti`, { method: 'POST', body: { nome: 'Dominio finto', cifra: 'dieci', cadenza: 'annuale', data_inizio: '2026-01-01' } })
      )
    );
    expect(e4xx(cifraTesto)).toBe(true);
    expect(await fotografia()).toEqual(prima);
  });

  it('R41 #5 un [id] che non esiste o che non è un numero: 4xx e nulla cambia', async () => {
    const A = await nuovoCliente();
    sessione.valore = ADMIN;
    const prima = await fotografia();
    const casi: [string, () => Promise<Response>][] = [
      ['GET 999999', () => leggiClienteRotta(richiesta(`${APP}/api/clienti/999999`), parametri({ id: '999999' }))],
      ['GET abc', () => leggiClienteRotta(richiesta(`${APP}/api/clienti/abc`), parametri({ id: 'abc' }))],
      [
        'PATCH 999999',
        () => modificaClienteRotta(richiesta(`${APP}/api/clienti/999999`, { method: 'PATCH', body: { note: 'nota' } }), parametri({ id: '999999' })),
      ],
      ['PATCH abc', () => modificaClienteRotta(richiesta(`${APP}/api/clienti/abc`, { method: 'PATCH', body: { note: 'nota' } }), parametri({ id: 'abc' }))],
    ];
    for (const [nome, f] of casi) {
      const r = await chiama(f);
      expect(e4xx(r), nome).toBe(true);
    }
    expect(await fotografia()).toEqual(prima);
    expect((await sql`SELECT note FROM clienti WHERE id = ${A.id}`)[0].note).toBe(null);
  });

  it('R41 #6 le risposte di errore non contengono il testo di un errore del database né uno stack', async () => {
    const ab = await nuovoAbbonamento();
    sessione.valore = ADMIN;
    const corpoAbb = { nome: ab.nome, cifra: 12, cadenza: 'mensile', data_inizio: '2026-01-01', attivo: true };
    const casi: [string, () => Promise<Response>][] = [
      ['GET clienti/abc', () => leggiClienteRotta(richiesta(`${APP}/api/clienti/abc`), parametri({ id: 'abc' }))],
      ['PATCH abbonamenti/abc', () => modificaAbbonamento(richiesta(`${APP}/api/abbonamenti/abc`, { method: 'PATCH', body: corpoAbb }), parametri({ id: 'abc' }))],
      ['DELETE preventivi/abc', () => eliminaPreventivoRotta(richiesta(`${APP}/api/preventivi/abc`, { method: 'DELETE' }), parametri({ id: 'abc' }))],
      ['POST clienti non JSON', () => creaCliente(richiesta(`${APP}/api/clienti`, { method: 'POST', body: '{{{' }))],
    ];
    for (const [nome, f] of casi) {
      const r = await chiama(f);
      expect(e4xx(r), nome).toBe(true);
      const testo = await r!.text();
      expect(pulito(testo), `${nome}: ${testo}`).toBe(true);
    }
  });

  it('R41 #7 senza sessione admin: 401 e nessuna riga nuova', async () => {
    const p = await nuovoPreventivo();
    const prima = await fotografia();
    const r = await chiama(() => creaCliente(richiesta(`${APP}/api/clienti`, { method: 'POST', body: { nome: 'Intruso Finto', link_ids: [p.id] } })));
    expect(r?.status).toBe(401);
    expect(await fotografia()).toEqual(prima);
  });

  it('R41 #22 POST /api/preventivi con una voce del tipo sbagliato (descrizione numero, quantità o prezzo testo, voce null): 4xx e nessuna riga nuova (caso preventivi POST 1)', async () => {
    sessione.valore = ADMIN;
    const prima = await fotografia();
    const vociSbagliate: unknown[] = [
      { descrizione: 123, quantita: 1, prezzo: 1000 },
      { descrizione: 'Sito vetrina', quantita: '2', prezzo: 1000 },
      { descrizione: 'Sito vetrina', quantita: 1, prezzo: '150' },
      null,
    ];
    for (const voce of vociSbagliate) {
      const r = await chiama(() => creaPreventivoRotta(richiesta(`${APP}/api/preventivi`, { method: 'POST', body: corpoPreventivo({ voci: [voce] }) })));
      expect(e4xx(r), JSON.stringify(voce)).toBe(true);
    }
    expect(await fotografia()).toEqual(prima);
  });

  it('R41 #23 POST /api/preventivi: cliente.azienda 123 → 4xx e nulla cambia; cliente.azienda null → 200 e cliente_azienda NULL (caso preventivi POST 4)', async () => {
    sessione.valore = ADMIN;
    const prima = await fotografia();
    const sbagliato = corpoPreventivo({ cliente: { nome: 'Cliente Finto', email: `${uid('az')}@esempio.test`, azienda: 123 } });
    const r = await chiama(() => creaPreventivoRotta(richiesta(`${APP}/api/preventivi`, { method: 'POST', body: sbagliato })));
    expect(e4xx(r)).toBe(true);
    expect(await fotografia()).toEqual(prima);

    const riga = await creaPreventivoOk(corpoPreventivo({ cliente: { nome: 'Cliente Finto', email: `${uid('az')}@esempio.test`, azienda: null } }));
    expect(riga.cliente_azienda).toBe(null);
    expect(riga.cliente_nome).toBe('Cliente Finto');
  });

  it('R41 #24 POST /api/preventivi con il carattere nullo nell\'oggetto: risposta di errore, nessuna riga nuova, nessun testo del database (caso preventivi POST 9)', async () => {
    sessione.valore = ADMIN;
    const prima = await fotografia();
    await erroreSenzaTestoDb('oggetto con \\u0000', () =>
      creaPreventivoRotta(richiesta(`${APP}/api/preventivi`, { method: 'POST', body: corpoPreventivo({ oggetto: 'Sito\u0000web' }) }))
    );
    expect(await fotografia()).toEqual(prima);
  });

  it('R41 #25 PATCH /api/preventivi/[id] con un corpo non JSON o con il JSON null: 4xx e nulla cambia (casi preventivi PATCH 1 e 2)', async () => {
    const P = await nuovoPreventivo();
    sessione.valore = ADMIN;
    const prima = await fotografia();
    for (const body of ['{non json', 'null']) {
      const r = await chiama(() =>
        modificaPreventivoRotta(richiesta(`${APP}/api/preventivi/${P.id}`, { method: 'PATCH', body }), parametri({ id: String(P.id) }))
      );
      expect(e4xx(r), body).toBe(true);
    }
    expect(await fotografia()).toEqual(prima);
  });

  it('R41 #26 PATCH /api/preventivi/[id] con lavoro_inizio o lavoro_fine validi, ognuno da solo: 200, la colonna ha la data e la risposta è la riga riletta (caso preventivi PATCH 5)', async () => {
    const A = await nuovoPreventivo();
    const B = await nuovoPreventivo();
    sessione.valore = ADMIN;
    const casi: [Riga, Record<string, string>, string | null, string | null][] = [
      [A, { lavoro_inizio: '2027-03-01' }, '2027-03-01', null],
      [B, { lavoro_fine: '2027-03-31' }, null, '2027-03-31'],
    ];
    for (const [P, body, inizio, fine] of casi) {
      const r = await chiama(() =>
        modificaPreventivoRotta(richiesta(`${APP}/api/preventivi/${P.id}`, { method: 'PATCH', body }), parametri({ id: String(P.id) }))
      );
      expect(r?.status, JSON.stringify(body)).toBe(200);
      const corpo = await r!.json();
      const [riga] = await sql`SELECT *, to_char(lavoro_inizio, 'YYYY-MM-DD') AS li, to_char(lavoro_fine, 'YYYY-MM-DD') AS lf FROM preventivi WHERE id = ${P.id}`;
      expect(riga.li).toBe(inizio);
      expect(riga.lf).toBe(fine);
      delete riga.li;
      delete riga.lf;
      expect(corpo).toMatchObject(comeJson(riga));
    }
  });

  it('R41 #27 POST /api/preventivi/[id]/reset con id \'abc\' o di un preventivo che non esiste (999999): 4xx, non 5xx, e nulla cambia (casi preventivi reset 1 e 2)', async () => {
    await nuovoPreventivo();
    sessione.valore = ADMIN;
    const prima = await fotografia();
    for (const id of ['abc', '999999']) {
      const r = await chiama(() =>
        resetRotta(richiesta(`${APP}/api/preventivi/${id}/reset`, { method: 'POST', body: { accettazione: true } }), parametri({ id }))
      );
      expect(e4xx(r), id).toBe(true);
    }
    expect(await fotografia()).toEqual(prima);
  });

  it('R41 #28 l\'[id] di PATCH /api/preventivi/[id] e del reset è fatto di sole cifre: \'1.0\', \'1e0\', \'0x1\', \' 1\', \'+1\' → 4xx e il preventivo 1 non cambia (S16)', async () => {
    await preventivoUno();
    await sql`INSERT INTO preventivi_visite (preventivo_id, visita_id) VALUES (1, ${uid('visita-')})`;
    sessione.valore = ADMIN;
    const prima = await fotografia();
    for (const id of ['1.0', '1e0', '0x1', ' 1', '+1']) {
      const url = `${APP}/api/preventivi/${encodeURIComponent(id)}`;
      const patch = await chiama(() => modificaPreventivoRotta(richiesta(url, { method: 'PATCH', body: { stato: 'archiviato' } }), parametri({ id })));
      expect(e4xx(patch), `PATCH '${id}'`).toBe(true);
      const reset = await chiama(() =>
        resetRotta(richiesta(`${url}/reset`, { method: 'POST', body: { aperture: true, accettazione: true } }), parametri({ id }))
      );
      expect(e4xx(reset), `reset '${id}'`).toBe(true);
    }
    expect(await fotografia()).toEqual(prima);
    const [uno] = await sql`SELECT stato, accettato_nome FROM preventivi WHERE id = 1`;
    expect(uno).toEqual({ stato: 'accettato', accettato_nome: 'Ada' });
  });

  it('R41 #29 PATCH /api/preventivi/[id] con null in tranches_stato, lavoro_inizio o lavoro_fine vale «non passato»: 200 e il campo non cambia (S17)', async () => {
    const P = await nuovoPreventivo();
    const TRANCHES = [
      { percentuale: 50, pagato: true },
      { percentuale: 50, pagato: false },
    ];
    await sql`UPDATE preventivi SET tranches_stato = ${JSON.stringify(TRANCHES)}::jsonb, lavoro_inizio = '2027-01-10', lavoro_fine = '2027-02-10' WHERE id = ${P.id}`;
    sessione.valore = ADMIN;
    for (const campo of ['tranches_stato', 'lavoro_inizio', 'lavoro_fine']) {
      const r = await chiama(() =>
        modificaPreventivoRotta(richiesta(`${APP}/api/preventivi/${P.id}`, { method: 'PATCH', body: { [campo]: null } }), parametri({ id: String(P.id) }))
      );
      expect(r?.status, campo).toBe(200);
      const [riga] = await sql`SELECT stato, tranches_stato, to_char(lavoro_inizio, 'YYYY-MM-DD') AS li, to_char(lavoro_fine, 'YYYY-MM-DD') AS lf
        FROM preventivi WHERE id = ${P.id}`;
      expect(riga, campo).toEqual({ stato: 'inviato', tranches_stato: TRANCHES, li: '2027-01-10', lf: '2027-02-10' });
    }
  });

  it('R41 #30 corpo non JSON a POST /api/clienti/[id]/fatture e a POST /api/clienti/[id]/merge: 4xx (non un\'eccezione) e nulla cambia (casi clienti 1 e 4)', async () => {
    const A = await nuovoCliente();
    const B = await nuovoCliente();
    sessione.valore = ADMIN;
    const prima = await fotografia();
    const casi: [string, () => Promise<Response>][] = [
      [
        'POST fatture della scheda',
        () => aggiungiFatturaScheda(richiesta(`${APP}/api/clienti/${A.id}/fatture`, { method: 'POST', body: 'non json' }), parametri({ id: String(A.id) })),
      ],
      ['merge', () => unisciSchede(richiesta(`${APP}/api/clienti/${A.id}/merge`, { method: 'POST', body: 'non json' }), parametri({ id: String(A.id) }))],
    ];
    for (const [nome, f] of casi) {
      const r = await chiama(f);
      expect(e4xx(r), nome).toBe(true);
    }
    expect(await fotografia()).toEqual(prima);
    expect((await sql`SELECT COUNT(*)::int AS n FROM clienti WHERE id IN (${A.id}, ${B.id})`)[0].n).toBe(2);
  });

  it('R41 #31 con dati validi PATCH e DELETE /api/clienti/[id]/fatture e PATCH e DELETE /api/fatture/[id] rispondono esattamente { ok: true } (caso clienti 13)', async () => {
    const A = await nuovoCliente();
    const F1 = await nuovaFattura(A.id);
    const F2 = await nuovaFattura(A.id);
    const F3 = await nuovaFattura(A.id);
    const F4 = await nuovaFattura(A.id);
    sessione.valore = ADMIN;

    const r1 = await chiama(() =>
      statoFatturaScheda(
        richiesta(`${APP}/api/clienti/${A.id}/fatture`, { method: 'PATCH', body: { fattura_id: F1.id, stato: 'pagata', pagata_il: '2026-11-30' } }),
        parametri({ id: String(A.id) })
      )
    );
    expect(r1?.status).toBe(200);
    expect(await r1!.json()).toEqual({ ok: true });
    expect((await sql`SELECT stato FROM fatture WHERE id = ${F1.id}`)[0].stato).toBe('pagata');

    const r2 = await chiama(() =>
      togliFatturaScheda(
        richiesta(`${APP}/api/clienti/${A.id}/fatture`, { method: 'DELETE', body: { fattura_id: F2.id } }),
        parametri({ id: String(A.id) })
      )
    );
    expect(r2?.status).toBe(200);
    expect(await r2!.json()).toEqual({ ok: true });
    expect((await sql`SELECT COUNT(*)::int AS n FROM fatture WHERE id = ${F2.id}`)[0].n).toBe(0);

    const r3 = await chiama(() =>
      modificaFattura(richiesta(`${APP}/api/fatture/${F3.id}`, { method: 'PATCH', body: { con_logo: false } }), parametri({ id: String(F3.id) }))
    );
    expect(r3?.status).toBe(200);
    expect(await r3!.json()).toEqual({ ok: true });
    expect((await sql`SELECT con_logo FROM fatture WHERE id = ${F3.id}`)[0].con_logo).toBe(false);

    const r4 = await chiama(() => eliminaFattura(richiesta(`${APP}/api/fatture/${F4.id}`, { method: 'DELETE' }), parametri({ id: String(F4.id) })));
    expect(r4?.status).toBe(200);
    expect(await r4!.json()).toEqual({ ok: true });
    expect((await sql`SELECT COUNT(*)::int AS n FROM fatture WHERE id = ${F4.id}`)[0].n).toBe(0);
  });

  it('R41 #32 intervento con il carattere nullo nella descrizione (POST /api/clienti/[id]/canone): risposta di errore senza testo del database e nulla cambia (caso clienti 14)', async () => {
    const A = await nuovoCliente();
    sessione.valore = ADMIN;
    const prima = await fotografia();
    await erroreSenzaTestoDb('intervento con \\u0000', () =>
      canoneRotta(
        richiesta(`${APP}/api/clienti/${A.id}/canone`, {
          method: 'POST',
          body: { azione: 'intervento', data: '2026-11-20', ore: '1:00', descrizione: 'a\u0000b' },
        }),
        parametri({ id: String(A.id) })
      )
    );
    expect(await fotografia()).toEqual(prima);
  });

  it('R41 #33 POST /api/clienti/[id]/invita su una scheda col portale spento: 200 { url } con CLIENT_URL/entra?token=, portale attivo, e il link apre una sessione (caso clienti 37)', async () => {
    const [C] = await sql`INSERT INTO clienti (nome, email, portale_attivo) VALUES (${uid('Invitato ')}, ${uid('inv') + '@esempio.test'}, false) RETURNING *`;
    sessione.valore = ADMIN;
    const r = await chiama(() => invitaRotta(richiesta(`${APP}/api/clienti/${C.id}/invita`, { method: 'POST' }), parametri({ id: String(C.id) })));
    expect(r?.status).toBe(200);
    const corpo = await r!.json();
    expect(Object.keys(corpo)).toEqual(['url']);
    const INIZIO = 'https://area.esempio.test/entra?token=';
    expect(String(corpo.url).startsWith(INIZIO), corpo.url).toBe(true);
    expect(String(corpo.url).length).toBeGreaterThan(INIZIO.length);
    expect((await sql`SELECT portale_attivo FROM clienti WHERE id = ${C.id}`)[0].portale_attivo).toBe(true);

    sessione.valore = null;
    const aperto = await chiama(() => entra(richiesta(corpo.url, { headers: { host: 'area.esempio.test' } })));
    expect(aperto).not.toBe(null);
    const valore = cookieDi(aperto!);
    expect(valore).not.toBe('');
    expect(await clienteDallaRichiesta(richiesta('https://area.esempio.test/portale', { cookie: `${CLIENT_COOKIE}=${valore}` }))).toBe(C.id);
  });
});
