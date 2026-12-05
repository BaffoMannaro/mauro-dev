// Nascosti · R20 · Totale: IVA e manutenzione escluse, decimali e arrotondamento a due cifre, molte voci, ricalcolo che sostituisce, modifiche che non toccano il totale
/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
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
import { inserisciPreventivo, modificaPreventivo } from '@/lib/preventivi';
import { McpServer, InMemoryTransport } from '@modelcontextprotocol/server';
import { Client } from '@modelcontextprotocol/client';
import { registraStrumenti } from '@/lib/mcp/tools';

type Riga = Record<string, any>;
type Voce = { descrizione: string; quantita: number; prezzo: number };
const sql = dbSql as unknown as Sql;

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

let client: Client;
type Esito = { isError: boolean; testo: string; json: any };
async function strumento(name: string, args: Record<string, unknown> = {}): Promise<Esito> {
  const r = (await client.callTool({ name, arguments: args })) as { content: { type: string; text: string }[]; isError?: boolean };
  await finisci();
  const testo = r.content?.[0]?.text ?? '';
  let json: any;
  try {
    json = JSON.parse(testo);
  } catch {
    json = undefined;
  }
  return { isError: r.isError === true, testo, json };
}

async function creaConStrumento(items: Voce[], extra: { manutenzione?: { descrizione: string; prezzo: number }; iva?: boolean } = {}) {
  const mail = `${uid('r20n')}@esempio.test`;
  const sezioni: Record<string, unknown> = { voci: { items } };
  if (extra.manutenzione) sezioni.manutenzione = extra.manutenzione;
  const r = await strumento('crea_preventivo', {
    cliente: { nome: 'Bruno Finto', email: mail },
    preventivo: { oggetto: 'Prova del totale', iva: extra.iva ?? false },
    sezioni,
    usa_modello: false,
    conferma_incompleto: true,
  });
  const righe = (await sql`SELECT * FROM preventivi WHERE cliente_email = ${mail}`) as Riga[];
  return { r, righe };
}
async function creaConFunzione(items: Voce[], manutenzione?: { descrizione: string; prezzo: number }) {
  const mail = `${uid('r20g')}@esempio.test`;
  const meta = {
    cliente: { nome: 'Bruno Finto', email: mail },
    preventivo: { oggetto: 'Prova del totale' },
    sezioni: manutenzione ? { voci: { items }, manutenzione } : { voci: { items } },
  };
  return (await inserisciPreventivo({
    cliente: { nome: 'Bruno Finto', email: mail },
    oggetto: 'Prova del totale',
    voci: items,
    scadenza: traGiorni(10),
    meta,
  })) as Riga;
}
const totaleDb = async (id: number) => Number(((await sql`SELECT totale FROM preventivi WHERE id = ${id}`)[0] as Riga).totale);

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
// Un server MCP nuovo per ogni test (contratto §6): in produzione il server nasce a ogni richiesta.
beforeEach(async () => {
  const server = new McpServer({ name: 'collaudo', version: '1.0.0' });
  registraStrumenti(server);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  client = new Client({ name: 'collaudo-client', version: '1.0.0' });
  await client.connect(b);
});
beforeEach(() => {
  sessione.valore = null;
  rete = fetchFinto();
  vi.stubGlobal('fetch', rete.f);
});
afterEach(async () => {
  await finisci();
});

