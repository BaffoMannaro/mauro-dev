// Nascosti · R11 · Scadenza del link: rifiutati, PDF e visite, preventivi non chiusi, scadenza futura, reset dopo 45 giorni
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
import { GET as pdfPubblico } from '@/app/api/p/[token]/pdf/route';
import { POST as visita } from '@/app/api/p/[token]/visita/route';
import { POST as resetAdmin } from '@/app/api/preventivi/[id]/reset/route';
import { PATCH as modificaPreventivo } from '@/app/api/preventivi/[id]/route';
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
const chiamatePdf = () => rete.chiamate.filter((c) => c.url.startsWith('https://api.pdfshift.io/')).length;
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
async function chiudi(id: number, stato: 'accettato' | 'rifiutato', giorniFa: number) {
  if (stato === 'accettato')
    await sql`UPDATE preventivi SET stato = 'accettato', accettato_at = NOW() - ${giorniFa}::int * interval '1 day',
      accettato_nome = 'Ugo', accettato_cognome = 'Firmatario', accettato_email = 'firmatario@esempio.test' WHERE id = ${id}`;
  else await sql`UPDATE preventivi SET stato = 'rifiutato', rifiutato_at = NOW() - ${giorniFa}::int * interval '1 day' WHERE id = ${id}`;
}
/** Chiude con una data di `minutiFa` minuti fa (30 giorni = 43200 minuti). */
async function chiudiMinuti(id: number, stato: 'accettato' | 'rifiutato', minutiFa: number) {
  if (stato === 'accettato')
    await sql`UPDATE preventivi SET stato = 'accettato', accettato_at = NOW() - ${minutiFa}::int * interval '1 minute',
      accettato_nome = 'Ugo', accettato_cognome = 'Firmatario', accettato_email = 'firmatario@esempio.test' WHERE id = ${id}`;
  else await sql`UPDATE preventivi SET stato = 'rifiutato', rifiutato_at = NOW() - ${minutiFa}::int * interval '1 minute' WHERE id = ${id}`;
}
/** Archivia con l'ultima modifica di stato (`updated_at`) di `giorniFa` × 24 ore fa. */
async function archivia(id: number, giorniFa: number) {
  await sql`UPDATE preventivi SET stato = 'archiviato', updated_at = NOW() - ${giorniFa * 24}::int * interval '1 hour' WHERE id = ${id}`;
}
async function modifica(id: number, body: unknown) {
  sessione.valore = ADMIN;
  try {
    const r = await modificaPreventivo(richiesta(`${APP}/api/preventivi/${id}`, { method: 'PATCH', body }), parametri({ id: String(id) }));
    await finisci();
    return r;
  } finally {
    sessione.valore = null;
  }
}
const recente = (v: unknown) => v instanceof Date && Math.abs(v.getTime() - Date.now()) < 10 * 60 * 1000;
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
async function scaricaPdf(token: string) {
  const r = await pdfPubblico(richiesta(`${SITO}/api/p/${token}/pdf`), parametri({ token })).catch(() => null);
  await finisci();
  return r;
}
async function registraVisita(token: string) {
  const r = await visita(
    richiesta(`${SITO}/api/p/${token}/visita`, { method: 'POST', body: JSON.stringify({ evento: 'inizio', visita_id: uid('visita-') }) }),
    parametri({ token })
  ).catch(() => null);
  await finisci();
  return r;
}
const visiteDi = async (id: number) => Number((await sql`SELECT COUNT(*) AS n FROM preventivi_visite WHERE preventivo_id = ${id}`)[0].n);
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

