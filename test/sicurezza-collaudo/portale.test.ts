// Strato 3 · portale clienti: magic link, sessioni, separazione tra clienti, PDF delle fatture.
import { SignJWT } from 'jose';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Sql } from '@/test/db-pglite';

vi.hoisted(() => {
  process.env.CLIENT_AUTH_SECRET = 'segreto-portale-finto-per-i-test';
});
// Latenza regolabile verso il database (come un Postgres in rete): serve alle prove di concorrenza.
const latenza = vi.hoisted(() => ({ ms: 0 }));
vi.mock('@/lib/db', async () => {
  const { creaSql } = await import('@/test/db-pglite');
  const { sql } = creaSql();
  const conLatenza = (strings: TemplateStringsArray, ...values: unknown[]) => {
    const q = sql(strings, ...values);
    const esegui = q.then.bind(q);
    (q as { then: unknown }).then = (ok: never, ko: never) =>
      new Promise((r) => setTimeout(r, latenza.ms)).then(() => esegui(ok, ko));
    return q;
  };
  return { default: conLatenza };
});
const sessione = vi.hoisted(() => ({ valore: null as null | { user: { email: string } } }));
vi.mock('@/lib/auth', () => ({ auth: vi.fn(async () => sessione.valore), signIn: vi.fn(), signOut: vi.fn(), handlers: {} }));
const pendenti = vi.hoisted(() => [] as Promise<unknown>[]);
vi.mock('next/server', async (orig) => ({
  ...(await orig<typeof import('next/server')>()),
  after: (fn: () => unknown) => {
    pendenti.push(Promise.resolve().then(fn));
  },
}));

import dbSql from '@/lib/db';
import { CLIENT_COOKIE, createMagicToken, createSessionToken } from '@/lib/client-auth';
import { GET as entra } from '@/app/entra/route';
import { POST as esci } from '@/app/api/portale/esci/route';
import { POST as accettaPortale } from '@/app/api/portale/accetta/route';
import { POST as rifiutaPortale } from '@/app/api/portale/rifiuta/route';
import { GET as pdfFattura } from '@/app/api/fatture/[id]/pdf/route';
import { caricaArea, fatturaDelCliente } from '@/lib/area-cliente';
import { ensureFattureXmlSchema } from '@/lib/schema';
import { creaSchemaCompleto, fetchFinto, nuovoPreventivo, parametri, richiesta } from './aiuti';

const sql = dbSql as unknown as Sql;
const ids: Record<string, number> = {};
const HOST = 'https://area.esempio.test';
const nuovoCliente = async (nome: string, piva: string | null, attivo = true) =>
  (await sql`INSERT INTO clienti (nome, email, piva, portale_attivo) VALUES (${nome}, ${nome.toLowerCase() + '@esempio.test'}, ${piva}, ${attivo}) RETURNING id`)[0]
    .id as number;
const apri = (token: string) => entra(richiesta(`${HOST}/entra?token=${encodeURIComponent(token)}`, { headers: { host: 'area.esempio.test' } }));
const cookieDi = (res: Response) => res.headers.get('set-cookie')?.match(new RegExp(`${CLIENT_COOKIE}=([^;]*)`))?.[1] ?? '';
const entrato = (res: Response) => (res.headers.get('location') ?? '').includes('/portale') && cookieDi(res).length > 0;
const conSessione = (fn: typeof accettaPortale, cookie: string, body: unknown) =>
  fn(richiesta(`${HOST}/api/portale/x`, { method: 'POST', body, cookie: `${CLIENT_COOKIE}=${cookie}` }));

beforeAll(async () => {
  process.env.RESEND_API_KEY = 'chiave-finta';
  await creaSchemaCompleto(sql);
  await ensureFattureXmlSchema();
}, 60000);
beforeEach(() => {
  sessione.valore = null;
  vi.stubGlobal('fetch', fetchFinto().f);
});
afterEach(async () => {
  while (pendenti.length) await pendenti.shift();
});

describe('maurodev-magic-link · link di accesso al portale', () => {
  it('il magic link vale una volta sola: il secondo uso non apre una sessione', async () => {
    const id = await nuovoCliente('Primo', null);
    const link = await createMagicToken(id);
    expect(entrato(await apri(link))).toBe(true);
    expect(entrato(await apri(link))).toBe(false);
  });

  it('con il portale disattivato il magic link non apre una sessione', async () => {
    const id = await nuovoCliente('Disattivo', null, false);
    expect(entrato(await apri(await createMagicToken(id)))).toBe(false);
  });
});

