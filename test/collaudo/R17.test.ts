// Visibili · R17 · Solo l'admin: unione, cancellazione, reset e modifica senza sessione admin → 401, nulla cambia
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
import { POST as mergeRotta } from '@/app/api/clienti/[id]/merge/route';
import { DELETE as eliminaScheda } from '@/app/api/clienti/[id]/route';
import { POST as resetAdmin } from '@/app/api/preventivi/[id]/reset/route';
import { PATCH as modificaPreventivo, DELETE as eliminaPreventivo } from '@/app/api/preventivi/[id]/route';
import { POST as invita } from '@/app/api/clienti/[id]/invita/route';

type Riga = Record<string, any>;
const sql = dbSql as unknown as Sql;

// ── Aiuti ──
const APP = 'https://app.esempio.test';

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
async function nuovaScheda() {
  const nome = uid('scheda');
  const [c] = await sql`INSERT INTO clienti (nome, email, portale_attivo) VALUES (${nome}, ${nome + '@esempio.test'}, true) RETURNING *`;
  return c as Riga;
}
async function leggi(id: number) {
  const [r] = await sql`SELECT * FROM preventivi WHERE id = ${id}`;
  return r as Riga;
}
async function nuovoPreventivo(clienteId: number | null) {
  const p = (await inserisciPreventivo({
    cliente: { nome: 'Cliente Finto', email: `${uid('prev')}@esempio.test` },
    oggetto: uid('Lavoro di prova '),
    voci: [{ descrizione: 'Sviluppo', quantita: 1, prezzo: 1000 }],
    scadenza: giorno(10),
  })) as Riga;
  await sql`UPDATE preventivi SET cliente_id = ${clienteId} WHERE id = ${p.id}`;
  return leggi(p.id);
}
const preventiviDi = async (id: number) => Number((await sql`SELECT COUNT(*) AS n FROM preventivi WHERE cliente_id = ${id}`)[0].n);
const esiste = async (id: number) => (await sql`SELECT id FROM clienti WHERE id = ${id}`).length === 1;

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

describe('R17 · solo l\'admin', () => {
  it('R17 #1 unione senza sessione admin: 401, S esiste ancora e tiene i suoi preventivi', async () => {
    const D = await nuovaScheda();
    const S = await nuovaScheda();
    await nuovoPreventivo(S.id);

    const r = await mergeRotta(richiesta(`${APP}/api/clienti/${D.id}/merge`, { method: 'POST', body: { source_id: S.id } }), parametri({ id: String(D.id) }));
    await finisci();

    expect(r.status).toBe(401);
    expect(await esiste(S.id)).toBe(true);
    expect(await preventiviDi(S.id)).toBe(1);
    expect(await preventiviDi(D.id)).toBe(0);
  });

  it('R17 #2 cancellazione di una scheda senza sessione admin: 401, la scheda e i suoi preventivi restano', async () => {
    const X = await nuovaScheda();
    await nuovoPreventivo(X.id);

    const r = await eliminaScheda(richiesta(`${APP}/api/clienti/${X.id}`, { method: 'DELETE' }), parametri({ id: String(X.id) }));
    await finisci();

    expect(r.status).toBe(401);
    expect(await esiste(X.id)).toBe(true);
    expect(await preventiviDi(X.id)).toBe(1);
  });

  it('R17 #3 reset di un preventivo accettato senza sessione admin: 401, resta accettato', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    await sql`UPDATE preventivi SET stato = 'accettato', accettato_at = NOW(), accettato_nome = 'Ugo' WHERE id = ${p.id}`;
    const prima = await leggi(p.id);

    const r = await resetAdmin(
      richiesta(`${APP}/api/preventivi/${p.id}/reset`, { method: 'POST', body: { accettazione: true } }),
      parametri({ id: String(p.id) })
    );
    await finisci();

    expect(r.status).toBe(401);
    expect(await leggi(p.id)).toEqual(prima);
  });

  it('R17 #4 modifica di un preventivo senza sessione admin: 401, la riga non cambia', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    const prima = await leggi(p.id);

    const r = await modificaPreventivo(
      richiesta(`${APP}/api/preventivi/${p.id}`, { method: 'PATCH', body: { stato: 'archiviato', lavoro_inizio: giorno(1) } }),
      parametri({ id: String(p.id) })
    );
    await finisci();

    expect(r.status).toBe(401);
    expect(await leggi(p.id)).toEqual(prima);
  });

  it('R17 #13 cancellazione di un preventivo senza sessione admin: 401, il preventivo resta identico', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    const prima = await leggi(p.id);

    const r = await eliminaPreventivo(richiesta(`${APP}/api/preventivi/${p.id}`, { method: 'DELETE' }), parametri({ id: String(p.id) }));
    await finisci();

    expect(r.status).toBe(401);
    expect(await leggi(p.id)).toEqual(prima);
  });

  it('R17 #14 invito al portale senza sessione admin: 401, nessun link d\'accesso nella risposta, il portale resta disattivato', async () => {
    const X = await nuovaScheda();
    await sql`UPDATE clienti SET portale_attivo = false WHERE id = ${X.id}`;

    const r = await invita(richiesta(`${APP}/api/clienti/${X.id}/invita`, { method: 'POST' }), parametri({ id: String(X.id) }));
    await finisci();

    expect(r.status).toBe(401);
    expect(await r.text()).not.toContain('token=');
    const [c] = await sql`SELECT portale_attivo FROM clienti WHERE id = ${X.id}`;
    expect(c.portale_attivo).toBe(false);
  });
});
