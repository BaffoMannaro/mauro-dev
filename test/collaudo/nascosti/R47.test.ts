// Nascosti · R47 · Impostazioni: valori «falsi» (false, 0, '', [], {}) e di ogni tipo, chiavi indipendenti, caratteri speciali nella chiave, sostituzione senza fusione, corpi non validi, valori grandi, null annidati, chiave che è il prefisso di un'altra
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
import { GET as leggiRotta, POST as salvaRotta } from '@/app/api/impostazioni/route';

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
async function chiama(f: () => Promise<Response>) {
  const r = await f().catch(() => null);
  await finisci();
  return r;
}
const e4xx = (r: Response | null) => r !== null && r.status >= 400 && r.status <= 499;
const json = async (r: Response | null) => (r ? ((await r.json().catch(() => null)) as any) : null);
const TRACCE = /violates|syntax error|relation "|duplicate key|invalid input syntax|\n\s+at |node_modules|\.ts:\d+/i;

const salva = (body: unknown) => chiama(() => salvaRotta(richiesta(`${APP}/api/impostazioni`, { method: 'POST', body })));
const leggi = (chiave: string) => chiama(() => leggiRotta(richiesta(`${APP}/api/impostazioni?chiave=${encodeURIComponent(chiave)}`)));
const tutte = async () => sql`SELECT * FROM impostazioni ORDER BY chiave`;
const valoreDb = async (chiave: string) => ((await sql`SELECT valore FROM impostazioni WHERE chiave = ${chiave}`) as Riga[]).map((r) => r.valore);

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
});
afterEach(async () => {
  await finisci();
});

