// Nascosti · R46 · Listino dalla pagina: id inesistenti, PATCH parziale, riclassificazione senza doppioni, azione o destinazione inesistente, corpi non validi, null su una parte delle voci, cancellazione che libera le voci, tipi sbagliati, unione che toglie una sola azione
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
const TRACCE = /violates|syntax error|relation "|duplicate key|invalid input syntax|\n\s+at |node_modules|\.ts:\d+/i;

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
const quanteAzioni = async () => Number(((await sql`SELECT COUNT(*)::int AS n FROM azioni`) as Riga[])[0].n);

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

describe('R46 · listino dalla pagina (casi nascosti)', () => {
  it('R46 #8 PATCH e DELETE su un\'azione inesistente o con id non numerico: 4xx e nulla cambia', async () => {
    sessione.valore = ADMIN;
    await nuovaAzione();
    const prima = await fotografia();
    const risposte = [
      await modificaAzione(999999, { nome: uid('X ') }),
      await modificaAzione('abc', { nome: uid('X ') }),
      await eliminaAzione(999999),
      await eliminaAzione('abc'),
    ];
    expect(risposte.map(e4xx)).toEqual([true, true, true, true]);
    for (const r of risposte) expect(await r!.text()).not.toMatch(TRACCE);
    expect(await fotografia()).toEqual(prima);
  });

  it('R46 #9 PATCH con le sole note cambia solo le note; la risposta è la riga del database', async () => {
    sessione.valore = ADMIN;
    const a = await nuovaAzione({ categoria: 'Siti', unita: 'progetto' });
    const r = await modificaAzione(a.id, { note: 'prezzo indicativo' });
    expect(r?.status).toBe(200);
    const atteso = { id: a.id, nome: a.nome, categoria: 'Siti', unita: 'progetto', note: 'prezzo indicativo' };
    expect(await rigaAzione(a.id)).toEqual(atteso);
    const j = await json(r);
    expect({ id: j.id, nome: j.nome, categoria: j.categoria, unita: j.unita, note: j.note }).toEqual(atteso);
  });

  it('R46 #10 riclassificare una voce da A a B la sposta: A ne perde una, B ne guadagna una, nessun doppione', async () => {
    sessione.valore = ADMIN;
    const a = await nuovaAzione();
    const b = await nuovaAzione();
    const [d1, d2] = await nuoveVoci(2);
    await classifica({ descrizioni: [d1, d2], azione_id: a.id });
    const r = await classifica({ descrizioni: [d1], azione_id: b.id });
    expect(r?.status).toBe(200);
    expect((await json(r)).voci).toBe(1);
    expect(await vociDi(a.id)).toBe(1);
    expect(await vociDi(b.id)).toBe(1);
  });

  it('R46 #11 classifica verso un\'azione che non esiste: 4xx e nulla cambia', async () => {
    sessione.valore = ADMIN;
    const [d1] = await nuoveVoci(1);
    const prima = await fotografia();
    const r = await classifica({ descrizioni: [d1], azione_id: 999999 });
    expect(e4xx(r)).toBe(true);
    expect(await fotografia()).toEqual(prima);
  });

  it('R46 #12 classifica con descrizioni mancanti, non in un elenco, azione_id di tipo sbagliato o corpo non JSON: 4xx e nulla cambia', async () => {
    sessione.valore = ADMIN;
    const a = await nuovaAzione();
    const [d1] = await nuoveVoci(1);
    const prima = await fotografia();
    const corpi: unknown[] = [{ azione_id: a.id }, { descrizioni: d1, azione_id: a.id }, { descrizioni: [d1], azione_id: 'uno' }, 'descrizioni=x'];
    for (const c of corpi) {
      const r = await classifica(c);
      expect(e4xx(r)).toBe(true);
      expect(await r!.text()).not.toMatch(TRACCE);
    }
    expect(await fotografia()).toEqual(prima);
  });

  it('R46 #13 tre voci classificate rispondono voci 3; null su una sola risponde voci 1 e le altre due restano all\'azione', async () => {
    sessione.valore = ADMIN;
    const a = await nuovaAzione();
    const [d1, d2, d3] = await nuoveVoci(3);
    expect((await json(await classifica({ descrizioni: [d1, d2, d3], azione_id: a.id }))).voci).toBe(3);
    expect(await vociDi(a.id)).toBe(3);
    const r = await classifica({ descrizioni: [d2], azione_id: null });
    expect((await json(r)).voci).toBe(1);
    expect(await vociDi(a.id)).toBe(2);
  });

  it('R46 #14 unisci_in verso un\'azione che non esiste: 4xx, l\'azione e le sue voci restano', async () => {
    sessione.valore = ADMIN;
    const a = await nuovaAzione();
    const [d1] = await nuoveVoci(1);
    await classifica({ descrizioni: [d1], azione_id: a.id });
    const prima = await fotografia();
    const r = await modificaAzione(a.id, { unisci_in: 999999 });
    expect(e4xx(r)).toBe(true);
    expect(await fotografia()).toEqual(prima);
    expect(await vociDi(a.id)).toBe(1);
  });

  it('R46 #15 le voci liberate dalla cancellazione si possono classificare di nuovo; le voci di B non cambiano', async () => {
    sessione.valore = ADMIN;
    const a = await nuovaAzione();
    const b = await nuovaAzione();
    const [d1, d2] = await nuoveVoci(2);
    await classifica({ descrizioni: [d1], azione_id: a.id });
    await classifica({ descrizioni: [d2], azione_id: b.id });
    expect((await eliminaAzione(a.id))?.status).toBe(200);
    expect(await vociDi(b.id)).toBe(1);
    const r = await classifica({ descrizioni: [d1], azione_id: b.id });
    expect((await json(r)).voci).toBe(1);
    expect(await vociDi(b.id)).toBe(2);
  });

  it('R46 #16 nome di tipo sbagliato rifiutato; categoria, unità e note null accettate e salvate NULL', async () => {
    sessione.valore = ADMIN;
    const prima = await fotografia();
    expect(e4xx(await creaAzione({ nome: 123 }))).toBe(true);
    expect(await fotografia()).toEqual(prima);
    const nome = uid('Intervento urgente ');
    const r = await creaAzione({ nome, categoria: null, unita: null, note: null });
    expect(r?.status).toBe(200);
    const j = await json(r);
    expect(await rigaAzione(Number(j.id))).toEqual({ id: j.id, nome, categoria: null, unita: null, note: null });
  });

  it('R46 #17 un\'unione toglie esattamente un\'azione; l\'azione unita poi non si modifica più (4xx)', async () => {
    sessione.valore = ADMIN;
    const a = await nuovaAzione();
    const b = await nuovaAzione();
    const c = await nuovaAzione();
    const n = await quanteAzioni();
    expect((await modificaAzione(a.id, { unisci_in: b.id }))?.status).toBe(200);
    expect(await quanteAzioni()).toBe(n - 1);
    expect((await rigaAzione(c.id))!.nome).toBe(c.nome);
    expect((await rigaAzione(b.id))!.nome).toBe(b.nome);
    const prima = await fotografia();
    expect(e4xx(await modificaAzione(a.id, { nome: uid('Rinata ') }))).toBe(true);
    expect(await fotografia()).toEqual(prima);
  });

  // Risposta O75.
  it('R46 #20 unisci_in sulla stessa azione: 4xx, l\'azione e le sue voci restano', async () => {
    sessione.valore = ADMIN;
    const a = await nuovaAzione();
    const [d1, d2] = await nuoveVoci(2);
    await classifica({ descrizioni: [d1, d2], azione_id: a.id });
    const prima = await fotografia();
    const r = await modificaAzione(a.id, { unisci_in: a.id });
    expect(e4xx(r)).toBe(true);
    expect(await fotografia()).toEqual(prima);
    expect(await vociDi(a.id)).toBe(2);
  });

  // Risposte O74 e O48 (PATCH come modifica_azione).
  it('R46 #21 PATCH con nome vuoto, di soli spazi o già usato da un\'altra azione: 4xx e nulla cambia', async () => {
    sessione.valore = ADMIN;
    const a = await nuovaAzione({ categoria: 'Siti' });
    const b = await nuovaAzione();
    const prima = await fotografia();
    const risposte = [await modificaAzione(a.id, { nome: '' }), await modificaAzione(a.id, { nome: ' \t ' }), await modificaAzione(a.id, { nome: b.nome })];
    expect(risposte.map(e4xx)).toEqual([true, true, true]);
    for (const r of risposte) expect(await r!.text()).not.toMatch(TRACCE);
    expect(await fotografia()).toEqual(prima);
  });

  it('R46 #22 creazione con un nome di tabulazioni e a capo: 4xx; con lo stesso nome di un\'azione appena creata due volte di fila: una sola riga', async () => {
    sessione.valore = ADMIN;
    const prima = await fotografia();
    expect(e4xx(await creaAzione({ nome: '\t\n ' }))).toBe(true);
    expect(await fotografia()).toEqual(prima);
    const nome = uid('Unica ');
    expect((await creaAzione({ nome }))?.status).toBe(200);
    expect(e4xx(await creaAzione({ nome }))).toBe(true);
    const [n] = await sql`SELECT COUNT(*)::int AS n FROM azioni WHERE nome = ${nome}`;
    expect(Number(n.n)).toBe(1);
  });

  // Risposta O49: descrizioni: [] rifiutato; le descrizioni mai usate contano.
  it('R46 #23 classifica con descrizioni: [] → 4xx e nulla cambia; con tre descrizioni mai usate → voci 3', async () => {
    sessione.valore = ADMIN;
    const a = await nuovaAzione();
    const prima = await fotografia();
    expect(e4xx(await classifica({ descrizioni: [], azione_id: a.id }))).toBe(true);
    expect(e4xx(await classifica({ descrizioni: [], azione_id: null }))).toBe(true);
    expect(await fotografia()).toEqual(prima);
    const r = await classifica({ descrizioni: [uid('Nuova '), uid('Nuova '), uid('Nuova ')], azione_id: a.id });
    expect(r?.status).toBe(200);
    expect((await json(r)).voci).toBe(3);
    expect(await vociDi(a.id)).toBe(3);
  });

  it('R46 #24 creazione con il nome di un\'azione esistente in maiuscolo, minuscolo o con spazi intorno: 4xx, nessuna riga nuova (P12)', async () => {
    sessione.valore = ADMIN;
    const a = await nuovaAzione({ nome: uid('Sito vetrina ') });
    const prima = await fotografia();
    const risposte = [
      await creaAzione({ nome: String(a.nome).toUpperCase() }),
      await creaAzione({ nome: String(a.nome).toLowerCase() }),
      await creaAzione({ nome: `  ${a.nome} ` }),
    ];
    expect(risposte.map(e4xx)).toEqual([true, true, true]);
    expect(await fotografia()).toEqual(prima);
  });

  it('R46 #25 PATCH che rinomina con il nome di un\'altra azione in maiuscolo o con spazi intorno: 4xx e nulla cambia (P12)', async () => {
    sessione.valore = ADMIN;
    const a = await nuovaAzione();
    const b = await nuovaAzione({ nome: uid('Logo aziendale ') });
    const prima = await fotografia();
    const risposte = [await modificaAzione(a.id, { nome: String(b.nome).toUpperCase() }), await modificaAzione(a.id, { nome: ` ${b.nome}\t` })];
    expect(risposte.map(e4xx)).toEqual([true, true]);
    expect(await fotografia()).toEqual(prima);
  });

  it('R46 #26 classifica con azione_id null su descrizioni di cui una sola era classificata e due mai classificate: risponde voci 3 (P13)', async () => {
    sessione.valore = ADMIN;
    const a = await nuovaAzione();
    const [d1, d2] = await nuoveVoci(2);
    await classifica({ descrizioni: [d1], azione_id: a.id });
    const r = await classifica({ descrizioni: [d1, d2, uid('Mai usata ')], azione_id: null });
    expect(r?.status).toBe(200);
    expect((await json(r)).voci).toBe(3);
    expect(await vociDi(a.id)).toBe(0);
  });
});
