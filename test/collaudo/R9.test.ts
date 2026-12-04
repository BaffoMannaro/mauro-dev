// Visibili · R9 · Stato valido: la modifica admin con uno stato non ammesso è rifiutata e non cambia nulla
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
import { PATCH as modificaPreventivo } from '@/app/api/preventivi/[id]/route';

type Riga = Record<string, any>;
const sql = dbSql as unknown as Sql;

// ── Aiuti ──
const APP = 'https://app.esempio.test';
const ADMIN = { user: { email: 'admin@esempio.test' }, expires: '2099-01-01T00:00:00.000Z' };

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
    chiamate.push({ url, body: init?.body });
    if (url.startsWith('https://api.resend.com/')) return Response.json({ id: `em_${chiamate.length}` });
    if (url.startsWith('https://api.pdfshift.io/')) return new Response(new Uint8Array([37, 80, 68, 70]), { status: 200 });
    return new Response('non trovato', { status: 404 });
  };
  return { f, chiamate };
}
let rete = fetchFinto();
const quanteEmail = () => rete.chiamate.filter((c) => c.url.startsWith('https://api.resend.com/')).length;
const recente = (v: unknown) => v instanceof Date && Math.abs(v.getTime() - Date.now()) < 10 * 60 * 1000;
let contatore = 0;
const uid = (p: string) => `${p}${++contatore}${Math.random().toString(36).slice(2, 8)}`;
const giorno = (d: number) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);
function rifiutata(r: Response | null) {
  expect(r?.status ?? 0).toBeGreaterThanOrEqual(400);
  expect(r?.status ?? 0).toBeLessThan(500);
}
async function leggi(id: number) {
  const [r] = await sql`SELECT * FROM preventivi WHERE id = ${id}`;
  return r as Riga;
}
async function nuovoPreventivo() {
  const p = (await inserisciPreventivo({
    cliente: { nome: 'Cliente Finto', email: `${uid('prev')}@esempio.test` },
    oggetto: uid('Lavoro di prova '),
    voci: [{ descrizione: 'Sviluppo', quantita: 1, prezzo: 1000 }],
    scadenza: giorno(10),
  })) as Riga;
  return leggi(p.id);
}
/** Oggi sul calendario di Roma, 'AAAA-MM-GG'. */
const oggiRoma = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
/** Data 'AAAA-MM-GG' spostata di n giorni di calendario. */
const piuGiorni = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
async function scadenzaTesto(id: number) {
  const [r] = await sql`SELECT scadenza::text AS s FROM preventivi WHERE id = ${id}`;
  return (r as Riga).s as string | null;
}
async function modifica(id: number, body: unknown) {
  sessione.valore = ADMIN;
  try {
    const r = await modificaPreventivo(richiesta(`${APP}/api/preventivi/${id}`, { method: 'PATCH', body }), parametri({ id: String(id) })).catch(
      () => null
    );
    await finisci();
    return r;
  } finally {
    sessione.valore = null;
  }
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

describe('R9 · stato valido', () => {
  it('R9 #1 modifica admin con stato «pippo»: rifiutata e la riga non cambia', async () => {
    const p = await nuovoPreventivo();
    const prima = await leggi(p.id);

    rifiutata(await modifica(p.id, { stato: 'pippo' }));

    expect(await leggi(p.id)).toEqual(prima);
  });

  it('R9 #2 modifica admin con uno stato ammesso («archiviato»): riesce e lo stato è quello', async () => {
    const p = await nuovoPreventivo();

    const r = await modifica(p.id, { stato: 'archiviato' });

    expect(r?.status).toBe(200);
    expect((await leggi(p.id)).stato).toBe('archiviato');
  });

  it('R9 #3 modifica admin con stato vuoto «»: rifiutata, resta inviato', async () => {
    const p = await nuovoPreventivo();
    const prima = await leggi(p.id);

    rifiutata(await modifica(p.id, { stato: '' }));

    const dopo = await leggi(p.id);
    expect(dopo).toEqual(prima);
    expect(dopo.stato).toBe('inviato');
  });

  it('R9 #13 modifica admin con stato null: lo stato non cambia', async () => {
    const p = await nuovoPreventivo();
    expect((await modifica(p.id, { stato: 'archiviato' }))?.status).toBe(200);

    await modifica(p.id, { stato: null });

    expect((await leggi(p.id)).stato).toBe('archiviato');
  });

  it('R9 #14 Mauro mette a mano lo stato «accettato»: si scrive accettato_at e non parte nessuna email', async () => {
    const p = await nuovoPreventivo();
    expect(p.accettato_at).toBeNull();

    const r = await modifica(p.id, { stato: 'accettato' });

    expect(r?.status).toBe(200);
    const dopo = await leggi(p.id);
    expect(dopo.stato).toBe('accettato');
    expect(recente(dopo.accettato_at)).toBe(true);
    expect(quanteEmail()).toBe(0);
  });

  it('R9 #21 Mauro rimette a mano lo stato a «inviato» su un accettato: si cancellano le date e il firmatario, come nel reset', async () => {
    const p = await nuovoPreventivo();
    await sql`UPDATE preventivi SET stato = 'accettato', accettato_at = NOW() - interval '3 days',
      accettato_nome = 'Ugo', accettato_cognome = 'Firmatario', accettato_email = 'firmatario@esempio.test' WHERE id = ${p.id}`;

    const r = await modifica(p.id, { stato: 'inviato' });

    expect(r?.status).toBe(200);
    const dopo = await leggi(p.id);
    expect(dopo.stato).toBe('inviato');
    expect(dopo.accettato_at).toBeNull();
    expect(dopo.rifiutato_at).toBeNull();
    expect(dopo.accettato_nome).toBeNull();
    expect(dopo.accettato_cognome).toBeNull();
    expect(dopo.accettato_email).toBeNull();
    expect(quanteEmail()).toBe(0);
  });

  it('R9 #22 stato null insieme alle tranches: lo stato resta com\'è e le tranches si salvano', async () => {
    const p = await nuovoPreventivo();
    expect((await modifica(p.id, { stato: 'accettato' }))?.status).toBe(200);

    await modifica(p.id, { stato: null, tranches_stato: [{ percentuale: 30, pagato: true }, { percentuale: 70, pagato: false }] });

    const dopo = await leggi(p.id);
    expect(dopo.stato).toBe('accettato');
    expect(dopo.tranches_stato).toEqual([
      { percentuale: 30, pagato: true },
      { percentuale: 70, pagato: false },
    ]);
  });

  // Quarto giro (risposte G3 e G4).
  it('R9 #28 «inviato» rimesso a mano su un accettato scaduto: la scadenza si sposta a oggi (Roma) + durata originale (15 giorni) e si svuotano IP, browser e stato della conferma', async () => {
    const p = await nuovoPreventivo();
    // creato 20 giorni fa a mezzogiorno UTC, scadenza 5 giorni fa: durata originale 15 giorni
    await sql`UPDATE preventivi SET created_at = ${`${giorno(-20)}T12:00:00Z`}::timestamptz, scadenza = ${giorno(-5)},
      stato = 'accettato', accettato_at = NOW() - interval '8 days', accettato_nome = 'Ugo', accettato_email = 'firmatario@esempio.test',
      accettato_ip = '203.0.113.7', accettato_ua = 'Mozilla/5.0 (Macintosh) Chrome/130',
      conferma_email_at = NOW() - interval '8 days', conferma_email_errore = 'errore finto' WHERE id = ${p.id}`;
    const attesa = piuGiorni(oggiRoma(), 15);

    const r = await modifica(p.id, { stato: 'inviato' });

    expect(r?.status).toBe(200);
    expect(await scadenzaTesto(p.id)).toBe(attesa);
    const dopo = await leggi(p.id);
    expect(dopo.stato).toBe('inviato');
    expect(dopo.accettato_ip).toBeNull();
    expect(dopo.accettato_ua).toBeNull();
    expect(dopo.conferma_email_at).toBeNull();
    expect(dopo.conferma_email_errore).toBeNull();
    expect(quanteEmail()).toBe(0);
  });
});
