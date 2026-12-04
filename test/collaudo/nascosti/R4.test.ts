// Nascosti · R4 · Chiuso resta chiuso: doppio rifiuto, chiusi da tempo, chiusi e scaduti, tentativi in serie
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

type Riga = Record<string, any>;
const sql = dbSql as unknown as Sql;

// ── Aiuti ──
const SITO = 'https://sito.esempio.test';
const AREA = 'https://area.esempio.test';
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
const email = () => rete.chiamate.filter((c) => c.url === 'https://api.resend.com/emails');
const azzeraRete = () => {
  rete = fetchFinto();
  vi.stubGlobal('fetch', rete.f);
};
let contatore = 0;
const uid = (p: string) => `${p}${++contatore}${Math.random().toString(36).slice(2, 8)}`;
const giorno = (d: number) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);
function rifiutata(r: Response | null) {
  expect(r?.status ?? 0).toBeGreaterThanOrEqual(400);
  expect(r?.status ?? 0).toBeLessThan(500);
}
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
const firma = (r: Riga) => ({
  stato: r.stato,
  accettato_at: r.accettato_at,
  accettato_nome: r.accettato_nome,
  accettato_cognome: r.accettato_cognome,
  accettato_email: r.accettato_email,
  accettato_ip: r.accettato_ip,
  accettato_ua: r.accettato_ua,
  rifiutato_at: r.rifiutato_at,
});
const cookieSessione = async (id: number) => `${CLIENT_COOKIE}=${await createSessionToken(id)}`;
async function accettaLink(token: string, corpo: unknown = FIRMATARIO) {
  const r = await accettaPubblico(
    richiesta(`${SITO}/api/p/${token}/accetta`, { method: 'POST', body: corpo, headers: { 'x-forwarded-for': '198.51.100.4' } }),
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

beforeAll(async () => {
  await setup();
  await ensureCanoneSchema();
  await ensureVisiteSchema();
  await ensureTardivaSchema();
  await ensureConfermaSchema();
}, 60000);
beforeEach(() => {
  sessione.valore = null;
  azzeraRete();
});
afterEach(async () => {
  await finisci();
});

describe('R4 · chiuso resta chiuso (casi nascosti)', () => {
  it('R4 #5 rifiutato, secondo rifiuto dal portale: errore, la data del rifiuto non cambia', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);
    await sql`UPDATE preventivi SET stato = 'rifiutato', rifiutato_at = NOW() - interval '3 days' WHERE id = ${p.id}`;
    const prima = firma(await leggi(p.id));
    rifiutata(await rifiutaDaPortale(A.id, p.id));
    expect(firma(await leggi(p.id))).toEqual(prima);
    expect(email().length).toBe(0);
  });

  it('R4 #6 rifiutato, accettazione dal portale: errore, nessuna data di accettazione', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);
    await sql`UPDATE preventivi SET stato = 'rifiutato', rifiutato_at = NOW() - interval '1 day' WHERE id = ${p.id}`;
    const prima = firma(await leggi(p.id));
    rifiutata(await accettaDaPortale(A.id, p.id));
    const dopo = firma(await leggi(p.id));
    expect(dopo).toEqual(prima);
    expect(dopo.accettato_at).toBeNull();
    expect(email().length).toBe(0);
  });

  it('R4 #7 accettato e nel frattempo oltre la scadenza: dal link errore, nulla cambia', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);
    expect((await accettaLink(p.token)).status).toBe(200);
    await sql`UPDATE preventivi SET scadenza = ${giorno(-5)} WHERE id = ${p.id}`;
    const prima = firma(await leggi(p.id));
    azzeraRete();
    rifiutata(await accettaLink(p.token, { nome: 'Dopo', cognome: 'Scadenza', email: 'dopo@esempio.test' }));
    expect(firma(await leggi(p.id))).toEqual(prima);
    expect(email().length).toBe(0);
  });

  it('R4 #8 accettato 29 giorni fa (link ancora aperto): una nuova accettazione dal link è un errore e non cambia il firmatario', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    await sql`UPDATE preventivi SET stato = 'accettato', accettato_at = NOW() - interval '29 days',
      accettato_nome = 'Primo', accettato_cognome = 'Firmatario', accettato_email = 'primo@esempio.test' WHERE id = ${p.id}`;
    const prima = firma(await leggi(p.id));
    rifiutata(await accettaLink(p.token, { nome: 'Nuovo', cognome: 'Firmatario', email: 'nuovo@esempio.test' }));
    const dopo = firma(await leggi(p.id));
    expect(dopo).toEqual(prima);
    expect(dopo.accettato_email).toBe('primo@esempio.test');
    expect(email().length).toBe(0);
  });

  it('R4 #9 accettato dal portale, poi qualcuno prova dal link lasciando nome ed email: il firmatario non viene scritto', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);
    expect((await accettaDaPortale(A.id, p.id)).status).toBe(200);
    const prima = firma(await leggi(p.id));
    azzeraRete();
    rifiutata(await accettaLink(p.token, { nome: 'Estraneo', cognome: 'Col Link', email: 'estraneo@esempio.test' }));
    const dopo = firma(await leggi(p.id));
    expect(dopo).toEqual(prima);
    expect(dopo.accettato_email).not.toBe('estraneo@esempio.test');
    expect(email().length).toBe(0);
  });

  it('R4 #10 accettato: link, accetta dal portale, rifiuta dal portale, di nuovo link: quattro errori e zero email', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);
    expect((await accettaLink(p.token)).status).toBe(200);
    const prima = firma(await leggi(p.id));
    azzeraRete();
    rifiutata(await accettaLink(p.token));
    rifiutata(await accettaDaPortale(A.id, p.id));
    rifiutata(await rifiutaDaPortale(A.id, p.id));
    rifiutata(await accettaLink(p.token, { nome: 'Ultimo', cognome: 'Tentativo', email: 'ultimo@esempio.test' }));
    expect(firma(await leggi(p.id))).toEqual(prima);
    expect(email().length).toBe(0);
  });

  it('R4 #11 rifiutato con scadenza ancora futura: dal link non si accetta (chiuso conta più della scadenza)', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id, { scadenza: giorno(20) });
    expect((await rifiutaDaPortale(A.id, p.id)).status).toBe(200);
    const prima = firma(await leggi(p.id));
    azzeraRete();
    rifiutata(await accettaLink(p.token));
    expect(firma(await leggi(p.id))).toEqual(prima);
    expect(email().length).toBe(0);
  });

  it('R4 #13 archiviato oggi con scadenza futura: dal link non si accetta, il firmatario non viene scritto', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id, { scadenza: giorno(30) });
    await sql`UPDATE preventivi SET stato = 'archiviato', updated_at = NOW() WHERE id = ${p.id}`;
    const prima = firma(await leggi(p.id));
    rifiutata(await accettaLink(p.token, { nome: 'Archivio', cognome: 'Tentativo', email: 'archivio@esempio.test' }));
    const dopo = firma(await leggi(p.id));
    expect(dopo).toEqual(prima);
    expect(dopo.stato).toBe('archiviato');
    expect(dopo.accettato_nome).toBeNull();
    expect(dopo.accettato_email).toBeNull();
    expect(email().length).toBe(0);
  });

  it('R4 #14 archiviato senza scadenza (non scade mai): dal portale non si accetta né si rifiuta', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id, { scadenza: null });
    await sql`UPDATE preventivi SET stato = 'archiviato', updated_at = NOW() - interval '1 day' WHERE id = ${p.id}`;
    const prima = firma(await leggi(p.id));
    rifiutata(await rifiutaDaPortale(A.id, p.id));
    rifiutata(await accettaDaPortale(A.id, p.id));
    const dopo = firma(await leggi(p.id));
    expect(dopo).toEqual(prima);
    expect(dopo.stato).toBe('archiviato');
    expect(dopo.rifiutato_at).toBeNull();
    expect(dopo.accettato_at).toBeNull();
    expect(email().length).toBe(0);
  });

  it('R4 #15 archiviato dopo un\'accettazione: un nuovo tentativo dal link non tocca il firmatario di prima né lo stato', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);
    await sql`UPDATE preventivi SET stato = 'archiviato', updated_at = NOW() - interval '3 days',
      accettato_at = NOW() - interval '10 days', accettato_nome = 'Prima', accettato_cognome = 'Firma',
      accettato_email = 'prima.firma@esempio.test' WHERE id = ${p.id}`;
    const prima = firma(await leggi(p.id));
    rifiutata(await accettaLink(p.token, { nome: 'Dopo', cognome: 'Archivio', email: 'dopo.archivio@esempio.test' }));
    rifiutata(await accettaDaPortale(A.id, p.id));
    const dopo = firma(await leggi(p.id));
    expect(dopo).toEqual(prima);
    expect(dopo.stato).toBe('archiviato');
    expect(dopo.accettato_email).toBe('prima.firma@esempio.test');
    expect(email().length).toBe(0);
  });
});
