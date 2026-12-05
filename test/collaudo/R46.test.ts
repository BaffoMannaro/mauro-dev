// Visibili · R46 · Listino dalla pagina: creazione di un'azione (nome obbligatorio), modifica e svuotamento con null, unione (unisci_in), cancellazione che rimette le voci da classificare, classificazione con il numero di voci, 401 senza admin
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
import { POST as creaAzioneRotta } from '@/app/api/listino/azioni/route';
import { PATCH as modificaAzioneRotta, DELETE as eliminaAzioneRotta } from '@/app/api/listino/azioni/[id]/route';
import { POST as classificaRotta } from '@/app/api/listino/classifica/route';

type Riga = Record<string, any>;
const sql = dbSql as unknown as Sql;

// ── Aiuti ──
const APP = 'https://app.esempio.test';
const ADMIN = { user: { email: 'admin@esempio.test' }, expires: '2099-01-01T00:00:00.000Z' };
const finisci = async () => {
  while (pendenti.length) await pendenti.shift();
};
let contatore = 0;
const uid = (p: string) => `${p}${++contatore}${Math.random().toString(36).slice(2, 7)}`;
const traGiorni = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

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
const json = async (r: Response | null) => (r ? ((await r.json().catch(() => null)) as any) : null);

async function fotografia() {
  return {
    azioni: await sql`SELECT * FROM azioni ORDER BY id`,
    voci_azioni: await sql`SELECT * FROM voci_azioni ORDER BY chiave`,
    preventivi: await sql`SELECT * FROM preventivi ORDER BY id`,
  };
}

const creaAzione = (body: unknown) => chiama(() => creaAzioneRotta(richiesta(`${APP}/api/listino/azioni`, { method: 'POST', body })));
const modificaAzione = (id: number | string, body: unknown) =>
  chiama(() => modificaAzioneRotta(richiesta(`${APP}/api/listino/azioni/${id}`, { method: 'PATCH', body }), parametri({ id: String(id) })));
const eliminaAzione = (id: number | string) =>
  chiama(() => eliminaAzioneRotta(richiesta(`${APP}/api/listino/azioni/${id}`, { method: 'DELETE' }), parametri({ id: String(id) })));
const classifica = (body: unknown) => chiama(() => classificaRotta(richiesta(`${APP}/api/listino/classifica`, { method: 'POST', body })));

async function nuovaAzione(extra: Record<string, unknown> = {}) {
  const r = await creaAzione({ nome: uid('Azione '), ...extra });
  expect(r?.status).toBe(200);
  return (await json(r)) as Riga;
}
/** n descrizioni nuove, ciascuna presente come voce in un solo preventivo. */
async function nuoveVoci(n: number) {
  const descrizioni = Array.from({ length: n }, () => uid('Voce lavoro '));
  await inserisciPreventivo({
    cliente: { nome: 'Cliente Finto', email: `${uid('prev')}@esempio.test` },
    oggetto: uid('Lavoro di prova '),
    voci: descrizioni.map((descrizione) => ({ descrizione, quantita: 1, prezzo: 100 })),
    scadenza: traGiorni(10),
  });
  return descrizioni;
}
const vociDi = async (azioneId: number) => Number(((await sql`SELECT COUNT(*)::int AS n FROM voci_azioni WHERE azione_id = ${azioneId}`) as Riga[])[0].n);
const rigaAzione = async (id: number) => ((await sql`SELECT id, nome, categoria, unita, note FROM azioni WHERE id = ${id}`) as Riga[])[0] as Riga | undefined;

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
  sessione.valore = null;
});
afterEach(async () => {
  await finisci();
});

