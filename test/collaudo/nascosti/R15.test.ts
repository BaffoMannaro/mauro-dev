// Nascosti · R15 · Unione: D inesistente, due canoni rifiutati, legami interni conservati, S vuota, terze schede intatte, corpi non validi, sessioni di S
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
import { CLIENT_COOKIE, createSessionToken } from '@/lib/client-auth';
import { clienteDallaRichiesta } from '@/lib/portale-session';
import { POST as accettaPortale } from '@/app/api/portale/accetta/route';

type Riga = Record<string, any>;
const sql = dbSql as unknown as Sql;

// ── Aiuti ──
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
function rifiutata(r: Response | null) {
  expect(r?.status ?? 0).toBeGreaterThanOrEqual(400);
  expect(r?.status ?? 0).toBeLessThan(500);
}
async function nuovaScheda() {
  const nome = uid('scheda');
  const [c] = await sql`INSERT INTO clienti (nome, email, portale_attivo) VALUES (${nome}, ${nome + '@esempio.test'}, true) RETURNING *`;
  return c as Riga;
}
async function popola(id: number, o: { canone?: boolean } = {}) {
  const p = (await inserisciPreventivo({
    cliente: { nome: 'Cliente Finto', email: `${uid('prev')}@esempio.test` },
    oggetto: uid('Lavoro di prova '),
    voci: [{ descrizione: 'Sviluppo', quantita: 1, prezzo: 1000 }],
    scadenza: giorno(10),
  })) as Riga;
  await sql`UPDATE preventivi SET cliente_id = ${id} WHERE id = ${p.id}`;
  const [i] = await sql`INSERT INTO intestatari (chiave, denominazione, cliente_id) VALUES (${uid('chiave')}, 'Società Finta', ${id}) RETURNING id`;
  const [f] = await sql`INSERT INTO fatture (cliente_id, intestatario_id, numero, anno, importo, data)
    VALUES (${id}, ${i.id}, ${uid('F')}, 2026, 300, ${giorno(-5)}) RETURNING id`;
  const [pg] = await sql`INSERT INTO pagamenti_fattura (fattura_id, data, importo) VALUES (${f.id}, ${giorno(-2)}, 10000) RETURNING id`;
  if (o.canone !== false) await sql`INSERT INTO canoni (cliente_id, ore_mese, prezzo_mese, tariffa_extra, inizio) VALUES (${id}, 10, 500, 50, ${giorno(-90)})`;
  const [r] = await sql`INSERT INTO richieste (cliente_id, testo) VALUES (${id}, ${uid('richiesta ')}) RETURNING id`;
  const [l] = await sql`INSERT INTO lavori (cliente_id, titolo) VALUES (${id}, ${uid('lavoro ')}) RETURNING id`;
  const [iv] = await sql`INSERT INTO interventi (cliente_id, data, descrizione, minuti, richiesta_id, lavoro_id)
    VALUES (${id}, ${giorno(-3)}, 'Intervento finto', 30, ${r.id}, ${l.id}) RETURNING id`;
  return { preventivo: p.id as number, intestatario: i.id as number, fattura: f.id as number, pagamento: pg.id as number, richiesta: r.id as number, lavoro: l.id as number, intervento: iv.id as number };
}
async function conteggi(id: number) {
  const n = async (q: any) => Number((await q)[0].n);
  return {
    clienti: await n(sql`SELECT COUNT(*) AS n FROM clienti WHERE id = ${id}`),
    preventivi: await n(sql`SELECT COUNT(*) AS n FROM preventivi WHERE cliente_id = ${id}`),
    fatture: await n(sql`SELECT COUNT(*) AS n FROM fatture WHERE cliente_id = ${id}`),
    intestatari: await n(sql`SELECT COUNT(*) AS n FROM intestatari WHERE cliente_id = ${id}`),
    canoni: await n(sql`SELECT COUNT(*) AS n FROM canoni WHERE cliente_id = ${id}`),
    interventi: await n(sql`SELECT COUNT(*) AS n FROM interventi WHERE cliente_id = ${id}`),
    lavori: await n(sql`SELECT COUNT(*) AS n FROM lavori WHERE cliente_id = ${id}`),
    richieste: await n(sql`SELECT COUNT(*) AS n FROM richieste WHERE cliente_id = ${id}`),
    pagamenti: await n(sql`SELECT COUNT(*) AS n FROM pagamenti_fattura pf JOIN fatture f ON f.id = pf.fattura_id WHERE f.cliente_id = ${id}`),
  };
}
const NIENTE = { clienti: 0, preventivi: 0, fatture: 0, intestatari: 0, canoni: 0, interventi: 0, lavori: 0, richieste: 0, pagamenti: 0 };
/** Tutte le righe (intere) legate alla scheda, tabella per tabella, in ordine di id. */
async function righe(id: number) {
  return {
    clienti: await sql`SELECT * FROM clienti WHERE id = ${id}`,
    preventivi: await sql`SELECT * FROM preventivi WHERE cliente_id = ${id} ORDER BY id`,
    fatture: await sql`SELECT * FROM fatture WHERE cliente_id = ${id} ORDER BY id`,
    intestatari: await sql`SELECT * FROM intestatari WHERE cliente_id = ${id} ORDER BY id`,
    canoni: await sql`SELECT * FROM canoni WHERE cliente_id = ${id} ORDER BY id`,
    interventi: await sql`SELECT * FROM interventi WHERE cliente_id = ${id} ORDER BY id`,
    lavori: await sql`SELECT * FROM lavori WHERE cliente_id = ${id} ORDER BY id`,
    richieste: await sql`SELECT * FROM richieste WHERE cliente_id = ${id} ORDER BY id`,
    pagamenti: await sql`SELECT pf.* FROM pagamenti_fattura pf JOIN fatture f ON f.id = pf.fattura_id WHERE f.cliente_id = ${id} ORDER BY pf.id`,
  };
}
const AREA = 'https://area.esempio.test';
const cookieSessione = async (id: number) => `${CLIENT_COOKIE}=${await createSessionToken(id)}`;
async function unisci(resta: number, corpo: unknown) {
  sessione.valore = ADMIN;
  try {
    const r = await mergeRotta(richiesta(`${APP}/api/clienti/${resta}/merge`, { method: 'POST', body: corpo }), parametri({ id: String(resta) })).catch(
      () => null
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

describe('R15 · unione (casi nascosti)', () => {
  it('R15 #4 la scheda che resta (D) non esiste: rifiutato, S resta com\'era', async () => {
    const S = await nuovaScheda();
    await popola(S.id);
    const prima = await conteggi(S.id);
    rifiutata(await unisci(987654321, { source_id: S.id }));
    expect(await conteggi(S.id)).toEqual(prima);
  });

  it('R15 #5 S e D hanno entrambe un canone: l\'unione è rifiutata (4xx) con un messaggio, e S, D e tutte le loro righe restano identiche', async () => {
    const D = await nuovaScheda();
    const S = await nuovaScheda();
    await popola(D.id);
    await popola(S.id);
    const primaD = await righe(D.id);
    const primaS = await righe(S.id);
    expect(primaS.canoni.length).toBe(1);
    expect(primaD.canoni.length).toBe(1);
    const r = await unisci(D.id, { source_id: S.id });
    rifiutata(r);
    const corpo = await r!.json();
    expect(typeof corpo.error).toBe('string');
    expect(corpo.error.trim().length).toBeGreaterThan(0);
    expect(await righe(S.id)).toEqual(primaS);
    expect(await righe(D.id)).toEqual(primaD);
  });

  it('R15 #6 dopo l\'unione le righe sono le stesse (stessi id) e i legami interni restano: pagamento→fattura, intervento→richiesta/lavoro', async () => {
    const D = await nuovaScheda();
    const S = await nuovaScheda();
    const s = await popola(S.id);
    expect((await unisci(D.id, { source_id: S.id }))?.status).toBe(200);
    const [pv] = await sql`SELECT cliente_id FROM preventivi WHERE id = ${s.preventivo}`;
    const [ft] = await sql`SELECT cliente_id, intestatario_id FROM fatture WHERE id = ${s.fattura}`;
    const [it_] = await sql`SELECT cliente_id FROM intestatari WHERE id = ${s.intestatario}`;
    const [pg] = await sql`SELECT fattura_id FROM pagamenti_fattura WHERE id = ${s.pagamento}`;
    const [iv] = await sql`SELECT cliente_id, richiesta_id, lavoro_id FROM interventi WHERE id = ${s.intervento}`;
    expect(pv.cliente_id).toBe(D.id);
    expect(ft.cliente_id).toBe(D.id);
    expect(ft.intestatario_id).toBe(s.intestatario);
    expect(it_.cliente_id).toBe(D.id);
    expect(pg.fattura_id).toBe(s.fattura);
    expect(iv).toEqual({ cliente_id: D.id, richiesta_id: s.richiesta, lavoro_id: s.lavoro });
  });

  it('R15 #7 le visite del link di un preventivo di S restano attaccate al preventivo, che ora è di D', async () => {
    const D = await nuovaScheda();
    const S = await nuovaScheda();
    const s = await popola(S.id);
    await sql`INSERT INTO preventivi_visite (preventivo_id, visita_id) VALUES (${s.preventivo}, ${uid('visita-')})`;
    await sql`INSERT INTO preventivi_visite (preventivo_id, visita_id) VALUES (${s.preventivo}, ${uid('visita-')})`;
    expect((await unisci(D.id, { source_id: S.id }))?.status).toBe(200);
    const [v] = await sql`SELECT COUNT(*) AS n FROM preventivi_visite pv JOIN preventivi p ON p.id = pv.preventivo_id WHERE p.cliente_id = ${D.id}`;
    expect(Number(v.n)).toBe(2);
  });

  it('R15 #8 corpo senza source_id: rifiutato, nulla cambia', async () => {
    const D = await nuovaScheda();
    await popola(D.id);
    const prima = await conteggi(D.id);
    rifiutata(await unisci(D.id, {}));
    expect(await conteggi(D.id)).toEqual(prima);
  });

  it('R15 #9 source_id = 0: rifiutato, nulla cambia', async () => {
    const D = await nuovaScheda();
    await popola(D.id, { canone: false });
    const prima = await conteggi(D.id);
    rifiutata(await unisci(D.id, { source_id: 0 }));
    expect(await conteggi(D.id)).toEqual(prima);
  });

  it('R15 #10 S senza nessuna riga: l\'unione riesce, S sparisce, D resta uguale', async () => {
    const D = await nuovaScheda();
    const S = await nuovaScheda();
    await popola(D.id);
    const primaD = await conteggi(D.id);
    expect((await unisci(D.id, { source_id: S.id }))?.status).toBe(200);
    expect(await conteggi(S.id)).toEqual(NIENTE);
    expect(await conteggi(D.id)).toEqual(primaD);
  });

  it('R15 #11 una terza scheda E non viene toccata dall\'unione di S in D', async () => {
    const D = await nuovaScheda();
    const S = await nuovaScheda();
    const E = await nuovaScheda();
    await popola(S.id);
    await popola(E.id);
    const primaE = await conteggi(E.id);
    expect((await unisci(D.id, { source_id: S.id }))?.status).toBe(200);
    expect(await conteggi(E.id)).toEqual(primaE);
  });

  it('R15 #12 S con due righe per ciascun tipo (tranne il canone): passano tutte, dopo nulla punta a S', async () => {
    const D = await nuovaScheda();
    const S = await nuovaScheda();
    await popola(S.id);
    await popola(S.id, { canone: false });
    expect((await unisci(D.id, { source_id: S.id }))?.status).toBe(200);
    expect(await conteggi(D.id)).toEqual({
      clienti: 1,
      preventivi: 2,
      fatture: 2,
      intestatari: 2,
      canoni: 1,
      interventi: 2,
      lavori: 2,
      richieste: 2,
      pagamenti: 2,
    });
    expect(await conteggi(S.id)).toEqual(NIENTE);
  });

  it('R15 #13 source_id come stringa ("<id di S>"): rifiutato (4xx), S e D restano identiche', async () => {
    const D = await nuovaScheda();
    const S = await nuovaScheda();
    await popola(D.id, { canone: false });
    await popola(S.id);
    const primaD = await righe(D.id);
    const primaS = await righe(S.id);
    rifiutata(await unisci(D.id, { source_id: String(S.id) }));
    expect(await righe(S.id)).toEqual(primaS);
    expect(await righe(D.id)).toEqual(primaD);
  });

  it('R15 #14 dopo l\'unione la sessione del portale aperta da S non vale più: clienteDallaRichiesta → null', async () => {
    const D = await nuovaScheda();
    const S = await nuovaScheda();
    await popola(S.id);
    const cookie = await cookieSessione(S.id);
    // prima dell'unione la sessione vale: il test non è vuoto
    expect(await clienteDallaRichiesta(richiesta(`${AREA}/portale`, { cookie }))).toBe(S.id);
    expect((await unisci(D.id, { source_id: S.id }))?.status).toBe(200);
    expect(await clienteDallaRichiesta(richiesta(`${AREA}/portale`, { cookie }))).toBeNull();
  });

  it('R15 #15 dopo l\'unione il cookie di S non accetta dal portale il preventivo passato a D: rifiutato, resta inviato, nessuna email', async () => {
    const D = await nuovaScheda();
    const S = await nuovaScheda();
    const s = await popola(S.id);
    const cookie = await cookieSessione(S.id);
    expect((await unisci(D.id, { source_id: S.id }))?.status).toBe(200);
    rete = fetchFinto();
    vi.stubGlobal('fetch', rete.f);
    const r = await accettaPortale(
      richiesta(`${AREA}/api/portale/accetta`, { method: 'POST', body: { preventivo_id: s.preventivo }, cookie })
    ).catch(() => null);
    await finisci();
    rifiutata(r);
    const [p] = await sql`SELECT stato, accettato_at, cliente_id FROM preventivi WHERE id = ${s.preventivo}`;
    expect(p).toEqual({ stato: 'inviato', accettato_at: null, cliente_id: D.id });
    expect(rete.chiamate.filter((c) => c.url === 'https://api.resend.com/emails').length).toBe(0);
  });

  it('R15 #16 due canoni, D senza altre righe: rifiutata, i preventivi, le fatture e le richieste di S restano di S (nulla spostato a metà)', async () => {
    const D = await nuovaScheda();
    const S = await nuovaScheda();
    await sql`INSERT INTO canoni (cliente_id, ore_mese, prezzo_mese, tariffa_extra, inizio) VALUES (${D.id}, 5, 250, 40, ${giorno(-30)})`;
    await popola(S.id);
    await popola(S.id, { canone: false });
    const primaS = await righe(S.id);
    const primaD = await righe(D.id);
    rifiutata(await unisci(D.id, { source_id: S.id }));
    expect(await conteggi(S.id)).toEqual({
      clienti: 1,
      preventivi: 2,
      fatture: 2,
      intestatari: 2,
      canoni: 1,
      interventi: 2,
      lavori: 2,
      richieste: 2,
      pagamenti: 2,
    });
    expect(await righe(S.id)).toEqual(primaS);
    expect(await righe(D.id)).toEqual(primaD);
  });

  it('R15 #19 dopo l\'unione la sessione di D, aperta prima, accetta dal portale il preventivo arrivato da S: 200 e conferma all\'email di D', async () => {
    const D = await nuovaScheda();
    const S = await nuovaScheda();
    const s = await popola(S.id);
    const cookieD = await cookieSessione(D.id);
    expect((await unisci(D.id, { source_id: S.id }))?.status).toBe(200);
    rete = fetchFinto();
    vi.stubGlobal('fetch', rete.f);
    const r = await accettaPortale(
      richiesta(`${AREA}/api/portale/accetta`, { method: 'POST', body: { preventivo_id: s.preventivo }, cookie: cookieD })
    ).catch(() => null);
    await finisci();
    expect(r?.status).toBe(200);
    const [p] = await sql`SELECT stato, cliente_id, accettato_email FROM preventivi WHERE id = ${s.preventivo}`;
    expect(p).toEqual({ stato: 'accettato', cliente_id: D.id, accettato_email: D.email });
    const destinatari = rete.chiamate
      .filter((c) => c.url === 'https://api.resend.com/emails')
      .map((c) => (JSON.parse(String(c.body)) as { to: string[] }).to);
    expect(destinatari.length).toBe(2);
    expect(destinatari.filter((t) => t.includes(D.email)).length).toBe(1);
    expect(destinatari.filter((t) => t.includes(S.email)).length).toBe(0);
  });

  it('R15 #20 D con due sessioni e S con due: dopo l\'unione valgono entrambe quelle di D e nessuna di S', async () => {
    const D = await nuovaScheda();
    const S = await nuovaScheda();
    await popola(S.id, { canone: false });
    const cookieD1 = await cookieSessione(D.id);
    const cookieD2 = await cookieSessione(D.id);
    const cookieS1 = await cookieSessione(S.id);
    const cookieS2 = await cookieSessione(S.id);
    expect((await unisci(D.id, { source_id: S.id }))?.status).toBe(200);
    const chi = (cookie: string) => clienteDallaRichiesta(richiesta(`${AREA}/portale`, { cookie }));
    expect(await chi(cookieD1)).toBe(D.id);
    expect(await chi(cookieD2)).toBe(D.id);
    expect(await chi(cookieS1)).toBeNull();
    expect(await chi(cookieS2)).toBeNull();
  });

  it('R15 #21 un\'unione rifiutata (due canoni) non tocca le sessioni: quelle di S e di D valgono ancora', async () => {
    const D = await nuovaScheda();
    const S = await nuovaScheda();
    await popola(D.id);
    await popola(S.id);
    const cookieD = await cookieSessione(D.id);
    const cookieS = await cookieSessione(S.id);
    rifiutata(await unisci(D.id, { source_id: S.id }));
    expect(await clienteDallaRichiesta(richiesta(`${AREA}/portale`, { cookie: cookieD }))).toBe(D.id);
    expect(await clienteDallaRichiesta(richiesta(`${AREA}/portale`, { cookie: cookieS }))).toBe(S.id);
  });
});
