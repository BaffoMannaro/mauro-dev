// Visibili · R47 · Impostazioni: un valore JSON salvato sotto una chiave si rilegge uguale, salvare di nuovo sostituisce, chiave mai salvata → { valore: null }, senza chiave rifiutato, 401 senza admin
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

const salva = (body: unknown) => chiama(() => salvaRotta(richiesta(`${APP}/api/impostazioni`, { method: 'POST', body })));
const leggi = (chiave?: string) =>
  chiama(() => leggiRotta(richiesta(chiave === undefined ? `${APP}/api/impostazioni` : `${APP}/api/impostazioni?chiave=${encodeURIComponent(chiave)}`)));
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
  sessione.valore = null;
});
afterEach(async () => {
  await finisci();
});

describe('R47 · impostazioni', () => {
  it('R47 #1 un oggetto annidato salvato sotto una chiave si rilegge uguale, dalla rotta e dal database', async () => {
    sessione.valore = ADMIN;
    const chiave = uid('ordine_clienti_');
    const valore = { ordine: [3, 1, 2], filtri: { fonte: 'diretto', attivi: true }, nota: 'prova' };
    const r1 = await salva({ chiave, valore });
    expect(r1?.status).toBe(200);
    expect(await json(r1)).toEqual({ ok: true });
    const r2 = await leggi(chiave);
    expect(r2?.status).toBe(200);
    expect(await json(r2)).toEqual({ valore });
    expect(await valoreDb(chiave)).toEqual([valore]);
  });

  it('R47 #2 salvare di nuovo la stessa chiave sostituisce il valore (una riga sola)', async () => {
    sessione.valore = ADMIN;
    const chiave = uid('preferenze_');
    await salva({ chiave, valore: { tema: 'chiaro' } });
    const r = await salva({ chiave, valore: { tema: 'scuro', densita: 2 } });
    expect(r?.status).toBe(200);
    expect(await json(await leggi(chiave))).toEqual({ valore: { tema: 'scuro', densita: 2 } });
    expect(await valoreDb(chiave)).toEqual([{ tema: 'scuro', densita: 2 }]);
  });

  it('R47 #3 una chiave mai salvata restituisce { valore: null }', async () => {
    sessione.valore = ADMIN;
    const r = await leggi(uid('mai_salvata_'));
    expect(r?.status).toBe(200);
    expect(await json(r)).toEqual({ valore: null });
  });

  it('R47 #4 senza chiave: GET e POST rifiutati, nulla cambia', async () => {
    sessione.valore = ADMIN;
    const prima = await tutte();
    const r1 = await leggi();
    const r2 = await salva({ valore: { a: 1 } });
    expect([e4xx(r1), e4xx(r2)]).toEqual([true, true]);
    expect(await tutte()).toEqual(prima);
  });

  it('R47 #5 senza sessione admin GET e POST rispondono 401 e non cambiano nulla', async () => {
    sessione.valore = ADMIN;
    const chiave = uid('riservata_');
    await salva({ chiave, valore: { segreto: 'interno' } });
    sessione.valore = null;
    const prima = await tutte();
    const r1 = await leggi(chiave);
    const r2 = await salva({ chiave, valore: { segreto: 'cambiato' } });
    expect([r1?.status, r2?.status]).toEqual([401, 401]);
    expect(JSON.stringify(await json(r1))).not.toContain('interno');
    expect(await tutte()).toEqual(prima);
  });

  it('R47 #14 POST con valore null o senza valore: rifiutato, nessuna riga nuova (risposta O76)', async () => {
    sessione.valore = ADMIN;
    const prima = await tutte();
    const r1 = await salva({ chiave: uid('nulla_'), valore: null });
    const r2 = await salva({ chiave: uid('assente_') });
    expect([e4xx(r1), e4xx(r2)]).toEqual([true, true]);
    expect(await tutte()).toEqual(prima);
  });

  it('R47 #15 chiave vuota: POST con chiave \'\' e GET con ?chiave= rifiutati, nulla cambia (risposta O77)', async () => {
    sessione.valore = ADMIN;
    const prima = await tutte();
    const r1 = await salva({ chiave: '', valore: { a: 1 } });
    const r2 = await leggi('');
    expect([e4xx(r1), e4xx(r2)]).toEqual([true, true]);
    expect(await tutte()).toEqual(prima);
  });
});
