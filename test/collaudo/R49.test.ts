// Visibili · R49 · Preventivi dalla pagina: creazione (totale, token, inviato), elenco, cancellazione (aperture tolte, fatture staccate), riepilogo delle fatture collegate e delle visite; senza admin 401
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
const oggiRoma = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
/** 'AAAA-MM-GG' più n giorni di calendario. */
const piu = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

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
/** Fattura collegata a un preventivo, con la sua società; importo in euro. */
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

describe('R49 · preventivi dalla pagina', () => {
  it('R49 #1 POST /api/preventivi: voci 2 × 150 e 1 × 99,50 → totale 399,50, stato inviato, token lungo; la risposta è la riga salvata', async () => {
    const oggetto = uid('Sito ');
    const r = await chiama(() =>
      creaPreventivo(
        richiesta(`${APP}/api/preventivi`, {
          method: 'POST',
          body: {
            cliente: { nome: 'Ada Finta', email: 'ada.r49@esempio.test' },
            oggetto,
            voci: [
              { descrizione: 'Pagine', quantita: 2, prezzo: 150 },
              { descrizione: 'Modulo', quantita: 1, prezzo: 99.5 },
            ],
            scadenza: traGiorni(10),
          },
        })
      )
    );
    expect(r?.status).toBe(200);
    const c = (await r!.json()) as Riga;
    expect(Number(c.totale)).toBe(399.5);
    expect(c.stato).toBe('inviato');
    expect(String(c.token)).toMatch(/^[A-Za-z0-9_-]{22,}$/);
    const [riga] = await sql`SELECT * FROM preventivi WHERE id = ${c.id}`;
    expect(Number(riga.totale)).toBe(399.5);
    expect(riga.stato).toBe('inviato');
    expect(riga.token).toBe(c.token);
    expect(riga.oggetto).toBe(oggetto);
  });

  it('R49 #2 due preventivi creati dalla rotta hanno token diversi', async () => {
    const corpo = { cliente: { nome: 'Bruno Finto', email: 'bruno.r49@esempio.test' }, oggetto: 'Stesso oggetto', voci: [{ descrizione: 'X', quantita: 1, prezzo: 10 }] };
    const a = (await (await chiama(() => creaPreventivo(richiesta(`${APP}/api/preventivi`, { method: 'POST', body: corpo }))))!.json()) as Riga;
    const b = (await (await chiama(() => creaPreventivo(richiesta(`${APP}/api/preventivi`, { method: 'POST', body: corpo }))))!.json()) as Riga;
    expect(a.id).not.toBe(b.id);
    expect(a.token).not.toBe(b.token);
  });

  it('R49 #3 GET /api/preventivi li elenca tutti', async () => {
    await nuovoPreventivo();
    await nuovoPreventivo();
    const r = await chiama(() => elencoPreventivi(richiesta(`${APP}/api/preventivi`)));
    expect(r?.status).toBe(200);
    const ids = ((await r!.json()) as Riga[]).map((x) => x.id).sort((x: number, y: number) => x - y);
    const attesi = (await sql`SELECT id FROM preventivi ORDER BY id`).map((x) => x.id);
    expect(ids).toEqual(attesi);
  });

  it('R49 #4 DELETE /api/preventivi/[id] toglie il preventivo e le sue aperture; la fattura collegata resta e non punta più a lui', async () => {
    const p = await nuovoPreventivo();
    await visita(p.id, 30, false);
    await visita(p.id, 40, true);
    const f = await nuovaFattura(p.id, 500, 'Alfa Srl');
    await pagamento(f.id, 10000);
    const r = await chiama(() => eliminaPreventivo(richiesta(`${APP}/api/preventivi/${p.id}`, { method: 'DELETE' }), parametri({ id: String(p.id) })));
    expect(r?.status).toBe(200);
    expect(await r!.json()).toEqual({ ok: true });
    expect((await sql`SELECT id FROM preventivi WHERE id = ${p.id}`).length).toBe(0);
    expect((await sql`SELECT id FROM preventivi_visite WHERE preventivo_id = ${p.id}`).length).toBe(0);
    const [fDopo] = await sql`SELECT * FROM fatture WHERE id = ${f.id}`;
    expect(fDopo.preventivo_id).toBeNull();
    expect(Number(fDopo.importo)).toBe(500);
    expect((await sql`SELECT importo FROM pagamenti_fattura WHERE fattura_id = ${f.id}`).map((x) => x.importo)).toEqual([10000]);
  });

  it('R49 #5 GET /api/preventivi/[id]/fatture: totale 1000, fatture 600 e 300 di due società, pagamenti 200 e 100 → riepilogo esatto', async () => {
    const p = await nuovoPreventivo([{ descrizione: 'Sito', quantita: 1, prezzo: 1000 }]);
    const f1 = await nuovaFattura(p.id, 600, 'Alfa Srl');
    const f2 = await nuovaFattura(p.id, 300, 'Beta Srl');
    await pagamento(f1.id, 20000);
    await pagamento(f2.id, 10000);
    const r = await chiama(() => fatturePreventivo(richiesta(`${APP}/api/preventivi/${p.id}/fatture`), parametri({ id: String(p.id) })));
    expect(r?.status).toBe(200);
    const c = (await r!.json()) as { fatture: Riga[]; riepilogo: Riga };
    expect(c.fatture.map((x) => x.id).sort((x: number, y: number) => x - y)).toEqual([f1.id, f2.id].sort((x, y) => x - y));
    expect(c.riepilogo.totale_preventivo).toBe(1000);
    expect(c.riepilogo.fatturato).toBe(900);
    expect(c.riepilogo.incassato).toBe(300);
    expect(c.riepilogo.da_fatturare).toBe(100);
    expect(c.riepilogo.da_incassare).toBe(600);
    expect([...c.riepilogo.societa].sort()).toEqual(['Alfa Srl', 'Beta Srl']);
  });

  it('R49 #6 GET /api/preventivi/[id]/visite: tre aperture (30 s, 45 s con PDF, 0 s con PDF) → aperture 3, pdf_scaricati 2, tempo_totale_s 75', async () => {
    const p = await nuovoPreventivo();
    await visita(p.id, 30, false);
    await visita(p.id, 45, true);
    await visita(p.id, 0, true);
    const r = await chiama(() => visitePreventivo(richiesta(`${APP}/api/preventivi/${p.id}/visite`), parametri({ id: String(p.id) })));
    expect(r?.status).toBe(200);
    const c = (await r!.json()) as { riepilogo: Riga; visite: Riga[] };
    expect(c.riepilogo.aperture).toBe(3);
    expect(c.riepilogo.pdf_scaricati).toBe(2);
    expect(c.riepilogo.tempo_totale_s).toBe(75);
    expect(c.visite.length).toBe(3);
    expect(c.visite.map((v) => v.durata_s).sort((x: number, y: number) => x - y)).toEqual([0, 30, 45]);
  });

  it('R49 #7 senza admin POST /api/preventivi risponde 401 e non crea nulla', async () => {
    const prima = await fotografia();
    sessione.valore = null;
    const r = await chiama(() =>
      creaPreventivo(
        richiesta(`${APP}/api/preventivi`, {
          method: 'POST',
          body: { cliente: { nome: 'Intruso', email: 'intruso@esempio.test' }, oggetto: 'No', voci: [{ descrizione: 'X', quantita: 1, prezzo: 1 }] },
        })
      )
    );
    expect(r?.status).toBe(401);
    expect(await fotografia()).toEqual(prima);
  });

  it('R49 #24 POST con uno sconto (1 × 1000 e 1 × −100): totale 900 (risposta O3)', async () => {
    const r = await chiama(() =>
      creaPreventivo(
        richiesta(`${APP}/api/preventivi`, {
          method: 'POST',
          body: {
            cliente: { nome: 'Gino Finto', email: 'gino.r49@esempio.test' },
            oggetto: 'Sito con sconto',
            voci: [
              { descrizione: 'Sito', quantita: 1, prezzo: 1000 },
              { descrizione: 'Sconto', quantita: 1, prezzo: -100 },
            ],
            scadenza: traGiorni(10),
          },
        })
      )
    );
    expect(r?.status).toBe(200);
    const c = (await r!.json()) as Riga;
    const [riga] = await sql`SELECT totale::text AS t FROM preventivi WHERE id = ${c.id}`;
    expect(riga.t).toBe('900.00');
  });

  it('R49 #25 POST con una scadenza a 40 giorni e senza data: si salva oggi (Roma) più 15 giorni (risposte O4, O7)', async () => {
    const r = await chiama(() =>
      creaPreventivo(
        richiesta(`${APP}/api/preventivi`, {
          method: 'POST',
          body: {
            cliente: { nome: 'Ilaria Finta', email: 'ilaria.r49@esempio.test' },
            oggetto: 'Scadenza lontana',
            voci: [{ descrizione: 'Sito', quantita: 1, prezzo: 500 }],
            scadenza: traGiorni(40),
          },
        })
      )
    );
    expect(r?.status).toBe(200);
    const c = (await r!.json()) as Riga;
    const [riga] = await sql`SELECT to_char(scadenza, 'YYYY-MM-DD') AS s FROM preventivi WHERE id = ${c.id}`;
    expect(riga.s).toBe(piu(oggiRoma(), 15));
  });

  it('R49 #35 POST senza scadenza e senza data, modello mai cambiato: la scadenza è oggi (Roma) più 15, non NULL (P2)', async () => {
    await sql`DELETE FROM impostazioni WHERE chiave = 'modello_preventivo'`;
    const r = await chiama(() =>
      creaPreventivo(
        richiesta(`${APP}/api/preventivi`, {
          method: 'POST',
          body: {
            cliente: { nome: 'Olga Finta', email: 'olga.r49@esempio.test' },
            oggetto: 'Senza scadenza',
            voci: [{ descrizione: 'Sito', quantita: 1, prezzo: 500 }],
          },
        })
      )
    );
    expect(r?.status).toBe(200);
    const c = (await r!.json()) as Riga;
    const [riga] = await sql`SELECT to_char(scadenza, 'YYYY-MM-DD') AS s FROM preventivi WHERE id = ${c.id}`;
    expect(riga.s).toBe(piu(oggiRoma(), 15));
  });

  it('R49 #36 POST con meta: null (come assente) e con un meta senza preventivo: 200, la data è il giorno di creazione e la scadenza oggi (Roma) più 15 (S19)', async () => {
    await sql`DELETE FROM impostazioni WHERE chiave = 'modello_preventivo'`;
    const metaSenzaPreventivo = {
      cliente: { nome: 'Pia Finta', email: 'pia.r49@esempio.test' },
      sezioni: { tempi: 'Due settimane dalla firma' },
    };
    for (const meta of [null, metaSenzaPreventivo]) {
      const oggetto = uid('Meta S19 ');
      const r = await chiama(() =>
        creaPreventivo(
          richiesta(`${APP}/api/preventivi`, {
            method: 'POST',
            body: { cliente: { nome: 'Pia Finta', email: 'pia.r49@esempio.test' }, oggetto, voci: [{ descrizione: 'Sito', quantita: 1, prezzo: 500 }], meta },
          })
        )
      );
      expect({ meta, status: r?.status }).toEqual({ meta, status: 200 });
      const righe = await sql`SELECT to_char(scadenza, 'YYYY-MM-DD') AS s, totale FROM preventivi WHERE oggetto = ${oggetto}`;
      expect(righe).toHaveLength(1);
      expect({ meta, scadenza: righe[0].s }).toEqual({ meta, scadenza: piu(oggiRoma(), 15) });
      expect(Number(righe[0].totale)).toBe(500);
    }
  });

  it('R49 #37 POST: note → colonna note, iva true → colonna iva vera, cliente.azienda → cliente_azienda (S12)', async () => {
    const oggetto = uid('Colonne S12 ');
    const r = await chiama(() =>
      creaPreventivo(
        richiesta(`${APP}/api/preventivi`, {
          method: 'POST',
          body: {
            cliente: { nome: 'Rino Finto', azienda: 'Alfa Srl', email: 'rino.r49@esempio.test' },
            oggetto,
            voci: [{ descrizione: 'Sito', quantita: 1, prezzo: 500 }],
            note: 'Prezzi validi fino a fine mese',
            iva: true,
            scadenza: traGiorni(5),
          },
        })
      )
    );
    expect(r?.status).toBe(200);
    const c = (await r!.json()) as Riga;
    const [riga] = await sql`SELECT note, iva, cliente_azienda FROM preventivi WHERE id = ${c.id}`;
    expect(riga).toEqual({ note: 'Prezzi validi fino a fine mese', iva: true, cliente_azienda: 'Alfa Srl' });
    expect(riga.note).toBe(c.note);
    expect(riga.cliente_azienda).toBe(c.cliente_azienda);
  });
});
