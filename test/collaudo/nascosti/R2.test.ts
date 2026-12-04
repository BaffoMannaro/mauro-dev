// Nascosti · R2 · Scaduto: limiti di data, combinazioni con R1, nessun firmatario registrato, proroga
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
import { CLIENT_COOKIE, createSessionToken } from '@/lib/client-auth';
import { POST as accettaPubblico } from '@/app/api/p/[token]/accetta/route';
import { POST as accettaPortale } from '@/app/api/portale/accetta/route';
import { POST as rifiutaPortale } from '@/app/api/portale/rifiuta/route';
import PreventivoPage from '@/app/p/[token]/page';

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
const nonTrovata = (e: unknown) => (e as { digest?: string } | null)?.digest?.startsWith('NEXT_HTTP_ERROR_FALLBACK;404') === true;
let contatore = 0;
const uid = (p: string) => `${p}${++contatore}${Math.random().toString(36).slice(2, 8)}`;
const giorno = (d: number) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);
/** Data di oggi sul calendario di Roma, 'AAAA-MM-GG', e spostamenti di n giorni da lì. */
const oggiRoma = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Rome' }).format(new Date());
const giornoRoma = (d: number) => new Date(new Date(`${oggiRoma()}T12:00:00Z`).getTime() + d * 86400000).toISOString().slice(0, 10);
function rifiutata(r: Response | null) {
  expect(r?.status ?? 0).toBeGreaterThanOrEqual(400);
  expect(r?.status ?? 0).toBeLessThan(500);
}
async function nuovaScheda(o: { email?: string | null; piva?: string | null; portale?: boolean } = {}) {
  const nome = uid('scheda');
  const mail = o.email === undefined ? `${nome}@esempio.test` : o.email;
  const [c] = await sql`INSERT INTO clienti (nome, email, piva, portale_attivo) VALUES (${nome}, ${mail}, ${o.piva ?? null}, ${o.portale ?? true}) RETURNING *`;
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
async function restaInviato(id: number) {
  const r = await leggi(id);
  expect(r.stato).toBe('inviato');
  expect(r.accettato_at).toBeNull();
  expect(r.rifiutato_at).toBeNull();
  expect(r.accettato_nome).toBeNull();
  expect(r.accettato_email).toBeNull();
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

describe('R2 · scaduto (casi nascosti)', () => {
  it('R2 #5 scaduto da un giorno solo: dal link non si accetta', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id, { scadenza: giorno(-1) });
    rifiutata(await accettaLink(p.token));
    await restaInviato(p.id);
    expect(email().length).toBe(0);
  });

  it('R2 #6 scaduto da più di un anno: la pagina si apre ma dal link non si accetta', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id, { scadenza: giorno(-400) });
    const v = await apri(p.token);
    expect(v.trovata).toBe(true);
    expect(v.props!.preventivo.id).toBe(p.id);
    rifiutata(await accettaLink(p.token));
    await restaInviato(p.id);
  });

  it('R2 #7 il tentativo dal link su uno scaduto non registra il firmatario', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id, { scadenza: giorno(-5) });
    await accettaLink(p.token, { nome: 'Tentativo', cognome: 'Tardivo', email: 'tentativo@esempio.test' });
    const r = await leggi(p.id);
    expect(r.accettato_nome).toBeNull();
    expect(r.accettato_email).toBeNull();
    expect(r.accettato_ip).toBeNull();
  });

  it('R2 #8 scaduto e di un\'altra scheda: dal portale B non accetta né rifiuta', async () => {
    const A = await nuovaScheda();
    const B = await nuovaScheda();
    const p = await nuovoPreventivo(A.id, { scadenza: giorno(-2) });
    rifiutata(await accettaDaPortale(B.id, p.id));
    rifiutata(await rifiutaDaPortale(B.id, p.id));
    await restaInviato(p.id);
    expect(email().length).toBe(0);
  });

  it('R2 #9 sullo stesso scaduto: link, accetta dal portale, rifiuta dal portale, di nuovo link: tutti errori, zero email', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id, { scadenza: giorno(-7) });
    rifiutata(await accettaLink(p.token));
    rifiutata(await accettaDaPortale(A.id, p.id));
    rifiutata(await rifiutaDaPortale(A.id, p.id));
    rifiutata(await accettaLink(p.token, { nome: 'Altro', cognome: 'Nome', email: 'altro@esempio.test' }));
    await restaInviato(p.id);
    expect(email().length).toBe(0);
  });

  it('R2 #10 se la scadenza viene spostata nel futuro il preventivo non è più scaduto: dal link si accetta', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id, { scadenza: giorno(-3) });
    rifiutata(await accettaLink(p.token));
    await sql`UPDATE preventivi SET scadenza = ${giorno(5)} WHERE id = ${p.id}`;
    const r = await accettaLink(p.token);
    expect(r.status).toBe(200);
    expect((await leggi(p.id)).stato).toBe('accettato');
  });

  it('R2 #11 dopo i tentativi falliti la pagina dello scaduto si apre e il preventivo risulta ancora inviato', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id, { scadenza: giorno(-4) });
    await accettaLink(p.token);
    await rifiutaDaPortale(A.id, p.id);
    const v = await apri(p.token);
    expect(v.trovata).toBe(true);
    expect(v.props!.preventivo.stato).toBe('inviato');
  });

  it('R2 #14 scaduto ieri (calendario di Roma): né dal link né dal portale, e la pagina dice scadutoAlServer === true', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id, { scadenza: giornoRoma(-1) });
    rifiutata(await accettaLink(p.token));
    rifiutata(await accettaDaPortale(A.id, p.id));
    rifiutata(await rifiutaDaPortale(A.id, p.id));
    await restaInviato(p.id);
    expect(email().length).toBe(0);
    const v = await apri(p.token);
    expect(v.trovata).toBe(true);
    expect(v.props!.scadutoAlServer).toBe(true);
  });

  it('R2 #15 scade oggi (calendario di Roma): non è scaduto, la pagina non dice scaduto e dal portale si rifiuta', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id, { scadenza: oggiRoma() });
    const v = await apri(p.token);
    expect(v.trovata).toBe(true);
    expect(v.props!.scadutoAlServer).not.toBe(true);
    const r = await rifiutaDaPortale(A.id, p.id);
    expect(r.status).toBe(200);
    expect((await leggi(p.id)).stato).toBe('rifiutato');
  });

  it('R2 #16 senza scadenza non scade mai: la pagina non dice scaduto e dal portale si rifiuta', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id, { scadenza: null });
    const v = await apri(p.token);
    expect(v.trovata).toBe(true);
    expect(v.props!.scadutoAlServer).not.toBe(true);
    const r = await rifiutaDaPortale(A.id, p.id);
    expect(r.status).toBe(200);
    expect((await leggi(p.id)).stato).toBe('rifiutato');
  });

  it('R2 #17 scadutoAlServer su più scadenze: vero per ieri, 2, 30 e 400 giorni fa; mai vero per oggi, domani, tra 30 giorni e senza scadenza', async () => {
    const A = await nuovaScheda();
    const scaduti = [giornoRoma(-1), giornoRoma(-2), giornoRoma(-30), giornoRoma(-400)];
    const validi: (string | null)[] = [oggiRoma(), giornoRoma(1), giornoRoma(30), null];
    for (const s of scaduti) {
      const p = await nuovoPreventivo(A.id, { scadenza: s });
      const v = await apri(p.token);
      expect(v.trovata).toBe(true);
      expect(v.props!.scadutoAlServer).toBe(true);
    }
    for (const s of validi) {
      const p = await nuovoPreventivo(A.id, { scadenza: s });
      const v = await apri(p.token);
      expect(v.trovata).toBe(true);
      expect(v.props!.scadutoAlServer).not.toBe(true);
    }
  });

  it('R2 #18 scaduto e senza scheda (cliente_id NULL), con dati del firmatario validi: dal link resta rifiutato, nessuna email', async () => {
    const p = await nuovoPreventivo(null, { scadenza: giornoRoma(-2) });
    rifiutata(await accettaLink(p.token, { nome: 'Valida', cognome: 'Completa', email: 'valida.completa@esempio.test' }));
    await restaInviato(p.id);
    expect(email().length).toBe(0);
  });
});
