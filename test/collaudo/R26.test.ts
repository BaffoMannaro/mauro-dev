// Visibili · R26 · Modifica: solo quello che si passa, totale ricalcolato dalle voci, stato con le regole della modifica admin, nessuna email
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
import type { ModificaPreventivo } from '@/lib/preventivi';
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
/** 'AAAA-MM-GG' più n giorni di calendario. */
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

// ── Dati finti ──
async function nuovoCliente() {
  const nome = uid('cliente');
  const [c] = await sql`INSERT INTO clienti (nome, email, portale_attivo) VALUES (${nome}, ${nome + '@esempio.test'}, true) RETURNING *`;
  return c as Riga;
}
async function leggi(id: number) {
  const [r] = await sql`SELECT *, to_char(scadenza, 'YYYY-MM-DD') AS scad FROM preventivi WHERE id = ${id}`;
  return r as Riga;
}
/** Preventivo con il JSON completo della bozza in meta, voci 1 × prezzo, legato a una scheda con email. */
async function preventivoConMeta(prezzo = 1000) {
  const cli = await nuovoCliente();
  const dati = {
    cliente: { nome: 'Dario Finto', email: `${uid('dario')}@esempio.test`, azienda: 'Prove Snc' },
    preventivo: { oggetto: uid('Landing page '), iva: false },
    sezioni: {
      intro: 'Grazie per la call di ieri: ecco la proposta per la landing page.',
      descrizione: 'Obiettivo: raccogliere contatti dalla campagna di primavera con una landing e un modulo.',
      voci: { items: [{ descrizione: 'Landing page', quantita: 1, prezzo }] },
      tranches: [
        { descrizione: 'Alla firma', percentuale: 50 },
        { descrizione: 'Alla consegna', percentuale: 50 },
      ],
      tempi: 'Due settimane dalla firma',
      esclusioni: ['Testi', 'Foto'],
    },
  };
  const p = (await inserisciPreventivo({
    cliente: { nome: dati.cliente.nome, email: dati.cliente.email, azienda: dati.cliente.azienda },
    oggetto: dati.preventivo.oggetto,
    voci: dati.sezioni.voci.items,
    scadenza: traGiorni(10),
    iva: false,
    meta: dati,
  })) as Riga;
  await sql`UPDATE preventivi SET cliente_id = ${cli.id} WHERE id = ${p.id}`;
  return leggi(p.id);
}
const CREATO = '2026-01-10T12:00:00Z'; // giorno di creazione a Roma: 2026-01-10
/** Chiude il preventivo con tutti i dati di accettazione e conferma pieni. */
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

