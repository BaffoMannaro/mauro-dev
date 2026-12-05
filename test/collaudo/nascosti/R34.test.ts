// Nascosti · R34 · Clienti: conteggi a zero e separati per cliente, cerca senza risultati e su nome o azienda, fonti in ciclo, valori non ammessi, fonte mai nei preventivi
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
    fatture: await sql`SELECT * FROM fatture ORDER BY id`,
    intestatari: await sql`SELECT * FROM intestatari ORDER BY id`,
    pagamenti_fattura: await sql`SELECT * FROM pagamenti_fattura ORDER BY id`,
    canoni: await sql`SELECT * FROM canoni ORDER BY id`,
    interventi: await sql`SELECT * FROM interventi ORDER BY id`,
    lavori: await sql`SELECT * FROM lavori ORDER BY id`,
    richieste: await sql`SELECT * FROM richieste ORDER BY id`,
    preventivi_visite: await sql`SELECT * FROM preventivi_visite ORDER BY id`,
    impostazioni: await sql`SELECT * FROM impostazioni ORDER BY chiave`,
    abbonamenti: await sql`SELECT * FROM abbonamenti ORDER BY id`,
    azioni: await sql`SELECT * FROM azioni ORDER BY id`,
    voci_azioni: await sql`SELECT * FROM voci_azioni ORDER BY chiave`,
  };
}

async function nuovoCliente(extra: { fonte?: string | null; azienda?: string | null; nome?: string } = {}) {
  const nome = extra.nome ?? uid('Cliente ');
  const mail = `${uid('cli')}@esempio.test`;
  const [c] = await sql`INSERT INTO clienti (nome, azienda, email, fonte, portale_attivo)
    VALUES (${nome}, ${extra.azienda ?? null}, ${mail}, ${extra.fonte ?? null}, true) RETURNING *`;
  return c as Riga;
}
async function nuovoPreventivo(clienteId: number | null) {
  const p = (await inserisciPreventivo({
    cliente: { nome: 'Cliente Finto', email: `${uid('prev')}@esempio.test` },
    oggetto: uid('Lavoro di prova '),
    voci: [{ descrizione: 'Sviluppo', quantita: 1, prezzo: 1000 }],
    scadenza: traGiorni(10),
  })) as Riga;
  if (clienteId !== null) await sql`UPDATE preventivi SET cliente_id = ${clienteId} WHERE id = ${p.id}`;
  return p;
}
async function nuovaFattura(clienteId: number) {
  const [f] = await sql`INSERT INTO fatture (cliente_id, numero, anno, importo, imponibile, data, stato, cliente_nome)
    VALUES (${clienteId}, ${uid('F')}, 2026, 500, 500, '2026-06-01', 'da_pagare', 'Finta Srl') RETURNING *`;
  return f as Riga;
}
const rigaDi = (lista: any[], id: number) => lista.find((c: any) => c.id === id);
const FONTI = ['diretto', 'astrolancer', 'cream'] as const;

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

