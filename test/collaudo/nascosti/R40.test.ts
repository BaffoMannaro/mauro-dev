// Nascosti · R40 · Richieste: tutti gli stati senza email, id inesistenti, ore negative o mancanti, email alla scheda attuale e mai a Mauro, altre richieste e altri clienti non toccati, aggiorna_richiesta lascia la stima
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
const traGiorni = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

function fetchFinto() {
  const chiamate: { url: string; body: unknown }[] = [];
  const f = async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    let body: unknown = init?.body;
    try {
      body = typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body;
    } catch {
      /* testo */
    }
    chiamate.push({ url, body });
    if (url.startsWith('https://api.resend.com/')) return Response.json({ id: `em_${chiamate.length}` });
    if (url.startsWith('https://api.pdfshift.io/')) return new Response(new Uint8Array([37, 80, 68, 70]), { status: 200 });
    return new Response('non trovato', { status: 404 });
  };
  return { f, chiamate };
}
let rete = fetchFinto();
const email = () =>
  rete.chiamate
    .filter((c) => c.url === 'https://api.resend.com/emails')
    .map((c) => c.body as { from: string; to: string[]; subject: string; html: string; text: string; reply_to?: string });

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
    richieste: await sql`SELECT * FROM richieste ORDER BY id`,
    interventi: await sql`SELECT * FROM interventi ORDER BY id`,
    lavori: await sql`SELECT * FROM lavori ORDER BY id`,
  };
}

async function nuovoCliente() {
  const nome = uid('Cliente ');
  const mail = `${nome.replace(/\s/g, '').toLowerCase()}@esempio.test`;
  const [c] = await sql`INSERT INTO clienti (nome, email, portale_attivo) VALUES (${nome}, ${mail}, true) RETURNING *`;
  return c as Riga;
}
async function nuovaRichiesta(clienteId: number, testo = 'Aggiungere una pagina') {
  const [r] = await sql`INSERT INTO richieste (cliente_id, testo) VALUES (${clienteId}, ${testo}) RETURNING *`;
  return r as Riga;
}
const leggiRichiesta = async (id: number) =>
  (
    await sql`SELECT stato, ore_stimate::float AS ore_stimate, risposta, to_char(consegna_prevista, 'YYYY-MM-DD') AS consegna_prevista
      FROM richieste WHERE id = ${id}`
  )[0] as Riga;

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