describe('maurodev-sessione-cliente · revoca delle sessioni', () => {
  it("dopo l'uscita, il cookie di sessione copiato prima non vale più", async () => {
    const id = await nuovoCliente('Uscita', null);
    const p = await nuovoPreventivo(sql, { cliente_id: id });
    const cookie = cookieDi(await apri(await createMagicToken(id)));
    // Corretto dal giudice il 03/12/2026 (segnalazione 1 dello sviluppatore): per la decisione di Mauro
    // l'uscita chiude la sessione del cookie della richiesta, quindi la richiesta deve portare il cookie.
    await (esci as unknown as (req: Request) => Promise<Response>)(richiesta(`${HOST}/api/portale/esci`, { method: 'POST', cookie: `${CLIENT_COOKIE}=${cookie}` }));
    const res = await conSessione(rifiutaPortale, cookie, { preventivo_id: p.id });
    expect(res.status).toBe(401);
  });

  it('disattivando il portale del cliente, la sua sessione aperta smette di valere', async () => {
    const id = await nuovoCliente('Revocato', null);
    const p = await nuovoPreventivo(sql, { cliente_id: id });
    const cookie = await createSessionToken(id);
    await sql`UPDATE clienti SET portale_attivo = false WHERE id = ${id}`;
    const res = await conSessione(rifiutaPortale, cookie, { preventivo_id: p.id });
    expect(res.status).toBe(401);
  });
});

describe('maurodev-segreto-portale · chiave delle sessioni cliente', () => {
  const salva = { ...process.env };
  afterEach(() => {
    process.env = { ...salva };
    vi.resetModules();
  });

  it('senza nessun segreto configurato il modulo rifiuta di firmare (niente valore fisso di riserva)', async () => {
    delete process.env.CLIENT_AUTH_SECRET;
    delete process.env.AUTH_SECRET;
    delete process.env.NEXTAUTH_SECRET;
    vi.resetModules();
    const ca = await import('@/lib/client-auth');
    await expect(Promise.resolve().then(() => ca.createMagicToken(1))).rejects.toThrow();
  });

  it('senza CLIENT_AUTH_SECRET, un JWT firmato con il segreto grezzo di next-auth non è una sessione cliente valida', async () => {
    delete process.env.CLIENT_AUTH_SECRET;
    delete process.env.NEXTAUTH_SECRET;
    process.env.AUTH_SECRET = 'segreto-nextauth-finto';
    vi.resetModules();
    const ca = await import('@/lib/client-auth');
    const falso = await new SignJWT({ cid: 1, scope: 'session' })
      .setProtectedHeader({ alg: 'HS256' })
      .setExpirationTime('1h')
      .sign(new TextEncoder().encode('segreto-nextauth-finto'));
    expect(await ca.verifyClientToken(falso)).toBeNull();
  });
});

describe('maurodev-piva-condivisa · separazione tra clienti con la stessa P.IVA', () => {
  it("il cliente B non vede il preventivo (con il token) né la fattura del cliente A, anche se la P.IVA coincide", async () => {
    const a = await nuovoCliente('SchedaA', 'IT00000000001');
    const b = await nuovoCliente('SchedaB', 'IT00000000001');
    const pa = await nuovoPreventivo(sql, { cliente_id: a, meta: { cliente: { piva: 'IT00000000001' } } });
    const [fa] = await sql`INSERT INTO fatture (cliente_id, numero, importo, data, anno, stato, cliente_piva)
                           VALUES (${a}, '901', 100, '2026-11-01', 2026, 'da_pagare', 'IT00000000001') RETURNING id`;
    ids.fa = fa.id;
    ids.b = b;
    const area = await caricaArea(b, '2026-12-02');
    expect(area!.preventivi.map((p) => p.token)).not.toContain(pa.token);
  });

  it('…e non può scaricare il PDF della fattura del cliente A', async () => {
    expect(ids.fa).toBeTypeOf('number');
    expect(await fatturaDelCliente(ids.fa, ids.b)).toBe(false);
  });
});

