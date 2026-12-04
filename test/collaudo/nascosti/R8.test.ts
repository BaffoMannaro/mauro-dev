// Nascosti · R8 · Rifiuto: preventivo senza scheda, id inesistente, corpo non valido, data di chiusura, scadenza domani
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
import { POST as rifiutaPortale } from '@/app/api/portale/rifiuta/route';

type Riga = Record<string, any>;
const sql = dbSql as unknown as Sql;

// ── Aiuti ──
const AREA = 'https://area.esempio.test';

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
const MAURO = 'mauro@esempio.test';
const email = () => rete.chiamate.filter((c) => c.url === 'https://api.resend.com/emails').map((c) => c.body as { to: string[] });
const emailA = (i: string) => email().filter((m) => m.to.includes(i));
/** Data di oggi secondo il calendario di Roma, 'AAAA-MM-GG'. */
const oggiRoma = (d = 0) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(new Date(Date.now() + d * 86400000));
const recente = (v: unknown) => v instanceof Date && Math.abs(v.getTime() - Date.now()) < 10 * 60 * 1000;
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
const cookieSessione = async (id: number) => `${CLIENT_COOKIE}=${await createSessionToken(id)}`;
async function rifiutaGrezzo(cookie: string | undefined, body: unknown) {
  const r = await rifiutaPortale(richiesta(`${AREA}/api/portale/rifiuta`, { method: 'POST', body, cookie })).catch(() => null);
  await finisci();
  return r;
}
const rifiutaConCookie = (cookie: string | undefined, preventivoId: unknown) => rifiutaGrezzo(cookie, { preventivo_id: preventivoId });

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

