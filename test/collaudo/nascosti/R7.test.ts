// Nascosti · R7 · Email all'accettazione: email del preventivo diversa dalla scheda, scheda modificata, email coincidenti, scheda senza email dal portale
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

type Riga = Record<string, any>;
const sql = dbSql as unknown as Sql;

// ── Aiuti ──
const SITO = 'https://sito.esempio.test';
const AREA = 'https://area.esempio.test';
const MAURO = 'mauro@esempio.test';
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
    const a = (body as { to?: unknown } | undefined)?.to;
    const destinatari = Array.isArray(a) ? a : [a];
    if (url.startsWith('https://api.resend.com/') && destinatari.some((d) => guasti.has(String(d))))
      return new Response('errore del servizio', { status: 500 });
    if (url.startsWith('https://api.resend.com/')) return Response.json({ id: `em_${chiamate.length}` });
    if (url.startsWith('https://api.pdfshift.io/')) return new Response(new Uint8Array([37, 80, 68, 70]), { status: 200 });
    return new Response('non trovato', { status: 404 });
  };
  return { f, chiamate };
}
/** Indirizzi per cui Resend risponde 500 (servizio che non risponde). */
const guasti = new Set<string>();
let rete = fetchFinto();
const email = () =>
  rete.chiamate
    .filter((c) => c.url === 'https://api.resend.com/emails')
    .map((c) => c.body as { from: string; to: string[]; subject: string; html: string; text: string; reply_to?: string });