describe('maurodev-race · accetta e rifiuta in corsa dal portale', () => {
  afterEach(() => {
    latenza.ms = 0;
  });

  it('accetta e rifiuta simultanei sullo stesso preventivo (2 ms di latenza): ne riesce uno solo e lo stato è coerente', async () => {
    latenza.ms = 2;
    const id = await nuovoCliente('Corsa', null);
    const p = await nuovoPreventivo(sql, { cliente_id: id });
    const cookie = await createSessionToken(id);
    const [a, r] = await Promise.all([
      conSessione(accettaPortale, cookie, { preventivo_id: p.id }),
      conSessione(rifiutaPortale, cookie, { preventivo_id: p.id }),
    ]);
    expect([a.status, r.status].filter((s) => s === 200).length).toBe(1);
    const [riga] = await sql`SELECT stato, accettato_at, rifiutato_at FROM preventivi WHERE id = ${p.id}`;
    expect(riga.accettato_at && riga.rifiutato_at).toBeFalsy();
  });
});

describe('maurodev-pdf-fattura-oracolo · /api/fatture/[id]/pdf senza credenziali', () => {
  it('id esistente e id inesistente danno la stessa risposta', async () => {
    const [f] = await sql`INSERT INTO fatture (cliente_id, numero, importo, data, anno, stato, xml)
                          VALUES (NULL, '902', 100, '2026-11-01', 2026, 'da_pagare', '<FatturaElettronica/>') RETURNING id`;
    const chiedi = (id: number) => pdfFattura(richiesta(`https://app.esempio.test/api/fatture/${id}/pdf`), parametri({ id: String(id) }));
    const esistente = await chiedi(f.id);
    const inesistente = await chiedi(f.id + 1000);
    expect(esistente.status).toBe(inesistente.status);
  });
});

// ─── Controlli che oggi reggono ───
describe('scartati · confini del portale', () => {
  it('un cliente non accetta né rifiuta dal portale il preventivo di un altro cliente', async () => {
    const a = await nuovoCliente('ProprietarioA', null);
    const b = await nuovoCliente('IntrusoB', null);
    const p = await nuovoPreventivo(sql, { cliente_id: a });
    const cookieB = await createSessionToken(b);
    expect((await conSessione(accettaPortale, cookieB, { preventivo_id: p.id })).status).toBe(404);
    expect((await conSessione(rifiutaPortale, cookieB, { preventivo_id: p.id })).status).toBe(404);
  });

  it('il cookie di sessione è HttpOnly, Secure e SameSite=Lax', async () => {
    const id = await nuovoCliente('Cookie', null);
    const sc = (await apri(await createMagicToken(id))).headers.get('set-cookie') ?? '';
    expect(sc).toMatch(/HttpOnly/i);
    expect(sc).toMatch(/Secure/i);
    expect(sc).toMatch(/SameSite=Lax/i);
  });

  it('un magic link non vale come cookie di sessione e una sessione non vale come magic link', async () => {
    const id = await nuovoCliente('Scope', null);
    const p = await nuovoPreventivo(sql, { cliente_id: id });
    expect((await conSessione(rifiutaPortale, await createMagicToken(id), { preventivo_id: p.id })).status).toBe(401);
    expect(entrato(await apri(await createSessionToken(id)))).toBe(false);
    expect(entrato(await apri('a.b.c'))).toBe(false);
  });

  it('il PDF di una fattura non è scaricabile con il link firmato di un’altra fattura', async () => {
    process.env.MCP_AUTH_SECRET = 'segreto-finto-per-i-test';
    const { linkDownloadFattura } = await import('@/lib/mcp/oauth');
    const [f1] = await sql`INSERT INTO fatture (cliente_id, numero, importo, data, anno, stato, xml) VALUES (NULL, '903', 1, '2026-11-01', 2026, 'da_pagare', '<a/>') RETURNING id`;
    const [f2] = await sql`INSERT INTO fatture (cliente_id, numero, importo, data, anno, stato, xml) VALUES (NULL, '904', 1, '2026-11-01', 2026, 'da_pagare', '<a/>') RETURNING id`;
    const t = new URL(await linkDownloadFattura(f1.id)).searchParams.get('t')!;
    const res = await pdfFattura(richiesta(`https://app.esempio.test/api/fatture/${f2.id}/pdf?t=${t}`), parametri({ id: String(f2.id) }));
    expect(res.status).toBe(401);
  });
});