describe('R8 · rifiuto (casi nascosti)', () => {
  it('R8 #5 preventivo senza scheda (cliente_id NULL): nessun cliente lo può rifiutare', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(null);
    rifiutata(await rifiutaConCookie(await cookieSessione(A.id), p.id));
    expect((await leggi(p.id)).stato).toBe('inviato');
  });

  it('R8 #6 id di preventivo inesistente: errore', async () => {
    const A = await nuovaScheda();
    rifiutata(await rifiutaConCookie(await cookieSessione(A.id), 987654321));
  });

  it('R8 #7 corpo non JSON o senza preventivo_id: nessun preventivo della scheda viene rifiutato', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);
    const cookie = await cookieSessione(A.id);
    const r1 = await rifiutaGrezzo(cookie, 'non json');
    const r2 = await rifiutaGrezzo(cookie, {});
    expect(r1?.status === 200).toBe(false);
    expect(r2?.status === 200).toBe(false);
    expect((await leggi(p.id)).stato).toBe('inviato');
  });

  it('R8 #8 con due preventivi inviati nella scheda si rifiuta solo quello indicato', async () => {
    const A = await nuovaScheda();
    const p1 = await nuovoPreventivo(A.id);
    const p2 = await nuovoPreventivo(A.id);
    const r = await rifiutaConCookie(await cookieSessione(A.id), p1.id);
    expect(r?.status).toBe(200);
    expect((await leggi(p1.id)).stato).toBe('rifiutato');
    expect((await leggi(p2.id)).stato).toBe('inviato');
  });

  it('R8 #9 il rifiuto registra la data di chiusura (serve a R11) e non tocca la data di accettazione', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);
    expect((await rifiutaConCookie(await cookieSessione(A.id), p.id))?.status).toBe(200);
    const dopo = await leggi(p.id);
    expect(recente(dopo.rifiutato_at)).toBe(true);
    expect(dopo.accettato_at).toBeNull();
  });

  it('R8 #10 un preventivo che scade domani non è scaduto: si può rifiutare', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id, { scadenza: giorno(1) });
    expect((await rifiutaConCookie(await cookieSessione(A.id), p.id))?.status).toBe(200);
    expect((await leggi(p.id)).stato).toBe('rifiutato');
  });

  it('R8 #11 preventivo id passato come cookie di un\'altra scheda e poi dalla scheda giusta: il primo fallisce, il secondo riesce', async () => {
    const A = await nuovaScheda();
    const B = await nuovaScheda();
    const p = await nuovoPreventivo(B.id);
    rifiutata(await rifiutaConCookie(await cookieSessione(A.id), p.id));
    expect((await leggi(p.id)).stato).toBe('inviato');
    expect((await rifiutaConCookie(await cookieSessione(B.id), p.id))?.status).toBe(200);
    expect((await leggi(p.id)).stato).toBe('rifiutato');
  });

  it('R8 #13 un rifiuto non riuscito (scheda sbagliata, scaduto, id inesistente) non manda nessuna email', async () => {
    const A = await nuovaScheda();
    const B = await nuovaScheda();
    const pB = await nuovoPreventivo(B.id);
    const pScaduto = await nuovoPreventivo(A.id, { scadenza: giorno(-3) });
    const cookieA = await cookieSessione(A.id);
    rifiutata(await rifiutaConCookie(cookieA, pB.id));
    rifiutata(await rifiutaConCookie(cookieA, pScaduto.id));
    rifiutata(await rifiutaConCookie(cookieA, 987654322));
    expect(email().length).toBe(0);
  });

  it('R8 #14 due rifiuti di due preventivi: due avvisi, entrambi a Mauro, nessuno ai clienti', async () => {
    const A = await nuovaScheda();
    const B = await nuovaScheda();
    const pA = await nuovoPreventivo(A.id);
    const pB = await nuovoPreventivo(B.id);
    expect((await rifiutaConCookie(await cookieSessione(B.id), pB.id))?.status).toBe(200);
    expect((await rifiutaConCookie(await cookieSessione(A.id), pA.id))?.status).toBe(200);
    expect(email().length).toBe(2);
    expect(emailA(MAURO).length).toBe(2);
    for (const m of email()) expect(m.to).toEqual([MAURO]);
  });

  it('R8 #15 la scadenza è oggi (calendario di Roma): il preventivo non è scaduto e si rifiuta', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id, { scadenza: oggiRoma() });
    expect((await rifiutaConCookie(await cookieSessione(A.id), p.id))?.status).toBe(200);
    expect((await leggi(p.id)).stato).toBe('rifiutato');
  });

  it('R8 #16 la scadenza era ieri (calendario di Roma): scaduto, il rifiuto è un errore e non parte nessuna email', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id, { scadenza: oggiRoma(-1) });
    rifiutata(await rifiutaConCookie(await cookieSessione(A.id), p.id));
    expect((await leggi(p.id)).stato).toBe('inviato');
    expect(email().length).toBe(0);
  });

  it('R8 #17 preventivo senza scadenza: non scade mai, si rifiuta', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id, { scadenza: null });
    expect((await rifiutaConCookie(await cookieSessione(A.id), p.id))?.status).toBe(200);
    expect((await leggi(p.id)).stato).toBe('rifiutato');
  });

  it('R8 #18 un preventivo archiviato è chiuso: il cliente non lo rifiuta, resta archiviato, nessuna email', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);
    await sql`UPDATE preventivi SET stato = 'archiviato', updated_at = NOW() WHERE id = ${p.id}`;
    rifiutata(await rifiutaConCookie(await cookieSessione(A.id), p.id));
    const dopo = await leggi(p.id);
    expect(dopo.stato).toBe('archiviato');
    expect(dopo.rifiutato_at).toBeNull();
    expect(email().length).toBe(0);
  });

  it('R8 #20 «motivo» di forma strana (numero, oggetto, vuoto, molto lungo) si ignora: ogni rifiuto riesce', async () => {
    const A = await nuovaScheda();
    const cookie = await cookieSessione(A.id);
    const motivi: unknown[] = [42, { testo: 'annidato' }, '', null, 'x'.repeat(10000)];
    for (const motivo of motivi) {
      const p = await nuovoPreventivo(A.id);
      const r = await rifiutaGrezzo(cookie, { preventivo_id: p.id, motivo });
      expect(r?.status).toBe(200);
      expect((await leggi(p.id)).stato).toBe('rifiutato');
    }
    expect(email().length).toBe(5);
    expect(emailA(MAURO).length).toBe(5);
  });

  it('R8 #21 un «motivo» non apre la porta: con la sessione di un\'altra scheda il rifiuto resta un errore, nessuna email', async () => {
    const A = await nuovaScheda();
    const B = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);
    rifiutata(await rifiutaGrezzo(await cookieSessione(B.id), { preventivo_id: p.id, motivo: 'Non mi serve' }));
    const dopo = await leggi(p.id);
    expect(dopo.stato).toBe('inviato');
    expect(dopo.rifiutato_at).toBeNull();
    expect(email().length).toBe(0);
  });

  it('R8 #22 un «motivo» su un preventivo scaduto non cambia il rifiuto: errore, resta inviato', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id, { scadenza: oggiRoma(-2) });
    rifiutata(await rifiutaGrezzo(await cookieSessione(A.id), { preventivo_id: p.id, motivo: 'Troppo tardi' }));
    expect((await leggi(p.id)).stato).toBe('inviato');
    expect(email().length).toBe(0);
  });
});