describe('R46 · listino dalla pagina', () => {
  it('R46 #1 POST /api/listino/azioni crea l\'azione: la risposta è la riga scritta nel database', async () => {
    sessione.valore = ADMIN;
    const nome = uid('Landing page ');
    const r = await creaAzione({ nome, categoria: 'Siti', unita: 'progetto' });
    expect(r?.status).toBe(200);
    const j = await json(r);
    expect({ nome: j.nome, categoria: j.categoria, unita: j.unita, note: j.note }).toEqual({ nome, categoria: 'Siti', unita: 'progetto', note: null });
    expect(await rigaAzione(Number(j.id))).toEqual({ id: j.id, nome, categoria: 'Siti', unita: 'progetto', note: null });
  });

  it('R46 #2 senza nome o con corpo non JSON la creazione è rifiutata e nulla cambia', async () => {
    sessione.valore = ADMIN;
    const prima = await fotografia();
    const r1 = await creaAzione({ categoria: 'Siti' });
    const r2 = await creaAzione('nome=Landing');
    expect([e4xx(r1), e4xx(r2)]).toEqual([true, true]);
    expect(await fotografia()).toEqual(prima);
  });

  it('R46 #3 PATCH rinomina e cambia categoria; null svuota unità e note e lascia il resto', async () => {
    sessione.valore = ADMIN;
    const a = await nuovaAzione({ categoria: 'Siti', unita: 'ora', note: 'da rivedere' });
    const nome = uid('Sito vetrina ');
    const r1 = await modificaAzione(a.id, { nome, categoria: 'Siti web' });
    expect(r1?.status).toBe(200);
    expect(await rigaAzione(a.id)).toEqual({ id: a.id, nome, categoria: 'Siti web', unita: 'ora', note: 'da rivedere' });
    const r2 = await modificaAzione(a.id, { unita: null, note: null });
    expect(r2?.status).toBe(200);
    expect(await rigaAzione(a.id)).toEqual({ id: a.id, nome, categoria: 'Siti web', unita: null, note: null });
  });

  it('R46 #4 PATCH con unisci_in: tutte le voci dell\'azione passano all\'altra e l\'azione unita non esiste più', async () => {
    sessione.valore = ADMIN;
    const a = await nuovaAzione();
    const b = await nuovaAzione();
    const [d1, d2, d3] = await nuoveVoci(3);
    expect((await classifica({ descrizioni: [d1, d2], azione_id: a.id }))?.status).toBe(200);
    expect((await classifica({ descrizioni: [d3], azione_id: b.id }))?.status).toBe(200);
    const r = await modificaAzione(a.id, { unisci_in: b.id });
    expect(r?.status).toBe(200);
    expect(await rigaAzione(a.id)).toBeUndefined();
    expect(await vociDi(a.id)).toBe(0);
    expect(await vociDi(b.id)).toBe(3);
    expect((await rigaAzione(b.id))!.nome).toBe(b.nome);
  });

  it('R46 #5 DELETE toglie l\'azione e le sue voci tornano da classificare; le voci di un\'altra azione restano', async () => {
    sessione.valore = ADMIN;
    const a = await nuovaAzione();
    const b = await nuovaAzione();
    const [d1, d2, d3] = await nuoveVoci(3);
    await classifica({ descrizioni: [d1, d2], azione_id: a.id });
    await classifica({ descrizioni: [d3], azione_id: b.id });
    const r = await eliminaAzione(a.id);
    expect(r?.status).toBe(200);
    expect((await json(r)).ok).toBe(true);
    expect(await rigaAzione(a.id)).toBeUndefined();
    expect(await vociDi(a.id)).toBe(0);
    expect(await vociDi(b.id)).toBe(1);
  });

  it('R46 #6 classifica con azione_id risponde voci = numero di voci classificate; con azione_id null tornano da classificare', async () => {
    sessione.valore = ADMIN;
    const a = await nuovaAzione();
    const [d1, d2] = await nuoveVoci(2);
    const r1 = await classifica({ descrizioni: [d1, d2], azione_id: a.id });
    expect(r1?.status).toBe(200);
    expect(await json(r1)).toEqual({ ok: true, voci: 2 });
    expect(await vociDi(a.id)).toBe(2);
    const r2 = await classifica({ descrizioni: [d1, d2], azione_id: null });
    expect(r2?.status).toBe(200);
    expect((await json(r2)).voci).toBe(2);
    expect(await vociDi(a.id)).toBe(0);
  });

  it('R46 #7 senza sessione admin le quattro rotte del listino rispondono 401 e non cambiano nulla', async () => {
    sessione.valore = ADMIN;
    const a = await nuovaAzione();
    const b = await nuovaAzione();
    const [d1] = await nuoveVoci(1);
    await classifica({ descrizioni: [d1], azione_id: a.id });
    sessione.valore = null;
    const prima = await fotografia();
    const risposte = [
      await creaAzione({ nome: uid('Azione ') }),
      await modificaAzione(a.id, { nome: uid('Altro ') }),
      await modificaAzione(a.id, { unisci_in: b.id }),
      await eliminaAzione(a.id),
      await classifica({ descrizioni: [d1], azione_id: null }),
    ];
    expect(risposte.map((r) => r?.status)).toEqual([401, 401, 401, 401, 401]);
    expect(await fotografia()).toEqual(prima);
  });

  // Risposta O74: nome vuoto o di soli spazi rifiutato; nome già usato: 4xx.
  it('R46 #18 creazione con nome vuoto, di soli spazi o già usato da un\'altra azione: 4xx e nulla cambia', async () => {
    sessione.valore = ADMIN;
    const a = await nuovaAzione();
    const prima = await fotografia();
    const risposte = [await creaAzione({ nome: '' }), await creaAzione({ nome: '   ' }), await creaAzione({ nome: a.nome, categoria: 'Altro' })];
    expect(risposte.map(e4xx)).toEqual([true, true, true]);
    expect(await fotografia()).toEqual(prima);
  });

  // Risposta O49: voci conta le descrizioni passate, anche quelle che non compaiono in nessuna voce.
  it('R46 #19 classifica con una descrizione usata e una mai usata: voci 2 e tutte e due restano assegnate all\'azione', async () => {
    sessione.valore = ADMIN;
    const a = await nuovaAzione();
    const [d1] = await nuoveVoci(1);
    const r = await classifica({ descrizioni: [d1, uid('Voce futura ')], azione_id: a.id });
    expect(r?.status).toBe(200);
    expect(await json(r)).toEqual({ ok: true, voci: 2 });
    expect(await vociDi(a.id)).toBe(2);
  });
});
