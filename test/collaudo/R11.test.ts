// Visibili · R11 · Scadenza del link: 30 giorni dopo la chiusura il link pubblico smette di funzionare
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
vi.mock('@/components/PreventivoCliente', () => ({ default: function PreventivoCliente() { return null; } }));

import dbSql from '@/lib/db';
import { GET as setup } from '@/app/api/setup/route';
import { ensureCanoneSchema } from '@/lib/canone';
import { ensureVisiteSchema } from '@/lib/visite';
import { ensureTardivaSchema } from '@/lib/tardiva';
import { ensureConfermaSchema } from '@/lib/email-accettazione';
import { inserisciPreventivo } from '@/lib/preventivi';
import { POST as accettaPubblico } from '@/app/api/p/[token]/accetta/route';
import { POST as resetAdmin } from '@/app/api/preventivi/[id]/reset/route';
import PreventivoPage from '@/app/p/[token]/page';

type Riga = Record<string, any>;
const sql = dbSql as unknown as Sql;

// ── Aiuti ──
const SITO = 'https://sito.esempio.test';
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
    chiamate.push({ url, body: init?.body });
    if (url.startsWith('https://api.resend.com/')) return Response.json({ id: `em_${chiamate.length}` });
    if (url.startsWith('https://api.pdfshift.io/')) return new Response(new Uint8Array([37, 80, 68, 70]), { status: 200 });
    return new Response('non trovato', { status: 404 });
  };
  return { f, chiamate };
}
let rete = fetchFinto();
const nonTrovata = (e: unknown) => (e as { digest?: string } | null)?.digest?.startsWith('NEXT_HTTP_ERROR_FALLBACK;404') === true;
let contatore = 0;
const uid = (p: string) => `${p}${++contatore}${Math.random().toString(36).slice(2, 8)}`;
const giorno = (d: number) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);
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
/** Chiude il preventivo con una data di chiusura di `giorniFa` giorni fa. */
async function chiudi(id: number, stato: 'accettato' | 'rifiutato', giorniFa: number) {
  if (stato === 'accettato')
    await sql`UPDATE preventivi SET stato = 'accettato', accettato_at = NOW() - ${giorniFa}::int * interval '1 day',
      accettato_nome = 'Ugo', accettato_cognome = 'Firmatario', accettato_email = 'firmatario@esempio.test' WHERE id = ${id}`;
  else await sql`UPDATE preventivi SET stato = 'rifiutato', rifiutato_at = NOW() - ${giorniFa}::int * interval '1 day' WHERE id = ${id}`;
}
/** Chiude il preventivo con una data di chiusura di `minutiFa` minuti fa (30 giorni = 43200 minuti). */
async function chiudiMinuti(id: number, stato: 'accettato' | 'rifiutato', minutiFa: number) {
  if (stato === 'accettato')
    await sql`UPDATE preventivi SET stato = 'accettato', accettato_at = NOW() - ${minutiFa}::int * interval '1 minute',
      accettato_nome = 'Ugo', accettato_cognome = 'Firmatario', accettato_email = 'firmatario@esempio.test' WHERE id = ${id}`;
  else await sql`UPDATE preventivi SET stato = 'rifiutato', rifiutato_at = NOW() - ${minutiFa}::int * interval '1 minute' WHERE id = ${id}`;
}
/** Archivia il preventivo con l'ultima modifica di stato (`updated_at`) di `giorniFa` × 24 ore fa. */
async function archivia(id: number, giorniFa: number) {
  await sql`UPDATE preventivi SET stato = 'archiviato', updated_at = NOW() - ${giorniFa * 24}::int * interval '1 hour' WHERE id = ${id}`;
}
async function apri(token: string): Promise<{ trovata: boolean; props: Riga | null }> {
  try {
    const el = (await PreventivoPage({ params: Promise.resolve({ token }), searchParams: Promise.resolve({}) })) as { props: Riga };
    await finisci();
    return { trovata: true, props: el.props };
  } catch (e) {
    await finisci();
    if (nonTrovata(e)) return { trovata: false, props: null };
    throw e;
  }
}
async function accettaLink(token: string, corpo: unknown = FIRMATARIO) {
  const r = await accettaPubblico(richiesta(`${SITO}/api/p/${token}/accetta`, { method: 'POST', body: corpo }), parametri({ token }));
  await finisci();
  return r;
}
async function reset(id: number) {
  sessione.valore = ADMIN;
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

describe('R11 · scadenza del link', () => {
  it('R11 #1 accettato 29 giorni fa: la pagina si apre e mostra il preventivo accettato', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    await chiudi(p.id, 'accettato', 29);

    const v = await apri(p.token);

    expect(v.trovata).toBe(true);
    expect(v.props!.preventivo.id).toBe(p.id);
    expect(v.props!.preventivo.stato).toBe('accettato');
  });

  it('R11 #2 accettato 31 giorni fa: la pagina non si apre (non trovata)', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    await chiudi(p.id, 'accettato', 31);

    const v = await apri(p.token);

    expect(v.trovata).toBe(false);
  });

  it('R11 #3 rifiutato 31 giorni fa e poi reset dell\'admin: la pagina si apre di nuovo', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    await chiudi(p.id, 'rifiutato', 31);
    expect((await apri(p.token)).trovata).toBe(false);

    expect((await reset(p.id)).status).toBe(200);

    const v = await apri(p.token);
    expect(v.trovata).toBe(true);
    expect(v.props!.preventivo.stato).toBe('inviato');
  });

  it('R11 #4 accettato 31 giorni fa: la rotta di accettazione risponde come per un token inesistente', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    await chiudi(p.id, 'accettato', 31);
    const prima = await leggi(p.id);

    const conToken = await accettaLink(p.token);
    const inesistente = await accettaLink(uid('token-mai-esistito-'));

    expect(conToken.status).toBe(inesistente.status);
    expect(await conToken.json()).toEqual(await inesistente.json());
    expect(await leggi(p.id)).toEqual(prima);
  });

  it('R11 #15 accettato 30 giorni meno 5 minuti fa (30 × 24 ore non ancora passate): la pagina si apre', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    await chiudiMinuti(p.id, 'accettato', 43200 - 5);

    const v = await apri(p.token);

    expect(v.trovata).toBe(true);
    expect(v.props!.preventivo.id).toBe(p.id);
  });

  it('R11 #16 accettato 30 giorni più 5 minuti fa (30 × 24 ore passate): la pagina non si apre', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    await chiudiMinuti(p.id, 'accettato', 43200 + 5);

    expect((await apri(p.token)).trovata).toBe(false);
  });

  it('R11 #17 archiviato 31 giorni fa (ultima modifica di stato): la pagina non si apre; archiviato 29 giorni fa: si apre', async () => {
    const vecchio = await nuovoPreventivo((await nuovaScheda()).id);
    const recente = await nuovoPreventivo((await nuovaScheda()).id);
    await archivia(vecchio.id, 31);
    await archivia(recente.id, 29);

    expect((await apri(vecchio.token)).trovata).toBe(false);
    const v = await apri(recente.token);
    expect(v.trovata).toBe(true);
    expect(v.props!.preventivo.stato).toBe('archiviato');
  });
});
