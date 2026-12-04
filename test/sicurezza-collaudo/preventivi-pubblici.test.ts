// Strato 3 · preventivi pubblici: /p/[token] e /api/p/[token]/* (chiunque abbia il link).
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Sql } from '@/test/db-pglite';

// Database in memoria con una spia sulle istruzioni eseguite (per il DDL).
vi.mock('@/lib/db', async () => {
  const { creaSql } = await import('@/test/db-pglite');
  const { sql } = creaSql();
  const registro: string[] = [];
  const spia = (strings: TemplateStringsArray, ...values: unknown[]) => {
    registro.push(strings.join('$'));
    return sql(strings, ...values);
  };
  return { default: spia, registro };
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
vi.mock('@/components/PreventivoCliente', () => ({ default: function PreventivoCliente() { return null; } }));

import * as db from '@/lib/db';
import { POST as accetta } from '@/app/api/p/[token]/accetta/route';
import { GET as pdf } from '@/app/api/p/[token]/pdf/route';
import { POST as visita } from '@/app/api/p/[token]/visita/route';
import PreventivoPage from '@/app/p/[token]/page';
import { inserisciPreventivo } from '@/lib/preventivi';
import { ensureClientiSchema } from '@/lib/schema';
import { creaSchemaCompleto, fetchFinto, nuovoPreventivo, parametri, richiesta, traGiorni } from './aiuti';

const sql = db.default as unknown as Sql;
const registro = (db as unknown as { registro: string[] }).registro;
let rete = fetchFinto();
const emailA = (to: string) => rete.chiamate.filter((c) => c.url.includes('resend') && JSON.stringify((c.body as { to: string[] }).to).includes(to));
const finisci = async () => {
  while (pendenti.length) await pendenti.shift();
};
const firma = { nome: 'Mario', cognome: 'Finto', email: 'firmatario@esempio.test' };
const postAccetta = (token: string, body: unknown = firma) =>
  accetta(richiesta(`https://esempio.test/api/p/${token}/accetta`, { method: 'POST', body }), parametri({ token }));

beforeAll(async () => {
  process.env.RESEND_API_KEY = 'chiave-finta';
  process.env.PDFSHIFT_API_KEY = 'chiave-finta';
  await creaSchemaCompleto(sql);
  await ensureClientiSchema();
}, 60000);

beforeEach(() => {
  sessione.valore = null;
  rete = fetchFinto();
  vi.stubGlobal('fetch', rete.f);
});

describe('maurodev-pagina-campi · cosa arriva al browser di chi ha il link', () => {
  it('la pagina /p/[token] passa al client solo i campi che la pagina mostra', async () => {
    const p = await nuovoPreventivo(sql, { stato: 'accettato' });
    await sql`UPDATE preventivi SET cliente_id = 7, accettato_nome = 'Mario', accettato_email = 'firmatario@esempio.test',
              conferma_email_errore = 'cliente: Resend 403 dominio non verificato', accettato_ip = '203.0.113.9' WHERE id = ${p.id}`;
    const el = (await PreventivoPage({ params: Promise.resolve({ token: p.token }), searchParams: Promise.resolve({}) })) as {
      props: { preventivo: Record<string, unknown> };
    };
    const ammessi = ['id', 'token', 'cliente_nome', 'cliente_azienda', 'cliente_email', 'oggetto', 'voci', 'note', 'scadenza', 'totale', 'iva', 'stato', 'created_at', 'meta'];
    const extra = Object.keys(el.props.preventivo).filter((k) => !ammessi.includes(k));
    expect(extra).toEqual([]);
  });
});

describe('maurodev-race · accettazione in corsa', () => {
  it('due accettazioni simultanee: una sola riesce, una sola conferma al cliente', async () => {
    const p = await nuovoPreventivo(sql);
    const [a, b] = await Promise.all([
      postAccetta(p.token, { ...firma, email: 'primo@esempio.test' }),
      postAccetta(p.token, { ...firma, email: 'secondo@esempio.test' }),
    ]);
    await finisci();
    const ok = [a.status, b.status].filter((s) => s === 200).length;
    expect(ok).toBe(1);
    const conferme = rete.chiamate.filter((c) => c.url.includes('resend') && (c.body as { subject: string }).subject.startsWith('Preventivo accettato'));
    expect(conferme.length).toBe(1);
  });

  // Tolto dal giudice il 03/12/2026: la richiesta tardiva non esiste più (decisione di Mauro, requisito R3 del collaudo).
});

describe('maurodev-ddl-pubbliche · nessuna DDL sulle richieste pubbliche', () => {
  it("un'accettazione (a schema già pronto) non esegue ALTER né CREATE", async () => {
    const caldo = await nuovoPreventivo(sql);
    await postAccetta(caldo.token);
    await finisci();
    const p = await nuovoPreventivo(sql);
    registro.length = 0;
    expect((await postAccetta(p.token)).status).toBe(200);
    await finisci();
    const ddl = registro.filter((q) => /\b(ALTER|CREATE)\s+(TABLE|INDEX)/i.test(q));
    expect(ddl).toEqual([]);
  });
});

describe('maurodev-pdf-costo · /api/p/[token]/pdf', () => {
  it('20 download dello stesso preventivo non fanno 20 conversioni a pagamento (cache o limite)', async () => {
    const p = await nuovoPreventivo(sql);
    for (let i = 0; i < 20; i++) await pdf(richiesta(`https://esempio.test/api/p/${p.token}/pdf`), parametri({ token: p.token }));
    const conversioni = rete.chiamate.filter((c) => c.url.startsWith('https://api.pdfshift.io/')).length;
    expect(conversioni).toBeLessThanOrEqual(5);
  });
});

describe('maurodev-token-preventivo · forza del link', () => {
  it('il token di un nuovo preventivo ha almeno 128 bit (≥ 22 caratteri nanoid)', async () => {
    const p = await inserisciPreventivo({ cliente: { nome: 'Cliente Finto', email: 'cliente@esempio.test' }, oggetto: 'Prova', voci: [{ descrizione: 'x', quantita: 1, prezzo: 1 }] });
    expect(p.token.length).toBeGreaterThanOrEqual(22);
  });
});

describe('maurodev-visite · conteggio delle aperture falsificabile', () => {
  it('100 eventi "inizio" dallo stesso client in pochi secondi non creano 100 visite', async () => {
    const p = await nuovoPreventivo(sql);
    for (let i = 0; i < 100; i++) {
      await visita(
        richiesta(`https://esempio.test/api/p/${p.token}/visita`, { method: 'POST', body: { evento: 'inizio', visita_id: `visita-finta-${i}` } }),
        parametri({ token: p.token })
      );
    }
    const [{ n }] = await sql`SELECT count(*)::int AS n FROM preventivi_visite WHERE preventivo_id = ${p.id}`;
    expect(n).toBeLessThanOrEqual(10);
  });
});

describe('maurodev-email-dichiarata · a chi va la conferma', () => {
  it("la conferma dell'accettazione va all'email a cui è stato mandato il preventivo, non a una dichiarata da chi accetta", async () => {
    const p = await nuovoPreventivo(sql, { cliente_email: 'cliente@esempio.test' });
    expect((await postAccetta(p.token, { ...firma, email: 'sconosciuto@altro.test' })).status).toBe(200);
    await finisci();
    expect(emailA('sconosciuto@altro.test')).toEqual([]);
    expect(emailA('cliente@esempio.test').length).toBe(1);
  });
});

// ─── Controlli che oggi reggono ───
describe('scartati · transizioni di stato in sequenza', () => {
  it('non si accetta un preventivo già rifiutato, scaduto o inesistente; dati obbligatori validati', async () => {
    const rifiutato = await nuovoPreventivo(sql, { stato: 'rifiutato' });
    expect((await postAccetta(rifiutato.token)).status).toBe(400);
    const scaduto = await nuovoPreventivo(sql, { scadenza: traGiorni(-2) });
    expect((await postAccetta(scaduto.token)).status).toBe(400);
    expect((await postAccetta('inesistente')).status).toBe(404);
    const p = await nuovoPreventivo(sql);
    expect((await postAccetta(p.token, { nome: 'x', cognome: '', email: 'non-email' })).status).toBe(400);
    const [riga] = await sql`SELECT stato FROM preventivi WHERE id = ${p.id}`;
    expect(riga.stato).toBe('inviato');
  });

  it("l'IP e il browser del firmatario e la richiesta tardiva non arrivano alla pagina", async () => {
    const p = await nuovoPreventivo(sql);
    await sql`UPDATE preventivi SET accettato_ip = '203.0.113.9', accettato_ua = 'x', richiesta_tardiva = '{"nome":"a"}' WHERE id = ${p.id}`;
    const el = (await PreventivoPage({ params: Promise.resolve({ token: p.token }), searchParams: Promise.resolve({}) })) as {
      props: { preventivo: Record<string, unknown> };
    };
    for (const k of ['accettato_ip', 'accettato_ua', 'richiesta_tardiva']) expect(el.props.preventivo).not.toHaveProperty(k);
  });
});