describe('R11 · scadenza del link (casi nascosti)', () => {
  it('R11 #5 rifiutato 29 giorni fa: la pagina si apre e mostra il rifiuto', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    await chiudi(p.id, 'rifiutato', 29);
    const v = await apri(p.token);
    expect(v.trovata).toBe(true);
    expect(v.props!.preventivo.stato).toBe('rifiutato');
  });

  it('R11 #6 rifiutato 31 giorni fa: la pagina non si apre', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    await chiudi(p.id, 'rifiutato', 31);
    expect((await apri(p.token)).trovata).toBe(false);
  });

  it('R11 #7 inviato, creato 100 giorni fa e scaduto 60 giorni fa (non chiuso): la pagina si apre', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id, { scadenza: giorno(-60) });
    await sql`UPDATE preventivi SET created_at = NOW() - interval '100 days', updated_at = NOW() - interval '100 days' WHERE id = ${p.id}`;
    const v = await apri(p.token);
    expect(v.trovata).toBe(true);
    expect(v.props!.preventivo.id).toBe(p.id);
  });

  it('R11 #8 stato inviato con una vecchia data di accettazione di 40 giorni fa rimasta nella riga: non è chiuso, la pagina si apre', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    await sql`UPDATE preventivi SET accettato_at = NOW() - interval '40 days', rifiutato_at = NOW() - interval '40 days' WHERE id = ${p.id}`;
    const v = await apri(p.token);
    expect(v.trovata).toBe(true);
    expect(v.props!.preventivo.stato).toBe('inviato');
  });

  it('R11 #9 accettato 31 giorni fa: il PDF pubblico risponde come per un token inesistente e PDFShift non viene chiamato', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    await chiudi(p.id, 'accettato', 31);
    const inesistente = await scaricaPdf(uid('mai-esistito-'));
    const pdfPrima = chiamatePdf();
    const conToken = await scaricaPdf(p.token);
    expect(conToken?.status).toBe(inesistente?.status);
    expect(conToken?.status).not.toBe(200);
    expect(chiamatePdf()).toBe(pdfPrima);
  });

  it('R11 #10 accettato 31 giorni fa: la rotta delle visite risponde come per un token inesistente e non registra visite', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    await chiudi(p.id, 'accettato', 31);
    const inesistente = await registraVisita(uid('mai-esistito-'));
    const conToken = await registraVisita(p.token);
    expect(conToken?.status).toBe(inesistente?.status);
    expect(await visiteDi(p.id)).toBe(0);
  });

  it('R11 #11 accettato 31 giorni fa ma con scadenza ancora futura: la chiusura comanda, la pagina non si apre', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id, { scadenza: giorno(60) });
    await chiudi(p.id, 'accettato', 31);
    expect((await apri(p.token)).trovata).toBe(false);
  });

  it('R11 #12 accettato 45 giorni fa, reset: la pagina si apre e dal link si accetta di nuovo', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    await chiudi(p.id, 'accettato', 45);
    expect((await reset(p.id)).status).toBe(200);
    expect((await apri(p.token)).trovata).toBe(true);
    const r = await accettaLink(p.token, { nome: 'Dopo', cognome: 'Reset', email: 'dopo.reset@esempio.test' });
    expect(r.status).toBe(200);
    expect((await leggi(p.id)).accettato_nome).toBe('Dopo');
  });

  it('R11 #13 accettato adesso dal link: la pagina si apre subito dopo (0 giorni)', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    expect((await accettaLink(p.token)).status).toBe(200);
    const v = await apri(p.token);
    expect(v.trovata).toBe(true);
    expect(v.props!.preventivo.stato).toBe('accettato');
  });

  it('R11 #14 rifiutato 31 giorni fa: la rotta di accettazione risponde come per un token inesistente e lo stato non cambia', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    await chiudi(p.id, 'rifiutato', 31);
    const prima = await leggi(p.id);
    const conToken = await accettaLink(p.token);
    const inesistente = await accettaLink(uid('mai-esistito-'));
    expect(conToken.status).toBe(inesistente.status);
    expect(await conToken.json()).toEqual(await inesistente.json());
    expect(await leggi(p.id)).toEqual(prima);
  });

  it('R11 #18 rifiutato al bordo: 30 giorni meno 5 minuti fa si apre, 30 giorni più 5 minuti fa no', async () => {
    const dentro = await nuovoPreventivo((await nuovaScheda()).id);
    const fuori = await nuovoPreventivo((await nuovaScheda()).id);
    await chiudiMinuti(dentro.id, 'rifiutato', 43200 - 5);
    await chiudiMinuti(fuori.id, 'rifiutato', 43200 + 5);
    const v = await apri(dentro.token);
    expect(v.trovata).toBe(true);
    expect(v.props!.preventivo.stato).toBe('rifiutato');
    expect((await apri(fuori.token)).trovata).toBe(false);
  });

  it('R11 #19 accettato 29 giorni e 23 ore fa (non 30 giorni di calendario interi): la pagina si apre', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    await chiudiMinuti(p.id, 'accettato', 43200 - 60);
    expect((await apri(p.token)).trovata).toBe(true);
  });

  it('R11 #20 accettato con accettato_at vuoto (dato vecchio) e ultima modifica di 60 giorni fa: il link funziona', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    await sql`UPDATE preventivi SET stato = 'accettato', accettato_at = NULL, created_at = NOW() - interval '90 days',
      updated_at = NOW() - interval '60 days' WHERE id = ${p.id}`;
    const v = await apri(p.token);
    expect(v.trovata).toBe(true);
    expect(v.props!.preventivo.stato).toBe('accettato');
  });

  it('R11 #21 rifiutato con rifiutato_at vuoto (dato vecchio) e ultima modifica di 60 giorni fa: la pagina e il PDF funzionano', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    await sql`UPDATE preventivi SET stato = 'rifiutato', rifiutato_at = NULL, created_at = NOW() - interval '90 days',
      updated_at = NOW() - interval '60 days' WHERE id = ${p.id}`;
    expect((await apri(p.token)).trovata).toBe(true);
    const r = await scaricaPdf(p.token);
    expect(r?.status).toBe(200);
  });

  it('R11 #22 accettato 29 giorni fa: il PDF pubblico funziona (200, application/pdf, PDFShift chiamato una volta)', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    await chiudi(p.id, 'accettato', 29);
    const r = await scaricaPdf(p.token);
    expect(r?.status).toBe(200);
    expect(r?.headers.get('content-type')).toContain('application/pdf');
    expect(chiamatePdf()).toBe(1);
  });

  it('R11 #23 rifiutato 29 giorni fa: la visita si registra (204 e una riga in preventivi_visite)', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    await chiudi(p.id, 'rifiutato', 29);
    const r = await registraVisita(p.token);
    expect(r?.status).toBe(204);
    expect(await visiteDi(p.id)).toBe(1);
  });

  it('R11 #24 archiviato 31 giorni fa: PDF e visite rispondono come per un token inesistente, nulla viene registrato', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    await archivia(p.id, 31);
    const pdfIn = await scaricaPdf(uid('mai-esistito-'));
    const pdfPrima = chiamatePdf();
    const pdf = await scaricaPdf(p.token);
    expect(pdf?.status).toBe(pdfIn?.status);
    expect(pdf?.status).not.toBe(200);
    expect(chiamatePdf()).toBe(pdfPrima);
    const visIn = await registraVisita(uid('mai-esistito-'));
    const vis = await registraVisita(p.token);
    expect(vis?.status).toBe(visIn?.status);
    expect(await visiteDi(p.id)).toBe(0);
  });

  it('R11 #25 accettato 45 giorni fa e archiviato 29 giorni fa: per l\'archiviato vale l\'ultima modifica di stato, la pagina si apre', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    await chiudi(p.id, 'accettato', 45);
    await archivia(p.id, 29);
    const v = await apri(p.token);
    expect(v.trovata).toBe(true);
    expect(v.props!.preventivo.stato).toBe('archiviato');
  });

  it('R11 #26 archiviato 31 giorni fa, poi reset dell\'admin: la pagina si apre di nuovo e lo stato è inviato', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    await archivia(p.id, 31);
    expect((await apri(p.token)).trovata).toBe(false);
    expect((await reset(p.id)).status).toBe(200);
    const v = await apri(p.token);
    expect(v.trovata).toBe(true);
    expect(v.props!.preventivo.stato).toBe('inviato');
  });

  it('R11 #27 rifiutato a mano dall\'admin: si scrive rifiutato_at, la pagina si apre; portata quella data a 31 giorni fa, non si apre più', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    expect((await modifica(p.id, { stato: 'rifiutato' })).status).toBe(200);
    const dopo = await leggi(p.id);
    expect(dopo.stato).toBe('rifiutato');
    expect(recente(dopo.rifiutato_at)).toBe(true);
    expect((await apri(p.token)).trovata).toBe(true);
    await sql`UPDATE preventivi SET rifiutato_at = NOW() - interval '744 hours' WHERE id = ${p.id}`;
    expect((await apri(p.token)).trovata).toBe(false);
  });

  it('R11 #28 accettato a mano dall\'admin: si scrive accettato_at e il link resta aperto; archiviato a mano dall\'admin oggi: si apre', async () => {
    const a = await nuovoPreventivo((await nuovaScheda()).id);
    expect((await modifica(a.id, { stato: 'accettato' })).status).toBe(200);
    expect(recente((await leggi(a.id)).accettato_at)).toBe(true);
    expect((await apri(a.token)).trovata).toBe(true);
    const b = await nuovoPreventivo((await nuovaScheda()).id);
    await sql`UPDATE preventivi SET updated_at = NOW() - interval '100 days' WHERE id = ${b.id}`;
    expect((await modifica(b.id, { stato: 'archiviato' })).status).toBe(200);
    const v = await apri(b.token);
    expect(v.trovata).toBe(true);
    expect(v.props!.preventivo.stato).toBe('archiviato');
  });
});
