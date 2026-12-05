// Nascosti · R38 · Interventi: ore 0 o negative, campi mancanti, richiesta senza completa_richiesta, somme e frazioni di ora, extra, eliminazioni e id inesistenti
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
async function clienteConCanone(ore = 4) {
  const c = await nuovoCliente();
  await sql`INSERT INTO canoni (cliente_id, ore_mese, prezzo_mese, tariffa_extra, inizio) VALUES (${c.id}, ${ore}, 200, 50, ${primoDelMese(0)})`;
  return c;
}
async function meseCorrente(clienteId: number) {
  const r = await strumento('leggi_canone', { cliente_id: clienteId });
  expect(r.isError).toBe(false);
  const m = r.json.mese_corrente;
  return { usate: m.usate.minuti, rimaste: m.rimaste.minuti, extra: m.extra.minuti, fuori_canone: m.fuori_canone.minuti };
}
async function registra(clienteId: number, ore: number, extra: Record<string, unknown> = {}) {
  const r = await strumento('registra_intervento', { cliente_id: clienteId, data: oggiRoma(), ore, descrizione: uid('Intervento '), ...extra });
  expect(r.isError).toBe(false);
  return r;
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

describe('R38 · interventi (casi nascosti)', () => {
  it('R38 #6 ore 0 o negative: rifiutate, nessun intervento salvato', async () => {
    const c = await clienteConCanone();
    for (const ore of [0, -1]) {
      const prima = await fotografia();
      expect(await nonRiesce('registra_intervento', { cliente_id: c.id, data: oggiRoma(), ore, descrizione: 'Ore non valide' })).toBe(true);
      expect(await fotografia()).toEqual(prima);
    }
  });

  it('R38 #7 senza descrizione o senza data: rifiutato, nessun intervento salvato', async () => {
    const c = await clienteConCanone();
    const prima = await fotografia();
    expect(await nonRiesce('registra_intervento', { cliente_id: c.id, data: oggiRoma(), ore: 1 })).toBe(true);
    expect(await nonRiesce('registra_intervento', { cliente_id: c.id, ore: 1, descrizione: 'Senza data' })).toBe(true);
    expect(await fotografia()).toEqual(prima);
  });

  it('R38 #8 richiesta_id senza completa_richiesta (assente o false): la richiesta resta nuova, l\'intervento le è collegato', async () => {
    const c = await clienteConCanone();
    const [r1] = await sql`INSERT INTO richieste (cliente_id, testo) VALUES (${c.id}, 'Prima richiesta') RETURNING *`;
    const [r2] = await sql`INSERT INTO richieste (cliente_id, testo) VALUES (${c.id}, 'Seconda richiesta') RETURNING *`;
    await registra(c.id, 1, { richiesta_id: r1.id });
    await registra(c.id, 1, { richiesta_id: r2.id, completa_richiesta: false });
    const stati = await sql`SELECT id, stato FROM richieste WHERE cliente_id = ${c.id} ORDER BY id`;
    expect(stati).toEqual([
      { id: r1.id, stato: 'nuova' },
      { id: r2.id, stato: 'nuova' },
    ]);
    const collegati = await sql`SELECT richiesta_id FROM interventi WHERE cliente_id = ${c.id} ORDER BY id`;
    expect(collegati.map((x: any) => x.richiesta_id)).toEqual([r1.id, r2.id]);
  });

  it('R38 #9 frazioni di ora: 0,25 + 0,5 + 2 ore diventano 15, 30 e 120 minuti; usate 165', async () => {
    const c = await clienteConCanone(4);
    await registra(c.id, 0.25);
    await registra(c.id, 0.5);
    const r = await registra(c.id, 2);
    const minuti = await sql`SELECT minuti FROM interventi WHERE cliente_id = ${c.id} ORDER BY id`;
    expect(minuti.map((x: any) => x.minuti)).toEqual([15, 30, 120]);
    expect(r.json.mese_corrente.usate.minuti).toBe(165);
    expect(await meseCorrente(c.id)).toEqual({ usate: 165, rimaste: 75, extra: 0, fuori_canone: 0 });
  });

  it('R38 #10 eliminando quello di mezzo fra tre interventi restano gli altri due e il mese si ricalcola', async () => {
    const c = await clienteConCanone(4);
    const a = await registra(c.id, 0.25);
    const b = await registra(c.id, 0.5);
    const d = await registra(c.id, 2);
    const r = await strumento('elimina_intervento', { cliente_id: c.id, id: b.json.intervento.id });
    expect(r.isError).toBe(false);
    const ids = await sql`SELECT id FROM interventi WHERE cliente_id = ${c.id} ORDER BY id`;
    expect(ids.map((x: any) => x.id)).toEqual([a.json.intervento.id, d.json.intervento.id]);
    expect(await meseCorrente(c.id)).toEqual({ usate: 135, rimaste: 105, extra: 0, fuori_canone: 0 });
  });

  it('R38 #11 elimina_intervento con un id che non esiste: isError con un motivo, nulla cambia', async () => {
    const c = await clienteConCanone();
    await registra(c.id, 1);
    const prima = await fotografia();
    const r = await strumento('elimina_intervento', { cliente_id: c.id, id: 987654 });
    expect(r.isError).toBe(true);
    expect(r.testo.trim().length).toBeGreaterThan(0);
    expect(await fotografia()).toEqual(prima);
  });

  it('R38 #12 registra_intervento per un cliente che non esiste: isError, nessun intervento salvato', async () => {
    const prima = await fotografia();
    const r = await strumento('registra_intervento', { cliente_id: 987654, data: oggiRoma(), ore: 1, descrizione: 'Cliente inesistente' });
    expect(r.isError).toBe(true);
    expect(r.testo.trim().length).toBeGreaterThan(0);
    expect(await fotografia()).toEqual(prima);
  });

  it('R38 #13 richiesta_id che non esiste (anche con completa_richiesta): isError, nessun intervento salvato, nessuna richiesta cambia', async () => {
    const c = await clienteConCanone();
    await sql`INSERT INTO richieste (cliente_id, testo) VALUES (${c.id}, 'Richiesta vera')`;
    const prima = await fotografia();
    const r = await strumento('registra_intervento', {
      cliente_id: c.id, data: oggiRoma(), ore: 1, descrizione: 'Richiesta sbagliata', richiesta_id: 987654, completa_richiesta: true,
    });
    expect(r.isError).toBe(true);
    expect(await fotografia()).toEqual(prima);
  });

  it('R38 #14 un intervento oltre il monte ore (4 ore di canone, 5 ore di lavoro): il riepilogo restituito ha 60 minuti di extra e 0 rimaste', async () => {
    const c = await clienteConCanone(4);
    const r = await registra(c.id, 5);
    expect(r.json.mese_corrente.usate.minuti).toBe(300);
    expect(r.json.mese_corrente.extra.minuti).toBe(60);
    expect(r.json.mese_corrente.rimaste.minuti).toBe(0);
  });

  it('R38 #15 interventi misti: 1 ora nel canone e 3 ore fuori canone → usate 60, fuori canone 180, nessun extra', async () => {
    const c = await clienteConCanone(2);
    await registra(c.id, 1);
    await registra(c.id, 3, { fuori_canone: true });
    expect(await meseCorrente(c.id)).toEqual({ usate: 60, rimaste: 60, extra: 0, fuori_canone: 180 });
  });

  it('R38 #16 eliminando un intervento fuori canone i minuti fuori canone tornano a 0 e le usate non cambiano', async () => {
    const c = await clienteConCanone(2);
    await registra(c.id, 0.5);
    const fc = await registra(c.id, 1, { fuori_canone: true });
    const r = await strumento('elimina_intervento', { cliente_id: c.id, id: fc.json.intervento.id });
    expect(r.isError).toBe(false);
    expect(await meseCorrente(c.id)).toEqual({ usate: 30, rimaste: 90, extra: 0, fuori_canone: 0 });
  });

  it('R38 #17 lavoro_id si salva sull\'intervento', async () => {
    const c = await clienteConCanone();
    const [lav] = await sql`INSERT INTO lavori (cliente_id, titolo) VALUES (${c.id}, 'Lavoro collegato') RETURNING *`;
    const r = await registra(c.id, 1, { lavoro_id: lav.id });
    expect(r.json.intervento.lavoro_id).toBe(lav.id);
    const [riga] = await sql`SELECT lavoro_id FROM interventi WHERE id = ${r.json.intervento.id}`;
    expect(riga.lavoro_id).toBe(lav.id);
  });

  it('R38 #18 completa_richiesta su una richiesta già stimata: diventa completata; le altre richieste del cliente non cambiano', async () => {
    const c = await clienteConCanone();
    const [ric] = await sql`INSERT INTO richieste (cliente_id, testo, stato) VALUES (${c.id}, 'Richiesta stimata', 'stimata') RETURNING *`;
    const [altra] = await sql`INSERT INTO richieste (cliente_id, testo) VALUES (${c.id}, 'Altra richiesta') RETURNING *`;
    await registra(c.id, 1, { richiesta_id: ric.id, completa_richiesta: true });
    const stati = await sql`SELECT id, stato FROM richieste WHERE cliente_id = ${c.id} ORDER BY id`;
    expect(stati).toEqual([
      { id: ric.id, stato: 'completata' },
      { id: altra.id, stato: 'nuova' },
    ]);
  });

  it('R38 #19 ore come testo nello strumento (risposta O56): \'1.5\' e \'1,5\' → 90, \'0:45\' → 45, \'2:00\' → 120, \'0:05\' → 5', async () => {
    const c = await clienteConCanone(10);
    const casi: [string, number][] = [
      ['1.5', 90],
      ['1,5', 90],
      ['0:45', 45],
      ['2:00', 120],
      ['0:05', 5],
    ];
    for (const [ore, minuti] of casi) {
      const descrizione = uid('Testo ');
      const r = await strumento('registra_intervento', { cliente_id: c.id, data: oggiRoma(), ore, descrizione });
      expect(r.isError, ore).toBe(false);
      const [riga] = await sql`SELECT minuti FROM interventi WHERE descrizione = ${descrizione}`;
      expect({ ore, minuti: riga?.minuti }).toEqual({ ore, minuti });
    }
  });

  it('R38 #20 ore come testo non valido (\'abc\', \'1:75\', \'\', \'0:00\'): rifiutato, nessun intervento salvato (risposta O56)', async () => {
    const c = await clienteConCanone();
    const prima = await fotografia();
    for (const ore of ['abc', '1:75', '', '0:00']) {
      expect(await nonRiesce('registra_intervento', { cliente_id: c.id, data: oggiRoma(), ore, descrizione: 'Durata non valida' }), ore).toBe(true);
    }
    expect(await fotografia()).toEqual(prima);
  });

  it('R38 #21 elimina_intervento risponde con eliminato = id della riga tolta (risposta O59)', async () => {
    const c = await clienteConCanone();
    await registra(c.id, 1);
    const b = await registra(c.id, 0.5);
    const id = b.json.intervento.id as number;
    const r = await strumento('elimina_intervento', { cliente_id: c.id, id });
    expect(r.isError).toBe(false);
    expect(r.json).toEqual({ eliminato: id });
  });

  it('R38 #22 riepilogo del mese dell\'intervento (risposta O57): un intervento del mese scorso non somma i minuti di questo mese', async () => {
    const c = await nuovoCliente();
    await sql`INSERT INTO canoni (cliente_id, ore_mese, prezzo_mese, tariffa_extra, inizio) VALUES (${c.id}, 2, 200, 50, ${primoDelMese(-1)})`;
    await sql`INSERT INTO interventi (cliente_id, data, descrizione, minuti) VALUES (${c.id}, ${primoDelMese(-1)}, 'Già nel mese scorso', 60)`;
    await sql`INSERT INTO interventi (cliente_id, data, descrizione, minuti) VALUES (${c.id}, ${oggiRoma()}, 'Di questo mese', 500)`;
    const r = await strumento('registra_intervento', { cliente_id: c.id, data: primoDelMese(-1), ore: 1.5, descrizione: 'Aggiunto al mese scorso' });
    expect(r.isError).toBe(false);
    expect(r.json.mese_corrente.mese).toBe(primoDelMese(-1).slice(0, 7));
    expect(r.json.mese_corrente.usate.minuti).toBe(150);
    expect(r.json.mese_corrente.extra.minuti).toBe(30);
    expect(r.json.mese_corrente.rimaste.minuti).toBe(0);
  });

  it('R38 #23 cliente senza canone: un intervento fuori canone e uno no si registrano entrambi, nessun canone viene creato (risposta O58)', async () => {
    const c = await nuovoCliente();
    expect((await strumento('registra_intervento', { cliente_id: c.id, data: oggiRoma(), ore: 0.5, descrizione: uid('A ') })).isError).toBe(false);
    expect((await strumento('registra_intervento', { cliente_id: c.id, data: oggiRoma(), ore: 2, descrizione: uid('B '), fuori_canone: true })).isError).toBe(false);
    const righe = await sql`SELECT minuti, fuori_canone FROM interventi WHERE cliente_id = ${c.id} ORDER BY id`;
    expect(righe).toEqual([
      { minuti: 30, fuori_canone: false },
      { minuti: 120, fuori_canone: true },
    ]);
    expect((await sql`SELECT COUNT(*)::int AS n FROM canoni WHERE cliente_id = ${c.id}`)[0].n).toBe(0);
  });

  it('R38 #24 un numero senza due punti come testo vale ore anche nello strumento (P16): \'90\' → 5400 minuti, \'2\' → 120', async () => {
    const c = await clienteConCanone(10);
    const casi: [string, number][] = [
      ['90', 5400],
      ['2', 120],
    ];
    for (const [ore, minuti] of casi) {
      const descrizione = uid('Numero ');
      const r = await strumento('registra_intervento', { cliente_id: c.id, data: oggiRoma(), ore, descrizione });
      expect(r.isError, ore).toBe(false);
      const [riga] = await sql`SELECT minuti FROM interventi WHERE descrizione = ${descrizione}`;
      expect({ ore, minuti: riga?.minuti }).toEqual({ ore, minuti });
    }
  });

  it('R38 #25 minuti oltre 59 o con un segno (\'1:60\', \'0:60\', \'-1:00\', \'+1:00\', \'1:-30\'): rifiutati, nessun intervento salvato (P17)', async () => {
    const c = await clienteConCanone();
    const prima = await fotografia();
    for (const ore of ['1:60', '0:60', '-1:00', '+1:00', '1:-30']) {
      expect(await nonRiesce('registra_intervento', { cliente_id: c.id, data: oggiRoma(), ore, descrizione: 'Durata non valida' }), ore).toBe(true);
    }
    expect(await fotografia()).toEqual(prima);
  });

  it('R38 #26 \'0:59\' è il massimo dei minuti: ammesso, 59 minuti (P17)', async () => {
    const c = await clienteConCanone();
    const descrizione = uid('Bordo ');
    const r = await strumento('registra_intervento', { cliente_id: c.id, data: oggiRoma(), ore: '0:59', descrizione });
    expect(r.isError).toBe(false);
    const [riga] = await sql`SELECT minuti FROM interventi WHERE descrizione = ${descrizione}`;
    expect(riga.minuti).toBe(59);
  });

  it('R38 #27 cliente senza canone e intervento del mese scorso: canone null a primo livello della risposta (P15)', async () => {
    const c = await nuovoCliente();
    const r = await strumento('registra_intervento', { cliente_id: c.id, data: primoDelMese(-1), ore: 1, descrizione: uid('Senza canone ') });
    expect(r.isError).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(r.json ?? {}, 'canone')).toBe(true);
    expect(r.json.canone).toBeNull();
  });

  // Variante del caso A14 (O50, O57): due interventi nel mese prossimo si sommano nel riepilogo di quel mese.
  it('R38 #29 due interventi nel mese prossimo (1 ora il giorno 3, \'0:30\' il giorno 20): il secondo riepilogo è del mese prossimo con 90 minuti usati; il mese di oggi resta a 0', async () => {
    const c = await clienteConCanone(10);
    const mese = primoDelMese(1).slice(0, 7);
    const r1 = await strumento('registra_intervento', { cliente_id: c.id, data: `${mese}-03`, ore: 1, descrizione: uid('Futuro ') });
    expect(r1.isError).toBe(false);
    expect(r1.json.mese_corrente.mese).toBe(mese);
    expect(r1.json.mese_corrente.usate.minuti).toBe(60);
    const r2 = await strumento('registra_intervento', { cliente_id: c.id, data: `${mese}-20`, ore: '0:30', descrizione: uid('Futuro ') });
    expect(r2.isError).toBe(false);
    expect(r2.json.mese_corrente.mese).toBe(mese);
    expect(r2.json.mese_corrente.usate.minuti).toBe(90);
    expect(await meseCorrente(c.id)).toEqual({ usate: 0, rimaste: 600, extra: 0, fuori_canone: 0 });
  });
});
