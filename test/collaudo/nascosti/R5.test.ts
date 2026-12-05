// Nascosti · R5 · Solo Mauro riapre: cicli di reset, regole R1/R2 dopo il reset, sessione cliente non è admin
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
const MAURO = 'mauro@esempio.test';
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
const email = () =>
  rete.chiamate.filter((c) => c.url === 'https://api.resend.com/emails').map((c) => c.body as { to: string[]; subject: string });
const emailA = (i: string) => email().filter((m) => m.to.includes(i));
const azzeraRete = () => {
  rete = fetchFinto();
  vi.stubGlobal('fetch', rete.f);
};
let contatore = 0;
const uid = (p: string) => `${p}${++contatore}${Math.random().toString(36).slice(2, 8)}`;
const giorno = (d: number) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);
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
async function reset(id: number, admin = true, cookie?: string) {
  sessione.valore = admin ? ADMIN : null;
  try {
    const r = await resetAdmin(
      richiesta(`${APP}/api/preventivi/${id}/reset`, { method: 'POST', body: { accettazione: true }, cookie }),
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
    const r = await resetAdmin(richiesta(`${APP}/api/preventivi/${id}/reset`, { method: 'POST', body }), parametri({ id: String(id) })).catch(
      () => null
    );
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
/** Creato n giorni fa a mezzogiorno UTC (stesso giorno anche a Roma). */
const creatoFa = (n: number) => `${giorno(-n)}T12:00:00Z`;
async function visite(preventivoId: number) {
  const [r] = await sql`SELECT COUNT(*)::int AS n FROM preventivi_visite WHERE preventivo_id = ${preventivoId}`;
  return (r as Riga).n as number;
}
const senzaUpdatedAt = (r: Riga) => {
  const { updated_at: _u, ...resto } = r;
  return resto;
};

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

describe('R5 · solo Mauro riapre (casi nascosti)', () => {
  it('R5 #5 rifiutato, reset senza admin: 401 e la riga non cambia per niente', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);
    expect((await rifiutaDaPortale(A.id, p.id)).status).toBe(200);
    const prima = await leggi(p.id);
    expect((await reset(p.id, false)).status).toBe(401);
    expect(await leggi(p.id)).toEqual(prima);
  });

  it('R5 #6 reset chiesto con il cookie del cliente ma senza sessione admin: 401, resta accettato', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);
    expect((await accettaDaPortale(A.id, p.id)).status).toBe(200);
    const r = await reset(p.id, false, await cookieSessione(A.id));
    expect(r.status).toBe(401);
    expect((await leggi(p.id)).stato).toBe('accettato');
  });

  it('R5 #7 dopo il reset valgono ancora le regole di R1: il cliente B non accetta il preventivo di A', async () => {
    const A = await nuovaScheda();
    const B = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);
    expect((await accettaDaPortale(A.id, p.id)).status).toBe(200);
    expect((await reset(p.id)).status).toBe(200);
    rifiutata(await accettaDaPortale(B.id, p.id));
    rifiutata(await rifiutaDaPortale(B.id, p.id));
    expect((await leggi(p.id)).stato).toBe('inviato');
  });

  it('R5 #8 dopo il reset valgono le regole di R2: se la scadenza (già spostata dal reset) poi passa, non si accetta e non partono email', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    expect((await accettaLink(p.token)).status).toBe(200);
    expect((await reset(p.id)).status).toBe(200);
    await sql`UPDATE preventivi SET scadenza = ${giorno(-2)} WHERE id = ${p.id}`;
    azzeraRete();
    rifiutata(await accettaLink(p.token));
    expect((await leggi(p.id)).stato).toBe('inviato');
    expect(email().length).toBe(0);
  });

  it('R5 #9 accetta → reset → accetta → reset → accetta: ogni passo riesce, alla fine accettato', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);
    expect((await accettaLink(p.token)).status).toBe(200);
    expect((await reset(p.id)).status).toBe(200);
    expect((await leggi(p.id)).stato).toBe('inviato');
    expect((await accettaDaPortale(A.id, p.id)).status).toBe(200);
    expect((await reset(p.id)).status).toBe(200);
    expect((await leggi(p.id)).stato).toBe('inviato');
    expect((await accettaLink(p.token, { nome: 'Terza', cognome: 'Volta', email: 'terza@esempio.test' })).status).toBe(200);
    const fine = await leggi(p.id);
    expect(fine.stato).toBe('accettato');
    expect(fine.accettato_nome).toBe('Terza');
  });

  it('R5 #10 dopo il reset la nuova accettazione dal portale manda di nuovo le due email (R7)', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);
    expect((await accettaLink(p.token)).status).toBe(200);
    expect((await reset(p.id)).status).toBe(200);
    azzeraRete();
    expect((await accettaDaPortale(A.id, p.id)).status).toBe(200);
    expect(email().length).toBe(2);
    expect(emailA(A.email).length).toBe(1);
    expect(emailA(MAURO).length).toBe(1);
  });

  it('R5 #11 accettato 10 giorni fa, reset, nuova accettazione: la data è quella nuova, non la vecchia', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    await sql`UPDATE preventivi SET stato = 'accettato', accettato_at = NOW() - interval '10 days',
      accettato_nome = 'Vecchio', accettato_email = 'vecchio@esempio.test' WHERE id = ${p.id}`;
    expect((await reset(p.id)).status).toBe(200);
    expect((await accettaLink(p.token)).status).toBe(200);
    const dopo = await leggi(p.id);
    expect(recente(dopo.accettato_at)).toBe(true);
    expect(dopo.accettato_nome).toBe('Ugo');
    expect(dopo.accettato_email).toBe('firmatario@esempio.test');
  });

  it('R5 #12 rifiutato, reset, accettazione dal link: da rifiutato si arriva ad accettato', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);
    expect((await rifiutaDaPortale(A.id, p.id)).status).toBe(200);
    rifiutata(await accettaLink(p.token));
    expect((await reset(p.id)).status).toBe(200);
    expect((await accettaLink(p.token)).status).toBe(200);
    expect((await leggi(p.id)).stato).toBe('accettato');
  });

  it('R5 #15 rifiutato, reset: rifiutato_at e i dati del firmatario tornano vuoti', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);
    await sql`UPDATE preventivi SET stato = 'rifiutato', rifiutato_at = NOW() - interval '4 days',
      accettato_nome = 'Resto', accettato_cognome = 'Vecchio', accettato_email = 'resto@esempio.test' WHERE id = ${p.id}`;
    expect((await reset(p.id)).status).toBe(200);
    const dopo = await leggi(p.id);
    expect(dopo.stato).toBe('inviato');
    expect(dopo.rifiutato_at).toBeNull();
    expect(dopo.accettato_at).toBeNull();
    expect(dopo.accettato_nome).toBeNull();
    expect(dopo.accettato_cognome).toBeNull();
    expect(dopo.accettato_email).toBeNull();
  });

  it('R5 #16 reset di un preventivo senza scadenza: resta senza (nuova_scadenza null) e si può accettare', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id, { scadenza: null });
    await sql`UPDATE preventivi SET created_at = ${creatoFa(40)}::timestamptz, stato = 'accettato', accettato_at = NOW() - interval '5 days'
      WHERE id = ${p.id}`;
    const r = await resetCon(p.id, { accettazione: true });
    expect(r?.status).toBe(200);
    const corpo = (await r!.json()) as Riga;
    expect(corpo.nuova_scadenza).toBeNull();
    expect(await scadenzaTesto(p.id)).toBeNull();
    expect((await accettaLink(p.token)).status).toBe(200);
    expect((await leggi(p.id)).stato).toBe('accettato');
  });

  it('R5 #17 reset con corpo vuoto {}: rifiutato (4xx) e la riga non cambia per niente', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    expect((await accettaLink(p.token)).status).toBe(200);
    const prima = await leggi(p.id);
    rifiutata(await resetCon(p.id, {}));
    expect(await leggi(p.id)).toEqual(prima);
  });

  it('R5 #18 reset con solo { aperture: true }: cancella le aperture di quel preventivo e non cambia lo stato né il firmatario', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    const altro = await nuovoPreventivo((await nuovaScheda()).id);
    expect((await accettaLink(p.token)).status).toBe(200);
    await sql`INSERT INTO preventivi_visite (preventivo_id, visita_id) VALUES (${p.id}, ${uid('vis-')}), (${p.id}, ${uid('vis-')}), (${altro.id}, ${uid('vis-')})`;
    const prima = await leggi(p.id);

    const r = await resetCon(p.id, { aperture: true });

    expect(r?.status).toBe(200);
    const corpo = (await r!.json()) as Riga;
    expect(corpo.aperture_cancellate).toBe(2);
    // risposta G5
    expect(corpo.accettazione_azzerata).toBe(false);
    expect(corpo.nuova_scadenza).toBeNull();
    expect(await visite(p.id)).toBe(0);
    expect(await visite(altro.id)).toBe(1);
    const dopo = await leggi(p.id);
    expect(dopo.stato).toBe('accettato');
    expect(dopo.accettato_at).toEqual(prima.accettato_at);
    expect(dopo.accettato_nome).toBe('Ugo');
    expect(dopo.accettato_email).toBe('firmatario@esempio.test');
    // ancora chiuso: il cliente non può accettare di nuovo (R4)
    azzeraRete();
    rifiutata(await accettaLink(p.token, { nome: 'Altro', cognome: 'Tentativo', email: 'altro@esempio.test' }));
    expect(email().length).toBe(0);
  });

  it('R5 #19 reset di un preventivo già inviato: 200 e non fa nulla (stato, scadenza, firmatario, date)', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id, { scadenza: giorno(5) });
    // durata originale 25 giorni: se il reset spostasse la scadenza, cambierebbe
    await sql`UPDATE preventivi SET created_at = ${creatoFa(20)}::timestamptz WHERE id = ${p.id}`;
    const prima = await leggi(p.id);
    const scadenzaPrima = await scadenzaTesto(p.id);
    expect(scadenzaPrima).toBe(giorno(5));

    const r = await resetCon(p.id, { accettazione: true });

    expect(r?.status).toBe(200);
    expect(await scadenzaTesto(p.id)).toBe(giorno(5));
    expect(senzaUpdatedAt(await leggi(p.id))).toEqual(senzaUpdatedAt(prima));
    expect(email().length).toBe(0);
  });

  it('R5 #20 archiviato, reset admin: torna inviato e il cliente della scheda accetta dal portale con le due email', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);
    await sql`UPDATE preventivi SET stato = 'archiviato', updated_at = NOW() - interval '5 days' WHERE id = ${p.id}`;
    rifiutata(await accettaDaPortale(A.id, p.id));
    expect((await reset(p.id)).status).toBe(200);
    expect((await leggi(p.id)).stato).toBe('inviato');
    azzeraRete();
    expect((await accettaDaPortale(A.id, p.id)).status).toBe(200);
    expect((await leggi(p.id)).stato).toBe('accettato');
    expect(email().length).toBe(2);
    expect(emailA(A.email).length).toBe(1);
    expect(emailA(MAURO).length).toBe(1);
  });

  it('R5 #21 scadenza ancora futura: il reset la sposta comunque a oggi + durata originale (7 giorni), non la lascia com\'era', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    // creato 3 giorni fa, scade fra 4 giorni: durata 7
    await sql`UPDATE preventivi SET created_at = ${creatoFa(3)}::timestamptz, scadenza = ${giorno(4)},
      stato = 'accettato', accettato_at = NOW() - interval '1 day' WHERE id = ${p.id}`;
    const attesa = piuGiorni(oggiRoma(), 7);
    const r = await resetCon(p.id, { accettazione: true });
    expect(r?.status).toBe(200);
    const corpo = (await r!.json()) as Riga;
    expect(corpo.nuova_scadenza).toBe(attesa);
    expect(await scadenzaTesto(p.id)).toBe(attesa);
  });

  it('R5 #22 rifiutato con la vecchia scadenza passata da 30 giorni (durata 30), reset: nuova scadenza oggi + 15 (P1) e il cliente può accettare dal portale (R2 non blocca)', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);
    // creato 60 giorni fa, scaduto 30 giorni fa: durata 30, tagliata a 15 (decisione P1) → oggi + 15
    await sql`UPDATE preventivi SET created_at = ${creatoFa(60)}::timestamptz, scadenza = ${giorno(-30)},
      stato = 'rifiutato', rifiutato_at = NOW() - interval '35 days' WHERE id = ${p.id}`;
    const attesa = piuGiorni(oggiRoma(), 15);
    const r = await resetCon(p.id, { accettazione: true });
    expect(r?.status).toBe(200);
    expect(((await r!.json()) as Riga).nuova_scadenza).toBe(attesa);
    expect((await accettaDaPortale(A.id, p.id)).status).toBe(200);
    const dopo = await leggi(p.id);
    expect(dopo.stato).toBe('accettato');
    expect(recente(dopo.accettato_at)).toBe(true);
  });

  it('R5 #24 { aperture: true } senza nessuna apertura: aperture_cancellate è 0 (non null) e la scadenza già passata resta com\'era', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);
    // creato 20 giorni fa, scaduto 3 giorni fa, rifiutato: con un reset di accettazione la scadenza diventerebbe oggi + 15 (durata 17 tagliata, P1)
    await sql`UPDATE preventivi SET created_at = ${creatoFa(20)}::timestamptz, scadenza = ${giorno(-3)},
      stato = 'rifiutato', rifiutato_at = NOW() - interval '2 days' WHERE id = ${p.id}`;
    const r = await resetCon(p.id, { aperture: true });
    expect(r?.status).toBe(200);
    const corpo = (await r!.json()) as Riga;
    expect(corpo.aperture_cancellate).toBe(0);
    // risposta G5: la scadenza esiste (passata) ma la risposta dice null, perché non è stata spostata
    expect(corpo.accettazione_azzerata).toBe(false);
    expect(corpo.nuova_scadenza).toBeNull();
    expect(await scadenzaTesto(p.id)).toBe(giorno(-3));
    const dopo = await leggi(p.id);
    expect(dopo.stato).toBe('rifiutato');
    expect(dopo.rifiutato_at).not.toBeNull();
  });

  it('R5 #25 { aperture: true, accettazione: true } insieme: conta le aperture cancellate (1), riapre e sposta la scadenza (oggi + 12)', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    // creato 10 giorni fa, scadenza fra 2: durata 12
    await sql`UPDATE preventivi SET created_at = ${creatoFa(10)}::timestamptz, scadenza = ${giorno(2)},
      stato = 'accettato', accettato_at = NOW() - interval '1 day', accettato_nome = 'Prima' WHERE id = ${p.id}`;
    await sql`INSERT INTO preventivi_visite (preventivo_id, visita_id) VALUES (${p.id}, ${uid('vis-')})`;
    const attesa = piuGiorni(oggiRoma(), 12);
    const r = await resetCon(p.id, { aperture: true, accettazione: true });
    expect(r?.status).toBe(200);
    const corpo = (await r!.json()) as Riga;
    expect(corpo.aperture_cancellate).toBe(1);
    expect(corpo.nuova_scadenza).toBe(attesa);
    expect(await visite(p.id)).toBe(0);
    expect(await scadenzaTesto(p.id)).toBe(attesa);
    const dopo = await leggi(p.id);
    expect(dopo.stato).toBe('inviato');
    expect(dopo.accettato_nome).toBeNull();
  });

  it('R5 #26 nuova_scadenza ha sempre il formato AAAA-MM-GG, senza ora né fuso', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    await sql`UPDATE preventivi SET created_at = ${creatoFa(1)}::timestamptz, scadenza = ${giorno(0)},
      stato = 'rifiutato', rifiutato_at = NOW() WHERE id = ${p.id}`;
    const r = await resetCon(p.id, { accettazione: true });
    expect(r?.status).toBe(200);
    const corpo = (await r!.json()) as Riga;
    expect(typeof corpo.nuova_scadenza).toBe('string');
    expect(corpo.nuova_scadenza).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(corpo.nuova_scadenza).toBe(piuGiorni(oggiRoma(), 1));
  });

  // Quarto giro (risposta G4): il reset cancella anche accettato_ip, accettato_ua, conferma_email_at e conferma_email_errore.
  it('R5 #27 accettato dal link con IP e browser, reset: accettato_ip, accettato_ua, conferma_email_at e conferma_email_errore tornano NULL', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    expect((await accettaLink(p.token)).status).toBe(200);
    // rende pieni tutti e quattro i campi, qualunque cosa abbia scritto l'accettazione
    await sql`UPDATE preventivi SET accettato_ip = '203.0.113.7', accettato_ua = 'Mozilla/5.0 (Macintosh) Chrome/130',
      conferma_email_at = NOW() - interval '1 hour', conferma_email_errore = 'errore finto di Resend' WHERE id = ${p.id}`;
    expect((await reset(p.id)).status).toBe(200);
    const dopo = await leggi(p.id);
    expect(dopo.stato).toBe('inviato');
    expect(dopo.accettato_ip).toBeNull();
    expect(dopo.accettato_ua).toBeNull();
    expect(dopo.conferma_email_at).toBeNull();
    expect(dopo.conferma_email_errore).toBeNull();
  });

  it('R5 #28 rifiutato con un vecchio errore di conferma rimasto, reset: anche conferma_email_errore e conferma_email_at si svuotano', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);
    await sql`UPDATE preventivi SET stato = 'rifiutato', rifiutato_at = NOW() - interval '2 days',
      accettato_ip = '198.51.100.4', accettato_ua = 'Vecchio browser',
      conferma_email_at = NOW() - interval '9 days', conferma_email_errore = 'resend 500' WHERE id = ${p.id}`;
    expect((await reset(p.id)).status).toBe(200);
    const dopo = await leggi(p.id);
    expect(dopo.stato).toBe('inviato');
    expect(dopo.rifiutato_at).toBeNull();
    expect(dopo.accettato_ip).toBeNull();
    expect(dopo.accettato_ua).toBeNull();
    expect(dopo.conferma_email_at).toBeNull();
    expect(dopo.conferma_email_errore).toBeNull();
  });

  it('R5 #29 dopo il reset una nuova accettazione dal portale non eredita il vecchio errore di conferma: conferma_email_errore resta NULL', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);
    expect((await accettaLink(p.token)).status).toBe(200);
    await sql`UPDATE preventivi SET conferma_email_errore = 'errore del primo giro' WHERE id = ${p.id}`;
    expect((await reset(p.id)).status).toBe(200);
    azzeraRete();
    expect((await accettaDaPortale(A.id, p.id)).status).toBe(200);
    const dopo = await leggi(p.id);
    expect(dopo.stato).toBe('accettato');
    expect(dopo.conferma_email_errore).toBeNull();
    expect(emailA(A.email).length).toBe(1);
  });

  it('R5 #30 { aperture: true } da solo su un preventivo inviato con aperture e scadenza futura: accettazione_azzerata false, nuova_scadenza null, scadenza invariata', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id, { scadenza: giorno(6) });
    await sql`UPDATE preventivi SET created_at = ${creatoFa(4)}::timestamptz WHERE id = ${p.id}`;
    await sql`INSERT INTO preventivi_visite (preventivo_id, visita_id) VALUES (${p.id}, ${uid('vis-')}), (${p.id}, ${uid('vis-')}), (${p.id}, ${uid('vis-')})`;
    const r = await resetCon(p.id, { aperture: true });
    expect(r?.status).toBe(200);
    const corpo = (await r!.json()) as Riga;
    expect(corpo.aperture_cancellate).toBe(3);
    expect(corpo.accettazione_azzerata).toBe(false);
    expect(corpo.nuova_scadenza).toBeNull();
    expect(await scadenzaTesto(p.id)).toBe(giorno(6));
    expect((await leggi(p.id)).stato).toBe('inviato');
  });
});
