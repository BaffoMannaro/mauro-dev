// Nascosti · R17 · Solo l'admin: sessione del portale non è admin, corpi non validi e id inesistenti danno comunque 401; creazione, invito e cancellazione di preventivi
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
import { POST as mergeRotta } from '@/app/api/clienti/[id]/merge/route';
import { DELETE as eliminaScheda } from '@/app/api/clienti/[id]/route';
import { POST as resetAdmin } from '@/app/api/preventivi/[id]/reset/route';
import { PATCH as modificaPreventivo, DELETE as eliminaPreventivo } from '@/app/api/preventivi/[id]/route';
import { POST as invita } from '@/app/api/clienti/[id]/invita/route';
import { POST as creaScheda } from '@/app/api/clienti/route';
import { POST as creaPreventivo } from '@/app/api/preventivi/route';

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
const cookieSessione = async (id: number) => `${CLIENT_COOKIE}=${await createSessionToken(id)}`;
const leggiScheda = async (id: number) => (await sql`SELECT * FROM clienti WHERE id = ${id}`)[0] as Riga | undefined;
const preventiviDi = async (id: number) => Number((await sql`SELECT COUNT(*) AS n FROM preventivi WHERE cliente_id = ${id}`)[0].n);
async function chiama(f: () => Promise<Response>) {
  const r = await f();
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
  rete = fetchFinto();
  vi.stubGlobal('fetch', rete.f);
});
afterEach(async () => {
  await finisci();
});

