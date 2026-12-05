// Visibili · R37 · Canone: un canone per cliente, riporto_mesi predefinito 1 e da 0 a 12, ore riportate solo al mese dopo, ore extra oltre il monte ore, leggi_canone con lavori e richieste aperte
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
import { McpServer, InMemoryTransport } from '@modelcontextprotocol/server';
import { Client } from '@modelcontextprotocol/client';
import { registraStrumenti } from '@/lib/mcp/tools';

type Riga = Record<string, any>;
const sql = dbSql as unknown as Sql;

const finisci = async () => {
  while (pendenti.length) await pendenti.shift();
};
let contatore = 0;
const uid = (p: string) => `${p}${++contatore}${Math.random().toString(36).slice(2, 7)}`;
const oggiRoma = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
/** Primo giorno del mese a `delta` mesi da quello di oggi (Roma), 'AAAA-MM-01'. */
const primoDelMese = (delta: number) => {
  const o = oggiRoma();
  const anno = Number(o.slice(0, 4));
  const mese = Number(o.slice(5, 7));
  return new Date(Date.UTC(anno, mese - 1 + delta, 1)).toISOString().slice(0, 10);
};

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
async function nonRiesce(name: string, args: Record<string, unknown>) {
  try {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean };
    await finisci();
    return r.isError === true;
  } catch {
    await finisci();
    return true;
  }
}
async function fotografia() {
  return {
    clienti: await sql`SELECT * FROM clienti ORDER BY id`,
    canoni: await sql`SELECT * FROM canoni ORDER BY id`,
    interventi: await sql`SELECT * FROM interventi ORDER BY id`,
    lavori: await sql`SELECT * FROM lavori ORDER BY id`,
    richieste: await sql`SELECT * FROM richieste ORDER BY id`,
  };
}