const emailA = (i: string) => email().filter((m) => m.to.includes(i));
let contatore = 0;
const uid = (p: string) => `${p}${++contatore}${Math.random().toString(36).slice(2, 8)}`;
const giorno = (d: number) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);
async function nuovaScheda(o: { email?: string | null } = {}) {
  const nome = uid('scheda');
  const mail = o.email === undefined ? `${nome}@esempio.test` : o.email;
  const [c] = await sql`INSERT INTO clienti (nome, email, portale_attivo) VALUES (${nome}, ${mail}, true) RETURNING *`;
  return c as Riga;
}
async function leggi(id: number) {
  const [r] = await sql`SELECT * FROM preventivi WHERE id = ${id}`;
  return r as Riga;
}
async function nuovoPreventivo(clienteId: number | null, o: { email?: string } = {}) {
  const p = (await inserisciPreventivo({
    cliente: { nome: 'Cliente Finto', email: o.email ?? `${uid('prev')}@esempio.test` },
    oggetto: uid('Lavoro di prova '),
    voci: [{ descrizione: 'Sviluppo', quantita: 1, prezzo: 1000 }],
    scadenza: giorno(10),
  })) as Riga;
  await sql`UPDATE preventivi SET cliente_id = ${clienteId}, scadenza = ${giorno(10)} WHERE id = ${p.id}`;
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

beforeAll(async () => {
  await setup();
  await ensureCanoneSchema();
  await ensureVisiteSchema();
  await ensureTardivaSchema();
  await ensureConfermaSchema();
}, 60000);
beforeEach(() => {
  sessione.valore = null;
  guasti.clear();
  rete = fetchFinto();
  vi.stubGlobal('fetch', rete.f);
});
afterEach(async () => {
  await finisci();
});

describe('R7 · email all\'accettazione (casi nascosti)', () => {
  it('R7 #5 l\'email scritta nel preventivo è diversa da quella della scheda: la conferma va alla scheda, non al preventivo', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id, { email: 'indirizzo.del.preventivo@esempio.test' });
    expect((await accettaLink(p.token)).status).toBe(200);
    expect(email().length).toBe(2);
    expect(emailA(A.email).length).toBe(1);
    expect(emailA('indirizzo.del.preventivo@esempio.test').length).toBe(0);
    expect(emailA('firmatario@esempio.test').length).toBe(0);
  });

  it('R7 #6 l\'email della scheda cambia dopo la creazione del preventivo: la conferma va all\'email nuova', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);
    const nuova = `${uid('nuova')}@esempio.test`;
    await sql`UPDATE clienti SET email = ${nuova} WHERE id = ${A.id}`;
    expect((await accettaLink(p.token)).status).toBe(200);
    expect(email().length).toBe(2);
    expect(emailA(nuova).length).toBe(1);
    expect(emailA(A.email).length).toBe(0);
  });

  it('R7 #7 il firmatario dichiara proprio l\'email della scheda: comunque due email in tutto, una per indirizzo', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);
    expect((await accettaLink(p.token, { nome: 'Stessa', cognome: 'Persona', email: A.email })).status).toBe(200);
    expect(email().length).toBe(2);
    expect(emailA(A.email).length).toBe(1);
    expect(emailA(MAURO).length).toBe(1);
  });

  // Terzo giro (risposte F1 e F4): email NULL come vuota; la conferma e accettato_email usano cliente_email.
  it('R7 #8 scheda con email NULL, accettazione dal portale: conferma a cliente_email, avviso a Mauro, accettato_email = cliente_email', async () => {
    const A = await nuovaScheda({ email: null });
    const p = await nuovoPreventivo(A.id);
    expect((await accettaDaPortale(A.id, p.id)).status).toBe(200);
    expect(email().length).toBe(2);
    expect(emailA(MAURO).length).toBe(1);
    expect(emailA(p.cliente_email).length).toBe(1);
    expect((await leggi(p.id)).accettato_email).toBe(p.cliente_email);
  });

  it('R7 #9 la conferma e l\'avviso sono due email distinte: la conferma non è indirizzata a Mauro e l\'avviso non alla scheda', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);
    expect((await accettaLink(p.token)).status).toBe(200);
    const [conferma] = emailA(A.email);
    const [avviso] = emailA(MAURO);
    expect(conferma.to).not.toContain(MAURO);
    expect(avviso.to).not.toContain(A.email);
  });

  it('R7 #10 un\'accettazione rifiutata (cliente di un\'altra scheda) non manda nessuna email', async () => {
    const A = await nuovaScheda();
    const B = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);
    const r = await accettaDaPortale(B.id, p.id);
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(r.status).toBeLessThan(500);
    expect(email().length).toBe(0);
  });

  it('R7 #11 scheda senza email: il firmatario dal link resta comunque registrato', async () => {
    const A = await nuovaScheda({ email: null });
    const p = await nuovoPreventivo(A.id);
    expect((await accettaLink(p.token, { nome: 'Senza', cognome: 'Scheda', email: 'senza.scheda@esempio.test' })).status).toBe(200);
    const dopo = await leggi(p.id);
    expect(dopo.accettato_nome).toBe('Senza');
    expect(dopo.accettato_email).toBe('senza.scheda@esempio.test');
    expect(emailA('senza.scheda@esempio.test').length).toBe(0);
  });

  it('R7 #12 due preventivi di due schede accettati uno dopo l\'altro: ogni conferma va alla sua scheda', async () => {
    const A = await nuovaScheda();
    const B = await nuovaScheda();
    const pA = await nuovoPreventivo(A.id);
    const pB = await nuovoPreventivo(B.id);
    expect((await accettaLink(pB.token)).status).toBe(200);
    expect((await accettaLink(pA.token)).status).toBe(200);
    expect(email().length).toBe(4);
    expect(emailA(A.email).length).toBe(1);
    expect(emailA(B.email).length).toBe(1);
    expect(emailA(MAURO).length).toBe(2);
  });

  it('R7 #15 email della scheda vuota («»): la conferma va a cliente_email del preventivo', async () => {
    const A = await nuovaScheda({ email: '' });
    const indirizzo = `${uid('mandato')}@esempio.test`;
    const p = await nuovoPreventivo(A.id, { email: indirizzo });
    expect((await accettaLink(p.token)).status).toBe(200);
    expect(email().length).toBe(2);
    expect(emailA(indirizzo).length).toBe(1);
    expect(emailA(MAURO).length).toBe(1);
    expect(emailA('firmatario@esempio.test').length).toBe(0);
  });

  it('R7 #16 email della scheda fatta di soli spazi, accettazione dal portale: la conferma va a cliente_email del preventivo', async () => {
    const A = await nuovaScheda({ email: '   ' });
    const indirizzo = `${uid('mandato')}@esempio.test`;
    const p = await nuovoPreventivo(A.id, { email: indirizzo });
    expect((await accettaDaPortale(A.id, p.id)).status).toBe(200);
    expect(email().length).toBe(2);
    expect(emailA(indirizzo).length).toBe(1);
    expect(emailA(MAURO).length).toBe(1);
    expect(emailA('   ').length).toBe(0);
    expect((await leggi(p.id)).accettato_email).toBe(indirizzo);
  });

  it('R7 #17 Resend non risponde (500) alla conferma: l\'accettazione resta valida, l\'errore è registrato, nessun nuovo tentativo', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);
    guasti.add(A.email);
    const r = await accettaLink(p.token);
    await new Promise((r) => setTimeout(r, 50));
    await finisci();
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true });
    const dopo = await leggi(p.id);
    expect(dopo.stato).toBe('accettato');
    expect(dopo.accettato_at).toBeInstanceOf(Date);
    expect(dopo.accettato_nome).toBe('Ugo');
    expect(typeof dopo.conferma_email_errore).toBe('string');
    expect((dopo.conferma_email_errore as string).trim().length).toBeGreaterThan(0);
    expect(emailA(A.email).length).toBe(1);
    expect(emailA(MAURO).length).toBe(1);
  });

  it('R7 #18 Resend non risponde alla conferma dal portale: stato accettato, un solo tentativo, una seconda accettazione è rifiutata (R4) senza riprovare', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);
    guasti.add(A.email);
    const r1 = await accettaDaPortale(A.id, p.id);
    expect(r1.status).toBe(200);
    expect(await r1.json()).toEqual({ ok: true });
    const r2 = await accettaDaPortale(A.id, p.id);
    expect(r2.status).toBeGreaterThanOrEqual(400);
    expect(r2.status).toBeLessThan(500);
    const dopo = await leggi(p.id);
    expect(dopo.stato).toBe('accettato');
    expect(dopo.conferma_email_errore).not.toBeNull();
    expect(emailA(A.email).length).toBe(1);
  });

  it('R7 #19 accettato dal portale dopo che l\'email della scheda è cambiata: firmatario e conferma usano l\'email nuova', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);
    const nuova = `${uid('nuova')}@esempio.test`;
    await sql`UPDATE clienti SET email = ${nuova} WHERE id = ${A.id}`;
    expect((await accettaDaPortale(A.id, p.id)).status).toBe(200);
    const dopo = await leggi(p.id);
    expect(dopo.accettato_email).toBe(nuova);
    expect(dopo.accettato_nome).toBe(A.nome);
    expect(emailA(nuova).length).toBe(1);
    expect(emailA(A.email).length).toBe(0);
  });

  it('R7 #20 preventivo senza scheda: la conferma va a cliente_email anche se il firmatario dichiara un\'altra email, che resta registrata', async () => {
    const indirizzo = `${uid('mandato')}@esempio.test`;
    const p = await nuovoPreventivo(null, { email: indirizzo });
    expect((await accettaLink(p.token, { nome: 'Rita', cognome: 'Terza', email: 'rita.terza@esempio.test' })).status).toBe(200);
    expect(email().length).toBe(2);
    expect(emailA(indirizzo).length).toBe(1);
    expect(emailA(MAURO).length).toBe(1);
    expect(emailA('rita.terza@esempio.test').length).toBe(0);
    const dopo = await leggi(p.id);
    expect(dopo.accettato_email).toBe('rita.terza@esempio.test');
    expect(dopo.accettato_cognome).toBe('Terza');
  });

  // Quarto giro (risposta G1): se fallisce solo l'avviso a Mauro la rotta risponde comunque 200 { ok: true }.
  it('R7 #22 Resend non risponde all\'avviso a Mauro: la rotta risponde 200 { ok: true }, l\'accettazione resta valida, la conferma parte e conferma_email_errore resta vuoto', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);
    guasti.add(MAURO);
    const r = await accettaLink(p.token).catch(() => null);
    await new Promise((r) => setTimeout(r, 50));
    await finisci();
    expect(r?.status).toBe(200);
    expect(await r!.json()).toEqual({ ok: true });
    const dopo = await leggi(p.id);
    expect(dopo.stato).toBe('accettato');
    expect(dopo.accettato_at).toBeInstanceOf(Date);
    expect(dopo.accettato_email).toBe('firmatario@esempio.test');
    expect(dopo.conferma_email_errore).toBeNull();
    expect(emailA(A.email).length).toBe(1);
    expect(emailA(MAURO).length).toBe(1);
    // Una seconda accettazione è comunque rifiutata: il preventivo è chiuso (R4).
    const r2 = await accettaLink(p.token, { nome: 'Altro', cognome: 'Tentativo', email: 'altro@esempio.test' });
    expect(r2.status).toBeGreaterThanOrEqual(400);
    expect(r2.status).toBeLessThan(500);
  });

  it('R7 #26 Resend non risponde all\'avviso a Mauro, accettazione dal portale: 200 { ok: true }, stato accettato, conferma partita alla scheda', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);
    guasti.add(MAURO);
    const r = await accettaPortale(
      richiesta(`${AREA}/api/portale/accetta`, { method: 'POST', body: { preventivo_id: p.id }, cookie: await cookieSessione(A.id) })
    ).catch(() => null);
    await new Promise((r) => setTimeout(r, 50));
    await finisci();
    expect(r?.status).toBe(200);
    expect(await r!.json()).toEqual({ ok: true });
    const dopo = await leggi(p.id);
    expect(dopo.stato).toBe('accettato');
    expect(dopo.accettato_email).toBe(A.email);
    expect(dopo.conferma_email_errore).toBeNull();
    expect(emailA(A.email).length).toBe(1);
    expect(emailA(MAURO).length).toBe(1);
  });

  it('R7 #27 Resend non risponde né alla conferma né all\'avviso: 200 { ok: true }, stato accettato, errore della conferma registrato, un solo tentativo per indirizzo', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);
    guasti.add(A.email);
    guasti.add(MAURO);
    const r = await accettaLink(p.token).catch(() => null);
    await new Promise((r) => setTimeout(r, 50));
    await finisci();
    expect(r?.status).toBe(200);
    expect(await r!.json()).toEqual({ ok: true });
    const dopo = await leggi(p.id);
    expect(dopo.stato).toBe('accettato');
    expect(dopo.accettato_nome).toBe('Ugo');
    expect(typeof dopo.conferma_email_errore).toBe('string');
    expect((dopo.conferma_email_errore as string).trim().length).toBeGreaterThan(0);
    expect(emailA(A.email).length).toBe(1);
    expect(emailA(MAURO).length).toBe(1);
  });

  it('R7 #23 Resend non risponde alla conferma per una scheda a email NULL: la rotta risponde 200 { ok: true } e l\'errore è registrato', async () => {
    const A = await nuovaScheda({ email: null });
    const indirizzo = `${uid('mandato')}@esempio.test`;
    const p = await nuovoPreventivo(A.id, { email: indirizzo });
    guasti.add(indirizzo);
    const r = await accettaLink(p.token);
    await new Promise((r) => setTimeout(r, 50));
    await finisci();
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true });
    const dopo = await leggi(p.id);
    expect(dopo.stato).toBe('accettato');
    expect(typeof dopo.conferma_email_errore).toBe('string');
    expect((dopo.conferma_email_errore as string).trim().length).toBeGreaterThan(0);
    expect(emailA(indirizzo).length).toBe(1);
    expect(emailA(MAURO).length).toBe(1);
  });

  it('R7 #24 scheda con email vuota («»), accettazione dal portale: accettato_email è cliente_email del preventivo, non «»', async () => {
    const A = await nuovaScheda({ email: '' });
    const indirizzo = `${uid('mandato')}@esempio.test`;
    const p = await nuovoPreventivo(A.id, { email: indirizzo });
    expect((await accettaDaPortale(A.id, p.id)).status).toBe(200);
    const dopo = await leggi(p.id);
    expect(dopo.accettato_email).toBe(indirizzo);
    expect(dopo.accettato_nome).toBe(A.nome);
    expect(emailA(indirizzo).length).toBe(1);
    expect(email().length).toBe(2);
  });

  it('R7 #25 scheda con email valida e preventivo con un altro indirizzo, dal portale: accettato_email è quella della scheda', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id, { email: `${uid('preventivo')}@esempio.test` });
    expect((await accettaDaPortale(A.id, p.id)).status).toBe(200);
    const dopo = await leggi(p.id);
    expect(dopo.accettato_email).toBe(A.email);
    expect(emailA(A.email).length).toBe(1);
    expect(emailA(p.cliente_email).length).toBe(0);
  });
});
