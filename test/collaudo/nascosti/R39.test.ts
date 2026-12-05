// Nascosti · R39 · Lavori: tutti e quattro gli stati, null che svuota, modifica del solo titolo, id inesistenti, doppia creazione, preventivo collegato, eliminazione e riuso dell'id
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
import { inserisciPreventivo } from '@/lib/preventivi';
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
    preventivi: await sql`SELECT * FROM preventivi ORDER BY id`,
    lavori: await sql`SELECT * FROM lavori ORDER BY id`,
    interventi: await sql`SELECT * FROM interventi ORDER BY id`,
    richieste: await sql`SELECT * FROM richieste ORDER BY id`,
  };
}

async function nuovoCliente() {
  const nome = uid('Cliente ');
  const mail = `${nome.replace(/\s/g, '').toLowerCase()}@esempio.test`;
  const [c] = await sql`INSERT INTO clienti (nome, email, portale_attivo) VALUES (${nome}, ${mail}, true) RETURNING *`;
  return c as Riga;
}
const leggiLavoro = async (id: number) =>
  (await sql`SELECT id, cliente_id, preventivo_id, titolo, sito, stato, note, attesa_cliente, ore_stimate::float AS ore_stimate FROM lavori WHERE id = ${id}`)[0] as
    | Riga
    | undefined;
const STATI = ['da_avviare', 'in_corso', 'attesa_cliente', 'completato'] as const;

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