describe('R40 · richieste (casi nascosti)', () => {
  it('R40 #6 aggiorna_richiesta imposta ognuno dei cinque stati, in ordine sparso, e non manda mai email', async () => {
    const c = await nuovoCliente();
    const ric = await nuovaRichiesta(c.id);
    for (const stato of ['completata', 'nuova', 'rifiutata', 'stimata', 'approvata', 'nuova']) {
      const r = await strumento('aggiorna_richiesta', { cliente_id: c.id, id: ric.id, stato });
      expect(r.isError).toBe(false);
      expect((await leggiRichiesta(ric.id)).stato).toBe(stato);
    }
    expect(email().length).toBe(0);
  });

  it('R40 #7 rispondi_richiesta con un id che non esiste: isError, nulla cambia, nessuna email', async () => {
    const c = await nuovoCliente();
    await nuovaRichiesta(c.id);
    const prima = await fotografia();
    const r = await strumento('rispondi_richiesta', { cliente_id: c.id, id: 987654, ore_stimate: 2, risposta: 'Non deve partire' });
    expect(r.isError).toBe(true);
    expect(r.testo.trim().length).toBeGreaterThan(0);
    expect(await fotografia()).toEqual(prima);
    expect(email().length).toBe(0);
  });

  it('R40 #8 aggiorna_richiesta con un id che non esiste: isError, nulla cambia', async () => {
    const c = await nuovoCliente();
    await nuovaRichiesta(c.id);
    const prima = await fotografia();
    const r = await strumento('aggiorna_richiesta', { cliente_id: c.id, id: 987654, stato: 'approvata' });
    expect(r.isError).toBe(true);
    expect(await fotografia()).toEqual(prima);
    expect(email().length).toBe(0);
  });

  it('R40 #9 l\'email della stima va all\'email attuale della scheda (cambiata dopo la richiesta) e non a Mauro', async () => {
    const c = await nuovoCliente();
    const ric = await nuovaRichiesta(c.id);
    const nuova = `${uid('nuovaemail')}@esempio.test`;
    await sql`UPDATE clienti SET email = ${nuova} WHERE id = ${c.id}`;
    const r = await strumento('rispondi_richiesta', { cliente_id: c.id, id: ric.id, ore_stimate: 3 });
    expect(r.isError).toBe(false);
    expect(email().map((m) => m.to)).toEqual([[nuova]]);
    expect(email().some((m) => m.to.includes('mauro@esempio.test'))).toBe(false);
  });

  it('R40 #10 rispondere a una richiesta non tocca l\'altra richiesta dello stesso cliente', async () => {
    const c = await nuovoCliente();
    const a = await nuovaRichiesta(c.id, 'Prima');
    const b = await nuovaRichiesta(c.id, 'Seconda');
    const r = await strumento('rispondi_richiesta', { cliente_id: c.id, id: a.id, ore_stimate: 4, risposta: 'Ok' });
    expect(r.isError).toBe(false);
    expect(await leggiRichiesta(a.id)).toEqual({ stato: 'stimata', ore_stimate: 4, risposta: 'Ok', consegna_prevista: null });
    expect(await leggiRichiesta(b.id)).toEqual({ stato: 'nuova', ore_stimate: null, risposta: null, consegna_prevista: null });
  });

  it('R40 #11 ore_stimate negative o mancanti: rifiutato, nulla cambia, nessuna email', async () => {
    const c = await nuovoCliente();
    const ric = await nuovaRichiesta(c.id);
    const prima = await fotografia();
    expect(await nonRiesce('rispondi_richiesta', { cliente_id: c.id, id: ric.id, ore_stimate: -1 })).toBe(true);
    expect(await nonRiesce('rispondi_richiesta', { cliente_id: c.id, id: ric.id, risposta: 'Senza ore' })).toBe(true);
    expect(await fotografia()).toEqual(prima);
    expect(email().length).toBe(0);
  });

  it('R40 #12 aggiorna_richiesta cambia solo lo stato: stima, risposta e consegna già scritte restano', async () => {
    const c = await nuovoCliente();
    const ric = await nuovaRichiesta(c.id);
    const consegna = traGiorni(5);
    expect((await strumento('rispondi_richiesta', { cliente_id: c.id, id: ric.id, ore_stimate: 2.5, risposta: 'Entro venerdì', consegna_prevista: consegna })).isError).toBe(false);
    const r = await strumento('aggiorna_richiesta', { cliente_id: c.id, id: ric.id, stato: 'approvata' });
    expect(r.isError).toBe(false);
    expect(await leggiRichiesta(ric.id)).toEqual({ stato: 'approvata', ore_stimate: 2.5, risposta: 'Entro venerdì', consegna_prevista: consegna });
    expect(email().length).toBe(1);
  });

  it('R40 #13 due clienti: la stima sulla richiesta di B va solo all\'email di B', async () => {
    const a = await nuovoCliente();
    const b = await nuovoCliente();
    await nuovaRichiesta(a.id, 'Richiesta di A');
    const rb = await nuovaRichiesta(b.id, 'Richiesta di B');
    const r = await strumento('rispondi_richiesta', { cliente_id: b.id, id: rb.id, ore_stimate: 1 });
    expect(r.isError).toBe(false);
    expect(email().map((m) => m.to)).toEqual([[b.email]]);
  });

  it('R40 #14 aggiorna_richiesta a «stimata» senza rispondi_richiesta: nessuna email e nessuna stima inventata', async () => {
    const c = await nuovoCliente();
    const ric = await nuovaRichiesta(c.id);
    const r = await strumento('aggiorna_richiesta', { cliente_id: c.id, id: ric.id, stato: 'stimata' });
    expect(r.isError).toBe(false);
    expect(await leggiRichiesta(ric.id)).toEqual({ stato: 'stimata', ore_stimate: null, risposta: null, consegna_prevista: null });
    expect(email().length).toBe(0);
  });

  it('R40 #15 stati fuori elenco in varie forme («Approvata», «chiusa», ""): tutti rifiutati, nulla cambia', async () => {
    const c = await nuovoCliente();
    const ric = await nuovaRichiesta(c.id);
    const prima = await fotografia();
    for (const stato of ['Approvata', 'chiusa', '', 'stimata ']) {
      expect(await nonRiesce('aggiorna_richiesta', { cliente_id: c.id, id: ric.id, stato })).toBe(true);
    }
    expect(await fotografia()).toEqual(prima);
    expect(email().length).toBe(0);
  });

  it('R40 #16 email della scheda vuota o di soli spazi: «stimata» lo stesso, nessuna email, nessun errore (risposta O61)', async () => {
    for (const vuota of ['', '   ']) {
      const c = await nuovoCliente();
      await sql`UPDATE clienti SET email = ${vuota} WHERE id = ${c.id}`;
      const ric = await nuovaRichiesta(c.id);
      const r = await strumento('rispondi_richiesta', { cliente_id: c.id, id: ric.id, ore_stimate: 1 });
      expect(r.isError, JSON.stringify(vuota)).toBe(false);
      expect(await leggiRichiesta(ric.id)).toEqual({ stato: 'stimata', ore_stimate: 1, risposta: null, consegna_prevista: null });
    }
    expect(email().length).toBe(0);
  });

  it('R40 #17 Resend che non risponde: la richiesta resta «stimata» e lo strumento risponde senza errore (risposta O62)', async () => {
    const tentativi: string[] = [];
    vi.stubGlobal('fetch', async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      tentativi.push(url);
      if (url.startsWith('https://api.resend.com/')) return new Response('errore', { status: 500 });
      return new Response('non trovato', { status: 404 });
    });
    const c = await nuovoCliente();
    const ric = await nuovaRichiesta(c.id);
    const r = await strumento('rispondi_richiesta', { cliente_id: c.id, id: ric.id, ore_stimate: 2.5, risposta: 'Stima con email persa' });
    expect(r.isError).toBe(false);
    expect(await leggiRichiesta(ric.id)).toEqual({ stato: 'stimata', ore_stimate: 2.5, risposta: 'Stima con email persa', consegna_prevista: null });
    expect(tentativi.filter((u) => u.startsWith('https://api.resend.com/')).length).toBeGreaterThanOrEqual(1);
  });

  it('R40 #18 nuova stima su una richiesta già «stimata»: ammessa, valori nuovi e una seconda email (risposta O63)', async () => {
    const c = await nuovoCliente();
    const ric = await nuovaRichiesta(c.id);
    expect((await strumento('rispondi_richiesta', { cliente_id: c.id, id: ric.id, ore_stimate: 2, risposta: 'Prima stima' })).isError).toBe(false);
    const r = await strumento('rispondi_richiesta', { cliente_id: c.id, id: ric.id, ore_stimate: 4, risposta: 'Seconda stima', consegna_prevista: traGiorni(9) });
    expect(r.isError).toBe(false);
    expect(await leggiRichiesta(ric.id)).toEqual({ stato: 'stimata', ore_stimate: 4, risposta: 'Seconda stima', consegna_prevista: traGiorni(9) });
    expect(email().map((m) => m.to)).toEqual([[c.email], [c.email]]);
  });

  it('R40 #19 stima su una richiesta «rifiutata» o «completata»: rifiutata, nulla cambia, nessuna email (risposta O63)', async () => {
    const c = await nuovoCliente();
    for (const stato of ['rifiutata', 'completata']) {
      const ric = await nuovaRichiesta(c.id, `Richiesta ${stato}`);
      await sql`UPDATE richieste SET stato = ${stato} WHERE id = ${ric.id}`;
      const prima = await fotografia();
      expect(await nonRiesce('rispondi_richiesta', { cliente_id: c.id, id: ric.id, ore_stimate: 2 }), stato).toBe(true);
      expect(await fotografia()).toEqual(prima);
    }
    expect(email().length).toBe(0);
  });

  it('R40 #20 una richiesta riportata a «nuova» con aggiorna_richiesta si può stimare di nuovo (risposta O63)', async () => {
    const c = await nuovoCliente();
    const ric = await nuovaRichiesta(c.id);
    expect((await strumento('aggiorna_richiesta', { cliente_id: c.id, id: ric.id, stato: 'approvata' })).isError).toBe(false);
    expect(await nonRiesce('rispondi_richiesta', { cliente_id: c.id, id: ric.id, ore_stimate: 3 })).toBe(true);
    expect((await strumento('aggiorna_richiesta', { cliente_id: c.id, id: ric.id, stato: 'nuova' })).isError).toBe(false);
    const r = await strumento('rispondi_richiesta', { cliente_id: c.id, id: ric.id, ore_stimate: 3 });
    expect(r.isError).toBe(false);
    expect((await leggiRichiesta(ric.id)).stato).toBe('stimata');
    expect(email().map((m) => m.to)).toEqual([[c.email]]);
  });
});