describe('R17 · solo l\'admin (casi nascosti)', () => {
  it('R17 #5 modifica del preventivo con il cookie del portale del suo cliente ma senza admin: 401, nulla cambia', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);
    const prima = await leggi(p.id);
    const cookie = await cookieSessione(A.id);
    const r = await chiama(() =>
      modificaPreventivo(richiesta(`${APP}/api/preventivi/${p.id}`, { method: 'PATCH', body: { stato: 'accettato' }, cookie }), parametri({ id: String(p.id) }))
    );
    expect(r.status).toBe(401);
    expect(await leggi(p.id)).toEqual(prima);
  });

  it('R17 #6 cancellazione della propria scheda con il cookie del portale ma senza admin: 401, la scheda resta identica', async () => {
    const X = await nuovaScheda();
    await nuovoPreventivo(X.id);
    const prima = await leggiScheda(X.id);
    const cookie = await cookieSessione(X.id);
    const r = await chiama(() => eliminaScheda(richiesta(`${APP}/api/clienti/${X.id}`, { method: 'DELETE', cookie }), parametri({ id: String(X.id) })));
    expect(r.status).toBe(401);
    expect(await leggiScheda(X.id)).toEqual(prima);
    expect(await preventiviDi(X.id)).toBe(1);
  });

  it('R17 #7 unione di una scheda con sé stessa senza admin: 401 (non 400), nulla cambia', async () => {
    const D = await nuovaScheda();
    await nuovoPreventivo(D.id);
    const prima = await leggiScheda(D.id);
    const r = await chiama(() =>
      mergeRotta(richiesta(`${APP}/api/clienti/${D.id}/merge`, { method: 'POST', body: { source_id: D.id } }), parametri({ id: String(D.id) }))
    );
    expect(r.status).toBe(401);
    expect(await leggiScheda(D.id)).toEqual(prima);
  });

  it('R17 #8 modifica con uno stato non ammesso senza admin: 401 (non 400), nulla cambia', async () => {
    const p = await nuovoPreventivo((await nuovaScheda()).id);
    const prima = await leggi(p.id);
    const r = await chiama(() =>
      modificaPreventivo(richiesta(`${APP}/api/preventivi/${p.id}`, { method: 'PATCH', body: { stato: 'pippo' } }), parametri({ id: String(p.id) }))
    );
    expect(r.status).toBe(401);
    expect(await leggi(p.id)).toEqual(prima);
  });

  it('R17 #9 reset di un preventivo inesistente senza admin: 401', async () => {
    const r = await chiama(() =>
      resetAdmin(richiesta(`${APP}/api/preventivi/987654321/reset`, { method: 'POST', body: { accettazione: true } }), parametri({ id: '987654321' }))
    );
    expect(r.status).toBe(401);
  });

  it('R17 #10 cancellazione di una scheda inesistente senza admin: 401', async () => {
    const r = await chiama(() => eliminaScheda(richiesta(`${APP}/api/clienti/987654321`, { method: 'DELETE' }), parametri({ id: '987654321' })));
    expect(r.status).toBe(401);
  });

  it('R17 #11 unione senza admin con corpo non JSON: 401', async () => {
    const D = await nuovaScheda();
    const r = await chiama(() =>
      mergeRotta(richiesta(`${APP}/api/clienti/${D.id}/merge`, { method: 'POST', body: 'non json' }), parametri({ id: String(D.id) }))
    );
    expect(r.status).toBe(401);
  });

  it('R17 #12 reset di un preventivo rifiutato con il cookie del portale ma senza admin: 401, resta rifiutato', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);
    await sql`UPDATE preventivi SET stato = 'rifiutato', rifiutato_at = NOW() WHERE id = ${p.id}`;
    const prima = await leggi(p.id);
    const cookie = await cookieSessione(A.id);
    const r = await chiama(() =>
      resetAdmin(richiesta(`${APP}/api/preventivi/${p.id}/reset`, { method: 'POST', body: { accettazione: true }, cookie }), parametri({ id: String(p.id) }))
    );
    expect(r.status).toBe(401);
    expect(await leggi(p.id)).toEqual(prima);
  });

  it('R17 #15 creazione di una scheda senza admin: 401, nessuna scheda con quel nome, nessun preventivo collegato', async () => {
    const p = await nuovoPreventivo(null);
    const nome = uid('scheda-non-creata-');
    const r = await chiama(() =>
      creaScheda(richiesta(`${APP}/api/clienti`, { method: 'POST', body: { nome, email: `${nome}@esempio.test`, link_ids: [p.id] } }))
    );
    expect(r.status).toBe(401);
    expect((await sql`SELECT id FROM clienti WHERE nome = ${nome}`).length).toBe(0);
    expect((await leggi(p.id)).cliente_id).toBeNull();
  });

  it('R17 #16 creazione di un preventivo senza admin: 401, nessuna riga creata', async () => {
    const oggetto = uid('Preventivo non creato ');
    const [{ n: primaN }] = await sql`SELECT COUNT(*) AS n FROM preventivi`;
    const r = await chiama(() =>
      creaPreventivo(
        richiesta(`${APP}/api/preventivi`, {
          method: 'POST',
          body: { cliente: { nome: 'Intruso Finto', email: 'intruso@esempio.test' }, oggetto, voci: [{ descrizione: 'X', quantita: 1, prezzo: 1 }], scadenza: giorno(5) },
        })
      )
    );
    expect(r.status).toBe(401);
    expect((await sql`SELECT id FROM preventivi WHERE oggetto = ${oggetto}`).length).toBe(0);
    expect(Number((await sql`SELECT COUNT(*) AS n FROM preventivi`)[0].n)).toBe(Number(primaN));
  });

  it('R17 #17 invito al portale con il cookie del portale della stessa scheda ma senza admin: 401, nessun link, portale_attivo invariato, nessuna email', async () => {
    const X = await nuovaScheda();
    await sql`UPDATE clienti SET portale_attivo = false WHERE id = ${X.id}`;
    const prima = await leggiScheda(X.id);
    const cookie = await cookieSessione(X.id);
    const r = await chiama(() => invita(richiesta(`${APP}/api/clienti/${X.id}/invita`, { method: 'POST', cookie }), parametri({ id: String(X.id) })));
    expect(r.status).toBe(401);
    const testo = await r.text();
    expect(testo).not.toContain('token=');
    expect(testo).not.toContain('/entra');
    expect(await leggiScheda(X.id)).toEqual(prima);
    expect(rete.chiamate.filter((c) => c.url === 'https://api.resend.com/emails').length).toBe(0);
  });

  it('R17 #18 cancellazione di un preventivo con il cookie del portale del suo cliente ma senza admin: 401, la riga resta identica', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);
    const prima = await leggi(p.id);
    const cookie = await cookieSessione(A.id);
    const r = await chiama(() => eliminaPreventivo(richiesta(`${APP}/api/preventivi/${p.id}`, { method: 'DELETE', cookie }), parametri({ id: String(p.id) })));
    expect(r.status).toBe(401);
    expect(await leggi(p.id)).toEqual(prima);
  });

  it('R17 #19 cancellazione di un preventivo inesistente e invito di una scheda inesistente senza admin: 401 (non 404)', async () => {
    const r1 = await chiama(() => eliminaPreventivo(richiesta(`${APP}/api/preventivi/987654321`, { method: 'DELETE' }), parametri({ id: '987654321' })));
    const r2 = await chiama(() => invita(richiesta(`${APP}/api/clienti/987654321/invita`, { method: 'POST' }), parametri({ id: '987654321' })));
    expect(r1.status).toBe(401);
    expect(r2.status).toBe(401);
  });
});
