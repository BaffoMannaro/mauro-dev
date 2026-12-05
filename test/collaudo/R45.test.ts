// Visibili · R45 · Abbonamenti (costi fissi): creazione con attivo predefinito, elenco, PATCH che sostituisce, cancellazione, nome vuoto e cifra non numerica rifiutati, 401 senza admin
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
import * as rottaAbbonamenti from '@/app/api/abbonamenti/route';
import * as rottaAbbonamento from '@/app/api/abbonamenti/[id]/route';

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

// Firme del contratto §7 A.3: GET() senza argomenti, POST(req), PATCH(req, ctx), DELETE(req, ctx).
const elenca = rottaAbbonamenti.GET as unknown as () => Promise<Response>;
const crea = rottaAbbonamenti.POST as unknown as (req: NextRequest) => Promise<Response>;
const sostituisci = rottaAbbonamento.PATCH as unknown as (req: NextRequest, ctx: { params: Promise<{ id: string }> }) => Promise<Response>;
const togli = rottaAbbonamento.DELETE as unknown as (req: NextRequest, ctx: { params: Promise<{ id: string }> }) => Promise<Response>;

const post = (body: unknown) => chiama(() => crea(richiesta(`${APP}/api/abbonamenti`, { method: 'POST', body })));
const lista = () => chiama(() => elenca());
const patch = (id: number | string, body: unknown) =>
  chiama(() => sostituisci(richiesta(`${APP}/api/abbonamenti/${id}`, { method: 'PATCH', body }), parametri({ id: String(id) })));
const elimina = (id: number | string) => chiama(() => togli(richiesta(`${APP}/api/abbonamenti/${id}`, { method: 'DELETE' }), parametri({ id: String(id) })));

async function riga(id: number) {
  const [r] = await sql`SELECT id, nome, cifra, cadenza, to_char(data_inizio, 'YYYY-MM-DD') AS data_inizio, to_char(data_fine, 'YYYY-MM-DD') AS data_fine,
    attivo, note, tag FROM abbonamenti WHERE id = ${id}`;
  return r as Riga | undefined;
}
const tutti = async () => sql`SELECT * FROM abbonamenti ORDER BY id`;
async function nuovo(extra: Record<string, unknown> = {}) {
  const r = await post({ nome: uid('Hosting '), cifra: 10, cadenza: 'mensile', data_inizio: '2027-01-01', ...extra });
  expect(r?.status).toBe(200);
  return (await json(r)) as Riga;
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
  sessione.valore = null;
});
afterEach(async () => {
  await finisci();
});

