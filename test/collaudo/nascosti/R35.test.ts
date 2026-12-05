// Nascosti · R35 · Statistiche: bordi di anno, principio di cassa contro pagata_il, centesimi, anno vuoto, sola lettura, dati fiscali ai limiti e argomenti non validi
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

async function nuovaFattura(data: string, importo: number, extra: { stato?: string; pagata_il?: string | null } = {}) {
  const [f] = await sql`INSERT INTO fatture (numero, anno, importo, imponibile, contributo, data, stato, pagata_il, cliente_nome)
    VALUES (${uid('F')}, ${Number(data.slice(0, 4))}, ${importo}, ${importo}, 0, ${data}, ${extra.stato ?? 'da_pagare'}, ${extra.pagata_il ?? null}, 'Finta Srl') RETURNING *`;
  return f as Riga;
}
async function pagamento(fatturaId: number, data: string, centesimi: number) {
  await sql`INSERT INTO pagamenti_fattura (fattura_id, data, importo) VALUES (${fatturaId}, ${data}, ${centesimi})`;
}
async function fisco() {
  const [r] = await sql`SELECT valore FROM impostazioni WHERE chiave = 'fisco'`;
  return r?.valore as any;
}
const DATI_OK = { imposta: 100, acconti_imposta: 50, contributi: 200, acconti_contributi: 75 };
const oggiRoma = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const giornoRoma = (n: number) => {
  const d = new Date(`${oggiRoma()}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
async function nuovaScheda(fonte: string | null = null) {
  const [c] = await sql`INSERT INTO clienti (nome, email, fonte) VALUES (${uid('Scheda ')}, ${uid('scheda') + '@esempio.test'}, ${fonte}) RETURNING *`;
  return c as Riga;
}
async function fatturaDi(cliente: Riga, data: string, importo: number) {
  const [f] = await sql`INSERT INTO fatture (numero, anno, importo, imponibile, contributo, data, stato, cliente_id, cliente_nome)
    VALUES (${uid('F')}, ${Number(data.slice(0, 4))}, ${importo}, ${importo}, 0, ${data}, 'da_pagare', ${cliente.id}, ${cliente.nome}) RETURNING *`;
  return f as Riga;
}
/** Preventivo scritto con SQL; accettato (o archiviato `firmato`) con accettato_at = created_at, rifiutato con rifiutato_at = created_at. */
async function nuovoPreventivo(o: { stato: string; totale: number; creato?: string; scadenza?: string | null; cliente?: Riga | null; firmato?: boolean }) {
  const voci = JSON.stringify([{ descrizione: 'Lavoro di prova', quantita: 1, prezzo: o.totale }]);
  const [p] = await sql`INSERT INTO preventivi (token, cliente_id, cliente_nome, cliente_email, oggetto, voci, totale, stato, scadenza)
    VALUES (${uid('tok')}, ${o.cliente?.id ?? null}, ${o.cliente?.nome ?? 'Cliente Finto'}, ${uid('prev') + '@esempio.test'}, ${uid('Oggetto ')},
      ${voci}::jsonb, ${o.totale}, ${o.stato}, ${o.scadenza ?? null}) RETURNING id`;
  if (o.creato) await sql`UPDATE preventivi SET created_at = ${o.creato} WHERE id = ${p.id}`;
  if (o.stato === 'accettato' || o.firmato) await sql`UPDATE preventivi SET accettato_at = created_at WHERE id = ${p.id}`;
  if (o.stato === 'rifiutato') await sql`UPDATE preventivi SET rifiutato_at = created_at WHERE id = ${p.id}`;
  return p as Riga;
}
const diFonte = (righe: any[], fonte: string) =>
  righe.filter((r) => typeof r.fonte === 'string' && r.fonte.toLowerCase() === fonte).map((r) => ({ lavori: r.lavori, valore: r.valore }));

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

describe('R35 · statistiche (casi nascosti)', () => {
  it('R35 #9 bordi dell\'anno: 31/12 e 1/1 vanno nell\'anno della loro data (2040: 100 + 200; 2039: 350)', async () => {
    await nuovaFattura('2039-12-31', 350);
    await nuovaFattura('2040-01-01', 100);
    await nuovaFattura('2040-12-31', 200);
    await nuovaFattura('2041-01-01', 400);
    const s = await strumento('statistiche', { anno: 2040 });
    expect(s.isError).toBe(false);
    expect(s.json.anno).toBe(2040);
    expect(s.json.fatture.fatturato).toBe(300);
    expect(s.json.fatture.fatturato_anno_precedente).toBe(350);
  });

  it('R35 #10 principio di cassa: conta la data del pagamento, non la data della fattura né pagata_il', async () => {
    // fattura del 2042 segnata pagata il 2042-06-30, ma il pagamento è del 2043
    const f1 = await nuovaFattura('2042-06-01', 1000, { stato: 'pagata', pagata_il: '2042-06-30' });
    await pagamento(f1.id, '2043-02-01', 100000);
    // fattura del 2041 pagata nel 2042
    const f2 = await nuovaFattura('2041-11-01', 500);
    await pagamento(f2.id, '2042-01-10', 50000);
    const s42 = await strumento('statistiche', { anno: 2042 });
    expect(s42.json.fatture.fatturato).toBe(1000);
    expect(s42.json.fatture.incassato_nell_anno).toBe(500);
    expect(s42.json.fatture.da_incassare).toBe(0); // risposta O40: il pagamento del 2043 salda la fattura del 2042
    const s43 = await strumento('statistiche', { anno: 2043 });
    expect(s43.json.fatture.fatturato).toBe(0);
    expect(s43.json.fatture.incassato_nell_anno).toBe(1000);
  });

  it('R35 #11 pagamenti con i centesimi: 333,33 + 333,33 + 0,01 = 666,67 incassati, 333,33 da incassare', async () => {
    const f = await nuovaFattura('2044-03-03', 1000);
    await pagamento(f.id, '2044-04-01', 33333);
    await pagamento(f.id, '2044-05-01', 33333);
    await pagamento(f.id, '2044-06-01', 1);
    const s = await strumento('statistiche', { anno: 2044 });
    expect(Math.round(s.json.fatture.incassato_nell_anno * 100)).toBe(66667);
    expect(Math.round(s.json.fatture.da_incassare * 100)).toBe(33333);
  });

  it('R35 #12 anno senza fatture né pagamenti: fatturato, anno prima e incassato a 0; soglia sempre 85.000', async () => {
    const s = await strumento('statistiche', { anno: 2046 });
    expect(s.isError).toBe(false);
    expect(s.json.fatture.fatturato).toBe(0);
    expect(s.json.fatture.fatturato_anno_precedente).toBe(0);
    expect(s.json.fatture.incassato_nell_anno).toBe(0);
    expect(s.json.fatture.da_incassare).toBe(0);
    expect(s.json.fatture.soglia_forfettario.limite).toBe(85000);
  });

  it('R35 #13 una fattura saldata e una senza pagamenti: fatturato 700 + 300 = 1000, incassato 700', async () => {
    const f1 = await nuovaFattura('2047-02-02', 700);
    await nuovaFattura('2047-03-03', 300);
    await pagamento(f1.id, '2047-02-20', 70000);
    const s = await strumento('statistiche', { anno: 2047 });
    expect(s.json.fatture.fatturato).toBe(1000);
    expect(s.json.fatture.incassato_nell_anno).toBe(700);
    expect(s.json.fatture.da_incassare).toBe(300);
  });

  it('R35 #14 il fatturato è la somma dei totali, non dei pagamenti: 800 senza pagamenti → fatturato 800, incassato 0', async () => {
    await nuovaFattura('2048-07-07', 800);
    const s = await strumento('statistiche', { anno: 2048 });
    expect(s.json.fatture.fatturato).toBe(800);
    expect(s.json.fatture.incassato_nell_anno).toBe(0);
  });

  it('R35 #15 statistiche (sola lettura) non cambia nulla nel database', async () => {
    const f = await nuovaFattura('2049-01-15', 900);
    await pagamento(f.id, '2049-02-15', 10000);
    const prima = await fotografia();
    await strumento('statistiche', { anno: 2049 });
    await strumento('statistiche', {});
    expect(await fotografia()).toEqual(prima);
  });

  it('R35 #16 imposta_dati_fiscali al limite: anno 2000 e tutti gli importi a 0 sono accettati', async () => {
    const r = await strumento('imposta_dati_fiscali', { anno: 2000, imposta: 0, acconti_imposta: 0, contributi: 0, acconti_contributi: 0 });
    expect(r.isError).toBe(false);
    expect(r.json.anno).toBe(2000);
    expect((await fisco()).anni['2000']).toEqual({ imposta: 0, contributi: 0, accontiImposta: 0, accontiContributi: 0 });
  });

  it('R35 #17 ognuno dei quattro importi negativo, anno come stringa, anno decimale o un campo mancante: non riesce e nulla cambia', async () => {
    const prima = await fotografia();
    for (const campo of ['imposta', 'acconti_imposta', 'contributi', 'acconti_contributi'] as const) {
      expect(await nonRiesce('imposta_dati_fiscali', { anno: 2050, ...DATI_OK, [campo]: -0.01 })).toBe(true);
      const { [campo]: _tolto, ...senza } = DATI_OK;
      void _tolto;
      expect(await nonRiesce('imposta_dati_fiscali', { anno: 2050, ...senza })).toBe(true);
    }
    expect(await nonRiesce('imposta_dati_fiscali', { anno: '2050', ...DATI_OK })).toBe(true);
    expect(await nonRiesce('imposta_dati_fiscali', { anno: 2050.5, ...DATI_OK })).toBe(true);
    expect(await nonRiesce('imposta_dati_fiscali', { anno: 0, ...DATI_OK })).toBe(true);
    expect(await fotografia()).toEqual(prima);
  });

  it('R35 #18 tre salvataggi dello stesso anno: resta solo l\'ultimo; gli anni salvati prima restano', async () => {
    await strumento('imposta_dati_fiscali', { anno: 2051, imposta: 1, acconti_imposta: 2, contributi: 3, acconti_contributi: 4 });
    await strumento('imposta_dati_fiscali', { anno: 2052, imposta: 11, acconti_imposta: 12, contributi: 13, acconti_contributi: 14 });
    await strumento('imposta_dati_fiscali', { anno: 2052, imposta: 21, acconti_imposta: 22, contributi: 23, acconti_contributi: 24 });
    const r = await strumento('imposta_dati_fiscali', { anno: 2052, imposta: 31.5, acconti_imposta: 32, contributi: 33, acconti_contributi: 34 });
    expect(r.isError).toBe(false);
    const v = await fisco();
    expect(v.anni['2052']).toEqual({ imposta: 31.5, contributi: 33, accontiImposta: 32, accontiContributi: 34 });
    expect(v.anni['2051']).toEqual({ imposta: 1, contributi: 3, accontiImposta: 2, accontiContributi: 4 });
  });

  // Risposta O40: i pagamenti di una fattura dell'anno si tolgono anche se sono dell'anno prima o dopo;
  // i pagamenti fatti nell'anno per fatture di un altro anno non si tolgono.
  it('R35 #21 da incassare con pagamenti a cavallo d\'anno: 2056 → 1000 − (200 + 300) = 500; 2055 → 500 − 500 = 0', async () => {
    const a = await nuovaFattura('2056-01-10', 1000);
    await pagamento(a.id, '2055-12-31', 20000); // acconto prima della data della fattura
    await pagamento(a.id, '2057-03-01', 30000);
    const b = await nuovaFattura('2055-11-11', 500);
    await pagamento(b.id, '2056-01-05', 50000);
    const s56 = await strumento('statistiche', { anno: 2056 });
    expect(s56.json.fatture.fatturato).toBe(1000);
    expect(s56.json.fatture.incassato_nell_anno).toBe(500);
    expect(s56.json.fatture.da_incassare).toBe(500);
    const s55 = await strumento('statistiche', { anno: 2055 });
    expect(s55.json.fatture.fatturato).toBe(500);
    expect(s55.json.fatture.incassato_nell_anno).toBe(200);
    expect(s55.json.fatture.da_incassare).toBe(0);
    const s57 = await strumento('statistiche', { anno: 2057 });
    expect(s57.json.fatture.incassato_nell_anno).toBe(300);
    expect(s57.json.fatture.da_incassare).toBe(0);
  });

  it('R35 #22 da incassare con tre fatture e i centesimi: 100,10 + 200,20 + 300,30 − 50,05 = 550,55', async () => {
    const f1 = await nuovaFattura('2058-02-01', 100.1);
    await nuovaFattura('2058-03-01', 200.2);
    await nuovaFattura('2058-04-01', 300.3);
    await pagamento(f1.id, '2058-02-15', 5005);
    const s = await strumento('statistiche', { anno: 2058 });
    expect(Math.round(s.json.fatture.fatturato * 100)).toBe(60060);
    expect(Math.round(s.json.fatture.da_incassare * 100)).toBe(55055);
  });

  // Risposta O41: conta la data della fattura, non la colonna anno.
  it('R35 #23 colonna anno diversa dalla data: data 2066-01-02 con anno 2065 va nel 2066; data 2065-06-06 con anno 2066 va nel 2065', async () => {
    await sql`INSERT INTO fatture (numero, anno, importo, imponibile, contributo, data, stato, cliente_nome)
      VALUES (${uid('F')}, 2065, 400, 400, 0, '2066-01-02', 'da_pagare', 'Finta Srl')`;
    await sql`INSERT INTO fatture (numero, anno, importo, imponibile, contributo, data, stato, cliente_nome)
      VALUES (${uid('F')}, 2066, 150, 150, 0, '2065-06-06', 'da_pagare', 'Finta Srl')`;
    const s66 = await strumento('statistiche', { anno: 2066 });
    expect(s66.json.fatture.fatturato).toBe(400);
    expect(s66.json.fatture.fatturato_anno_precedente).toBe(150);
    expect(s66.json.fatture.da_incassare).toBe(400);
    const s65 = await strumento('statistiche', { anno: 2065 });
    expect(s65.json.fatture.fatturato).toBe(150);
    expect(s65.json.fatture.da_incassare).toBe(150);
  });

  // Decisione Q1: le fatture senza XML contano ovunque come le altre.
  it('R35 #25 solo fatture senza XML: 2070 di 300 e 2071 di 700 pagata 200 nel 2071 e 500 nel 2072 → 2071: fatturato 700, anno prima 300, incassato 200, da incassare 0', async () => {
    const a = await nuovaFattura('2070-06-01', 300);
    const b = await nuovaFattura('2071-06-01', 700);
    const [x] = await sql`SELECT xml FROM fatture WHERE id IN (${a.id}, ${b.id}) AND xml IS NOT NULL`;
    expect(x).toBeUndefined(); // le due fatture sono davvero senza XML
    await pagamento(b.id, '2071-07-01', 20000);
    await pagamento(b.id, '2072-01-15', 50000);
    const s = await strumento('statistiche', { anno: 2071 });
    expect(s.isError).toBe(false);
    expect(s.json.fatture.fatturato).toBe(700);
    expect(s.json.fatture.fatturato_anno_precedente).toBe(300);
    expect(s.json.fatture.incassato_nell_anno).toBe(200);
    expect(s.json.fatture.da_incassare).toBe(0);
    const s72 = await strumento('statistiche', { anno: 2072 });
    expect(s72.json.fatture.incassato_nell_anno).toBe(500);
  });

  it('R35 #26 fattura con XML e fattura senza XML con i centesimi nello stesso anno: fatturato 1234,56 + 0,44 = 1235, da incassare 1235 − 0,44 = 1234,56', async () => {
    const XML_MINIMO =
      '<FatturaElettronica><FatturaElettronicaHeader><CedentePrestatore/><CessionarioCommittente/></FatturaElettronicaHeader><FatturaElettronicaBody><DatiBeniServizi><DettaglioLinee><NumeroLinea>1</NumeroLinea><Descrizione>Lavoro di prova</Descrizione><PrezzoTotale>300</PrezzoTotale></DettaglioLinee></DatiBeniServizi></FatturaElettronicaBody></FatturaElettronica>';
    const conXml = await nuovaFattura('2073-05-05', 1234.56);
    await sql`UPDATE fatture SET xml = ${XML_MINIMO} WHERE id = ${conXml.id}`;
    const senzaXml = await nuovaFattura('2073-06-06', 0.44);
    await pagamento(senzaXml.id, '2073-06-07', 44);
    const s = await strumento('statistiche', { anno: 2073 });
    expect(Math.round(s.json.fatture.fatturato * 100)).toBe(123500);
    expect(Math.round(s.json.fatture.incassato_nell_anno * 100)).toBe(44);
    expect(Math.round(s.json.fatture.da_incassare * 100)).toBe(123456);
  });

  // Caso A9 del giudice (contratto §7 E.3 n. 20): «per_stato» ha una chiave per ogni stato presente.
  it('R35 #32 forma di statistiche (A9): per_stato con esattamente inviato, accettato, rifiutato; mensile e clienti con le chiavi del contratto', async () => {
    const A = await nuovaScheda();
    const B = await nuovaScheda();
    await fatturaDi(A, '2088-03-10', 600);
    await fatturaDi(B, '2088-07-20', 200);
    await nuovoPreventivo({ stato: 'inviato', totale: 100, creato: '2088-04-10T10:00:00Z' });
    await nuovoPreventivo({ stato: 'accettato', totale: 200, creato: '2088-05-10T10:00:00Z' });
    await nuovoPreventivo({ stato: 'rifiutato', totale: 300, creato: '2088-06-10T10:00:00Z' });
    const s = await strumento('statistiche', { anno: 2088 });
    expect(s.isError).toBe(false);
    const ps = s.json.preventivi.per_stato;
    expect(Object.keys(ps).sort()).toEqual(['accettato', 'inviato', 'rifiutato']);
    for (const k of Object.keys(ps)) {
      expect(typeof ps[k].n).toBe('number');
      expect(typeof ps[k].totale).toBe('number');
    }
    expect(ps).toEqual({ inviato: { n: 1, totale: 100 }, accettato: { n: 1, totale: 200 }, rifiutato: { n: 1, totale: 300 } });
    const mensile = s.json.fatture.mensile as any[];
    expect(Array.isArray(mensile)).toBe(true);
    expect(mensile.length).toBeGreaterThan(0);
    for (const m of mensile) expect(Object.keys(m)).toEqual(expect.arrayContaining(['mese', 'incassato', 'da_incassare', 'fatture_emesse']));
    const clienti = s.json.fatture.clienti as any[];
    expect(Array.isArray(clienti)).toBe(true);
    expect(clienti.length).toBeGreaterThan(0);
    for (const c of clienti) expect(Object.keys(c)).toEqual(expect.arrayContaining(['cliente', 'totale', 'fatture', 'quota_percentuale']));
    // S8: 600 / 800 = 75 %, 200 / 800 = 25 %.
    expect(clienti.map((c) => ({ cliente: c.cliente, totale: c.totale, fatture: c.fatture, quota_percentuale: c.quota_percentuale })).sort((x, y) => y.totale - x.totale)).toEqual([
      { cliente: A.nome, totale: 600, fatture: 1, quota_percentuale: 75 },
      { cliente: B.nome, totale: 200, fatture: 1, quota_percentuale: 25 },
    ]);
  });

  it('R35 #33 residuo della soglia mai sotto 0 (S8): fatturato 90.000 → 0; esattamente 85.000 → 0; anno senza fatture → 85.000', async () => {
    await nuovaFattura('2089-05-05', 90000);
    await nuovaFattura('2093-05-05', 85000);
    const s89 = await strumento('statistiche', { anno: 2089 });
    expect(s89.isError).toBe(false);
    expect(s89.json.fatture.soglia_forfettario.residuo).toBe(0);
    const s93 = await strumento('statistiche', { anno: 2093 });
    expect(s93.json.fatture.soglia_forfettario.residuo).toBe(0);
    const s91 = await strumento('statistiche', { anno: 2091 });
    expect(s91.isError).toBe(false);
    expect(s91.json.fatture.soglia_forfettario.residuo).toBe(85000);
  });

  it('R35 #34 tasso di accettazione null senza accettati né rifiutati (S8): 2094 solo inviato e archiviato → null; 2095 vuoto → null e per_stato senza chiavi', async () => {
    await nuovoPreventivo({ stato: 'inviato', totale: 100, creato: '2094-03-03T10:00:00Z' });
    await nuovoPreventivo({ stato: 'archiviato', totale: 50, creato: '2094-04-04T10:00:00Z' });
    const s94 = await strumento('statistiche', { anno: 2094 });
    expect(s94.isError).toBe(false);
    expect(s94.json.preventivi.tasso_accettazione_percentuale).toBeNull();
    expect(s94.json.preventivi.per_stato).toEqual({ inviato: { n: 1, totale: 100 }, archiviato: { n: 1, totale: 50 } });
    expect(diFonte(s94.json.preventivi.lavori_acquisiti_per_fonte, 'diretto').filter((r) => r.lavori !== 0)).toEqual([]);
    const s95 = await strumento('statistiche', { anno: 2095 });
    expect(s95.isError).toBe(false);
    expect(s95.json.preventivi.tasso_accettazione_percentuale).toBeNull();
    expect(s95.json.preventivi.per_stato).toEqual({});
  });

  it('R35 #35 tasso di accettazione ai bordi (S8): solo due rifiutati → 0; un accettato e un inviato → 100', async () => {
    await nuovoPreventivo({ stato: 'rifiutato', totale: 100, creato: '2096-02-02T10:00:00Z' });
    await nuovoPreventivo({ stato: 'rifiutato', totale: 200, creato: '2096-03-03T10:00:00Z' });
    await nuovoPreventivo({ stato: 'accettato', totale: 300, creato: '2097-02-02T10:00:00Z' });
    await nuovoPreventivo({ stato: 'inviato', totale: 400, creato: '2097-03-03T10:00:00Z' });
    const s96 = await strumento('statistiche', { anno: 2096 });
    expect(s96.json.preventivi.tasso_accettazione_percentuale).toBe(0);
    expect(s96.json.preventivi.per_stato).toEqual({ rifiutato: { n: 2, totale: 300 } });
    const s97 = await strumento('statistiche', { anno: 2097 });
    expect(s97.json.preventivi.tasso_accettazione_percentuale).toBe(100);
  });

  it('R35 #36 arrotondamenti (S8): tre schede con 100, 100 e 101 → fatturato 301, media 100 (100,33), quote 33, 33 e 34', async () => {
    const X = await nuovaScheda();
    const Y = await nuovaScheda();
    const Z = await nuovaScheda();
    await fatturaDi(X, '2098-01-10', 100);
    await fatturaDi(Y, '2098-02-10', 100);
    await fatturaDi(Z, '2098-03-10', 101);
    const s = await strumento('statistiche', { anno: 2098 });
    expect(s.isError).toBe(false);
    expect(s.json.fatture.fatturato).toBe(301);
    expect(s.json.fatture.numero).toBe(3);
    expect(s.json.fatture.media_per_fattura).toBe(100);
    expect(s.json.fatture.soglia_forfettario.residuo).toBe(84699);
    const quote = Object.fromEntries((s.json.fatture.clienti as any[]).map((c) => [c.cliente, c.quota_percentuale]));
    expect(quote).toEqual({ [X.nome]: 33, [Y.nome]: 33, [Z.nome]: 34 });
  });

  it('R35 #37 lavori acquisiti per fonte (S8): cream 600 + 250,25 → 2 lavori, 850,25; accettati del 2101 e del 2103 e un archiviato firmato non contano', async () => {
    const C = await nuovaScheda('cream');
    await nuovoPreventivo({ stato: 'accettato', totale: 600, creato: '2102-02-02T10:00:00Z', cliente: C });
    await nuovoPreventivo({ stato: 'accettato', totale: 250.25, creato: '2102-11-11T10:00:00Z', cliente: C });
    await nuovoPreventivo({ stato: 'archiviato', totale: 5000, creato: '2102-06-06T10:00:00Z', cliente: C, firmato: true });
    await nuovoPreventivo({ stato: 'accettato', totale: 999, creato: '2101-12-31T10:00:00Z', cliente: C });
    await nuovoPreventivo({ stato: 'accettato', totale: 888, creato: '2103-01-01T12:00:00Z', cliente: C });
    const s = await strumento('statistiche', { anno: 2102 });
    expect(s.isError).toBe(false);
    const righe = s.json.preventivi.lavori_acquisiti_per_fonte as any[];
    expect(diFonte(righe, 'cream').map((r) => ({ lavori: r.lavori, valore: Math.round(r.valore * 100) }))).toEqual([{ lavori: 2, valore: 85025 }]);
    expect(righe.reduce((t, r) => t + r.lavori, 0)).toBe(2);
  });

  // Il database è condiviso nel file: si misura quanto cresce il valore in attesa dell'anno in corso.
  it('R35 #38 valore in attesa (S8): scaduto ieri 300 e archiviato senza scadenza 77 no; scade domani 120 e inviato senza scadenza 33 sì → +153', async () => {
    const anno = Number(oggiRoma().slice(0, 4));
    const prima = await strumento('statistiche', { anno });
    const base = prima.json.preventivi.valore_in_attesa;
    expect(typeof base).toBe('number');
    await nuovoPreventivo({ stato: 'inviato', totale: 300, scadenza: giornoRoma(-1) });
    await nuovoPreventivo({ stato: 'archiviato', totale: 77, scadenza: null });
    await nuovoPreventivo({ stato: 'inviato', totale: 120, scadenza: giornoRoma(1) });
    await nuovoPreventivo({ stato: 'inviato', totale: 33, scadenza: null });
    const dopo = await strumento('statistiche', { anno });
    expect(Math.round((dopo.json.preventivi.valore_in_attesa - base) * 100)).toBe(15300);
  });

  it('R35 #39 lavori acquisiti per fonte contano l\'anno di creazione, non quello di accettazione (T15): creato il 2104-12-20 e accettato il 2105-01-10 → nel 2104 sì (1 lavoro, 410), nel 2105 no', async () => {
    const A = await nuovaScheda('astrolancer');
    const p = await nuovoPreventivo({ stato: 'accettato', totale: 410, creato: '2104-12-20T10:00:00Z', cliente: A });
    await sql`UPDATE preventivi SET accettato_at = '2105-01-10T10:00:00Z' WHERE id = ${p.id}`;
    const s04 = await strumento('statistiche', { anno: 2104 });
    expect(s04.isError).toBe(false);
    expect(diFonte(s04.json.preventivi.lavori_acquisiti_per_fonte, 'astrolancer').map((r) => ({ lavori: r.lavori, valore: Math.round(r.valore * 100) }))).toEqual([
      { lavori: 1, valore: 41000 },
    ]);
    const s05 = await strumento('statistiche', { anno: 2105 });
    expect(s05.isError).toBe(false);
    expect(diFonte(s05.json.preventivi.lavori_acquisiti_per_fonte, 'astrolancer').filter((r) => r.lavori !== 0)).toEqual([]);
  });

  it('R35 #40 anno senza fatture: media_per_fattura 0 oppure null (T16), fatturato 0', async () => {
    const s = await strumento('statistiche', { anno: 2106 });
    expect(s.isError).toBe(false);
    expect(s.json.fatture.fatturato).toBe(0);
    expect([0, null]).toContain(s.json.fatture.media_per_fattura);
  });
});