describe('R20 · totale del preventivo (casi nascosti)', () => {
  it('R20 #8 crea_preventivo con IVA e manutenzione 500 e voce 1 × 1200: totale 1200 (né 1464 con IVA, né 1700 con manutenzione)', async () => {
    const { r, righe } = await creaConStrumento([{ descrizione: 'Gestionale', quantita: 1, prezzo: 1200 }], {
      iva: true,
      manutenzione: { descrizione: 'Assistenza', prezzo: 500 },
    });
    expect(r.isError).toBe(false);
    expect(righe.length).toBe(1);
    expect(Number(righe[0].totale)).toBe(1200);
  });

  it('R20 #9 crea_preventivo con voci 1 × 0,10 e 1 × 0,20: totale salvato 0,30 (somma in virgola mobile arrotondata a due decimali)', async () => {
    const { r, righe } = await creaConStrumento([
      { descrizione: 'Voce piccola A', quantita: 1, prezzo: 0.1 },
      { descrizione: 'Voce piccola B', quantita: 1, prezzo: 0.2 },
    ]);
    expect(r.isError).toBe(false);
    expect(righe.length).toBe(1);
    expect(Number(righe[0].totale)).toBe(0.3);
  });

  it('R20 #10 inserisciPreventivo con voce 3 × 0,333: totale 1,00 (arrotondato, non troncato a 0,99)', async () => {
    const p = await creaConFunzione([{ descrizione: 'Terzi', quantita: 3, prezzo: 0.333 }]);
    expect(await totaleDb(p.id)).toBe(1);
  });

  it('R20 #11 inserisciPreventivo con quantità decimali 1,5 × 12,34 e 0,5 × 80: totale 58,51', async () => {
    const p = await creaConFunzione([
      { descrizione: 'Ore di consulenza', quantita: 1.5, prezzo: 12.34 },
      { descrizione: 'Mezza giornata', quantita: 0.5, prezzo: 80 },
    ]);
    expect(Number(p.totale)).toBe(58.51);
    expect(await totaleDb(p.id)).toBe(58.51);
  });

  it('R20 #12 inserisciPreventivo con 12 voci da 1 × 9,99: totale 119,88', async () => {
    const voci: Voce[] = [];
    for (let i = 1; i <= 12; i++) voci.push({ descrizione: `Voce ${i}`, quantita: 1, prezzo: 9.99 });
    const p = await creaConFunzione(voci);
    expect(await totaleDb(p.id)).toBe(119.88);
  });

  it('R20 #13 ciclo di casi con totali scritti a mano (funzione inserisciPreventivo)', async () => {
    const casi: { voci: Voce[]; atteso: number }[] = [
      { voci: [{ descrizione: 'A', quantita: 1, prezzo: 0.01 }], atteso: 0.01 },
      { voci: [{ descrizione: 'A', quantita: 1000, prezzo: 999.99 }], atteso: 999990 },
      { voci: [{ descrizione: 'A', quantita: 4, prezzo: 25 }, { descrizione: 'B', quantita: 1, prezzo: 0 }], atteso: 100 },
      { voci: [{ descrizione: 'B', quantita: 1, prezzo: 99.5 }, { descrizione: 'A', quantita: 2, prezzo: 150 }], atteso: 399.5 },
      { voci: [{ descrizione: 'A', quantita: 7, prezzo: 14.29 }], atteso: 100.03 },
      { voci: [{ descrizione: 'A', quantita: 2, prezzo: 0.005 }], atteso: 0.01 },
    ];
    for (const c of casi) {
      const p = await creaConFunzione(c.voci, { descrizione: 'Manutenzione', prezzo: 250 });
      expect({ voci: c.voci, totale: await totaleDb(p.id) }).toEqual({ voci: c.voci, totale: c.atteso });
    }
  });

  it('R20 #14 modifica_preventivo che cambia solo la manutenzione: il totale resta 1000', async () => {
    const p = await creaConFunzione([{ descrizione: 'Sito', quantita: 1, prezzo: 1000 }], { descrizione: 'Manutenzione', prezzo: 300 });
    const r = await strumento('modifica_preventivo', { id: p.id, sezioni: { manutenzione: { descrizione: 'Manutenzione completa', prezzo: 900 } } });
    expect(r.isError).toBe(false);
    expect(await totaleDb(p.id)).toBe(1000);
  });

  it('R20 #15 due modifiche delle voci di fila: vale solo l\'ultima elencazione (1000 → 1000 → 0,01), non si somma alla vecchia', async () => {
    const p = await creaConFunzione([{ descrizione: 'Sito', quantita: 1, prezzo: 1000 }]);
    const r1 = await modificaPreventivo(p.id, { sezioni: { voci: { items: [{ descrizione: 'Metà', quantita: 2, prezzo: 500 }] } } });
    expect(Number(r1.totale)).toBe(1000);
    const r2 = await modificaPreventivo(p.id, { sezioni: { voci: { items: [{ descrizione: 'Simbolico', quantita: 1, prezzo: 0.01 }] } } });
    expect(Number(r2.totale)).toBe(0.01);
    expect(await totaleDb(p.id)).toBe(0.01);
  });

  it('R20 #16 modifica_preventivo con voci in ordine diverso e manutenzione nella stessa modifica: totale 399,50', async () => {
    const p = await creaConFunzione([{ descrizione: 'Sito', quantita: 1, prezzo: 1000 }]);
    const r = await strumento('modifica_preventivo', {
      id: p.id,
      sezioni: {
        voci: {
          items: [
            { descrizione: 'Modulo contatti', quantita: 1, prezzo: 99.5 },
            { descrizione: 'Pagina', quantita: 2, prezzo: 150 },
          ],
        },
        manutenzione: { descrizione: 'Manutenzione', prezzo: 600 },
      },
    });
    expect(r.isError).toBe(false);
    expect(await totaleDb(p.id)).toBe(399.5);
  });

  it('R20 #17 modificaPreventivo che cambia solo il nome del cliente: il totale resta 58,51', async () => {
    const p = await creaConFunzione([
      { descrizione: 'Ore di consulenza', quantita: 1.5, prezzo: 12.34 },
      { descrizione: 'Mezza giornata', quantita: 0.5, prezzo: 80 },
    ]);
    const riga = await modificaPreventivo(p.id, { cliente: { nome: 'Bruno Cambiato' } });
    expect(Number(riga.totale)).toBe(58.51);
    expect(await totaleDb(p.id)).toBe(58.51);
  });

  it('R20 #21 inserisciPreventivo con uno sconto con centesimi: 2 × 150 e 1 × −50,25 → totale 249,75', async () => {
    const p = await creaConFunzione([
      { descrizione: 'Pagina', quantita: 2, prezzo: 150 },
      { descrizione: 'Sconto', quantita: 1, prezzo: -50.25 },
    ]);
    expect(Number(p.totale)).toBe(249.75);
    expect(await totaleDb(p.id)).toBe(249.75);
  });

  it('R20 #22 totale esattamente zero (1 × 100 e 1 × −100) non è negativo: crea_preventivo lo crea con totale 0', async () => {
    const { r, righe } = await creaConStrumento([
      { descrizione: 'Pagina', quantita: 1, prezzo: 100 },
      { descrizione: 'Omaggio', quantita: 1, prezzo: -100 },
    ]);
    expect(r.isError).toBe(false);
    expect(righe.length).toBe(1);
    expect(Number(righe[0].totale)).toBe(0);
  });

  it('R20 #23 sconto con quantità: 1 × 50 e 2 × −10 → totale 30; un centesimo sotto zero (1 × 10 e 1 × −10,01) → errore, nulla creato', async () => {
    const ok = await creaConStrumento([
      { descrizione: 'Banner', quantita: 1, prezzo: 50 },
      { descrizione: 'Sconto per pezzo', quantita: 2, prezzo: -10 },
    ]);
    expect(ok.r.isError).toBe(false);
    expect(Number(ok.righe[0].totale)).toBe(30);
    const ko = await creaConStrumento([
      { descrizione: 'Banner', quantita: 1, prezzo: 10 },
      { descrizione: 'Sconto', quantita: 1, prezzo: -10.01 },
    ]);
    expect(ko.r.isError).toBe(true);
    expect(ko.righe.length).toBe(0);
  });

  it('R20 #24 inserisciPreventivo con totale negativo: la funzione fallisce e non salva nessuna riga', async () => {
    const mail = `${uid('r20neg')}@esempio.test`;
    const voci: Voce[] = [
      { descrizione: 'Pagina', quantita: 1, prezzo: 100 },
      { descrizione: 'Sconto', quantita: 1, prezzo: -300 },
    ];
    let fallita = false;
    try {
      await inserisciPreventivo({ cliente: { nome: 'Bruno Finto', email: mail }, oggetto: 'Prova del totale', voci, scadenza: traGiorni(10) });
    } catch {
      fallita = true;
    }
    expect(fallita).toBe(true);
    expect(((await sql`SELECT COUNT(*)::int AS n FROM preventivi WHERE cliente_email = ${mail}`)[0] as Riga).n).toBe(0);
  });

  it('R20 #25 modifica_preventivo con voci dal totale negativo: errore e la riga resta identica (totale 1000)', async () => {
    const p = await creaConFunzione([{ descrizione: 'Sito', quantita: 1, prezzo: 1000 }]);
    const prima = (await sql`SELECT * FROM preventivi WHERE id = ${p.id}`)[0] as Riga;
    const r = await strumento('modifica_preventivo', {
      id: p.id,
      sezioni: { voci: { items: [{ descrizione: 'Sito', quantita: 1, prezzo: 1000 }, { descrizione: 'Sconto', quantita: 1, prezzo: -1500 }] } },
    });
    expect(r.isError).toBe(true);
    expect((await sql`SELECT * FROM preventivi WHERE id = ${p.id}`)[0]).toEqual(prima);
    expect(await totaleDb(p.id)).toBe(1000);
  });

  it('R20 #26 modificaPreventivo (funzione) con voci dal totale negativo: fallisce e il totale resta 399,50', async () => {
    const p = await creaConFunzione([
      { descrizione: 'Pagina', quantita: 2, prezzo: 150 },
      { descrizione: 'Modulo contatti', quantita: 1, prezzo: 99.5 },
    ]);
    let fallita = false;
    try {
      await modificaPreventivo(p.id, { sezioni: { voci: { items: [{ descrizione: 'Rimborso', quantita: 1, prezzo: -0.01 }] } } });
    } catch {
      fallita = true;
    }
    expect(fallita).toBe(true);
    expect(await totaleDb(p.id)).toBe(399.5);
  });

  it('R20 #27 arrotondamento solo sul totale: sei voci da 1 × 0,334 → 2,00 (non 1,98); voci 1 × 0,994 e 1 × 0,004 → 1,00 (non 0,99)', async () => {
    const sei: Voce[] = [];
    for (let i = 1; i <= 6; i++) sei.push({ descrizione: `Frazione ${i}`, quantita: 1, prezzo: 0.334 });
    const a = await creaConFunzione(sei);
    expect(await totaleDb(a.id)).toBe(2);
    const b = await creaConFunzione([
      { descrizione: 'Quasi uno', quantita: 1, prezzo: 0.994 },
      { descrizione: 'Briciola', quantita: 1, prezzo: 0.004 },
    ]);
    expect(await totaleDb(b.id)).toBe(1);
  });

  // Decisione Q7: il «senza rifiuti» di P2 riguarda solo la scadenza; il totale negativo si rifiuta anche con inserisciPreventivo.
  it('R20 #28 inserisciPreventivo senza scadenza o con scadenza passata: con totale −0,01 fallisce e non salva nulla; con totale 0,01 salva', async () => {
    for (const scadenza of [null, undefined, '2020-01-01']) {
      const mailKo = `${uid('r20q7k')}@esempio.test`;
      let fallita = false;
      try {
        await inserisciPreventivo({
          cliente: { nome: 'Bruno Finto', email: mailKo },
          oggetto: 'Prova del totale',
          voci: [
            { descrizione: 'Pagina', quantita: 1, prezzo: 10 },
            { descrizione: 'Sconto', quantita: 1, prezzo: -10.01 },
          ],
          ...(scadenza === undefined ? {} : { scadenza }),
        });
      } catch {
        fallita = true;
      }
      expect(fallita).toBe(true);
      expect(((await sql`SELECT COUNT(*)::int AS n FROM preventivi WHERE cliente_email = ${mailKo}`)[0] as Riga).n).toBe(0);

      const mailOk = `${uid('r20q7o')}@esempio.test`;
      const p = (await inserisciPreventivo({
        cliente: { nome: 'Bruno Finto', email: mailOk },
        oggetto: 'Prova del totale',
        voci: [
          { descrizione: 'Pagina', quantita: 1, prezzo: 10 },
          { descrizione: 'Sconto', quantita: 1, prezzo: -9.99 },
        ],
        ...(scadenza === undefined ? {} : { scadenza }),
      })) as Riga;
      expect(await totaleDb(p.id)).toBe(0.01);
    }
  });
});
