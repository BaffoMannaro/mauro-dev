// Visibili · R5 · Solo Mauro riapre: il reset admin rimette a inviato, senza admin è rifiutato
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
import { inserisciPreventivo } from '@/lib/preventivi';
import { CLIENT_COOKIE, createSessionToken } from '@/lib/client-auth';
import { POST as accettaPubblico } from '@/app/api/p/[token]/accetta/route';
import { POST as accettaPortale } from '@/app/api/portale/accetta/route';
import { POST as rifiutaPortale } from '@/app/api/portale/rifiuta/route';
import { POST as resetAdmin } from '@/app/api/preventivi/[id]/reset/route';

type Riga = Record<string, any>;
const sql = dbSql as unknown as Sql;

// ── Aiuti ──
const SITO = 'https://sito.esempio.test';
const AREA = 'https://area.esempio.test';
const APP = 'https://app.esempio.test';
const ADMIN = { user: { email: 'admin@esempio.test' }, expires: '2099-01-01T00:00:00.000Z' };
const FIRMATARIO = { nome: 'Ugo', cognome: 'Firmatario', email: 'firmatario@esempio.test' };

const finisci = async () => {
  while (pendenti.length) await pendenti.shift();
};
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
let contatore = 0;
const uid = (p: string) => `${p}${++contatore}${Math.random().toString(36).slice(2, 8)}`;
const giorno = (d: number) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);
const recente = (v: unknown) => v instanceof Date && Math.abs(v.getTime() - Date.now()) < 10 * 60 * 1000;
async function nuovaScheda() {
  const nome = uid('scheda');
  const [c] = await sql`INSERT INTO clienti (nome, email, portale_attivo) VALUES (${nome}, ${nome + '@esempio.test'}, true) RETURNING *`;
  return c as Riga;
}
async function leggi(id: number) {
  const [r] = await sql`SELECT * FROM preventivi WHERE id = ${id}`;
  return r as Riga;
}
async function nuovoPreventivo(clienteId: number | null, o: { scadenza?: string | null } = {}) {
  const p = (await inserisciPreventivo({
    cliente: { nome: 'Cliente Finto', email: `${uid('prev')}@esempio.test` },
    oggetto: uid('Lavoro di prova '),
    voci: [{ descrizione: 'Sviluppo', quantita: 1, prezzo: 1000 }],
    scadenza: giorno(10),
  })) as Riga;
  const scadenza = o.scadenza === undefined ? giorno(10) : o.scadenza;
  await sql`UPDATE preventivi SET cliente_id = ${clienteId}, scadenza = ${scadenza} WHERE id = ${p.id}`;
  return leggi(p.id);
}
const cookieSessione = async (id: number) => `${CLIENT_COOKIE}=${await createSessionToken(id)}`;
async function accettaLink(token: string, corpo: unknown = FIRMATARIO) {
  const r = await accettaPubblico(
    richiesta(`${SITO}/api/p/${token}/accetta`, { method: 'POST', body: corpo, headers: { 'x-forwarded-for': '203.0.113.7' } }),
    parametri({ token })
  );
  await finisci();
  return r;
}
async function accettaDaPortale(clienteId: number, preventivoId: number) {
  const r = await accettaPortale(
    richiesta(`${AREA}/api/portale/accetta`, { method: 'POST', body: { preventivo_id: preventivoId }, cookie: await cookieSessione(clienteId) })
  );
  await finisci();
  return r;
}
async function rifiutaDaPortale(clienteId: number, preventivoId: number) {
  const r = await rifiutaPortale(
    richiesta(`${AREA}/api/portale/rifiuta`, { method: 'POST', body: { preventivo_id: preventivoId }, cookie: await cookieSessione(clienteId) })
  );
  await finisci();
  return r;
}
async function reset(id: number, admin = true) {
  sessione.valore = admin ? ADMIN : null;
  try {
    const r = await resetAdmin(
      richiesta(`${APP}/api/preventivi/${id}/reset`, { method: 'POST', body: { accettazione: true } }),
      parametri({ id: String(id) })
    );
    await finisci();
    return r;
  } finally {
    sessione.valore = null;
  }
}

/** Reset con un corpo a scelta, con sessione admin. */
async function resetCon(id: number, body: unknown) {
  sessione.valore = ADMIN;
  try {
    const r = await resetAdmin(richiesta(`${APP}/api/preventivi/${id}/reset`, { method: 'POST', body }), parametri({ id: String(id) }));
    await finisci();
    return r;
  } finally {
    sessione.valore = null;
  }
}
/** Oggi sul calendario di Roma, 'AAAA-MM-GG'. */
const oggiRoma = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
/** Data 'AAAA-MM-GG' spostata di n giorni di calendario. */
const piuGiorni = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
async function scadenzaTesto(id: number) {
  const [r] = await sql`SELECT scadenza::text AS s FROM preventivi WHERE id = ${id}`;
  return (r as Riga).s as string | null;
}

beforeAll(async () => {
  await setup();
  await ensureCanoneSchema();
  await ensureVisiteSchema();
  await ensureTardivaSchema();
  await ensureConfermaSchema();
}, 60000);
beforeEach(() => {
  sessione.valore = null;
  rete = fetchFinto();
  vi.stubGlobal('fetch', rete.f);
});
afterEach(async () => {
  await finisci();
});

