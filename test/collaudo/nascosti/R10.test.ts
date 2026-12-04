// Nascosti · R10 · Link lunghi: vecchi token dopo migrazioni, reset e modifiche, input identici, molti token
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
import { PATCH as modificaPreventivo } from '@/app/api/preventivi/[id]/route';
import { POST as creaPreventivo } from '@/app/api/preventivi/route';
import PreventivoPage from '@/app/p/[token]/page';

type Riga = Record<string, any>;
const sql = dbSql as unknown as Sql;

// ── Aiuti ──
const SITO = 'https://sito.esempio.test';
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
let contatore = 0;
const uid = (p: string) => `${p}${++contatore}${Math.random().toString(36).slice(2, 8)}`;
const giorno = (d: number) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);
const input = () => ({
  cliente: { nome: 'Cliente Finto', email: `${uid('prev')}@esempio.test` },
  oggetto: uid('Lavoro di prova '),
  voci: [{ descrizione: 'Sviluppo', quantita: 1, prezzo: 1000 }],
  scadenza: giorno(10),
});
async function preventivoVecchio(token: string) {
  const [p] = await sql`INSERT INTO preventivi (token, cliente_nome, cliente_email, oggetto, voci, totale, scadenza)
    VALUES (${token}, 'Cliente Vecchio', 'vecchio@esempio.test', 'Preventivo di prima', ${JSON.stringify([{ descrizione: 'Sito', quantita: 1, prezzo: 500 }])}::jsonb, 500, ${giorno(10)})
    RETURNING id`;
  return p.id as number;
}
const tokenDi = async (id: number) => (await sql`SELECT token FROM preventivi WHERE id = ${id}`)[0].token as string;
async function comeAdmin<T>(f: () => Promise<T>) {
  sessione.valore = ADMIN;
  try {
    const r = await f();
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

describe('R10 · link lunghi (casi nascosti)', () => {
  it('R10 #5 rilanciare la preparazione dello schema non cambia il token corto di un preventivo esistente', async () => {
    const id = await preventivoVecchio('k7x2');
    await setup();
    await ensureCanoneSchema();
    await ensureVisiteSchema();
    await ensureTardivaSchema();
    await ensureConfermaSchema();
    expect(await tokenDi(id)).toBe('k7x2');
  }, 60000);

  it('R10 #6 col vecchio token corto il link pubblico funziona ancora: si accetta', async () => {
    const token = uid('v');
    const id = await preventivoVecchio(token);
    const r = await accettaPubblico(
      richiesta(`${SITO}/api/p/${token}/accetta`, { method: 'POST', body: { nome: 'Ugo', cognome: 'Firmatario', email: 'firmatario@esempio.test' } }),
      parametri({ token })
    );
    await finisci();
    expect(r.status).toBe(200);
    expect(await tokenDi(id)).toBe(token);
  });

  it('R10 #7 reset admin e modifica admin non cambiano il token corto di un preventivo esistente', async () => {
    const token = uid('r');
    const id = await preventivoVecchio(token);
    await sql`UPDATE preventivi SET stato = 'accettato', accettato_at = NOW() WHERE id = ${id}`;
    await comeAdmin(() =>
      resetAdmin(richiesta(`${APP}/api/preventivi/${id}/reset`, { method: 'POST', body: { accettazione: true } }), parametri({ id: String(id) }))
    );
    await comeAdmin(() =>
      modificaPreventivo(richiesta(`${APP}/api/preventivi/${id}`, { method: 'PATCH', body: { stato: 'archiviato' } }), parametri({ id: String(id) }))
    );
    expect(await tokenDi(id)).toBe(token);
  });

  it('R10 #8 duecento preventivi nuovi: duecento token diversi, tutti di almeno 22 caratteri', async () => {
    const tokens: string[] = [];
    for (let i = 0; i < 200; i++) tokens.push(((await inserisciPreventivo(input())) as Riga).token);
    expect(new Set(tokens).size).toBe(200);
    expect(tokens.filter((t) => t.length < 22)).toEqual([]);
  }, 60000);

  it('R10 #9 due preventivi creati con lo stesso identico input hanno token diversi', async () => {
    const stesso = input();
    const a = (await inserisciPreventivo(stesso)) as Riga;
    const b = (await inserisciPreventivo(stesso)) as Riga;
    expect(a.id).not.toBe(b.id);
    expect(a.token).not.toBe(b.token);
    expect(a.token.length).toBeGreaterThanOrEqual(22);
    expect(b.token.length).toBeGreaterThanOrEqual(22);
  });

  it('R10 #10 con il token nuovo la pagina pubblica si apre e mostra quel preventivo', async () => {
    const p = (await inserisciPreventivo(input())) as Riga;
    const el = (await PreventivoPage({ params: Promise.resolve({ token: p.token }), searchParams: Promise.resolve({}) })) as { props: Riga };
    await finisci();
    expect(el.props.preventivo.id).toBe(p.id);
    expect(el.props.preventivo.token).toBe(p.token);
  });

  it('R10 #11 un nuovo preventivo creato accanto a uno vecchio non riceve lo stesso token né uno corto', async () => {
    const vecchio = uid('z');
    await preventivoVecchio(vecchio);
    const p = (await inserisciPreventivo(input())) as Riga;
    expect(p.token).not.toBe(vecchio);
    expect(p.token.length).toBeGreaterThanOrEqual(22);
  });

  it('R10 #13 centocinquanta token da inserisciPreventivo: tutti solo [A-Za-z0-9_-] e di almeno 22 caratteri', async () => {
    const FORMA = /^[A-Za-z0-9_-]{22,}$/;
    const fuori: string[] = [];
    for (let i = 0; i < 150; i++) {
      const t = ((await inserisciPreventivo(input())) as Riga).token as string;
      if (!FORMA.test(t)) fuori.push(t);
    }
    expect(fuori).toEqual([]);
  }, 60000);

  it('R10 #14 quaranta preventivi dalla rotta admin: token tutti nella forma [A-Za-z0-9_-]{22,}, tutti diversi, uguali a quelli salvati', async () => {
    const FORMA = /^[A-Za-z0-9_-]{22,}$/;
    const tokens: string[] = [];
    const fuori: string[] = [];
    for (let i = 0; i < 40; i++) {
      const r = await comeAdmin(() => creaPreventivo(richiesta(`${APP}/api/preventivi`, { method: 'POST', body: input() })));
      expect(r.status).toBe(200);
      const p = (await r.json()) as Riga;
      expect(await tokenDi(p.id)).toBe(p.token);
      if (!FORMA.test(p.token)) fuori.push(p.token);
      tokens.push(p.token);
    }
    expect(fuori).toEqual([]);
    expect(new Set(tokens).size).toBe(40);
  }, 60000);

  it('R10 #15 il token nuovo non ha bisogno di codifica nell\'indirizzo: /p/<token> e /p/<encodeURIComponent(token)> sono uguali', async () => {
    for (let i = 0; i < 30; i++) {
      const t = ((await inserisciPreventivo(input())) as Riga).token as string;
      expect(encodeURIComponent(t)).toBe(t);
      expect(t).not.toMatch(/[+/=.~ ]/);
    }
  }, 60000);
});