async function nuovoCliente() {
  const nome = uid('Cliente ');
  const mail = `${nome.replace(/\s/g, '').toLowerCase()}@esempio.test`;
  const [c] = await sql`INSERT INTO clienti (nome, email, portale_attivo) VALUES (${nome}, ${mail}, true) RETURNING *`;
  return c as Riga;
}
async function nuovoCanone(clienteId: number, oreMese: number, inizio: string, riporto = 1) {
  await sql`INSERT INTO canoni (cliente_id, ore_mese, prezzo_mese, tariffa_extra, inizio, riporto_mesi)
    VALUES (${clienteId}, ${oreMese}, 200, 50, ${inizio}, ${riporto})`;
}
async function intervento(clienteId: number, data: string, minuti: number) {
  await sql`INSERT INTO interventi (cliente_id, data, descrizione, minuti) VALUES (${clienteId}, ${data}, 'Intervento di prova', ${minuti})`;
}
/** Mese corrente di leggi_canone, in minuti. */
async function meseCorrente(clienteId: number) {
  const r = await strumento('leggi_canone', { cliente_id: clienteId });
  expect(r.isError).toBe(false);
  const m = r.json.mese_corrente;
  return { incluse: m.incluse.minuti, riportate: m.riportate.minuti, usate: m.usate.minuti, rimaste: m.rimaste.minuti, extra: m.extra.minuti };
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

describe('R37 · canone', () => {
  it('R37 #1 esempio «gennaio»: canone di 10 ore da questo mese, interventi per 6 ore → rimaste 4 ore (240 minuti), nessun extra', async () => {
    const c = await nuovoCliente();
    await nuovoCanone(c.id, 10, primoDelMese(0));
    await intervento(c.id, primoDelMese(0), 360);
    expect(await meseCorrente(c.id)).toEqual({ incluse: 600, riportate: 0, usate: 360, rimaste: 240, extra: 0 });
  });

  it('R37 #2 esempio «febbraio»: 6 ore usate il mese scorso, 15 ore questo mese → incluse 10, riportate 4, extra 1 ora', async () => {
    const c = await nuovoCliente();
    await nuovoCanone(c.id, 10, primoDelMese(-1));
    await intervento(c.id, primoDelMese(-1), 360);
    await intervento(c.id, primoDelMese(0), 900);
    expect(await meseCorrente(c.id)).toEqual({ incluse: 600, riportate: 240, usate: 900, rimaste: 0, extra: 60 });
  });

  it('R37 #3 esempio «marzo»: dopo un mese chiuso in extra le riportate sono 0', async () => {
    const c = await nuovoCliente();
    await nuovoCanone(c.id, 10, primoDelMese(-2));
    await intervento(c.id, primoDelMese(-2), 360);
    await intervento(c.id, primoDelMese(-1), 900);
    expect(await meseCorrente(c.id)).toEqual({ incluse: 600, riportate: 0, usate: 0, rimaste: 600, extra: 0 });
  });

  it('R37 #4 imposta_canone due volte sullo stesso cliente: resta un solo canone, con i valori della seconda chiamata', async () => {
    const c = await nuovoCliente();
    const r1 = await strumento('imposta_canone', { cliente_id: c.id, ore_mese: 5, prezzo_mese: 250, tariffa_extra: 60, inizio: primoDelMese(0) });
    expect(r1.isError).toBe(false);
    const r2 = await strumento('imposta_canone', { cliente_id: c.id, ore_mese: 8, prezzo_mese: 400, tariffa_extra: 55, inizio: primoDelMese(0) });
    expect(r2.isError).toBe(false);
    const righe = await sql`SELECT * FROM canoni WHERE cliente_id = ${c.id}`;
    expect(righe.length).toBe(1);
    expect(Number(righe[0].ore_mese)).toBe(8);
    expect(Number(righe[0].prezzo_mese)).toBe(400);
    expect(Number(righe[0].tariffa_extra)).toBe(55);
    expect(r2.json.id).toBe(r1.json.id);
    expect(r2.json.ore_mese).toBe(8);
  });

  it('R37 #5 riporto_mesi: senza indicarlo vale 1; 13 è rifiutato e non crea nulla', async () => {
    const c = await nuovoCliente();
    const r = await strumento('imposta_canone', { cliente_id: c.id, ore_mese: 4, prezzo_mese: 200, tariffa_extra: 50, inizio: primoDelMese(0) });
    expect(r.isError).toBe(false);
    expect(r.json.riporto_mesi).toBe(1);
    const [riga] = await sql`SELECT riporto_mesi FROM canoni WHERE cliente_id = ${c.id}`;
    expect(riga.riporto_mesi).toBe(1);

    const d = await nuovoCliente();
    const prima = await fotografia();
    expect(
      await nonRiesce('imposta_canone', { cliente_id: d.id, ore_mese: 4, prezzo_mese: 200, tariffa_extra: 50, inizio: primoDelMese(0), riporto_mesi: 13 })
    ).toBe(true);
    expect(await fotografia()).toEqual(prima);
  });

  it('R37 #6 leggi_canone restituisce il canone, i lavori e le richieste aperte del cliente', async () => {
    const c = await nuovoCliente();
    await nuovoCanone(c.id, 6, primoDelMese(0));
    const [lav] = await sql`INSERT INTO lavori (cliente_id, titolo) VALUES (${c.id}, 'Nuova sezione di prova') RETURNING *`;
    const [ric] = await sql`INSERT INTO richieste (cliente_id, testo) VALUES (${c.id}, 'Aggiungere una pagina di prova') RETURNING *`;
    const r = await strumento('leggi_canone', { cliente_id: c.id });
    expect(r.isError).toBe(false);
    expect(r.json.canone.cliente_id).toBe(c.id);
    expect(r.json.canone.ore_mese).toBe(6);
    expect(r.json.lavori.map((l: any) => l.id)).toEqual([lav.id]);
    expect(r.json.lavori[0].titolo).toBe('Nuova sezione di prova');
    expect(r.json.richieste_aperte.map((x: any) => x.id)).toEqual([ric.id]);
    expect(r.json.richieste_aperte[0].testo).toBe('Aggiungere una pagina di prova');
  });

  it('R37 #7 si consumano prima le ore riportate (risposta O51): 10 incluse + 10 riportate, 5 ore usate → al mese dopo passano le 10 incluse', async () => {
    const c = await nuovoCliente();
    // due mesi fa: nulla usato (10 ore passano al mese scorso); mese scorso: 5 ore usate, prese dalle riportate
    await nuovoCanone(c.id, 10, primoDelMese(-2));
    await intervento(c.id, primoDelMese(-1), 300);
    expect(await meseCorrente(c.id)).toEqual({ incluse: 600, riportate: 600, usate: 0, rimaste: 1200, extra: 0 });
  });

  it('R37 #8 riporto_mesi 2, 10 ore al mese, nessun intervento (risposta O52): riportate 0, 10, 20, 20 ore a seconda del mese d\'inizio', async () => {
    // inizio a 0, 1, 2, 3 mesi fa = «gennaio, febbraio, marzo, aprile» dell'esempio
    const casi: [number, number][] = [
      [0, 0],
      [-1, 600],
      [-2, 1200],
      [-3, 1200],
    ];
    for (const [delta, riportate] of casi) {
      const c = await nuovoCliente();
      await nuovoCanone(c.id, 10, primoDelMese(delta), 2);
      const m = await meseCorrente(c.id);
      expect({ delta, riportate: m.riportate, incluse: m.incluse, usate: m.usate, extra: m.extra }).toEqual({ delta, riportate, incluse: 600, usate: 0, extra: 0 });
    }
  });

  it('R37 #9 richieste aperte = nuova, stimata e approvata; rifiutata e completata no (risposta O54)', async () => {
    const c = await nuovoCliente();
    await nuovoCanone(c.id, 6, primoDelMese(0));
    const ids: Record<string, number> = {};
    for (const stato of ['nuova', 'stimata', 'approvata', 'rifiutata', 'completata']) {
      const [r] = await sql`INSERT INTO richieste (cliente_id, testo, stato) VALUES (${c.id}, ${'Richiesta ' + stato}, ${stato}) RETURNING id`;
      ids[stato] = r.id;
    }
    const r = await strumento('leggi_canone', { cliente_id: c.id });
    expect(r.isError).toBe(false);
    const aperte = r.json.richieste_aperte.map((x: any) => x.id).sort((a: number, b: number) => a - b);
    expect(aperte).toEqual([ids.nuova, ids.stimata, ids.approvata]);
  });
});