describe('R39 · lavori (casi nascosti)', () => {
  it('R39 #6 con id si può portare il lavoro in ognuno dei quattro stati ammessi, in ordine inverso', async () => {
    const c = await nuovoCliente();
    const [lav] = await sql`INSERT INTO lavori (cliente_id, titolo) VALUES (${c.id}, 'Lavoro a stati') RETURNING *`;
    for (const stato of [...STATI].reverse()) {
      const r = await strumento('salva_lavoro', { cliente_id: c.id, id: lav.id, stato });
      expect(r.isError).toBe(false);
      expect((await leggiLavoro(lav.id))?.stato).toBe(stato);
    }
  });

  it('R39 #7 si crea un lavoro in ognuno dei quattro stati', async () => {
    const c = await nuovoCliente();
    for (const stato of STATI) {
      const r = await strumento('salva_lavoro', { cliente_id: c.id, titolo: `Lavoro ${stato}`, stato });
      expect(r.isError).toBe(false);
      expect((await leggiLavoro(r.json.id))?.stato).toBe(stato);
    }
    expect((await sql`SELECT COUNT(*)::int AS n FROM lavori WHERE cliente_id = ${c.id}`)[0].n).toBe(4);
  });

  it('R39 #8 con id e sito: null il sito si svuota; titolo, stato, note e ore stimate restano', async () => {
    const c = await nuovoCliente();
    const [lav] = await sql`INSERT INTO lavori (cliente_id, titolo, sito, stato, note, ore_stimate)
      VALUES (${c.id}, 'Lavoro con sito', 'sito.esempio.test', 'in_corso', 'Nota', 2.5) RETURNING *`;
    const r = await strumento('salva_lavoro', { cliente_id: c.id, id: lav.id, sito: null });
    expect(r.isError).toBe(false);
    expect(await leggiLavoro(lav.id)).toEqual({
      id: lav.id, cliente_id: c.id, preventivo_id: null, titolo: 'Lavoro con sito', sito: null, stato: 'in_corso', note: 'Nota', attesa_cliente: null, ore_stimate: 2.5,
    });
  });

  it('R39 #9 con id e solo il titolo: cambia il titolo, lo stato in_corso e le ore stimate restano', async () => {
    const c = await nuovoCliente();
    const [lav] = await sql`INSERT INTO lavori (cliente_id, titolo, stato, ore_stimate, attesa_cliente)
      VALUES (${c.id}, 'Titolo vecchio', 'in_corso', 4, 'Logo in alta risoluzione') RETURNING *`;
    const r = await strumento('salva_lavoro', { cliente_id: c.id, id: lav.id, titolo: 'Titolo nuovo' });
    expect(r.isError).toBe(false);
    expect(await leggiLavoro(lav.id)).toEqual({
      id: lav.id, cliente_id: c.id, preventivo_id: null, titolo: 'Titolo nuovo', sito: null, stato: 'in_corso', note: null, attesa_cliente: 'Logo in alta risoluzione', ore_stimate: 4,
    });
  });

  it('R39 #10 salva_lavoro con un id che non esiste: isError, nessun lavoro creato né cambiato', async () => {
    const c = await nuovoCliente();
    await sql`INSERT INTO lavori (cliente_id, titolo) VALUES (${c.id}, 'Lavoro esistente')`;
    const prima = await fotografia();
    const r = await strumento('salva_lavoro', { cliente_id: c.id, id: 987654, titolo: 'Non deve nascere', stato: 'completato' });
    expect(r.isError).toBe(true);
    expect(r.testo.trim().length).toBeGreaterThan(0);
    expect(await fotografia()).toEqual(prima);
  });

  it('R39 #11 elimina_lavoro con un id che non esiste: isError, nulla cambia', async () => {
    const c = await nuovoCliente();
    await sql`INSERT INTO lavori (cliente_id, titolo) VALUES (${c.id}, 'Lavoro che resta')`;
    const prima = await fotografia();
    const r = await strumento('elimina_lavoro', { cliente_id: c.id, id: 987654 });
    expect(r.isError).toBe(true);
    expect(await fotografia()).toEqual(prima);
  });

  it('R39 #12 due chiamate senza id con lo stesso titolo creano due lavori distinti', async () => {
    const c = await nuovoCliente();
    const r1 = await strumento('salva_lavoro', { cliente_id: c.id, titolo: 'Stesso titolo' });
    const r2 = await strumento('salva_lavoro', { cliente_id: c.id, titolo: 'Stesso titolo' });
    expect(r1.isError).toBe(false);
    expect(r2.isError).toBe(false);
    expect(r2.json.id).not.toBe(r1.json.id);
    const righe = await sql`SELECT id, titolo FROM lavori WHERE cliente_id = ${c.id} ORDER BY id`;
    expect(righe).toEqual([
      { id: r1.json.id, titolo: 'Stesso titolo' },
      { id: r2.json.id, titolo: 'Stesso titolo' },
    ]);
  });

  it('R39 #13 preventivo_id si salva alla creazione e con preventivo_id: null si scollega', async () => {
    const c = await nuovoCliente();
    const p = (await inserisciPreventivo({
      cliente: { nome: 'Cliente Finto', email: `${uid('prev')}@esempio.test` },
      oggetto: 'Preventivo per il lavoro',
      voci: [{ descrizione: 'Sviluppo', quantita: 1, prezzo: 500 }],
      scadenza: traGiorni(10),
    })) as Riga;
    await sql`UPDATE preventivi SET cliente_id = ${c.id} WHERE id = ${p.id}`;
    const r = await strumento('salva_lavoro', { cliente_id: c.id, titolo: 'Lavoro dal preventivo', preventivo_id: p.id });
    expect(r.isError).toBe(false);
    expect((await leggiLavoro(r.json.id))?.preventivo_id).toBe(p.id);
    const r2 = await strumento('salva_lavoro', { cliente_id: c.id, id: r.json.id, preventivo_id: null });
    expect(r2.isError).toBe(false);
    const dopo = await leggiLavoro(r.json.id);
    expect(dopo?.preventivo_id).toBe(null);
    expect(dopo?.titolo).toBe('Lavoro dal preventivo');
  });

  it('R39 #14 creazione con uno stato fuori elenco: rifiutata, nessun lavoro creato', async () => {
    const c = await nuovoCliente();
    const prima = await fotografia();
    for (const stato of ['chiuso', 'COMPLETATO', '']) {
      expect(await nonRiesce('salva_lavoro', { cliente_id: c.id, titolo: 'Stato sbagliato', stato })).toBe(true);
    }
    expect(await fotografia()).toEqual(prima);
  });

  it('R39 #15 con id e ore_stimate: null le ore stimate si svuotano, il resto resta', async () => {
    const c = await nuovoCliente();
    const [lav] = await sql`INSERT INTO lavori (cliente_id, titolo, ore_stimate, stato) VALUES (${c.id}, 'Con stima', 6, 'da_avviare') RETURNING *`;
    const r = await strumento('salva_lavoro', { cliente_id: c.id, id: lav.id, ore_stimate: null });
    expect(r.isError).toBe(false);
    expect(await leggiLavoro(lav.id)).toEqual({
      id: lav.id, cliente_id: c.id, preventivo_id: null, titolo: 'Con stima', sito: null, stato: 'da_avviare', note: null, attesa_cliente: null, ore_stimate: null,
    });
  });

  it('R39 #16 dopo elimina_lavoro lo stesso id non si può più modificare né eliminare', async () => {
    const c = await nuovoCliente();
    const r = await strumento('salva_lavoro', { cliente_id: c.id, titolo: 'Vita breve' });
    expect(r.isError).toBe(false);
    expect((await strumento('elimina_lavoro', { cliente_id: c.id, id: r.json.id })).isError).toBe(false);
    const prima = await fotografia();
    expect((await strumento('salva_lavoro', { cliente_id: c.id, id: r.json.id, stato: 'in_corso' })).isError).toBe(true);
    expect((await strumento('elimina_lavoro', { cliente_id: c.id, id: r.json.id })).isError).toBe(true);
    expect(await fotografia()).toEqual(prima);
  });

  it('R39 #17 titolo di tabulazioni o spazi e a capo, in creazione e in modifica: rifiutato, nulla cambia (risposta O60)', async () => {
    const c = await nuovoCliente();
    const [lav] = await sql`INSERT INTO lavori (cliente_id, titolo) VALUES (${c.id}, 'Titolo buono') RETURNING *`;
    const prima = await fotografia();
    for (const titolo of ['\t', ' \n ', '      ']) {
      expect(await nonRiesce('salva_lavoro', { cliente_id: c.id, titolo }), JSON.stringify(titolo)).toBe(true);
      expect(await nonRiesce('salva_lavoro', { cliente_id: c.id, id: lav.id, titolo }), JSON.stringify(titolo)).toBe(true);
    }
    expect(await fotografia()).toEqual(prima);
  });

  it('R39 #18 «completato» con completato_il indicato: si salva quella data, non oggi', async () => {
    const c = await nuovoCliente();
    const r = await strumento('salva_lavoro', { cliente_id: c.id, titolo: 'Completato in passato', stato: 'completato', completato_il: '2026-05-10' });
    expect(r.isError).toBe(false);
    const [riga] = await sql`SELECT stato, to_char(completato_il, 'YYYY-MM-DD') AS completato_il FROM lavori WHERE id = ${r.json.id}`;
    expect(riga).toEqual({ stato: 'completato', completato_il: '2026-05-10' });
  });

  it('R39 #19 elimina_lavoro risponde con eliminato = id della riga tolta (risposta O59)', async () => {
    const c = await nuovoCliente();
    await sql`INSERT INTO lavori (cliente_id, titolo) VALUES (${c.id}, 'Primo')`;
    const [b] = await sql`INSERT INTO lavori (cliente_id, titolo) VALUES (${c.id}, 'Secondo') RETURNING id`;
    const r = await strumento('elimina_lavoro', { cliente_id: c.id, id: b.id });
    expect(r.isError).toBe(false);
    expect(r.json).toEqual({ eliminato: b.id });
  });

  it('R39 #20 creato direttamente «completato» senza completato_il: la data è oggi (risposta O60)', async () => {
    const c = await nuovoCliente();
    const oggiRoma = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const r = await strumento('salva_lavoro', { cliente_id: c.id, titolo: 'Nato completato', stato: 'completato' });
    expect(r.isError).toBe(false);
    const [riga] = await sql`SELECT to_char(completato_il, 'YYYY-MM-DD') AS completato_il FROM lavori WHERE id = ${r.json.id}`;
    expect(riga.completato_il).toBe(oggiRoma); // calendario di Roma (P14)
  });

  it('R39 #21 un lavoro completato a cui si cambia solo il titolo resta completato con la sua data', async () => {
    const c = await nuovoCliente();
    const [lav] = await sql`INSERT INTO lavori (cliente_id, titolo, stato, completato_il) VALUES (${c.id}, 'Vecchio', 'completato', '2026-03-03') RETURNING *`;
    expect((await strumento('salva_lavoro', { cliente_id: c.id, id: lav.id, titolo: 'Nuovo' })).isError).toBe(false);
    const [riga] = await sql`SELECT titolo, stato, to_char(completato_il, 'YYYY-MM-DD') AS completato_il FROM lavori WHERE id = ${lav.id}`;
    expect(riga).toEqual({ titolo: 'Nuovo', stato: 'completato', completato_il: '2026-03-03' });
  });

  it('R39 #22 da «completato» a «da_avviare» o «attesa_cliente»: completato_il si svuota (risposta O60)', async () => {
    const c = await nuovoCliente();
    for (const stato of ['da_avviare', 'attesa_cliente']) {
      const [lav] = await sql`INSERT INTO lavori (cliente_id, titolo, stato, completato_il) VALUES (${c.id}, ${'Riaperto ' + stato}, 'completato', '2026-03-03') RETURNING *`;
      expect((await strumento('salva_lavoro', { cliente_id: c.id, id: lav.id, stato })).isError).toBe(false);
      const [riga] = await sql`SELECT stato, completato_il FROM lavori WHERE id = ${lav.id}`;
      expect(riga).toEqual({ stato, completato_il: null });
    }
  });
});
