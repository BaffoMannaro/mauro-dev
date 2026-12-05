// Visibili · R27 · Reset dallo strumento: riapre un chiuso spostando la scadenza, non tocca un inviato, cancella le aperture, lascia fatture e pagamenti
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
const oggiRoma = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const piu = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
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
const email = () => rete.chiamate.filter((c) => c.url === 'https://api.resend.com/emails');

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

async function nuovoCliente() {
  const nome = uid('cliente');
  const [c] = await sql`INSERT INTO clienti (nome, email, portale_attivo) VALUES (${nome}, ${nome + '@esempio.test'}, true) RETURNING *`;
  return c as Riga;
}
async function leggi(id: number) {
  const [r] = await sql`SELECT *, to_char(scadenza, 'YYYY-MM-DD') AS scad FROM preventivi WHERE id = ${id}`;
  return r as Riga;
}
async function nuovoPreventivo(clienteId: number) {
  const p = (await inserisciPreventivo({
    cliente: { nome: 'Cliente Finto', email: `${uid('prev')}@esempio.test` },
    oggetto: uid('Lavoro di prova '),
    voci: [{ descrizione: 'Sviluppo', quantita: 1, prezzo: 1000 }],
    scadenza: traGiorni(10),
  })) as Riga;
  await sql`UPDATE preventivi SET cliente_id = ${clienteId} WHERE id = ${p.id}`;
  return leggi(p.id);
}
const CREATO = '2026-01-10T12:00:00Z'; // giorno di creazione a Roma: 2026-01-10
async function chiudi(id: number, stato: 'accettato' | 'rifiutato' | 'archiviato', scadenza: string | null) {
  const acc = stato !== 'rifiutato';
  await sql`UPDATE preventivi SET stato = ${stato}, created_at = ${CREATO}, scadenza = ${scadenza},
    accettato_at = ${acc ? '2026-01-15T10:00:00Z' : null}, rifiutato_at = ${acc ? null : '2026-01-15T10:00:00Z'},
    accettato_nome = ${acc ? 'Ada' : null}, accettato_cognome = ${acc ? 'Finta' : null}, accettato_email = ${acc ? 'ada.firma@esempio.test' : null},
    accettato_ip = ${acc ? '203.0.113.7' : null}, accettato_ua = ${acc ? 'Mozilla/5.0 prova' : null},
    conferma_email_at = ${acc ? '2026-01-15T10:01:00Z' : null}, conferma_email_errore = ${acc ? 'errore finto' : null}
    WHERE id = ${id}`;
}
const AZZERATE = [
  'accettato_at', 'rifiutato_at', 'accettato_nome', 'accettato_email',
  'accettato_ip', 'accettato_ua', 'conferma_email_at', 'conferma_email_errore',
];
async function aperture(id: number, n: number) {
  for (let i = 0; i < n; i++) await sql`INSERT INTO preventivi_visite (preventivo_id, visita_id, durata_s) VALUES (${id}, ${uid('visita')}, 30)`;
}
const contaAperture = async (id: number) => Number((await sql`SELECT COUNT(*) AS n FROM preventivi_visite WHERE preventivo_id = ${id}`)[0].n);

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

