// Nascosti · R49 · Preventivi dalla pagina: manutenzione fuori dal totale, 3 × 33,33, fatturato oltre il totale (da_fatturare 0), società ripetute, nessuna fattura, fatture di altri preventivi, decimali, più pagamenti, visite vuote o di altri, cancellazione mirata, id e corpi non validi, senza admin 401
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
  process.env.ADMIN_EMAIL = 'admin@esempio.test';
  process.env.MCP_AUTH_SECRET = 'segreto-finto-mcp';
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
import { ensureListinoSchema } from '@/lib/listino-db';
import { ensureScacchiSchema } from '@/lib/scacchi/db';
import { ensureMissioniSchema } from '@/lib/scacchi/missioni';
import { ensurePuzzleSchema } from '@/lib/scacchi/puzzle';
import { progressiFinali } from '@/lib/scacchi/finali-db';
import { allenamentiDal } from '@/lib/scacchi/allenamento';
import { inserisciPreventivo } from '@/lib/preventivi';
import * as rottaPreventivi from '@/app/api/preventivi/route';
import { DELETE as eliminaPreventivo } from '@/app/api/preventivi/[id]/route';
import { GET as fatturePreventivo } from '@/app/api/preventivi/[id]/fatture/route';
import { GET as visitePreventivo } from '@/app/api/preventivi/[id]/visite/route';

type Riga = Record<string, any>;
const sql = dbSql as unknown as Sql;
const creaPreventivo = rottaPreventivi.POST as unknown as (req: NextRequest) => Promise<Response>;
const elencoPreventivi = rottaPreventivi.GET as unknown as (req: NextRequest) => Promise<Response>;

// ── Aiuti ──
const APP = 'https://app.esempio.test';
const ADMIN = { user: { email: 'admin@esempio.test' }, expires: '2099-01-01T00:00:00.000Z' };
const finisci = async () => {
  while (pendenti.length) await pendenti.shift();
};
let contatore = 0;
const uid = (p: string) => `${p}${++contatore}${Math.random().toString(36).slice(2, 7)}`;
const traGiorni = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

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

