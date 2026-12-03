// Nascosti · R16 · Cancellazione: fattura via intestatario, pagamenti, fattura pagata, altre schede intatte, preventivi accettati, più righe per tipo, fattura altrui sul preventivo, 404, visite e intestatari cancellati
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
import { DELETE as eliminaRotta } from '@/app/api/clienti/[id]/route';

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
async function nuovaScheda() {
  const nome = uid('scheda');
  const [c] = await sql`INSERT INTO clienti (nome, email, portale_attivo) VALUES (${nome}, ${nome + '@esempio.test'}, true) RETURNING *`;
  return c as Riga;
}
async function nuovoPreventivo(id: number) {
  const p = (await inserisciPreventivo({
    cliente: { nome: 'Cliente Finto', email: `${uid('prev')}@esempio.test` },
    oggetto: uid('Lavoro di prova '),
    voci: [{ descrizione: 'Sviluppo', quantita: 1, prezzo: 1000 }],
    scadenza: giorno(10),
  })) as Riga;
  await sql`UPDATE preventivi SET cliente_id = ${id} WHERE id = ${p.id}`;
  return p.id as number;
}
async function popola(id: number, o: { canone?: boolean } = {}) {
  await nuovoPreventivo(id);
  const [i] = await sql`INSERT INTO intestatari (chiave, denominazione, cliente_id) VALUES (${uid('chiave')}, 'Società Finta', ${id}) RETURNING id`;
  if (o.canone !== false) await sql`INSERT INTO canoni (cliente_id, ore_mese, prezzo_mese, tariffa_extra, inizio) VALUES (${id}, 10, 500, 50, ${giorno(-90)})`;
  const [r] = await sql`INSERT INTO richieste (cliente_id, testo) VALUES (${id}, ${uid('richiesta ')}) RETURNING id`;
  const [l] = await sql`INSERT INTO lavori (cliente_id, titolo) VALUES (${id}, ${uid('lavoro ')}) RETURNING id`;
  await sql`INSERT INTO interventi (cliente_id, data, descrizione, minuti, richiesta_id, lavoro_id) VALUES (${id}, ${giorno(-3)}, 'Intervento finto', 30, ${r.id}, ${l.id})`;
  return { intestatario: i.id as number };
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
  };
}
const NIENTE = { clienti: 0, preventivi: 0, fatture: 0, intestatari: 0, canoni: 0, interventi: 0, lavori: 0, richieste: 0 };
async function elimina(id: number) {
  sessione.valore = ADMIN;
  try {
    const r = await eliminaRotta(richiesta(`${APP}/api/clienti/${id}`, { method: 'DELETE' }), parametri({ id: String(id) })).catch(() => null);
    await finisci();
    return r;
  } finally {
    sessione.valore = null;
  }
}
async function rifiutataConMotivo(r: Response | null) {
  expect(r?.status ?? 0).toBeGreaterThanOrEqual(400);
  expect(r?.status ?? 0).toBeLessThan(500);
  const corpo = await r!.json();
  expect(typeof corpo.error).toBe('string');
  expect(corpo.error.trim().length).toBeGreaterThan(0);
  expect(corpo.error).toMatch(/fatture/i);
}
/** Invariante: nessuna riga di nessuna tabella punta alla scheda, né (tramite preventivo) alle sue visite. */
async function nessunaRigaPunta(id: number, preventivi: number[]) {
  expect(await conteggi(id)).toEqual(NIENTE);
  const [pg] = await sql`SELECT COUNT(*) AS n FROM pagamenti_fattura pf JOIN fatture f ON f.id = pf.fattura_id WHERE f.cliente_id = ${id}`;
  expect(Number(pg.n)).toBe(0);
  for (const p of preventivi) {
    expect((await sql`SELECT id FROM preventivi_visite WHERE preventivo_id = ${p}`).length).toBe(0);
    expect((await sql`SELECT id FROM preventivi WHERE id = ${p}`).length).toBe(0);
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

describe('R16 · cancellazione (casi nascosti)', () => {
  it('R16 #4 fattura legata alla scheda solo tramite il suo intestatario (cliente_id NULL): la cancellazione è rifiutata', async () => {
    const X = await nuovaScheda();
    const { intestatario } = await popola(X.id);
    const [f] = await sql`INSERT INTO fatture (cliente_id, intestatario_id, numero, anno, importo, data)
      VALUES (NULL, ${intestatario}, ${uid('F')}, 2026, 300, ${giorno(-5)}) RETURNING id`;
    const prima = await conteggi(X.id);
    await rifiutataConMotivo(await elimina(X.id));
    expect(await conteggi(X.id)).toEqual(prima);
    expect((await sql`SELECT id FROM fatture WHERE id = ${f.id}`).length).toBe(1);
  });

  it('R16 #5 fattura con un pagamento: rifiutata, fattura e pagamento restano', async () => {
    const X = await nuovaScheda();
    await popola(X.id);
    const [f] = await sql`INSERT INTO fatture (cliente_id, numero, anno, importo, data, stato) VALUES (${X.id}, ${uid('F')}, 2026, 300, ${giorno(-5)}, 'parziale') RETURNING id`;
    const [pg] = await sql`INSERT INTO pagamenti_fattura (fattura_id, data, importo) VALUES (${f.id}, ${giorno(-1)}, 15000) RETURNING id`;
    const prima = await conteggi(X.id);
    await rifiutataConMotivo(await elimina(X.id));
    expect(await conteggi(X.id)).toEqual(prima);
    expect((await sql`SELECT id FROM pagamenti_fattura WHERE id = ${pg.id}`).length).toBe(1);
  });

  it('R16 #6 una sola fattura, già pagata del tutto: la cancellazione è comunque rifiutata', async () => {
    const X = await nuovaScheda();
    await sql`INSERT INTO fatture (cliente_id, numero, anno, importo, data, stato, pagata_il) VALUES (${X.id}, ${uid('F')}, 2025, 300, ${giorno(-400)}, 'pagata', ${giorno(-390)})`;
    const prima = await conteggi(X.id);
    await rifiutataConMotivo(await elimina(X.id));
    expect(await conteggi(X.id)).toEqual(prima);
    expect(prima).toEqual({ ...NIENTE, clienti: 1, fatture: 1 });
  });

  it('R16 #7 cancellare X non tocca le righe di un\'altra scheda Y', async () => {
    const X = await nuovaScheda();
    const Y = await nuovaScheda();
    await popola(X.id);
    await popola(Y.id);
    const primaY = await conteggi(Y.id);
    expect((await elimina(X.id))?.status).toBe(200);
    expect(await conteggi(X.id)).toEqual(NIENTE);
    expect(await conteggi(Y.id)).toEqual(primaY);
  });

  it('R16 #8 scheda con soli preventivi accettati e rifiutati (nessuna fattura): si cancella con i preventivi', async () => {
    const X = await nuovaScheda();
    const p1 = await nuovoPreventivo(X.id);
    const p2 = await nuovoPreventivo(X.id);
    await sql`UPDATE preventivi SET stato = 'accettato', accettato_at = NOW() WHERE id = ${p1}`;
    await sql`UPDATE preventivi SET stato = 'rifiutato', rifiutato_at = NOW() WHERE id = ${p2}`;
    expect((await elimina(X.id))?.status).toBe(200);
    expect(await conteggi(X.id)).toEqual(NIENTE);
  });

  it('R16 #9 due fatture e molte righe: rifiutata, i conteggi restano esattamente quelli di prima', async () => {
    const X = await nuovaScheda();
    await popola(X.id);
    await popola(X.id, { canone: false });
    await sql`INSERT INTO fatture (cliente_id, numero, anno, importo, data) VALUES (${X.id}, ${uid('F')}, 2026, 100, ${giorno(-9)})`;
    await sql`INSERT INTO fatture (cliente_id, numero, anno, importo, data) VALUES (${X.id}, ${uid('F')}, 2026, 200, ${giorno(-8)})`;
    await rifiutataConMotivo(await elimina(X.id));
    expect(await conteggi(X.id)).toEqual({
      clienti: 1,
      preventivi: 2,
      fatture: 2,
      intestatari: 2,
      canoni: 1,
      interventi: 2,
      lavori: 2,
      richieste: 2,
    });
  });

  it('R16 #10 senza fatture ma con due righe per tipo: dopo la cancellazione nessuna riga punta all\'id cancellato', async () => {
    const X = await nuovaScheda();
    await popola(X.id);
    await popola(X.id, { canone: false });
    expect((await elimina(X.id))?.status).toBe(200);
    expect(await conteggi(X.id)).toEqual(NIENTE);
  });

  it('R16 #11 la fattura di un\'altra scheda Y non impedisce di cancellare X', async () => {
    const X = await nuovaScheda();
    const Y = await nuovaScheda();
    await popola(X.id);
    await sql`INSERT INTO fatture (cliente_id, numero, anno, importo, data) VALUES (${Y.id}, ${uid('F')}, 2026, 300, ${giorno(-5)})`;
    expect((await elimina(X.id))?.status).toBe(200);
    expect(await conteggi(X.id)).toEqual(NIENTE);
    expect((await conteggi(Y.id)).fatture).toBe(1);
  });

  it('R16 #14 una fattura della scheda Y punta (preventivo_id) a un preventivo di X: la cancellazione di X è rifiutata e nulla cambia', async () => {
    const X = await nuovaScheda();
    const Y = await nuovaScheda();
    await popola(X.id);
    const pX = await nuovoPreventivo(X.id);
    const [f] = await sql`INSERT INTO fatture (cliente_id, preventivo_id, numero, anno, importo, data)
      VALUES (${Y.id}, ${pX}, ${uid('F')}, 2026, 300, ${giorno(-5)}) RETURNING id`;
    const prima = await conteggi(X.id);
    await rifiutataConMotivo(await elimina(X.id));
    expect(await conteggi(X.id)).toEqual(prima);
    expect(prima.preventivi).toBe(2);
    const [dopo] = await sql`SELECT cliente_id, preventivo_id FROM fatture WHERE id = ${f.id}`;
    expect(dopo).toEqual({ cliente_id: Y.id, preventivo_id: pX });
    expect((await sql`SELECT id FROM preventivi WHERE id = ${pX}`).length).toBe(1);
  });

  it('R16 #15 la stessa scheda cancellata due volte: la prima 200, la seconda 404', async () => {
    const X = await nuovaScheda();
    await popola(X.id);
    expect((await elimina(X.id))?.status).toBe(200);
    expect((await elimina(X.id))?.status).toBe(404);
  });

  it('R16 #16 visite e intestatari: quelli di X sono cancellati (non staccati), quelli di Y restano', async () => {
    const X = await nuovaScheda();
    const Y = await nuovaScheda();
    const pX1 = await nuovoPreventivo(X.id);
    const pX2 = await nuovoPreventivo(X.id);
    const pY = await nuovoPreventivo(Y.id);
    for (const p of [pX1, pX1, pX2, pY]) await sql`INSERT INTO preventivi_visite (preventivo_id, visita_id) VALUES (${p}, ${uid('visita-')})`;
    const [iX] = await sql`INSERT INTO intestatari (chiave, denominazione, cliente_id) VALUES (${uid('chiave')}, 'Società X', ${X.id}) RETURNING id`;
    const [iY] = await sql`INSERT INTO intestatari (chiave, denominazione, cliente_id) VALUES (${uid('chiave')}, 'Società Y', ${Y.id}) RETURNING id`;
    expect((await elimina(X.id))?.status).toBe(200);
    expect((await sql`SELECT id FROM intestatari WHERE id = ${iX.id}`).length).toBe(0);
    expect((await sql`SELECT id FROM intestatari WHERE cliente_id IS NULL AND id = ${iX.id}`).length).toBe(0);
    expect((await sql`SELECT cliente_id FROM intestatari WHERE id = ${iY.id}`)[0]).toEqual({ cliente_id: Y.id });
    expect(Number((await sql`SELECT COUNT(*) AS n FROM preventivi_visite WHERE preventivo_id = ${pX1} OR preventivo_id = ${pX2}`)[0].n)).toBe(0);
    expect(Number((await sql`SELECT COUNT(*) AS n FROM preventivi_visite WHERE preventivo_id = ${pY}`)[0].n)).toBe(1);
  });

  it('R16 #17 invariante su più forme di scheda senza fatture: dopo ogni cancellazione riuscita nessuna riga punta all\'id', async () => {
    const forme: { preventivi: number; visite: number; canone: boolean; altre: number }[] = [
      { preventivi: 0, visite: 0, canone: false, altre: 0 },
      { preventivi: 1, visite: 0, canone: true, altre: 0 },
      { preventivi: 3, visite: 2, canone: false, altre: 1 },
      { preventivi: 2, visite: 1, canone: true, altre: 3 },
    ];
    for (const forma of forme) {
      const X = await nuovaScheda();
      const preventivi: number[] = [];
      for (let k = 0; k < forma.preventivi; k++) {
        const p = await nuovoPreventivo(X.id);
        preventivi.push(p);
        for (let v = 0; v < forma.visite; v++) await sql`INSERT INTO preventivi_visite (preventivo_id, visita_id) VALUES (${p}, ${uid('visita-')})`;
      }
      if (forma.canone) await sql`INSERT INTO canoni (cliente_id, ore_mese, prezzo_mese, tariffa_extra, inizio) VALUES (${X.id}, 10, 500, 50, ${giorno(-90)})`;
      for (let k = 0; k < forma.altre; k++) {
        await sql`INSERT INTO intestatari (chiave, denominazione, cliente_id) VALUES (${uid('chiave')}, 'Società Finta', ${X.id})`;
        const [r] = await sql`INSERT INTO richieste (cliente_id, testo) VALUES (${X.id}, ${uid('richiesta ')}) RETURNING id`;
        const [l] = await sql`INSERT INTO lavori (cliente_id, titolo) VALUES (${X.id}, ${uid('lavoro ')}) RETURNING id`;
        await sql`INSERT INTO interventi (cliente_id, data, descrizione, minuti, richiesta_id, lavoro_id) VALUES (${X.id}, ${giorno(-3)}, 'Intervento finto', 15, ${r.id}, ${l.id})`;
      }
      expect((await elimina(X.id))?.status).toBe(200);
      await nessunaRigaPunta(X.id, preventivi);
    }
  });
});