describe('R26 · modifica', () => {
  it('R26 #1 si passa solo la sezione tempi: cambia quella, il resto del preventivo e del JSON resta uguale', async () => {
    const p = await preventivoConMeta();
    const r = await strumento('modifica_preventivo', { id: p.id, sezioni: { tempi: 'Tre settimane' } });
    expect(r.isError).toBe(false);
    const d = await leggi(p.id);
    expect(d.meta.sezioni.tempi).toBe('Tre settimane');
    expect(d.meta.sezioni.intro).toBe(p.meta.sezioni.intro);
    expect(d.meta.sezioni.descrizione).toBe(p.meta.sezioni.descrizione);
    expect(d.meta.sezioni.voci).toEqual(p.meta.sezioni.voci);
    expect(d.meta.sezioni.tranches).toEqual(p.meta.sezioni.tranches);
    expect(d.meta.sezioni.esclusioni).toEqual(p.meta.sezioni.esclusioni);
    expect(d.meta.cliente).toEqual(p.meta.cliente);
    expect(d.oggetto).toBe(p.oggetto);
    expect(d.cliente_nome).toBe(p.cliente_nome);
    expect(d.cliente_email).toBe(p.cliente_email);
    expect(d.voci).toEqual(p.voci);
    expect(Number(d.totale)).toBe(1000);
    expect(d.stato).toBe('inviato');
    expect(d.scad).toBe(p.scad);
  });

  it('R26 #2 voci 2 × 150 e 1 × 99,50: totale ricalcolato 399,50, colonna voci e JSON con le voci nuove', async () => {
    const p = await preventivoConMeta();
    const items = [
      { descrizione: 'Pagina', quantita: 2, prezzo: 150 },
      { descrizione: 'Modulo contatti', quantita: 1, prezzo: 99.5 },
    ];
    const r = await strumento('modifica_preventivo', { id: p.id, sezioni: { voci: { items } } });
    expect(r.isError).toBe(false);
    const d = await leggi(p.id);
    expect(Number(d.totale)).toBe(399.5);
    expect(d.voci).toEqual(items);
    expect(d.meta.sezioni.voci.items).toEqual(items);
    expect(r.json.totale).toBe(399.5);
  });

  it('R26 #3 voce 1 × 1000 con manutenzione 300: il totale è 1000 (la manutenzione non entra)', async () => {
    const p = await preventivoConMeta(500);
    const r = await strumento('modifica_preventivo', {
      id: p.id,
      sezioni: { voci: { items: [{ descrizione: 'Sito', quantita: 1, prezzo: 1000 }] }, manutenzione: { descrizione: 'Manutenzione annuale', prezzo: 300 } },
    });
    expect(r.isError).toBe(false);
    const d = await leggi(p.id);
    expect(Number(d.totale)).toBe(1000);
    expect(d.meta.sezioni.manutenzione).toEqual({ descrizione: 'Manutenzione annuale', prezzo: 300 });
  });

  it('R26 #4 stato «accettato» dallo strumento: scrive accettato_at e non manda email', async () => {
    const p = await preventivoConMeta();
    const r = await strumento('modifica_preventivo', { id: p.id, stato: 'accettato' });
    expect(r.isError).toBe(false);
    const [d] = await sql`SELECT stato, accettato_at IS NOT NULL AS ha_data, accettato_at > NOW() - interval '5 minutes' AS recente FROM preventivi WHERE id = ${p.id}`;
    expect(d.stato).toBe('accettato');
    expect(d.ha_data).toBe(true);
    expect(d.recente).toBe(true);
    expect(email()).toHaveLength(0);
  });

  it('R26 #5 stato non ammesso «pippo»: rifiutato, il database non cambia', async () => {
    const p = await preventivoConMeta();
    const prima = await fotografia();
    expect(await nonRiesce('modifica_preventivo', { id: p.id, stato: 'pippo' })).toBe(true);
    expect(await fotografia()).toEqual(prima);
    expect(email()).toHaveLength(0);
  });

  it('R26 #6 «inviato» messo dallo strumento su un accettato scaduto: scadenza a oggi (Roma) più 10 giorni, firmatario, date e conferma vuoti, nessuna email', async () => {
    const p = await preventivoConMeta();
    await chiudi(p.id, 'accettato', '2026-01-20'); // durata originale: 10 giorni
    const r = await strumento('modifica_preventivo', { id: p.id, stato: 'inviato' });
    expect(r.isError).toBe(false);
    const d = await leggi(p.id);
    expect(d.stato).toBe('inviato');
    expect(d.scad).toBe(piu(oggiRoma(), 10));
    for (const c of AZZERATE) expect(d[c]).toBeNull();
    expect([null, '']).toContain(d.accettato_cognome);
    expect(email()).toHaveLength(0);
  });

  it('R26 #7 funzione modificaPreventivo con voci 3 × 33,33: totale salvato 99,99', async () => {
    const p = await preventivoConMeta();
    await modificaPreventivo(p.id, { sezioni: { voci: { items: [{ descrizione: 'Ora di consulenza', quantita: 3, prezzo: 33.33 }] } } });
    const d = await leggi(p.id);
    expect(Number(d.totale)).toBe(99.99);
    expect(d.voci).toEqual([{ descrizione: 'Ora di consulenza', quantita: 3, prezzo: 33.33 }]);
  });

  it('R26 #24 cliente e oggetto modificati dallo strumento: cambiano anche le colonne cliente_nome, cliente_email, cliente_azienda, oggetto (risposta O18)', async () => {
    const p = await preventivoConMeta();
    const nuovaEmail = `${uid('nuova')}@esempio.test`;
    const r = await strumento('modifica_preventivo', {
      id: p.id,
      cliente: { nome: 'Elena Nuova', email: nuovaEmail, azienda: 'Nuova Ditta Srl' },
      preventivo: { oggetto: 'Oggetto cambiato' },
    });
    expect(r.isError).toBe(false);
    const d = await leggi(p.id);
    expect(d.cliente_nome).toBe('Elena Nuova');
    expect(d.cliente_email).toBe(nuovaEmail);
    expect(d.cliente_azienda).toBe('Nuova Ditta Srl');
    expect(d.oggetto).toBe('Oggetto cambiato');
    expect(d.meta.cliente.nome).toBe('Elena Nuova');
    expect(d.meta.cliente.email).toBe(nuovaEmail);
    expect(d.meta.preventivo.oggetto).toBe('Oggetto cambiato');
    expect(d.meta.sezioni.tempi).toBe('Due settimane dalla firma');
    expect(Number(d.totale)).toBe(1000);
    expect(email()).toHaveLength(0);
  });

  it('R26 #25 data 2027-03-01 e scadenza 2027-04-30 in modifica: la colonna scadenza e meta.preventivo.scadenza diventano 2027-03-16 (risposte O4, O8)', async () => {
    const p = await preventivoConMeta();
    const r = await strumento('modifica_preventivo', { id: p.id, preventivo: { data: '2027-03-01', scadenza: '2027-04-30' } });
    expect(r.isError).toBe(false);
    const d = await leggi(p.id);
    expect(d.scad).toBe('2027-03-16');
    expect(d.meta.preventivo.scadenza).toBe('2027-03-16');
    expect(d.meta.preventivo.data).toBe('2027-03-01');
    expect(r.json.scadenza).toBe('2027-03-16');
    const r2 = await strumento('modifica_preventivo', { id: p.id, preventivo: { data: '2027-03-01', scadenza: '2027-03-10' } });
    expect(r2.isError).toBe(false);
    const d2 = await leggi(p.id);
    expect(d2.scad).toBe('2027-03-10');
    expect(d2.meta.preventivo.scadenza).toBe('2027-03-10');
  });

  it('R26 #39 sezioni.note e preventivo.iva in modifica cambiano le colonne note e iva ("" → NULL); se non passati restano (S12)', async () => {
    const p = await preventivoConMeta();
    expect(p.iva).toBe(false);
    expect((await strumento('modifica_preventivo', { id: p.id, sezioni: { note: 'Prezzi validi fino a fine mese' } })).isError).toBe(false);
    let d = await leggi(p.id);
    expect(d.note).toBe('Prezzi validi fino a fine mese');
    expect(d.iva).toBe(false);
    expect((await strumento('modifica_preventivo', { id: p.id, preventivo: { iva: true } })).isError).toBe(false);
    d = await leggi(p.id);
    expect(d.iva).toBe(true);
    expect(d.note).toBe('Prezzi validi fino a fine mese');
    expect((await strumento('modifica_preventivo', { id: p.id, sezioni: { tempi: 'Tre settimane' } })).isError).toBe(false);
    d = await leggi(p.id);
    expect(d.note).toBe('Prezzi validi fino a fine mese');
    expect(d.iva).toBe(true);
    expect((await strumento('modifica_preventivo', { id: p.id, sezioni: { note: '' } })).isError).toBe(false);
    d = await leggi(p.id);
    expect(d.note).toBeNull();
    expect(d.iva).toBe(true);
    expect((await strumento('modifica_preventivo', { id: p.id, preventivo: { iva: false } })).isError).toBe(false);
    d = await leggi(p.id);
    expect(d.iva).toBe(false);
    expect(d.note).toBeNull();
  });

  it('R26 #40 preventivo.scadenza "" in modifica vale «non passata»: nessun errore, scadenza 2027-03-05 invariata nella colonna e in meta (S15)', async () => {
    const p = await preventivoConMeta();
    const meta = { ...p.meta, preventivo: { ...p.meta.preventivo, data: '2027-03-01', scadenza: '2027-03-05' } };
    await sql`UPDATE preventivi SET scadenza = '2027-03-05', meta = ${JSON.stringify(meta)}::jsonb WHERE id = ${p.id}`;
    const r = await strumento('modifica_preventivo', { id: p.id, preventivo: { scadenza: '' } });
    expect(r.isError).toBe(false);
    const d = await leggi(p.id);
    expect(d.scad).toBe('2027-03-05');
    expect(d.meta.preventivo.scadenza).toBe('2027-03-05');
    expect(d.meta.preventivo.data).toBe('2027-03-01');
  });

  it('R26 #41 nessun campo da cambiare su un accettato: strumento con il solo id, modificaPreventivo(id, {}) e con stato null → riescono, riga intera uguale, updated_at compreso (E21, caso modifica 1)', async () => {
    const p = await preventivoConMeta();
    await chiudi(p.id, 'accettato', '2026-01-20');
    await sql`UPDATE preventivi SET updated_at = NOW() - interval '10 days' WHERE id = ${p.id}`;
    const prima = await leggi(p.id);
    expect(prima.stato).toBe('accettato');
    const r = await strumento('modifica_preventivo', { id: p.id });
    expect(r.isError).toBe(false);
    expect(await leggi(p.id)).toEqual(prima);
    await modificaPreventivo(p.id, {});
    expect(await leggi(p.id)).toEqual(prima);
    await modificaPreventivo(p.id, { stato: null } as unknown as ModificaPreventivo);
    expect(await leggi(p.id)).toEqual(prima);
    expect(email()).toHaveLength(0);
  });
});