describe('R5 · solo Mauro riapre', () => {
  it('R5 #1 accettato, reset admin: torna inviato e dal link si può accettare di nuovo con un nuovo firmatario', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    expect((await accettaLink(p.token)).status).toBe(200);

    const r = await reset(p.id);
    expect(r.status).toBe(200);
    expect((await leggi(p.id)).stato).toBe('inviato');

    const di_nuovo = await accettaLink(p.token, { nome: 'Nuova', cognome: 'Firmataria', email: 'nuova@esempio.test' });
    expect(di_nuovo.status).toBe(200);
    const dopo = await leggi(p.id);
    expect(dopo.stato).toBe('accettato');
    expect(dopo.accettato_nome).toBe('Nuova');
    expect(dopo.accettato_email).toBe('nuova@esempio.test');
  });

  it('R5 #2 rifiutato, reset admin: torna inviato e il cliente può rifiutarlo di nuovo dal portale', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);
    expect((await rifiutaDaPortale(A.id, p.id)).status).toBe(200);

    expect((await reset(p.id)).status).toBe(200);
    expect((await leggi(p.id)).stato).toBe('inviato');

    expect((await rifiutaDaPortale(A.id, p.id)).status).toBe(200);
    expect((await leggi(p.id)).stato).toBe('rifiutato');
  });

  it('R5 #3 senza sessione admin il reset è rifiutato (401) e il preventivo resta accettato', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    expect((await accettaLink(p.token)).status).toBe(200);
    const prima = await leggi(p.id);

    const r = await reset(p.id, false);

    expect(r.status).toBe(401);
    const dopo = await leggi(p.id);
    expect(dopo.stato).toBe('accettato');
    expect(dopo.accettato_at).toEqual(prima.accettato_at);
    expect(dopo.accettato_nome).toBe('Ugo');
  });

  it('R5 #4 rifiutato, reset admin: il cliente della scheda accetta dal portale con una nuova data', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);
    expect((await rifiutaDaPortale(A.id, p.id)).status).toBe(200);
    expect((await reset(p.id)).status).toBe(200);

    expect((await accettaDaPortale(A.id, p.id)).status).toBe(200);
    const dopo = await leggi(p.id);
    expect(dopo.stato).toBe('accettato');
    expect(recente(dopo.accettato_at)).toBe(true);
  });

  it('R5 #13 il reset sposta la scadenza (oggi + durata originale): con la vecchia scadenza passata il cliente può accettare di nuovo', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    // creato 20 giorni fa a mezzogiorno UTC, scadenza 5 giorni fa: durata originale 15 giorni
    await sql`UPDATE preventivi SET created_at = ${`${giorno(-20)}T12:00:00Z`}::timestamptz, scadenza = ${giorno(-5)},
      stato = 'accettato', accettato_at = NOW() - interval '8 days', accettato_nome = 'Vecchio', accettato_email = 'vecchio@esempio.test'
      WHERE id = ${p.id}`;
    const attesa = piuGiorni(oggiRoma(), 15);

    const r = await reset(p.id);

    expect(r.status).toBe(200);
    const corpo = (await r.json()) as Riga;
    expect(corpo.nuova_scadenza).toBe(attesa); // formato 'AAAA-MM-GG' (risposta F10)
    expect(await scadenzaTesto(p.id)).toBe(attesa);
    expect((await leggi(p.id)).stato).toBe('inviato');

    const di_nuovo = await accettaLink(p.token);
    expect(di_nuovo.status).toBe(200);
    expect((await leggi(p.id)).stato).toBe('accettato');
  });

  it('R5 #14 il reset cancella la data di accettazione, i dati del firmatario, IP, browser e lo stato della conferma', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    expect((await accettaLink(p.token)).status).toBe(200);
    const prima = await leggi(p.id);
    expect(prima.accettato_nome).toBe('Ugo');
    await sql`UPDATE preventivi SET accettato_ip = '203.0.113.7', accettato_ua = 'Mozilla/5.0 (Macintosh) Chrome/130',
      conferma_email_at = NOW(), conferma_email_errore = 'errore finto' WHERE id = ${p.id}`;

    expect((await resetCon(p.id, { accettazione: true })).status).toBe(200);

    const dopo = await leggi(p.id);
    expect(dopo.stato).toBe('inviato');
    expect(dopo.accettato_at).toBeNull();
    expect(dopo.accettato_nome).toBeNull();
    expect(dopo.accettato_cognome).toBeNull();
    expect(dopo.accettato_email).toBeNull();
    expect(dopo.rifiutato_at).toBeNull();
    // risposta G4
    expect(dopo.accettato_ip).toBeNull();
    expect(dopo.accettato_ua).toBeNull();
    expect(dopo.conferma_email_at).toBeNull();
    expect(dopo.conferma_email_errore).toBeNull();
  });

  it('R5 #23 reset con solo { aperture: true }: aperture_cancellate è il numero esatto (3) e la scadenza resta com\'era', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    // creato 20 giorni fa, scade fra 5: se la scadenza venisse spostata diventerebbe oggi + 15 (durata 25 tagliata, P1)
    await sql`UPDATE preventivi SET created_at = ${`${giorno(-20)}T12:00:00Z`}::timestamptz, scadenza = ${giorno(5)} WHERE id = ${p.id}`;
    expect((await accettaLink(p.token)).status).toBe(200);
    await sql`INSERT INTO preventivi_visite (preventivo_id, visita_id)
      VALUES (${p.id}, ${uid('vis-')}), (${p.id}, ${uid('vis-')}), (${p.id}, ${uid('vis-')})`;

    const r = await resetCon(p.id, { aperture: true });

    expect(r.status).toBe(200);
    const corpo = (await r.json()) as Riga;
    expect(corpo.aperture_cancellate).toBe(3);
    expect(corpo.accettazione_azzerata).toBe(false); // risposta G5
    expect(corpo.nuova_scadenza).toBeNull(); // risposta G5
    expect(await scadenzaTesto(p.id)).toBe(giorno(5));
    expect((await leggi(p.id)).stato).toBe('accettato');
  });
});