function richiesta(url: string, { method = 'GET', body }: { method?: string; body?: unknown } = {}) {
  const h: Record<string, string> = { 'user-agent': 'Mozilla/5.0 (Macintosh) Chrome/130', host: new URL(url).host };
  if (body !== undefined) h['content-type'] = 'application/json';
  return new NextRequest(url, { method, headers: h, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
}
const parametri = <T extends Record<string, string>>(p: T) => ({ params: Promise.resolve(p) });
async function chiama(f: () => Promise<Response>) {
  const r = await f().catch(() => null);
  await finisci();
  return r;
}
const e4xx = (r: Response | null) => r !== null && r.status >= 400 && r.status <= 499;

async function fotografia() {
  return {
    clienti: await sql`SELECT * FROM clienti ORDER BY id`,
    preventivi: await sql`SELECT * FROM preventivi ORDER BY id`,
    fatture: await sql`SELECT * FROM fatture ORDER BY id`,
    intestatari: await sql`SELECT * FROM intestatari ORDER BY id`,
    pagamenti_fattura: await sql`SELECT * FROM pagamenti_fattura ORDER BY id`,
    preventivi_visite: await sql`SELECT * FROM preventivi_visite ORDER BY id`,
  };
}

async function nuovoPreventivo(voci = [{ descrizione: 'Sviluppo', quantita: 1, prezzo: 1000 }]) {
  const p = (await inserisciPreventivo({
    cliente: { nome: 'Cliente Finto', email: `${uid('prev')}@esempio.test` },
    oggetto: uid('Lavoro di prova '),
    voci,
    scadenza: traGiorni(10),
  })) as Riga;
  const [r] = await sql`SELECT * FROM preventivi WHERE id = ${p.id}`;
  return r as Riga;
}
async function nuovaFattura(preventivoId: number | null, importo: number, societa: string) {
  const [ins] = await sql`INSERT INTO intestatari (chiave, denominazione, piva) VALUES (${uid('CH')}, ${societa}, ${uid('IT')}) RETURNING id`;
  const [f] = await sql`INSERT INTO fatture (intestatario_id, preventivo_id, numero, anno, importo, imponibile, data, cliente_nome, cliente_piva)
    VALUES (${ins.id}, ${preventivoId}, ${uid('N')}, 2026, ${importo}, ${importo}, '2026-11-10', ${societa}, '01234567890') RETURNING *`;
  return f as Riga;
}
const pagamento = async (fatturaId: number, centesimi: number) =>
  sql`INSERT INTO pagamenti_fattura (fattura_id, data, importo) VALUES (${fatturaId}, '2026-11-20', ${centesimi})`;
async function visita(preventivoId: number, durata: number, pdf: boolean) {
  await sql`INSERT INTO preventivi_visite (preventivo_id, visita_id, durata_s, pdf) VALUES (${preventivoId}, ${uid('vis')}, ${durata}, ${pdf})`;
}
async function riepilogoFatture(id: number) {
  const r = await chiama(() => fatturePreventivo(richiesta(`${APP}/api/preventivi/${id}/fatture`), parametri({ id: String(id) })));
  expect(r?.status).toBe(200);
  return (await r!.json()) as { fatture: Riga[]; riepilogo: Riga };
}
async function riepilogoVisite(id: number) {
  const r = await chiama(() => visitePreventivo(richiesta(`${APP}/api/preventivi/${id}/visite`), parametri({ id: String(id) })));
  expect(r?.status).toBe(200);
  return (await r!.json()) as { riepilogo: Riga; visite: Riga[] };
}

beforeAll(async () => {
  await setup();
  await ensureCanoneSchema();
  await ensureVisiteSchema();
  await ensureTardivaSchema();
  await ensureConfermaSchema();
  await ensureListinoSchema();
  await ensureScacchiSchema();
  await ensureMissioniSchema();
  await ensurePuzzleSchema();
  await progressiFinali();
  await allenamentiDal(new Date().toISOString().slice(0, 10), null);
}, 60000);
beforeEach(() => {
  sessione.valore = ADMIN;
  rete = fetchFinto();
  vi.stubGlobal('fetch', rete.f);
});
afterEach(async () => {
  await finisci();
});

describe('R49 · preventivi dalla pagina (casi nascosti)', () => {
  it('R49 #8 POST con voce 1 × 1000 e manutenzione 300 in meta: totale 1000', async () => {
    const r = await chiama(() =>
      creaPreventivo(
        richiesta(`${APP}/api/preventivi`, {
          method: 'POST',
          body: {
            cliente: { nome: 'Carla Finta', email: 'carla.r49@esempio.test' },
            oggetto: 'Sito con manutenzione',
            voci: [{ descrizione: 'Sito', quantita: 1, prezzo: 1000 }],
            meta: {
              cliente: { nome: 'Carla Finta', email: 'carla.r49@esempio.test' },
              preventivo: { oggetto: 'Sito con manutenzione' },
              sezioni: { voci: { items: [{ descrizione: 'Sito', quantita: 1, prezzo: 1000 }] }, manutenzione: { descrizione: 'Manutenzione annuale', prezzo: 300 } },
            },
          },
        })
      )
    );
    expect(r?.status).toBe(200);
    const c = (await r!.json()) as Riga;
    expect(Number(c.totale)).toBe(1000);
    const [riga] = await sql`SELECT totale, stato FROM preventivi WHERE id = ${c.id}`;
    expect(Number(riga.totale)).toBe(1000);
    expect(riga.stato).toBe('inviato');
  });

  it('R49 #9 POST con voci 3 × 33,33: totale 99,99 salvato con due decimali', async () => {
    const r = await chiama(() =>
      creaPreventivo(
        richiesta(`${APP}/api/preventivi`, {
          method: 'POST',
          body: { cliente: { nome: 'Dino Finto', email: 'dino.r49@esempio.test' }, oggetto: 'Tre voci', voci: [{ descrizione: 'Ora', quantita: 3, prezzo: 33.33 }] },
        })
      )
    );
    expect(r?.status).toBe(200);
    const c = (await r!.json()) as Riga;
    const [riga] = await sql`SELECT totale::text AS t FROM preventivi WHERE id = ${c.id}`;
    expect(riga.t).toBe('99.99');
    expect(String(c.token)).toMatch(/^[A-Za-z0-9_-]{22,}$/);
  });

  it('R49 #10 fatturato oltre il totale: totale 1000, fatture 700 e 500 → fatturato 1200, da_fatturare 0 (mai sotto zero)', async () => {
    const p = await nuovoPreventivo([{ descrizione: 'Sito', quantita: 1, prezzo: 1000 }]);
    await nuovaFattura(p.id, 700, 'Delta Srl');
    await nuovaFattura(p.id, 500, 'Epsilon Srl');
    const { riepilogo } = await riepilogoFatture(p.id);
    expect(riepilogo.totale_preventivo).toBe(1000);
    expect(riepilogo.fatturato).toBe(1200);
    expect(riepilogo.da_fatturare).toBe(0);
    expect(riepilogo.incassato).toBe(0);
    expect(riepilogo.da_incassare).toBe(1200);
  });

  it('R49 #11 due fatture della stessa società: la ragione sociale compare una volta sola', async () => {
    const p = await nuovoPreventivo([{ descrizione: 'Sito', quantita: 1, prezzo: 500 }]);
    await nuovaFattura(p.id, 400, 'Gamma Srl');
    await nuovaFattura(p.id, 100, 'Gamma Srl');
    const c = await riepilogoFatture(p.id);
    expect(c.fatture.length).toBe(2);
    expect(c.riepilogo.societa).toEqual(['Gamma Srl']);
    expect(c.riepilogo.fatturato).toBe(500);
    expect(c.riepilogo.da_fatturare).toBe(0);
  });

  it('R49 #12 nessuna fattura collegata: totale 3 × 250 = 750, fatturato 0, da_fatturare 750, società vuote', async () => {
    const p = await nuovoPreventivo([{ descrizione: 'Giornata', quantita: 3, prezzo: 250 }]);
    const c = await riepilogoFatture(p.id);
    expect(c.fatture).toEqual([]);
    expect(c.riepilogo).toEqual({ totale_preventivo: 750, fatturato: 0, incassato: 0, da_fatturare: 750, da_incassare: 0, societa: [] });
  });

  it('R49 #13 le fatture di un altro preventivo e quelle senza preventivo non entrano nel riepilogo', async () => {
    const p = await nuovoPreventivo([{ descrizione: 'Sito', quantita: 1, prezzo: 1000 }]);
    const altro = await nuovoPreventivo();
    const mia = await nuovaFattura(p.id, 250, 'Zeta Srl');
    const fa = await nuovaFattura(altro.id, 900, 'Eta Srl');
    const fn = await nuovaFattura(null, 800, 'Theta Srl');
    await pagamento(fa.id, 50000);
    await pagamento(fn.id, 30000);
    await pagamento(mia.id, 5000);
    const c = await riepilogoFatture(p.id);
    expect(c.fatture.map((x) => x.id)).toEqual([mia.id]);
    expect(c.riepilogo).toEqual({ totale_preventivo: 1000, fatturato: 250, incassato: 50, da_fatturare: 750, da_incassare: 200, societa: ['Zeta Srl'] });
  });

  it('R49 #14 decimali: fatture 333,33 e 166,67, pagamento 12,34 → fatturato 500, incassato 12,34, da_incassare 487,66', async () => {
    const p = await nuovoPreventivo([{ descrizione: 'Sito', quantita: 1, prezzo: 1000 }]);
    const f1 = await nuovaFattura(p.id, 333.33, 'Iota Srl');
    await nuovaFattura(p.id, 166.67, 'Kappa Srl');
    await pagamento(f1.id, 1234);
    const { riepilogo } = await riepilogoFatture(p.id);
    expect(riepilogo.fatturato).toBeCloseTo(500, 2);
    expect(riepilogo.incassato).toBeCloseTo(12.34, 2);
    expect(riepilogo.da_fatturare).toBeCloseTo(500, 2);
    expect(riepilogo.da_incassare).toBeCloseTo(487.66, 2);
  });

  it('R49 #15 più pagamenti sulla stessa fattura: 100 + 200 + 50 su 400 → incassato 350, da_incassare 50', async () => {
    const p = await nuovoPreventivo([{ descrizione: 'Sito', quantita: 1, prezzo: 400 }]);
    const f = await nuovaFattura(p.id, 400, 'Lambda Srl');
    await pagamento(f.id, 10000);
    await pagamento(f.id, 20000);
    await pagamento(f.id, 5000);
    const { riepilogo } = await riepilogoFatture(p.id);
    expect(riepilogo).toEqual({ totale_preventivo: 400, fatturato: 400, incassato: 350, da_fatturare: 0, da_incassare: 50, societa: ['Lambda Srl'] });
  });

  it('R49 #16 nessuna apertura: aperture 0, pdf_scaricati 0, tempo_totale_s 0, nessuna visita', async () => {
    const p = await nuovoPreventivo();
    const c = await riepilogoVisite(p.id);
    expect(c.riepilogo.aperture).toBe(0);
    expect(c.riepilogo.pdf_scaricati).toBe(0);
    expect(c.riepilogo.tempo_totale_s).toBe(0);
    expect(c.visite).toEqual([]);
  });

  it('R49 #17 le aperture di un altro preventivo non contano; durate lunghe senza PDF: 3600 + 7200 → 10800', async () => {
    const p = await nuovoPreventivo();
    const altro = await nuovoPreventivo();
    await visita(p.id, 3600, false);
    await visita(p.id, 7200, false);
    await visita(altro.id, 50, true);
    await visita(altro.id, 60, true);
    const c = await riepilogoVisite(p.id);
    expect(c.riepilogo.aperture).toBe(2);
    expect(c.riepilogo.pdf_scaricati).toBe(0);
    expect(c.riepilogo.tempo_totale_s).toBe(10800);
    expect(c.visite.length).toBe(2);
  });

  it('R49 #18 DELETE toglie solo quel preventivo: gli altri e le loro aperture restano', async () => {
    const p = await nuovoPreventivo();
    const altro = await nuovoPreventivo();
    await visita(p.id, 10, false);
    await visita(altro.id, 20, true);
    const altroPrima = (await sql`SELECT * FROM preventivi WHERE id = ${altro.id}`)[0];
    const visiteAltroPrima = await sql`SELECT * FROM preventivi_visite WHERE preventivo_id = ${altro.id} ORDER BY id`;
    const r = await chiama(() => eliminaPreventivo(richiesta(`${APP}/api/preventivi/${p.id}`, { method: 'DELETE' }), parametri({ id: String(p.id) })));
    expect(r?.status).toBe(200);
    expect((await sql`SELECT * FROM preventivi WHERE id = ${altro.id}`)[0]).toEqual(altroPrima);
    expect(await sql`SELECT * FROM preventivi_visite WHERE preventivo_id = ${altro.id} ORDER BY id`).toEqual(visiteAltroPrima);
    expect((await sql`SELECT id FROM preventivi_visite WHERE preventivo_id = ${p.id}`).length).toBe(0);
  });

  it('R49 #19 DELETE con id inesistente o non numerico: 4xx e nulla cambia', async () => {
    await nuovoPreventivo();
    const prima = await fotografia();
    for (const id of ['999999', 'abc']) {
      const r = await chiama(() => eliminaPreventivo(richiesta(`${APP}/api/preventivi/${id}`, { method: 'DELETE' }), parametri({ id })));
      expect(e4xx(r)).toBe(true);
    }
    expect(await fotografia()).toEqual(prima);
  });

  it('R49 #20 POST con corpo non JSON, senza oggetto o con voci non array: 4xx e nessuna riga', async () => {
    const prima = await fotografia();
    const corpi: unknown[] = [
      'non json',
      { cliente: { nome: 'Ezio Finto', email: 'ezio.r49@esempio.test' }, voci: [{ descrizione: 'X', quantita: 1, prezzo: 10 }] },
      { cliente: { nome: 'Ezio Finto', email: 'ezio.r49@esempio.test' }, oggetto: 'Voci sbagliate', voci: 'tante' },
    ];
    for (const body of corpi) {
      const r = await chiama(() => creaPreventivo(richiesta(`${APP}/api/preventivi`, { method: 'POST', body })));
      expect(e4xx(r)).toBe(true);
    }
    expect(await fotografia()).toEqual(prima);
  });

  it('R49 #21 riepilogo fatture e visite di un preventivo inesistente: 4xx', async () => {
    const r1 = await chiama(() => fatturePreventivo(richiesta(`${APP}/api/preventivi/999999/fatture`), parametri({ id: '999999' })));
    expect(e4xx(r1)).toBe(true);
    const r2 = await chiama(() => visitePreventivo(richiesta(`${APP}/api/preventivi/999999/visite`), parametri({ id: '999999' })));
    expect(e4xx(r2)).toBe(true);
  });

  it('R49 #22 senza admin DELETE risponde 401 e non cambia nulla', async () => {
    const p = await nuovoPreventivo();
    await visita(p.id, 15, true);
    const prima = await fotografia();
    sessione.valore = null;
    const r = await chiama(() => eliminaPreventivo(richiesta(`${APP}/api/preventivi/${p.id}`, { method: 'DELETE' }), parametri({ id: String(p.id) })));
    expect(r?.status).toBe(401);
    expect(await fotografia()).toEqual(prima);
  });

  it('R49 #23 senza admin elenco, riepilogo fatture e riepilogo visite rispondono 401 senza dati', async () => {
    const p = await nuovoPreventivo();
    await nuovaFattura(p.id, 100, 'Mu Srl');
    sessione.valore = null;
    const r1 = await chiama(() => elencoPreventivi(richiesta(`${APP}/api/preventivi`)));
    expect(r1?.status).toBe(401);
    const r2 = await chiama(() => fatturePreventivo(richiesta(`${APP}/api/preventivi/${p.id}/fatture`), parametri({ id: String(p.id) })));
    expect(r2?.status).toBe(401);
    expect(((await r2!.json().catch(() => ({}))) as Riga).riepilogo).toBeUndefined();
    const r3 = await chiama(() => visitePreventivo(richiesta(`${APP}/api/preventivi/${p.id}/visite`), parametri({ id: String(p.id) })));
    expect(r3?.status).toBe(401);
    expect(((await r3!.json().catch(() => ({}))) as Riga).riepilogo).toBeUndefined();
  });

  const oggiRoma = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const piu = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
  const corpo = (o: Record<string, unknown>) => ({
    cliente: { nome: 'Lea Finta', email: `${uid('lea')}@esempio.test` },
    oggetto: uid('Prova scadenza '),
    voci: [{ descrizione: 'Sito', quantita: 1, prezzo: 500 }],
    ...o,
  });
  async function crea(body: unknown) {
    return chiama(() => creaPreventivo(richiesta(`${APP}/api/preventivi`, { method: 'POST', body })));
  }
  const scadenzaDi = async (id: number) => (await sql`SELECT to_char(scadenza, 'YYYY-MM-DD') AS s FROM preventivi WHERE id = ${id}`)[0].s as string;

  it('R49 #26 POST con totale finale negativo (1 × 100 e 1 × −150): 4xx e nessuna riga (risposta O3)', async () => {
    const prima = await fotografia();
    const r = await crea(corpo({ voci: [{ descrizione: 'Sito', quantita: 1, prezzo: 100 }, { descrizione: 'Sconto', quantita: 1, prezzo: -150 }] }));
    expect(e4xx(r)).toBe(true);
    expect(await fotografia()).toEqual(prima);
  });

  it('R49 #27 POST con sconto che porta il totale a 0 (1 × 300 e 1 × −300): ammesso, totale 0,00', async () => {
    const r = await crea(corpo({ voci: [{ descrizione: 'Sito', quantita: 1, prezzo: 300 }, { descrizione: 'Omaggio', quantita: 1, prezzo: -300 }] }));
    expect(r?.status).toBe(200);
    const c = (await r!.json()) as Riga;
    const [riga] = await sql`SELECT totale::text AS t FROM preventivi WHERE id = ${c.id}`;
    expect(riga.t).toBe('0.00');
  });

  it('R49 #28 POST con tre voci da 1 × 0,333: totale 1,00 (risposta O2)', async () => {
    const r = await crea(corpo({ voci: [1, 2, 3].map((n) => ({ descrizione: `Voce ${n}`, quantita: 1, prezzo: 0.333 })) }));
    expect(r?.status).toBe(200);
    const c = (await r!.json()) as Riga;
    const [riga] = await sql`SELECT totale::text AS t FROM preventivi WHERE id = ${c.id}`;
    expect(riga.t).toBe('1.00');
  });

  it('R49 #29 POST con meta.preventivo.data 2027-03-01: scadenza 2027-04-30 → 2027-03-16 anche in meta; 2027-03-10 resta (risposte O4, O8)', async () => {
    const lontana = await crea(
      corpo({
        scadenza: '2027-04-30',
        meta: { cliente: { nome: 'Lea Finta', email: 'lea.meta@esempio.test' }, preventivo: { oggetto: 'Con data', data: '2027-03-01', scadenza: '2027-04-30' }, sezioni: {} },
      })
    );
    expect(lontana?.status).toBe(200);
    const a = (await lontana!.json()) as Riga;
    expect(await scadenzaDi(a.id)).toBe('2027-03-16');
    const [ma] = await sql`SELECT meta FROM preventivi WHERE id = ${a.id}`;
    expect(ma.meta.preventivo.scadenza).toBe('2027-03-16');
    const vicina = await crea(
      corpo({
        scadenza: '2027-03-10',
        meta: { cliente: { nome: 'Lea Finta', email: 'lea.meta@esempio.test' }, preventivo: { oggetto: 'Con data', data: '2027-03-01', scadenza: '2027-03-10' }, sezioni: {} },
      })
    );
    expect(vicina?.status).toBe(200);
    expect(await scadenzaDi(((await vicina!.json()) as Riga).id)).toBe('2027-03-10');
  });

  it('R49 #30 POST senza data: bordo dei 15 giorni da oggi (Roma): +15 resta, +16 e +200 diventano +15, +3 resta', async () => {
    const oggi = oggiRoma();
    const casi: [string, string][] = [
      [piu(oggi, 15), piu(oggi, 15)],
      [piu(oggi, 16), piu(oggi, 15)],
      [piu(oggi, 200), piu(oggi, 15)],
      [piu(oggi, 3), piu(oggi, 3)],
    ];
    for (const [scadenza, attesa] of casi) {
      const r = await crea(corpo({ scadenza }));
      expect(r?.status, scadenza).toBe(200);
      expect(await scadenzaDi(((await r!.json()) as Riga).id), scadenza).toBe(attesa);
    }
  });

  it('R49 #31 POST con scadenza prima della data del preventivo (meta data 2027-03-01, scadenza 2027-02-20): 4xx e nessuna riga (risposta O6)', async () => {
    const prima = await fotografia();
    const r = await crea(
      corpo({
        scadenza: '2027-02-20',
        meta: { cliente: { nome: 'Lea Finta', email: 'lea.meta@esempio.test' }, preventivo: { oggetto: 'Prima', data: '2027-03-01', scadenza: '2027-02-20' }, sezioni: {} },
      })
    );
    expect(e4xx(r)).toBe(true);
    expect(await fotografia()).toEqual(prima);
  });

  it('R49 #32 POST senza data con scadenza ieri (Roma): 4xx e nessuna riga (la data è oggi, risposte O6, O7)', async () => {
    const prima = await fotografia();
    const r = await crea(corpo({ scadenza: piu(oggiRoma(), -1) }));
    expect(e4xx(r)).toBe(true);
    expect(await fotografia()).toEqual(prima);
  });

  it('R49 #33 POST senza scadenza, modello mai cambiato: meta data 2027-03-01 → 2027-03-16; senza data → oggi (Roma) più 15; scadenza null come assente (P2)', async () => {
    await sql`DELETE FROM impostazioni WHERE chiave = 'modello_preventivo'`;
    const conData = await crea(
      corpo({ meta: { cliente: { nome: 'Lea Finta', email: 'lea.meta@esempio.test' }, preventivo: { oggetto: 'Con data', data: '2027-03-01' }, sezioni: {} } })
    );
    expect(conData?.status).toBe(200);
    expect(await scadenzaDi(((await conData!.json()) as Riga).id)).toBe('2027-03-16');
    const senzaData = await crea(corpo({}));
    expect(senzaData?.status).toBe(200);
    expect(await scadenzaDi(((await senzaData!.json()) as Riga).id)).toBe(piu(oggiRoma(), 15));
    const nulla = await crea(corpo({ scadenza: null }));
    expect(nulla?.status).toBe(200);
    expect(await scadenzaDi(((await nulla!.json()) as Riga).id)).toBe(piu(oggiRoma(), 15));
  });

  it('R49 #34 POST con scadenza già passata e meta data ancora più vecchia (data 2020-01-10, scadenza 2020-01-20): la rotta non è inserisciPreventivo, vale il tetto → 2020-01-20 entro i 15 giorni, e con 2020-03-01 → 2020-01-25 (P2)', async () => {
    const entro = await crea(
      corpo({ scadenza: '2020-01-20', meta: { cliente: { nome: 'Lea Finta', email: 'lea.meta@esempio.test' }, preventivo: { oggetto: 'Vecchio', data: '2020-01-10', scadenza: '2020-01-20' }, sezioni: {} } })
    );
    expect(entro?.status).toBe(200);
    expect(await scadenzaDi(((await entro!.json()) as Riga).id)).toBe('2020-01-20');
    const oltre = await crea(
      corpo({ scadenza: '2020-03-01', meta: { cliente: { nome: 'Lea Finta', email: 'lea.meta@esempio.test' }, preventivo: { oggetto: 'Vecchio', data: '2020-01-10', scadenza: '2020-03-01' }, sezioni: {} } })
    );
    expect(oltre?.status).toBe(200);
    expect(await scadenzaDi(((await oltre!.json()) as Riga).id)).toBe('2020-01-25');
  });

  it('R49 #38 meta senza preventivo: con meta {} 200 e scadenza oggi (Roma) più 15; con scadenza a 30 giorni → più 15; con scadenza ieri → 4xx e nessuna riga (S19, O6)', async () => {
    await sql`DELETE FROM impostazioni WHERE chiave = 'modello_preventivo'`;
    const oggi = oggiRoma();
    const vuoto = await crea(corpo({ meta: {} }));
    expect(vuoto?.status).toBe(200);
    expect(await scadenzaDi(((await vuoto!.json()) as Riga).id)).toBe(piu(oggi, 15));
    const meta = { cliente: { nome: 'Lea Finta', email: 'lea.meta@esempio.test' }, sezioni: { garanzia: 'Sei mesi' } };
    const lontana = await crea(corpo({ scadenza: piu(oggi, 30), meta }));
    expect(lontana?.status).toBe(200);
    expect(await scadenzaDi(((await lontana!.json()) as Riga).id)).toBe(piu(oggi, 15));
    const prima = await fotografia();
    const ieri = await crea(corpo({ scadenza: piu(oggi, -1), meta }));
    expect(e4xx(ieri)).toBe(true);
    expect(await fotografia()).toEqual(prima);
  });

  it('R49 #39 POST: note "" → NULL; iva false e iva assente → colonna iva falsa (vera solo con true) (S12)', async () => {
    const colonne = async (id: number) => (await sql`SELECT note, iva FROM preventivi WHERE id = ${id}`)[0] as Riga;
    const vuota = await crea(corpo({ note: '', iva: true }));
    expect(vuota?.status).toBe(200);
    expect(await colonne(((await vuota!.json()) as Riga).id)).toEqual({ note: null, iva: true });
    const falsa = await crea(corpo({ note: 'Nota breve', iva: false }));
    expect(falsa?.status).toBe(200);
    expect(await colonne(((await falsa!.json()) as Riga).id)).toEqual({ note: 'Nota breve', iva: false });
    const assente = await crea(corpo({}));
    expect(assente?.status).toBe(200);
    expect((await colonne(((await assente!.json()) as Riga).id)).iva).toBe(false);
  });
});