describe('R34 · clienti (casi nascosti)', () => {
  it('R34 #8 un cliente senza preventivi, fatture e fonte: conteggi 0 e fonte null', async () => {
    const c = await nuovoCliente();
    const r = await strumento('lista_clienti', {});
    expect(r.isError).toBe(false);
    const riga = rigaDi(r.json, c.id);
    expect(riga.preventivi).toBe(0);
    expect(riga.fatture).toBe(0);
    expect(riga.fonte).toBeNull();
  });

  it('R34 #9 i conteggi sono per cliente: A con 3 preventivi e 2 fatture, B con 1 preventivo e 0 fatture', async () => {
    const A = await nuovoCliente({ fonte: 'cream' });
    const B = await nuovoCliente({ fonte: 'diretto' });
    await nuovoPreventivo(A.id);
    await nuovoPreventivo(B.id);
    await nuovoPreventivo(A.id);
    await nuovoPreventivo(A.id);
    await nuovoPreventivo(null);
    await nuovaFattura(A.id);
    await nuovaFattura(A.id);
    const r = await strumento('lista_clienti', {});
    const a = rigaDi(r.json, A.id);
    const b = rigaDi(r.json, B.id);
    expect([a.preventivi, a.fatture, a.fonte]).toEqual([3, 2, 'cream']);
    expect([b.preventivi, b.fatture, b.fonte]).toEqual([1, 0, 'diretto']);
  });

  it('R34 #10 cerca con un testo che non corrisponde a nessun nome o azienda: elenco vuoto', async () => {
    await nuovoCliente({ azienda: uid('Azienda ') });
    const r = await strumento('lista_clienti', { cerca: uid('nessunclientecosi') });
    expect(r.isError).toBe(false);
    expect(r.json).toEqual([]);
  });

  it('R34 #11 cerca trova sia il cliente con quel nome sia quello con quell\'azienda, e nessun altro', async () => {
    const testo = uid('Zeta');
    const A = await nuovoCliente({ nome: testo });
    const B = await nuovoCliente({ azienda: testo });
    await nuovoCliente({ azienda: uid('Altra ') });
    const r = await strumento('lista_clienti', { cerca: testo });
    expect(r.isError).toBe(false);
    expect(r.json.map((x: any) => x.id).sort((x: number, y: number) => x - y)).toEqual([A.id, B.id].sort((x, y) => x - y));
  });

  it('R34 #12 ciclo su tutte le fonti e null: imposta_fonte_cliente le scrive e lista_clienti le mostra', async () => {
    const c = await nuovoCliente();
    for (const fonte of [...FONTI, null, 'cream', 'diretto'] as (string | null)[]) {
      const r = await strumento('imposta_fonte_cliente', { cliente_id: c.id, fonte });
      expect(r.isError).toBe(false);
      const [riga] = await sql`SELECT fonte FROM clienti WHERE id = ${c.id}`;
      expect(riga.fonte).toBe(fonte);
      const lista = await strumento('lista_clienti', { cerca: c.nome });
      expect(rigaDi(lista.json, c.id).fonte).toBe(fonte);
    }
  });

  it('R34 #13 fonti fuori dall\'elenco (maiuscole, agenzia, vuota, spazi) non riescono e non cambiano nulla', async () => {
    const c = await nuovoCliente({ fonte: 'diretto' });
    const prima = await fotografia();
    for (const fonte of ['Diretto', 'CREAM', 'agenzia', '', ' cream ', 'nessuna']) {
      expect(await nonRiesce('imposta_fonte_cliente', { cliente_id: c.id, fonte })).toBe(true);
    }
    expect(await fotografia()).toEqual(prima);
  });

  it('R34 #14 cliente_id come stringa o fonte mancante: non riesce e nulla cambia', async () => {
    const c = await nuovoCliente({ fonte: 'cream' });
    const prima = await fotografia();
    expect(await nonRiesce('imposta_fonte_cliente', { cliente_id: String(c.id), fonte: 'diretto' })).toBe(true);
    expect(await nonRiesce('imposta_fonte_cliente', { cliente_id: c.id })).toBe(true);
    expect(await nonRiesce('imposta_fonte_cliente', { cliente_id: 1.5, fonte: 'diretto' })).toBe(true);
    expect(await fotografia()).toEqual(prima);
  });

  it('R34 #15 per ogni fonte, il preventivo creato per quel cliente non contiene la parola della fonte in nessuna colonna né in meta', async () => {
    for (const fonte of FONTI) {
      const c = await nuovoCliente({ fonte, azienda: uid('Bottega ') });
      const r = await strumento('crea_preventivo', {
        cliente: { nome: c.nome, email: c.email, azienda: c.azienda },
        preventivo: { oggetto: 'Nuovo sito con prenotazioni' },
        sezioni: {
          intro: 'Proposta per il nuovo sito con prenotazioni online.',
          voci: { items: [{ descrizione: 'Sito con prenotazioni', quantita: 1, prezzo: 1500 }] },
          tempi: 'Tre settimane',
        },
        usa_modello: false,
        conferma_incompleto: true,
      });
      expect(r.isError).toBe(false);
      const [riga] = await sql`SELECT * FROM preventivi WHERE id = ${r.json.id}`;
      expect(riga.cliente_email).toBe(c.email);
      const testo = JSON.stringify({ ...riga, token: null }).toLowerCase();
      expect(testo).not.toContain(fonte);
    }
  });

  it('R34 #16 imposta_fonte_cliente cambia solo la fonte di quel cliente: gli altri dati e gli altri clienti restano', async () => {
    const A = await nuovoCliente({ fonte: 'diretto', azienda: uid('Ditta ') });
    const B = await nuovoCliente({ fonte: 'diretto' });
    const [bPrima] = await sql`SELECT * FROM clienti WHERE id = ${B.id}`;
    const r = await strumento('imposta_fonte_cliente', { cliente_id: A.id, fonte: 'astrolancer' });
    expect(r.isError).toBe(false);
    const [a] = await sql`SELECT nome, azienda, email, fonte, portale_attivo FROM clienti WHERE id = ${A.id}`;
    expect(a).toEqual({ nome: A.nome, azienda: A.azienda, email: A.email, fonte: 'astrolancer', portale_attivo: true });
    const [bDopo] = await sql`SELECT * FROM clienti WHERE id = ${B.id}`;
    expect(bDopo).toEqual(bPrima);
  });

  it('R34 #17 lista_clienti (sola lettura), con e senza cerca, non cambia nulla nel database', async () => {
    const c = await nuovoCliente({ fonte: 'cream' });
    await nuovoPreventivo(c.id);
    await nuovaFattura(c.id);
    const prima = await fotografia();
    await strumento('lista_clienti', {});
    await strumento('lista_clienti', { cerca: c.nome });
    expect(await fotografia()).toEqual(prima);
  });

  // Risposta O38: cerca anche nell'email, senza maiuscole.
  it('R34 #20 cerca con una parte dell\'email in maiuscolo trova solo quel cliente', async () => {
    const c = await nuovoCliente({ azienda: uid('Ditta ') });
    await nuovoCliente();
    const pezzo = c.email.split('@')[0].toUpperCase() + '@';
    const r = await strumento('lista_clienti', { cerca: pezzo });
    expect(r.isError).toBe(false);
    expect(r.json.map((x: any) => x.id)).toEqual([c.id]);
  });

  it('R34 #21 cerca con un pezzo in mezzo all\'azienda, in minuscolo, trova il cliente; un testo più lungo dell\'azienda no', async () => {
    const pezzo = uid('Quarz');
    const c = await nuovoCliente({ azienda: `Officine ${pezzo.toUpperCase()} Spa` });
    const r = await strumento('lista_clienti', { cerca: pezzo.toLowerCase() });
    expect(r.isError).toBe(false);
    expect(r.json.map((x: any) => x.id)).toEqual([c.id]);
    const r2 = await strumento('lista_clienti', { cerca: `Officine ${pezzo} Spa Srl` });
    expect(r2.json).toEqual([]);
  });

  // Risposte O39 ed E27-E28: conta l'intestatario quando cliente_id è NULL; altrimenti decide cliente_id.
  it('R34 #22 fatture miste: A ha una fattura propria, una con cliente_id NULL e il suo intestatario, e il suo intestatario su una fattura di B → A 2, B 1', async () => {
    const A = await nuovoCliente();
    const B = await nuovoCliente();
    const [insA] = await sql`INSERT INTO intestatari (chiave, denominazione, piva, cliente_id)
      VALUES (${uid('IT')}, ${uid('Societa A ')}, '45645645645', ${A.id}) RETURNING *`;
    await nuovaFattura(A.id);
    await sql`INSERT INTO fatture (cliente_id, intestatario_id, numero, anno, importo, imponibile, data, stato, cliente_nome)
      VALUES (NULL, ${insA.id}, ${uid('F')}, 2026, 100, 100, '2026-08-01', 'da_pagare', 'Societa A')`;
    await sql`INSERT INTO fatture (cliente_id, intestatario_id, numero, anno, importo, imponibile, data, stato, cliente_nome)
      VALUES (${B.id}, ${insA.id}, ${uid('F')}, 2026, 200, 200, '2026-08-02', 'da_pagare', 'Societa A')`;
    const r = await strumento('lista_clienti', {});
    expect(r.isError).toBe(false);
    expect(rigaDi(r.json, A.id).fatture).toBe(2);
    expect(rigaDi(r.json, B.id).fatture).toBe(1);
  });

  it('R34 #23 una fattura con cliente_id NULL e senza intestatario non conta per nessun cliente', async () => {
    const c = await nuovoCliente();
    await sql`INSERT INTO fatture (cliente_id, numero, anno, importo, imponibile, data, stato, cliente_nome)
      VALUES (NULL, ${uid('F')}, 2026, 100, 100, '2026-09-01', 'da_pagare', ${c.nome})`;
    const r = await strumento('lista_clienti', { cerca: c.nome });
    expect(rigaDi(r.json, c.id).fatture).toBe(0);
  });

  it('R34 #25 risposta di imposta_fonte_cliente per ognuna delle tre fonti, su una scheda che aveva un\'altra fonte: cliente è il nome della scheda, fonte un testo non vuoto (A10)', async () => {
    for (const fonte of FONTI) {
      const c = await nuovoCliente({ fonte: fonte === 'cream' ? 'diretto' : 'cream' });
      const r = await strumento('imposta_fonte_cliente', { cliente_id: c.id, fonte });
      expect(r.isError).toBe(false);
      expect(r.json.cliente).toBe(c.nome);
      expect(typeof r.json.fonte).toBe('string');
      expect(r.json.fonte.trim().length).toBeGreaterThan(0);
    }
  });

  it('R34 #26 imposta_fonte_cliente con fonte: null su una scheda «astrolancer»: la risposta ha cliente = nome e fonte null, "" oppure «Da assegnare» senza maiuscole (T13); nel database la fonte è NULL', async () => {
    const c = await nuovoCliente({ fonte: 'astrolancer' });
    const r = await strumento('imposta_fonte_cliente', { cliente_id: c.id, fonte: null });
    expect(r.isError).toBe(false);
    expect(r.json.cliente).toBe(c.nome);
    const fonte = r.json.fonte;
    const ammessa = fonte === null || fonte === '' || (typeof fonte === 'string' && fonte.toLowerCase() === 'da assegnare');
    expect({ fonte, ammessa }).toEqual({ fonte, ammessa: true });
    const [riga] = await sql`SELECT fonte FROM clienti WHERE id = ${c.id}`;
    expect(riga.fonte).toBeNull();
  });
});