describe('R47 · impostazioni (casi nascosti)', () => {
  it('R47 #6 ogni tipo di valore JSON, compresi false, 0, stringa vuota, [] e {}, si rilegge identico', async () => {
    const valori: unknown[] = [false, 0, '', [], {}, true, 42, -3.5, 'testo', ['a', 1, false], { a: { b: { c: [1, 2] } } }];
    for (const valore of valori) {
      const chiave = uid('tipo_');
      const r = await salva({ chiave, valore });
      expect(r?.status).toBe(200);
      const letto = await json(await leggi(chiave));
      expect(letto).toEqual({ valore });
      expect(await valoreDb(chiave)).toEqual([valore]);
    }
  });

  it('R47 #7 chiavi diverse sono indipendenti: salvarne una non cambia l\'altra', async () => {
    const k1 = uid('uno_');
    const k2 = uid('due_');
    await salva({ chiave: k1, valore: { n: 1 } });
    await salva({ chiave: k2, valore: { n: 2 } });
    await salva({ chiave: k2, valore: { n: 22 } });
    expect(await json(await leggi(k1))).toEqual({ valore: { n: 1 } });
    expect(await json(await leggi(k2))).toEqual({ valore: { n: 22 } });
  });

  it('R47 #8 una chiave con spazi, barre, accenti e simboli della query si salva e si rilegge', async () => {
    const chiave = uid('ordine clienti/vista è&x=1?y#');
    expect((await salva({ chiave, valore: ['Ada', 'Bruno'] }))?.status).toBe(200);
    expect(await json(await leggi(chiave))).toEqual({ valore: ['Ada', 'Bruno'] });
    expect(await valoreDb(chiave)).toEqual([['Ada', 'Bruno']]);
  });

  it('R47 #9 la sostituzione non fonde: un oggetto sostituito da un altro perde le chiavi vecchie; un oggetto può diventare un array', async () => {
    const chiave = uid('sost_');
    await salva({ chiave, valore: { a: 1, b: 2 } });
    await salva({ chiave, valore: { c: 3 } });
    expect(await json(await leggi(chiave))).toEqual({ valore: { c: 3 } });
    await salva({ chiave, valore: [{ c: 3 }] });
    expect(await json(await leggi(chiave))).toEqual({ valore: [{ c: 3 }] });
    const n = (await sql`SELECT COUNT(*)::int AS n FROM impostazioni WHERE chiave = ${chiave}`) as Riga[];
    expect(n[0].n).toBe(1);
  });

  it('R47 #10 corpo non JSON o chiave di tipo sbagliato: 4xx, nulla cambia, nessun errore del database nella risposta', async () => {
    const prima = await tutte();
    const risposte = [await salva('chiave=x&valore=1'), await salva({ chiave: 123, valore: 1 }), await salva({ chiave: { k: 'x' }, valore: 1 })];
    expect(risposte.map(e4xx)).toEqual([true, true, true]);
    for (const r of risposte) expect(await r!.text()).not.toMatch(TRACCE);
    expect(await tutte()).toEqual(prima);
  });

  it('R47 #11 un valore grande (500 oggetti) si rilegge identico', async () => {
    const chiave = uid('grande_');
    const valore = Array.from({ length: 500 }, (_, i) => ({ id: i, nome: `voce ${i}`, attiva: i % 2 === 0 }));
    expect((await salva({ chiave, valore }))?.status).toBe(200);
    const letto = await json(await leggi(chiave));
    expect(letto.valore.length).toBe(500);
    expect(letto).toEqual({ valore });
  });

  it('R47 #12 null dentro un oggetto o un array e caratteri non latini restano come sono', async () => {
    const chiave = uid('annidati_');
    const valore = { a: null, b: [null, 1], testo: 'città “virgolette” 日本 😀' };
    expect((await salva({ chiave, valore }))?.status).toBe(200);
    expect(await json(await leggi(chiave))).toEqual({ valore });
  });

  it('R47 #13 una chiave mai salvata che è il prefisso di una chiave salvata restituisce { valore: null }', async () => {
    const chiave = uid('prefisso_lungo_');
    await salva({ chiave, valore: { x: 1 } });
    const r = await leggi(chiave.slice(0, -2));
    expect(r?.status).toBe(200);
    expect(await json(r)).toEqual({ valore: null });
    expect(await json(await leggi(chiave + 'x'))).toEqual({ valore: null });
  });

  it('R47 #16 valore null o assente su una chiave già salvata: 4xx e il valore vecchio resta (risposta O76)', async () => {
    const chiave = uid('esistente_');
    await salva({ chiave, valore: { colonne: ['nome', 'email'] } });
    const prima = await tutte();
    const risposte = [await salva({ chiave, valore: null }), await salva({ chiave })];
    expect(risposte.map(e4xx)).toEqual([true, true]);
    for (const r of risposte) expect(await r!.text()).not.toMatch(TRACCE);
    expect(await tutte()).toEqual(prima);
    expect(await json(await leggi(chiave))).toEqual({ valore: { colonne: ['nome', 'email'] } });
  });

  it('R47 #17 chiave vuota con valori diversi, e GET con ?chiave= o ?chiave senza valore: tutti rifiutati, nessuna riga con chiave vuota (risposta O77)', async () => {
    const prima = await tutte();
    const risposte = [await salva({ chiave: '', valore: 0 }), await salva({ chiave: '', valore: 'x' }), await salva({ chiave: '', valore: null })];
    expect(risposte.map(e4xx)).toEqual([true, true, true]);
    expect(await tutte()).toEqual(prima);
    expect((await sql`SELECT COUNT(*)::int AS n FROM impostazioni WHERE chiave = ''`)[0].n).toBe(0);
    const g1 = await leggi('');
    const g2 = await chiama(() => leggiRotta(richiesta(`${APP}/api/impostazioni?chiave`)));
    expect([e4xx(g1), e4xx(g2)]).toEqual([true, true]);
  });

  it('R47 #18 chiave di soli spazi o tabulazioni (\'   \', \'\\t \'): vale come vuota, POST e GET rifiutati, nessuna riga nuova (P22)', async () => {
    const prima = await tutte();
    const risposte = [await salva({ chiave: '   ', valore: 1 }), await salva({ chiave: '\t ', valore: { a: 1 } })];
    expect(risposte.map(e4xx)).toEqual([true, true]);
    expect(await tutte()).toEqual(prima);
    expect(e4xx(await leggi('   '))).toBe(true);
  });
});