describe('R27 · reset dallo strumento', () => {
  it('R27 #1 accettato scaduto con durata 10 giorni: accettazione_azzerata true, nuova_scadenza oggi (Roma) + 10, torna inviato senza firma, date, IP né esito della conferma', async () => {
    const cli = await nuovoCliente();
    const p = await nuovoPreventivo(cli.id);
    await chiudi(p.id, 'accettato', '2026-01-20');
    const r = await strumento('reset_preventivo', { id: p.id, accettazione: true });
    expect(r.isError).toBe(false);
    const attesa = piu(oggiRoma(), 10);
    expect(r.json.accettazione_azzerata).toBe(true);
    expect(r.json.nuova_scadenza).toBe(attesa);
    const d = await leggi(p.id);
    expect(d.stato).toBe('inviato');
    expect(d.scad).toBe(attesa);
    for (const c of AZZERATE) expect(d[c]).toBeNull();
    expect([null, '']).toContain(d.accettato_cognome);
    expect(email()).toHaveLength(0);
  });

  it('R27 #19 accettato con durata originale 30 giorni (2026-01-10 → 2026-02-09): nuova_scadenza tagliata a oggi (Roma) + 15, non + 30 (P1)', async () => {
    const cli = await nuovoCliente();
    const p = await nuovoPreventivo(cli.id);
    await chiudi(p.id, 'accettato', '2026-02-09');
    const r = await strumento('reset_preventivo', { id: p.id, accettazione: true });
    expect(r.isError).toBe(false);
    expect(r.json.accettazione_azzerata).toBe(true);
    expect(r.json.nuova_scadenza).toBe(piu(oggiRoma(), 15));
    expect((await leggi(p.id)).scad).toBe(piu(oggiRoma(), 15));
  });

  it('R27 #2 accettazione su un preventivo già inviato: accettazione_azzerata false, nuova_scadenza null, riga identica', async () => {
    const cli = await nuovoCliente();
    const p = await nuovoPreventivo(cli.id);
    await sql`UPDATE preventivi SET created_at = ${CREATO} WHERE id = ${p.id}`;
    const prima = await leggi(p.id);
    const r = await strumento('reset_preventivo', { id: p.id, accettazione: true });
    expect(r.isError).toBe(false);
    expect(r.json.accettazione_azzerata).toBe(false);
    expect(r.json.nuova_scadenza).toBeNull();
    expect(await leggi(p.id)).toEqual(prima);
  });

  it('R27 #3 solo aperture su un inviato con 3 aperture: aperture_cancellate 3, nessuna apertura rimasta, stato e scadenza invariati', async () => {
    const cli = await nuovoCliente();
    const p = await nuovoPreventivo(cli.id);
    await aperture(p.id, 3);
    const r = await strumento('reset_preventivo', { id: p.id, aperture: true });
    expect(r.isError).toBe(false);
    expect(r.json.aperture_cancellate).toBe(3);
    expect(r.json.accettazione_azzerata).toBe(false);
    expect(r.json.nuova_scadenza).toBeNull();
    expect(await contaAperture(p.id)).toBe(0);
    const d = await leggi(p.id);
    expect(d.stato).toBe('inviato');
    expect(d.scad).toBe(p.scad);
  });

  it('R27 #4 reset di un accettato con una fattura collegata e un pagamento: fattura e pagamento restano identici', async () => {
    const cli = await nuovoCliente();
    const p = await nuovoPreventivo(cli.id);
    await chiudi(p.id, 'accettato', '2026-01-20');
    const [f] = await sql`INSERT INTO fatture (cliente_id, preventivo_id, numero, anno, importo, imponibile, data, stato)
      VALUES (${cli.id}, ${p.id}, ${uid('F')}, 2026, 1000, 1000, '2026-01-20', 'parziale') RETURNING *`;
    await sql`INSERT INTO pagamenti_fattura (fattura_id, data, importo, metodo) VALUES (${f.id}, '2026-01-25', 40000, 'bonifico')`;
    const fatturePrima = await sql`SELECT * FROM fatture WHERE id = ${f.id}`;
    const pagamentiPrima = await sql`SELECT * FROM pagamenti_fattura WHERE fattura_id = ${f.id} ORDER BY id`;
    const r = await strumento('reset_preventivo', { id: p.id, accettazione: true });
    expect(r.isError).toBe(false);
    expect((await leggi(p.id)).stato).toBe('inviato');
    expect(await sql`SELECT * FROM fatture WHERE id = ${f.id}`).toEqual(fatturePrima);
    expect(await sql`SELECT * FROM pagamenti_fattura WHERE fattura_id = ${f.id} ORDER BY id`).toEqual(pagamentiPrima);
  });

  it('R27 #5 reset senza aperture né accettazione (equivale a {}): errore, database identico', async () => {
    const cli = await nuovoCliente();
    const p = await nuovoPreventivo(cli.id);
    await chiudi(p.id, 'accettato', '2026-01-20');
    await aperture(p.id, 2);
    const prima = await fotografia();
    const r = await strumento('reset_preventivo', { id: p.id });
    expect(r.isError).toBe(true);
    expect(await fotografia()).toEqual(prima);
  });

  it('R27 #6 id di un preventivo inesistente: errore con un testo, database identico', async () => {
    const prima = await fotografia();
    const r = await strumento('reset_preventivo', { id: 987654, accettazione: true, aperture: true });
    expect(r.isError).toBe(true);
    expect(r.testo.trim().length).toBeGreaterThan(0);
    expect(await fotografia()).toEqual(prima);
  });
});
