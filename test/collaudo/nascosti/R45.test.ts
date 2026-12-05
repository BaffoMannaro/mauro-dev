// Nascosti · R45 · Abbonamenti: attivo false esplicito, campi obbligatori mancanti e corpo non JSON, PATCH non valida, id inesistenti, modifiche e cancellazioni che non toccano gli altri, decimali, elenco dopo più operazioni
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
const TRACCE = /violates|syntax error|relation "|duplicate key|invalid input syntax|\n\s+at |node_modules|\.ts:\d+/i;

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
const completo = (nome: string, extra: Record<string, unknown> = {}) => ({ nome, cifra: 12, cadenza: 'mensile', data_inizio: '2027-03-01', attivo: true, ...extra });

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

describe('R45 · abbonamenti (casi nascosti)', () => {
  it('R45 #7 attivo false indicato alla creazione resta false (il predefinito vale solo se manca)', async () => {
    sessione.valore = ADMIN;
    const a = await nuovo({ attivo: false });
    expect(a.attivo).toBe(false);
    expect((await riga(Number(a.id)))!.attivo).toBe(false);
  });

  it('R45 #8 campi obbligatori mancanti (nome, cifra, cadenza, data_inizio) o corpo non JSON: 4xx e nessuna riga nuova', async () => {
    sessione.valore = ADMIN;
    const prima = await tutti();
    const base = { nome: uid('Hosting '), cifra: 10, cadenza: 'mensile', data_inizio: '2027-01-01' };
    const corpi: unknown[] = [
      { cifra: 10, cadenza: 'mensile', data_inizio: '2027-01-01' },
      { nome: base.nome, cadenza: 'mensile', data_inizio: '2027-01-01' },
      { nome: base.nome, cifra: 10, data_inizio: '2027-01-01' },
      { nome: base.nome, cifra: 10, cadenza: 'mensile' },
      'nome=Hosting',
      { ...base, cifra: 'dieci euro' },
      { ...base, nome: 42 },
    ];
    for (const c of corpi) {
      const r = await post(c);
      expect(e4xx(r)).toBe(true);
      expect(await r!.text()).not.toMatch(TRACCE);
    }
    expect(await tutti()).toEqual(prima);
  });

  it('R45 #9 PATCH con nome vuoto o cifra non numerica: 4xx e la riga resta com\'era', async () => {
    sessione.valore = ADMIN;
    const a = await nuovo();
    const prima = await tutti();
    const r1 = await patch(a.id, completo(''));
    const r2 = await patch(a.id, completo(uid('Altro '), { cifra: 'dieci' }));
    const r3 = await patch(a.id, 'non json');
    expect([e4xx(r1), e4xx(r2), e4xx(r3)]).toEqual([true, true, true]);
    expect(await tutti()).toEqual(prima);
  });

  it('R45 #10 PATCH e DELETE su un id inesistente o non numerico: 4xx e nulla cambia', async () => {
    sessione.valore = ADMIN;
    await nuovo();
    const prima = await tutti();
    const risposte = [
      await patch(999999, completo(uid('X '))),
      await patch('abc', completo(uid('X '))),
      await elimina(999999),
      await elimina('abc'),
    ];
    expect(risposte.map(e4xx)).toEqual([true, true, true, true]);
    expect(await tutti()).toEqual(prima);
  });

  it('R45 #11 PATCH di un abbonamento non tocca gli altri', async () => {
    sessione.valore = ADMIN;
    const a = await nuovo();
    const b = await nuovo({ cifra: 30, note: 'di b' });
    const primaB = await riga(Number(b.id));
    expect((await patch(a.id, completo(uid('Nuovo '), { cifra: 77 })))?.status).toBe(200);
    expect(Number((await riga(Number(a.id)))!.cifra)).toBe(77);
    expect(await riga(Number(b.id))).toEqual(primaB);
  });

  it('R45 #12 DELETE toglie solo l\'abbonamento indicato', async () => {
    sessione.valore = ADMIN;
    const a = await nuovo();
    const b = await nuovo();
    const c = await nuovo();
    expect((await elimina(b.id))?.status).toBe(200);
    expect(await riga(Number(b.id))).toBeUndefined();
    expect((await riga(Number(a.id)))!.nome).toBe(a.nome);
    expect((await riga(Number(c.id)))!.nome).toBe(c.nome);
  });

  it('R45 #13 cifra con decimali (9,99) e PATCH che riattiva: risposta e database coincidono', async () => {
    sessione.valore = ADMIN;
    const a = await nuovo({ cifra: 9.99, attivo: false });
    expect(Number(a.cifra)).toBe(9.99);
    expect(Number((await riga(Number(a.id)))!.cifra)).toBe(9.99);
    const r = await patch(a.id, completo(a.nome, { cifra: 0.5, attivo: true }));
    expect(r?.status).toBe(200);
    const j = await json(r);
    const db = await riga(Number(a.id));
    expect(Number(j.cifra)).toBe(0.5);
    expect(Number(db!.cifra)).toBe(0.5);
    expect(j.attivo).toBe(true);
    expect(db!.attivo).toBe(true);
    expect(db!.data_inizio).toBe('2027-03-01');
  });

  it('R45 #14 dopo tre creazioni e una cancellazione GET contiene esattamente i due rimasti di quei tre', async () => {
    sessione.valore = ADMIN;
    const tre = [await nuovo(), await nuovo(), await nuovo()];
    await elimina(tre[1].id);
    const elenco = (await json(await lista())) as Riga[];
    const ids = new Set(elenco.map((x) => x.id));
    expect(tre.map((x) => ids.has(x.id))).toEqual([true, false, true]);
    const n = (await sql`SELECT COUNT(*)::int AS n FROM abbonamenti`) as Riga[];
    expect(elenco.length).toBe(n[0].n);
  });

  it('R45 #17 PATCH con cifra stringa numerica, negativa o nome di soli spazi: 4xx e la riga resta com\'era (risposta O73)', async () => {
    sessione.valore = ADMIN;
    const a = await nuovo({ cifra: 15 });
    const prima = await tutti();
    const risposte = [
      await patch(a.id, completo(uid('Altro '), { cifra: '10' })),
      await patch(a.id, completo(uid('Altro '), { cifra: -0.01 })),
      await patch(a.id, completo('    ')),
      await patch(a.id, completo('\t\n')),
    ];
    expect(risposte.map(e4xx)).toEqual([true, true, true, true]);
    expect(await tutti()).toEqual(prima);
  });

  it('R45 #18 POST con nome di soli spazi o cifra «0» come testo: rifiutati; PATCH con cifra 0: ammessa (risposta O73)', async () => {
    sessione.valore = ADMIN;
    const prima = await tutti();
    const r1 = await post({ nome: '   ', cifra: 10, cadenza: 'mensile', data_inizio: '2027-01-01' });
    const r2 = await post({ nome: uid('Hosting '), cifra: '0', cadenza: 'mensile', data_inizio: '2027-01-01' });
    const r3 = await post({ nome: uid('Hosting '), cifra: -1, cadenza: 'mensile', data_inizio: '2027-01-01' });
    expect([e4xx(r1), e4xx(r2), e4xx(r3)]).toEqual([true, true, true]);
    expect(await tutti()).toEqual(prima);
    const a = await nuovo({ cifra: 8 });
    const r = await patch(a.id, completo(a.nome, { cifra: 0 }));
    expect(r?.status).toBe(200);
    expect(Number((await riga(Number(a.id)))!.cifra)).toBe(0);
  });

  it('R45 #19 PATCH senza attivo su un abbonamento disattivato: resta disattivato (risposta O72)', async () => {
    sessione.valore = ADMIN;
    const a = await nuovo({ attivo: false });
    const { attivo: _attivo, ...senzaAttivo } = completo(a.nome, { cifra: 33 });
    void _attivo;
    const r = await patch(a.id, senzaAttivo);
    expect(r?.status).toBe(200);
    const db = await riga(Number(a.id));
    expect(db!.attivo).toBe(false);
    expect(Number(db!.cifra)).toBe(33);
  });

  it('R45 #20 due PATCH di fila: la seconda, senza note, tag e data_fine, non cancella quelli scritti dalla prima (risposta O72)', async () => {
    sessione.valore = ADMIN;
    const a = await nuovo();
    expect((await patch(a.id, completo(a.nome, { note: 'rinnovo automatico', tag: 'dominio', data_fine: '2028-02-29' })))?.status).toBe(200);
    expect((await patch(a.id, completo(a.nome, { cifra: 44 })))?.status).toBe(200);
    const db = await riga(Number(a.id));
    expect({ note: db!.note, tag: db!.tag, data_fine: db!.data_fine, cifra: Number(db!.cifra) }).toEqual({
      note: 'rinnovo automatico',
      tag: 'dominio',
      data_fine: '2028-02-29',
      cifra: 44,
    });
  });

  it('R45 #21 PATCH con la sola cifra: 200, cambia solo la cifra, nome, cadenza, data_inizio, attivo, note restano (P21)', async () => {
    sessione.valore = ADMIN;
    const a = await nuovo({ note: 'Fattura annuale', attivo: false });
    const prima = await riga(Number(a.id));
    const r = await patch(a.id, { cifra: 27.5 });
    expect(r?.status).toBe(200);
    const dopo = await riga(Number(a.id));
    expect({ ...dopo, cifra: Number(dopo!.cifra) }).toEqual({ ...prima, cifra: 27.5 });
  });

  it('R45 #22 PATCH con note null e data_fine null: i due campi si svuotano, il resto resta (P20)', async () => {
    sessione.valore = ADMIN;
    const a = await nuovo({ note: 'Da disdire', data_fine: '2028-06-30' });
    const prima = await riga(Number(a.id));
    expect(prima!.note).toBe('Da disdire');
    expect(prima!.data_fine).toBe('2028-06-30');
    const r = await patch(a.id, { note: null, data_fine: null });
    expect(r?.status).toBe(200);
    expect(await riga(Number(a.id))).toEqual({ ...prima, note: null, data_fine: null });
  });

  it('R45 #23 PATCH con il solo nome, poi con la sola cadenza: 200 e ogni volta cambia solo quel campo (P21)', async () => {
    sessione.valore = ADMIN;
    const a = await nuovo({ note: 'Rinnovo a marzo' });
    const base = await riga(Number(a.id));
    const nome = uid('Dominio ');
    expect((await patch(a.id, { nome }))?.status).toBe(200);
    expect(await riga(Number(a.id))).toEqual({ ...base, nome });
    expect((await patch(a.id, { cadenza: 'annuale' }))?.status).toBe(200);
    expect(await riga(Number(a.id))).toEqual({ ...base, nome, cadenza: 'annuale' });
  });

  it('R45 #24 PATCH con tag null insieme a note null e alla cifra: tag e nota si svuotano, la cifra cambia, il resto resta (decisione Q11, P20, P21)', async () => {
    sessione.valore = ADMIN;
    const a = await nuovo({ note: 'Nota da togliere', data_fine: '2028-09-30' });
    await sql`UPDATE abbonamenti SET tag = 'dominio' WHERE id = ${Number(a.id)}`;
    const prima = await riga(Number(a.id));
    expect(prima!.tag).toBe('dominio');
    const r = await patch(a.id, { tag: null, note: null, cifra: 7.5 });
    expect(r?.status).toBe(200);
    const dopo = await riga(Number(a.id));
    expect({ ...dopo, cifra: Number(dopo!.cifra) }).toEqual({ ...prima, cifra: 7.5, tag: null, note: null });
  });

  it('R45 #25 PATCH senza tag non tocca il tag; PATCH con tag stringa lo sostituisce; poi tag null lo svuota (decisione Q11)', async () => {
    sessione.valore = ADMIN;
    const a = await nuovo();
    await sql`UPDATE abbonamenti SET tag = 'server' WHERE id = ${Number(a.id)}`;
    expect((await patch(a.id, { cadenza: 'annuale' }))?.status).toBe(200);
    expect((await riga(Number(a.id)))!.tag).toBe('server');
    expect((await patch(a.id, { tag: 'hosting' }))?.status).toBe(200);
    expect((await riga(Number(a.id)))!.tag).toBe('hosting');
    expect((await patch(a.id, { tag: null }))?.status).toBe(200);
    const fine = await riga(Number(a.id));
    expect(fine!.tag).toBeNull();
    expect(fine!.cadenza).toBe('annuale');
  });

  it('R45 #28 POST con tag insieme a tutti gli altri campi: tutto si salva; GET lo riporta col tag; un POST senza tag lo lascia NULL (S24)', async () => {
    sessione.valore = ADMIN;
    const nome = uid('Licenza ');
    const r = await post({ nome, cifra: 49.9, cadenza: 'annuale', data_inizio: '2027-05-01', data_fine: '2028-04-30', attivo: false, note: 'Licenza editor', tag: 'software' });
    expect(r?.status).toBe(200);
    const j = await json(r);
    expect(j.tag).toBe('software');
    const db = await riga(Number(j.id));
    expect({ ...db, cifra: Number(db!.cifra) }).toEqual({
      id: j.id,
      nome,
      cifra: 49.9,
      cadenza: 'annuale',
      data_inizio: '2027-05-01',
      data_fine: '2028-04-30',
      attivo: false,
      note: 'Licenza editor',
      tag: 'software',
    });
    const elenco = (await json(await lista())) as Riga[];
    expect(elenco.find((x) => x.id === j.id)!.tag).toBe('software');

    const senza = await nuovo();
    expect((await riga(Number(senza.id)))!.tag).toBeNull();
  });
});
