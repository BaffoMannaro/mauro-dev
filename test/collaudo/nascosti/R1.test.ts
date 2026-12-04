// Nascosti · R1 · Chi può accettare: input non validi, sessioni false, schede vuote, limiti di scadenza
/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { SignJWT } from 'jose';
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
import { CLIENT_COOKIE, createMagicToken, createSessionToken } from '@/lib/client-auth';
import { POST as accettaPubblico } from '@/app/api/p/[token]/accetta/route';
import { POST as accettaPortale } from '@/app/api/portale/accetta/route';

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
let contatore = 0;
const uid = (p: string) => `${p}${++contatore}${Math.random().toString(36).slice(2, 8)}`;
const giorno = (d: number) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);
const recente = (v: unknown) => v instanceof Date && Math.abs(v.getTime() - Date.now()) < 10 * 60 * 1000;
/** Data di oggi sul calendario di Roma, 'AAAA-MM-GG'. */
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
  ).catch(() => null);
  await finisci();
  return r;
}
async function accettaConCookie(cookie: string | undefined, preventivoId: unknown) {
  const r = await accettaPortale(richiesta(`${AREA}/api/portale/accetta`, { method: 'POST', body: { preventivo_id: preventivoId }, cookie })).catch(
    () => null
  );
  await finisci();
  return r;
}
async function restaInviato(id: number) {
  const r = await leggi(id);
  expect(r.stato).toBe('inviato');
  expect(r.accettato_at).toBeNull();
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

describe('R1 · chi può accettare (casi nascosti)', () => {
  it('R1 #5 dal link senza email: rifiutato, nessuna accettazione e nessuna email', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    const r = await accettaLink(p.token, { nome: 'Ugo', cognome: 'Firmatario' });
    rifiutata(r);
    await restaInviato(p.id);
    expect(email().length).toBe(0);
  });

  it('R1 #6 dal link senza nome: rifiutato, nessuna accettazione', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    const r = await accettaLink(p.token, { cognome: 'Firmatario', email: 'firmatario@esempio.test' });
    rifiutata(r);
    await restaInviato(p.id);
  });

  it('R1 #7 dal link con nome ed email vuoti: rifiutato', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    const r = await accettaLink(p.token, { nome: '', cognome: '', email: '' });
    rifiutata(r);
    await restaInviato(p.id);
  });

  it('R1 #8 dal link con corpo non JSON: nessuna accettazione', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    const r = await accettaLink(p.token, 'non json');
    expect(r === null || (r.status >= 400 && r.status < 500)).toBe(true);
    await restaInviato(p.id);
  });

  it('R1 #9 dal link con un token che non esiste: rifiutato, gli altri preventivi non cambiano', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    const r = await accettaLink(uid('token-inesistente-'));
    rifiutata(r);
    await restaInviato(p.id);
  });

  it('R1 #10 dal portale, preventivo senza scheda (cliente_id NULL): nessun cliente lo può accettare', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(null);
    const r = await accettaConCookie(await cookieSessione(A.id), p.id);
    rifiutata(r);
    await restaInviato(p.id);
  });

  it('R1 #11 dal portale con un cookie firmato con un segreto sbagliato: rifiutato', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);
    const falso = await new SignJWT({ cid: A.id, scope: 'session' })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuedAt()
      .setExpirationTime('1h')
      .sign(new TextEncoder().encode('segreto-sbagliato-di-un-attaccante'));
    const r = await accettaConCookie(`${CLIENT_COOKIE}=${falso}`, p.id);
    rifiutata(r);
    await restaInviato(p.id);
  });

  it('R1 #12 dal portale usando come cookie il token del link d\'accesso (non una sessione): rifiutato', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);
    const magic = await createMagicToken(A.id);
    const r = await accettaConCookie(`${CLIENT_COOKIE}=${magic}`, p.id);
    rifiutata(r);
    await restaInviato(p.id);
  });

  it('R1 #13 dal portale con un id di preventivo che non esiste: rifiutato', async () => {
    const A = await nuovaScheda();
    const r = await accettaConCookie(await cookieSessione(A.id), 987654321);
    rifiutata(r);
  });

  it('R1 #14 dal portale si accetta solo il preventivo indicato: l\'altro preventivo della stessa scheda resta inviato', async () => {
    const A = await nuovaScheda();
    const p1 = await nuovoPreventivo(A.id);
    const p2 = await nuovoPreventivo(A.id);
    const r = await accettaConCookie(await cookieSessione(A.id), p2.id);
    expect(r?.status).toBe(200);
    expect((await leggi(p2.id)).stato).toBe('accettato');
    await restaInviato(p1.id);
  });

  it('R1 #15 B con il preventivo di A ordinato prima del suo: B accetta il suo, quello di A resta inviato', async () => {
    const A = await nuovaScheda();
    const B = await nuovaScheda();
    const pA = await nuovoPreventivo(A.id);
    const pB = await nuovoPreventivo(B.id);
    const cookieB = await cookieSessione(B.id);
    rifiutata(await accettaConCookie(cookieB, pA.id));
    const ok = await accettaConCookie(cookieB, pB.id);
    expect(ok?.status).toBe(200);
    await restaInviato(pA.id);
    expect((await leggi(pB.id)).stato).toBe('accettato');
  });

  it('R1 #16 un preventivo che scade domani non è scaduto: dal link si accetta', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id, { scadenza: giorno(1) });
    const r = await accettaLink(p.token);
    expect(r?.status).toBe(200);
    const dopo = await leggi(p.id);
    expect(dopo.stato).toBe('accettato');
    expect(recente(dopo.accettato_at)).toBe(true);
  });

  it('R1 #20 dal link con email in formato non valido («non-una-email»): rifiutato, nulla cambia, nessuna email', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    const r = await accettaLink(p.token, { nome: 'Ugo', cognome: 'Firmatario', email: 'non-una-email' });
    rifiutata(r);
    await restaInviato(p.id);
    expect(email().length).toBe(0);
  });

  it('R1 #21 dal link con altre email chiaramente non valide: ognuna rifiutata, nessuna accettazione', async () => {
    const sbagliate = ['ugo@', '@esempio.test', 'ugo.esempio.test', 'ugo @esempio.test'];
    for (const indirizzo of sbagliate) {
      const p = await nuovoPreventivo((await nuovaScheda()).id);
      const r = await accettaLink(p.token, { nome: 'Ugo', cognome: 'Firmatario', email: indirizzo });
      rifiutata(r);
      await restaInviato(p.id);
    }
    expect(email().length).toBe(0);
  });

  it('R1 #22 dal link con il nome fatto solo di spazi: conta come vuoto, rifiutato', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    const r = await accettaLink(p.token, { nome: '   ', cognome: 'Firmatario', email: 'firmatario@esempio.test' });
    rifiutata(r);
    await restaInviato(p.id);
    expect(email().length).toBe(0);
  });

  it('R1 #23 dal link con il cognome fatto solo di spazi: conta come vuoto, rifiutato', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    const r = await accettaLink(p.token, { nome: 'Ugo', cognome: ' \t ', email: 'firmatario@esempio.test' });
    rifiutata(r);
    await restaInviato(p.id);
    expect(email().length).toBe(0);
  });

  it('R1 #24 dal link con l\'email fatta solo di spazi: rifiutato', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    const r = await accettaLink(p.token, { nome: 'Ugo', cognome: 'Firmatario', email: '    ' });
    rifiutata(r);
    await restaInviato(p.id);
    expect(email().length).toBe(0);
  });

  it('R1 #25 dal link con cognome vuoto ("") ma nome ed email validi: rifiutato', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    const r = await accettaLink(p.token, { nome: 'Ugo', cognome: '', email: 'firmatario@esempio.test' });
    rifiutata(r);
    await restaInviato(p.id);
  });

  it('R1 #26 un preventivo che scade oggi (calendario di Roma) si accetta ancora dal link', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id, { scadenza: oggiRoma() });
    const r = await accettaLink(p.token);
    expect(r?.status).toBe(200);
    const dopo = await leggi(p.id);
    expect(dopo.stato).toBe('accettato');
    expect(recente(dopo.accettato_at)).toBe(true);
  });

  it('R1 #27 un preventivo che scade oggi (calendario di Roma) si accetta ancora dal portale', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id, { scadenza: oggiRoma() });
    const r = await accettaConCookie(await cookieSessione(A.id), p.id);
    expect(r?.status).toBe(200);
    expect((await leggi(p.id)).stato).toBe('accettato');
  });

  it('R1 #28 un preventivo scaduto ieri (calendario di Roma) non si accetta più dal link', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id, { scadenza: giornoRoma(-1) });
    rifiutata(await accettaLink(p.token));
    await restaInviato(p.id);
    expect(email().length).toBe(0);
  });

  it('R1 #29 preventivo senza scadenza: dal portale si accetta', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id, { scadenza: null });
    const r = await accettaConCookie(await cookieSessione(A.id), p.id);
    expect(r?.status).toBe(200);
    const dopo = await leggi(p.id);
    expect(dopo.stato).toBe('accettato');
    expect(recente(dopo.accettato_at)).toBe(true);
  });

  it('R1 #30 dal portale il firmatario viene dalla scheda, non dal cliente scritto nel preventivo', async () => {
    const [A] = await sql`INSERT INTO clienti (nome, email, portale_attivo) VALUES ('Bruno Scheda', 'bruno.scheda@esempio.test', true) RETURNING *`;
    const p = await nuovoPreventivo(A.id as number);
    // Il preventivo porta un altro nome e un'altra email (Cliente Finto / prev…@esempio.test).
    expect(p.cliente_email).not.toBe('bruno.scheda@esempio.test');
    const r = await accettaConCookie(await cookieSessione(A.id as number), p.id);
    expect(r?.status).toBe(200);
    const dopo = await leggi(p.id);
    expect(dopo.accettato_nome).toBe('Bruno Scheda');
    expect(dopo.accettato_email).toBe('bruno.scheda@esempio.test');
    expect(dopo.accettato_cognome === '' || dopo.accettato_cognome === null).toBe(true);
  });

  it('R1 #31 dal link con nome e cognome circondati da spazi ma non vuoti: si accetta e si salvano ripuliti', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    const r = await accettaLink(p.token, { nome: '  Ugo ', cognome: ' Firmatario  ', email: 'firmatario@esempio.test' });
    expect(r?.status).toBe(200);
    const dopo = await leggi(p.id);
    expect(dopo.stato).toBe('accettato');
    expect(dopo.accettato_nome).toBe('Ugo');
    expect(dopo.accettato_cognome).toBe('Firmatario');
    expect(dopo.accettato_email).toBe('firmatario@esempio.test');
  });

  it('R1 #33 dal link con un\'email il cui dominio non ha un punto («ugo@esempio»): rifiutato, nulla cambia, nessuna email', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    const r = await accettaLink(p.token, { nome: 'Ugo', cognome: 'Firmatario', email: 'ugo@esempio' });
    rifiutata(r);
    await restaInviato(p.id);
    expect(email().length).toBe(0);
  });

  it('R1 #34 dal link con un\'email con sottodominio e un punto nella parte locale: si accetta e si salva identica', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    const r = await accettaLink(p.token, { nome: 'Ugo', cognome: 'Firmatario', email: 'ugo.primo@posta.esempio.test' });
    expect(r?.status).toBe(200);
    const dopo = await leggi(p.id);
    expect(dopo.stato).toBe('accettato');
    expect(dopo.accettato_email).toBe('ugo.primo@posta.esempio.test');
  });

  it('R1 #35 dal link con tabulazioni e a capo intorno ai dati: si accetta, si salvano senza, e il nome interno resta con il suo spazio', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    const r = await accettaLink(p.token, { nome: '\tAnna Maria\n', cognome: ' De Rossi\t', email: '\nanna.derossi@esempio.test  ' });
    expect(r?.status).toBe(200);
    const dopo = await leggi(p.id);
    expect(dopo.accettato_nome).toBe('Anna Maria');
    expect(dopo.accettato_cognome).toBe('De Rossi');
    expect(dopo.accettato_email).toBe('anna.derossi@esempio.test');
  });

  // Quarto giro (risposta G2): il dominio non comincia né finisce con un punto e non ha due punti di fila.
  it('R1 #36 dal link con il punto nel posto sbagliato del dominio («ugo@esempio.», «ugo@.esempio.test», «ugo@esempio..test»): ognuna rifiutata, nulla cambia, nessuna email', async () => {
    const sbagliate = ['ugo@esempio.', 'ugo@.esempio.test', 'ugo@esempio..test'];
    for (const indirizzo of sbagliate) {
      const p = await nuovoPreventivo((await nuovaScheda()).id);
      const r = await accettaLink(p.token, { nome: 'Ugo', cognome: 'Firmatario', email: indirizzo });
      rifiutata(r);
      await restaInviato(p.id);
    }
    expect(email().length).toBe(0);
  });

  it('R1 #37 dal link con il punto finale nascosto dagli spazi («ugo@esempio.test. »): dopo la pulizia il dominio finisce con un punto, rifiutato', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    const r = await accettaLink(p.token, { nome: 'Ugo', cognome: 'Firmatario', email: ' ugo@esempio.test. ' });
    rifiutata(r);
    await restaInviato(p.id);
    expect(email().length).toBe(0);
  });

  it('R1 #38 dal link con un dominio a più livelli di un carattere ciascuno («u@x.y.esempio.test»): punti singoli e interni, si accetta e si salva identica', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    const r = await accettaLink(p.token, { nome: 'Ugo', cognome: 'Firmatario', email: 'u@x.y.esempio.test' });
    expect(r?.status).toBe(200);
    const dopo = await leggi(p.id);
    expect(dopo.stato).toBe('accettato');
    expect(dopo.accettato_email).toBe('u@x.y.esempio.test');
  });
});