describe('R45 · abbonamenti', () => {
  it('R45 #1 POST crea l\'abbonamento con attivo true se non indicato; la risposta è la riga scritta nel database', async () => {
    sessione.valore = ADMIN;
    const nome = uid('Hosting ');
    const r = await post({ nome, cifra: 10, cadenza: 'mensile', data_inizio: '2027-01-01' });
    expect(r?.status).toBe(200);
    const j = await json(r);
    expect(j.nome).toBe(nome);
    expect(Number(j.cifra)).toBe(10);
    expect(j.cadenza).toBe('mensile');
    expect(j.attivo).toBe(true);
    expect(String(j.data_inizio).slice(0, 10)).toBe('2027-01-01');
    const db = await riga(Number(j.id));
    expect(db).toEqual({ id: j.id, nome, cifra: db!.cifra, cadenza: 'mensile', data_inizio: '2027-01-01', data_fine: null, attivo: true, note: null, tag: null });
    expect(Number(db!.cifra)).toBe(10);
  });

  it('R45 #2 GET elenca tutti gli abbonamenti, compresi quelli appena creati', async () => {
    sessione.valore = ADMIN;
    const a = await nuovo();
    const b = await nuovo({ cifra: 99.9, cadenza: 'annuale', attivo: false });
    const r = await lista();
    expect(r?.status).toBe(200);
    const elenco = (await json(r)) as Riga[];
    const n = (await sql`SELECT COUNT(*)::int AS n FROM abbonamenti`) as Riga[];
    expect(elenco.length).toBe(n[0].n);
    const trovaB = elenco.find((x) => x.id === b.id)!;
    expect(elenco.find((x) => x.id === a.id)!.nome).toBe(a.nome);
    expect(trovaB.nome).toBe(b.nome);
    expect(Number(trovaB.cifra)).toBe(99.9);
    expect(trovaB.attivo).toBe(false);
  });

  it('R45 #3 PATCH sostituisce i campi con quelli mandati', async () => {
    sessione.valore = ADMIN;
    const a = await nuovo({ note: 'vecchia nota' });
    const nome = uid('Dominio ');
    const r = await patch(a.id, {
      nome,
      cifra: 25.5,
      cadenza: 'annuale',
      data_inizio: '2027-02-01',
      data_fine: '2028-01-31',
      attivo: false,
      note: 'nuova nota',
      tag: 'server',
    });
    expect(r?.status).toBe(200);
    const j = await json(r);
    expect(j.id).toBe(a.id);
    expect(j.nome).toBe(nome);
    expect(Number(j.cifra)).toBe(25.5);
    const db = await riga(a.id);
    expect({ ...db, cifra: Number(db!.cifra) }).toEqual({
      id: a.id,
      nome,
      cifra: 25.5,
      cadenza: 'annuale',
      data_inizio: '2027-02-01',
      data_fine: '2028-01-31',
      attivo: false,
      note: 'nuova nota',
      tag: 'server',
    });
  });

  it('R45 #4 DELETE toglie l\'abbonamento, che non compare più nell\'elenco', async () => {
    sessione.valore = ADMIN;
    const a = await nuovo();
    const r = await elimina(a.id);
    expect(r?.status).toBe(200);
    expect((await json(r)).ok).toBe(true);
    expect(await riga(a.id)).toBeUndefined();
    const elenco = (await json(await lista())) as Riga[];
    expect(elenco.some((x) => x.id === a.id)).toBe(false);
  });

  it('R45 #5 nome vuoto o cifra non numerica: rifiutati, nessuna riga nuova', async () => {
    sessione.valore = ADMIN;
    const prima = await tutti();
    const r1 = await post({ nome: '', cifra: 10, cadenza: 'mensile', data_inizio: '2027-01-01' });
    const r2 = await post({ nome: uid('Hosting '), cifra: 'dieci', cadenza: 'mensile', data_inizio: '2027-01-01' });
    expect([e4xx(r1), e4xx(r2)]).toEqual([true, true]);
    expect(await tutti()).toEqual(prima);
  });

  it('R45 #6 senza sessione admin GET, POST, PATCH e DELETE rispondono 401 e non cambiano nulla', async () => {
    sessione.valore = ADMIN;
    const a = await nuovo();
    sessione.valore = null;
    const prima = await tutti();
    const risposte = [
      await lista(),
      await post({ nome: uid('Hosting '), cifra: 10, cadenza: 'mensile', data_inizio: '2027-01-01' }),
      await patch(a.id, { nome: 'Altro', cifra: 1, cadenza: 'mensile', data_inizio: '2027-01-01', attivo: true }),
      await elimina(a.id),
    ];
    expect(risposte.map((r) => r?.status)).toEqual([401, 401, 401, 401]);
    expect(await tutti()).toEqual(prima);
  });

  it('R45 #15 PATCH senza attivo, note, tag e data_fine: quei campi restano com\'erano (risposta O72)', async () => {
    sessione.valore = ADMIN;
    const a = await nuovo({ attivo: false, note: 'nota vecchia', data_fine: '2027-12-31' });
    await sql`UPDATE abbonamenti SET tag = 'server' WHERE id = ${a.id}`;
    const nome = uid('Dominio ');
    const r = await patch(a.id, { nome, cifra: 20, cadenza: 'annuale', data_inizio: '2027-02-01' });
    expect(r?.status).toBe(200);
    const db = await riga(a.id);
    expect({ ...db, cifra: Number(db!.cifra) }).toEqual({
      id: a.id,
      nome,
      cifra: 20,
      cadenza: 'annuale',
      data_inizio: '2027-02-01',
      data_fine: '2027-12-31',
      attivo: false,
      note: 'nota vecchia',
      tag: 'server',
    });
  });

  it('R45 #16 cifra come stringa numerica o negativa: rifiutata; cifra zero: ammessa (risposta O73)', async () => {
    sessione.valore = ADMIN;
    const prima = await tutti();
    const r1 = await post({ nome: uid('Hosting '), cifra: '10', cadenza: 'mensile', data_inizio: '2027-01-01' });
    const r2 = await post({ nome: uid('Hosting '), cifra: -5, cadenza: 'mensile', data_inizio: '2027-01-01' });
    expect([e4xx(r1), e4xx(r2)]).toEqual([true, true]);
    expect(await tutti()).toEqual(prima);
    const nome = uid('Gratis ');
    const r3 = await post({ nome, cifra: 0, cadenza: 'mensile', data_inizio: '2027-01-01' });
    expect(r3?.status).toBe(200);
    const righe = await sql`SELECT cifra FROM abbonamenti WHERE nome = ${nome}`;
    expect(righe.length).toBe(1);
    expect(Number(righe[0].cifra)).toBe(0);
  });

  it('R45 #24 PATCH con la sola cifra riesce: cambia la cifra, tutti gli altri campi restano (P21)', async () => {
    sessione.valore = ADMIN;
    const a = await nuovo({ note: 'Piano base', data_fine: '2027-12-31' });
    const prima = await riga(a.id);
    const r = await patch(a.id, { cifra: 15 });
    expect(r?.status).toBe(200);
    const dopo = await riga(a.id);
    expect({ ...dopo, cifra: Number(dopo!.cifra) }).toEqual({ ...prima, cifra: 15 });
  });

  it('R45 #25 PATCH con note null: la nota si svuota, il resto resta (P20)', async () => {
    sessione.valore = ADMIN;
    const a = await nuovo({ note: 'Da togliere' });
    const prima = await riga(a.id);
    const r = await patch(a.id, { note: null });
    expect(r?.status).toBe(200);
    expect(await riga(a.id)).toEqual({ ...prima, note: null });
  });

  it('R45 #26 PATCH con tag null: il tag si svuota, il resto resta (decisione Q11)', async () => {
    sessione.valore = ADMIN;
    const a = await nuovo({ note: 'Resta' });
    await sql`UPDATE abbonamenti SET tag = 'server' WHERE id = ${a.id}`;
    const prima = await riga(a.id);
    expect(prima!.tag).toBe('server');
    const r = await patch(a.id, { tag: null });
    expect(r?.status).toBe(200);
    expect(await riga(a.id)).toEqual({ ...prima, tag: null });
  });

  it('R45 #27 POST con tag \'server\': 200, il tag è nella risposta e nella riga (S24)', async () => {
    sessione.valore = ADMIN;
    const nome = uid('Hosting ');
    const r = await post({ nome, cifra: 12, cadenza: 'mensile', data_inizio: '2027-01-01', tag: 'server' });
    expect(r?.status).toBe(200);
    const j = await json(r);
    expect(j.tag).toBe('server');
    const db = await riga(Number(j.id));
    expect({ ...db, cifra: Number(db!.cifra) }).toEqual({
      id: j.id,
      nome,
      cifra: 12,
      cadenza: 'mensile',
      data_inizio: '2027-01-01',
      data_fine: null,
      attivo: true,
      note: null,
      tag: 'server',
    });
  });
});
