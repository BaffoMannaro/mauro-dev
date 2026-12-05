// Visibili · R35 · Statistiche: fatturato per data della fattura, incassato per data del pagamento, da incassare, soglia 85.000, anno predefinito, dati fiscali una riga per anno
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

/** Fattura con totale documento `importo` (euro) e imponibile `imponibile` alla data indicata. */
async function nuovaFattura(data: string, importo: number, imponibile = importo) {
  const [f] = await sql`INSERT INTO fatture (numero, anno, importo, imponibile, contributo, data, stato, cliente_nome)
    VALUES (${uid('F')}, ${Number(data.slice(0, 4))}, ${importo}, ${imponibile}, ${importo - imponibile}, ${data}, 'da_pagare', 'Finta Srl') RETURNING *`;
  return f as Riga;
}
/** Pagamento in centesimi alla data indicata. */
async function pagamento(fatturaId: number, data: string, centesimi: number) {
  await sql`INSERT INTO pagamenti_fattura (fattura_id, data, importo) VALUES (${fatturaId}, ${data}, ${centesimi})`;
}
async function fisco() {
  const [r] = await sql`SELECT valore FROM impostazioni WHERE chiave = 'fisco'`;
  return r?.valore as any;
}
const oggiRoma = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
/** Il giorno di Roma spostato di `n` giorni ('AAAA-MM-GG'). */
const giornoRoma = (n: number) => {
  const d = new Date(`${oggiRoma()}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
async function nuovaScheda(fonte: string | null = null) {
  const [c] = await sql`INSERT INTO clienti (nome, email, fonte) VALUES (${uid('Scheda ')}, ${uid('scheda') + '@esempio.test'}, ${fonte}) RETURNING *`;
  return c as Riga;
}
/** Fattura della scheda (cliente_id e cliente_nome uguali alla scheda), senza pagamenti. */
async function fatturaDi(cliente: Riga, data: string, importo: number) {
  const [f] = await sql`INSERT INTO fatture (numero, anno, importo, imponibile, contributo, data, stato, cliente_id, cliente_nome)
    VALUES (${uid('F')}, ${Number(data.slice(0, 4))}, ${importo}, ${importo}, 0, ${data}, 'da_pagare', ${cliente.id}, ${cliente.nome}) RETURNING *`;
  return f as Riga;
}
/**
 * Preventivo scritto con SQL. `creato` è il created_at (timestamp ISO; assente = adesso).
 * Un accettato (o un archiviato con `firmato`) ha accettato_at = created_at; un rifiutato ha rifiutato_at = created_at.
 */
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
/** Le righe di lavori_acquisiti_per_fonte di una fonte (la chiave o l'etichetta, senza maiuscole). */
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

// Ogni test usa anni suoi, così fatturato e incassato sono esatti anche con il database condiviso nel file.
describe('R35 · statistiche', () => {
  it('R35 #1 esempio del requisito: fattura 2026-12-10 di 1000, pagata 300 il 2026-12-20 e 700 il 2027-01-15', async () => {
    const f = await nuovaFattura('2026-12-10', 1000);
    await pagamento(f.id, '2026-12-20', 30000);
    await pagamento(f.id, '2027-01-15', 70000);
    const s26 = await strumento('statistiche', { anno: 2026 });
    expect(s26.isError).toBe(false);
    expect(s26.json.anno).toBe(2026);
    expect(s26.json.fatture.fatturato).toBe(1000);
    expect(s26.json.fatture.incassato_nell_anno).toBe(300);
    // Risposta O40: da incassare 2026 = 1000 − (300 + 700) = 0.
    expect(s26.json.fatture.da_incassare).toBe(0);
    const s27 = await strumento('statistiche', { anno: 2027 });
    expect(s27.json.fatture.fatturato).toBe(0);
    expect(s27.json.fatture.incassato_nell_anno).toBe(700);
    expect(s27.json.fatture.da_incassare).toBe(0);
  });

  it('R35 #2 fatturato dell\'anno e dell\'anno prima: 2031 = 1200, 2030 = 500 + 250', async () => {
    await nuovaFattura('2030-03-01', 500);
    await nuovaFattura('2030-11-20', 250);
    await nuovaFattura('2031-05-15', 1200);
    const s = await strumento('statistiche', { anno: 2031 });
    expect(s.isError).toBe(false);
    expect(s.json.fatture.fatturato).toBe(1200);
    expect(s.json.fatture.fatturato_anno_precedente).toBe(750);
  });

  it('R35 #3 due fatture e un pagamento parziale: fatturato 1000 + 500 = 1500, incassato 400, da incassare 1100', async () => {
    const f1 = await nuovaFattura('2033-02-01', 1000);
    await nuovaFattura('2033-04-01', 500);
    await pagamento(f1.id, '2033-03-01', 40000);
    const s = await strumento('statistiche', { anno: 2033 });
    expect(s.json.fatture.fatturato).toBe(1500);
    expect(s.json.fatture.incassato_nell_anno).toBe(400);
    expect(s.json.fatture.da_incassare).toBe(1100);
  });

  it('R35 #4 il fatturato usa il totale documento con la rivalsa INPS (1040), non l\'imponibile (1000)', async () => {
    await nuovaFattura('2034-06-10', 1040, 1000);
    const s = await strumento('statistiche', { anno: 2034 });
    expect(s.json.fatture.fatturato).toBe(1040);
  });

  it('R35 #5 la soglia del forfettario è 85.000 e il netto forfettario ha i campi del contratto', async () => {
    await nuovaFattura('2035-01-20', 2000);
    const s = await strumento('statistiche', { anno: 2035 });
    expect(s.isError).toBe(false);
    expect(s.json.fatture.soglia_forfettario.limite).toBe(85000);
    expect(Object.keys(s.json.netto_forfettario).sort()).toEqual(
      expect.arrayContaining(
        ['incassato', 'reddito_imponibile', 'contributi_inps', 'imposta_sostitutiva', 'netto', 'quota_netta_percentuale', 'da_accantonare', 'prossime_scadenze', 'nota'].sort()
      )
    );
  });

  it('R35 #6 senza anno le statistiche sono dell\'anno in corso', async () => {
    const s = await strumento('statistiche', {});
    expect(s.isError).toBe(false);
    expect(s.json.anno).toBe(new Date().getFullYear());
    expect(s.json.fatture.soglia_forfettario.limite).toBe(85000);
  });

  it('R35 #7 imposta_dati_fiscali salva i dati di un anno; salvarli di nuovo per lo stesso anno li sostituisce e non tocca gli altri anni', async () => {
    const r1 = await strumento('imposta_dati_fiscali', { anno: 2031, imposta: 1000, acconti_imposta: 500, contributi: 2000, acconti_contributi: 1000 });
    expect(r1.isError).toBe(false);
    expect(r1.json.salvato).toBe(true);
    expect(r1.json.anno).toBe(2031);
    expect(r1.json.dati).toEqual({ imposta: 1000, accontiImposta: 500, contributi: 2000, accontiContributi: 1000 });
    await strumento('imposta_dati_fiscali', { anno: 2032, imposta: 10, acconti_imposta: 20, contributi: 30, acconti_contributi: 40 });
    const r2 = await strumento('imposta_dati_fiscali', { anno: 2031, imposta: 1500, acconti_imposta: 0, contributi: 2500, acconti_contributi: 700 });
    expect(r2.isError).toBe(false);
    const v = await fisco();
    expect(v.anni['2031']).toEqual({ imposta: 1500, contributi: 2500, accontiImposta: 0, accontiContributi: 700 });
    expect(v.anni['2032']).toEqual({ imposta: 10, contributi: 30, accontiImposta: 20, accontiContributi: 40 });
    const [n] = await sql`SELECT COUNT(*) AS n FROM impostazioni WHERE chiave = 'fisco'`;
    expect(Number(n.n)).toBe(1);
  });

  it('R35 #8 imposta_dati_fiscali con anno prima del 2000 o con un importo negativo: rifiutato e nulla cambia', async () => {
    const prima = await fotografia();
    expect(await nonRiesce('imposta_dati_fiscali', { anno: 1999, imposta: 100, acconti_imposta: 0, contributi: 100, acconti_contributi: 0 })).toBe(true);
    expect(await nonRiesce('imposta_dati_fiscali', { anno: 2033, imposta: -1, acconti_imposta: 0, contributi: 100, acconti_contributi: 0 })).toBe(true);
    expect(await fotografia()).toEqual(prima);
  });

  // Risposta O40: da incassare = totale delle fatture dell'anno − tutti i pagamenti di quelle fatture, qualunque sia la loro data.
  it('R35 #19 da incassare: fattura 2061 di 1000 pagata 250 nel 2061 e 350 nel 2062 → 2061 da incassare 400; la fattura 2060 pagata nel 2061 non conta', async () => {
    const f = await nuovaFattura('2061-04-10', 1000);
    await pagamento(f.id, '2061-05-01', 25000);
    await pagamento(f.id, '2062-02-01', 35000);
    const vecchia = await nuovaFattura('2060-10-10', 800);
    await pagamento(vecchia.id, '2061-01-15', 80000);
    const s = await strumento('statistiche', { anno: 2061 });
    expect(s.isError).toBe(false);
    expect(s.json.fatture.fatturato).toBe(1000);
    expect(s.json.fatture.incassato_nell_anno).toBe(1050);
    expect(s.json.fatture.da_incassare).toBe(400);
  });

  // Risposta O41: il fatturato dell'anno si conta dalla data della fattura, non dalla colonna anno.
  it('R35 #20 una fattura con data 2063-12-30 e colonna anno 2064 va nel fatturato del 2063, non del 2064', async () => {
    await sql`INSERT INTO fatture (numero, anno, importo, imponibile, contributo, data, stato, cliente_nome)
      VALUES (${uid('F')}, 2064, 900, 900, 0, '2063-12-30', 'da_pagare', 'Finta Srl')`;
    const s63 = await strumento('statistiche', { anno: 2063 });
    expect(s63.json.fatture.fatturato).toBe(900);
    const s64 = await strumento('statistiche', { anno: 2064 });
    expect(s64.json.fatture.fatturato).toBe(0);
    expect(s64.json.fatture.fatturato_anno_precedente).toBe(900);
  });

  // Decisione Q1: le fatture senza XML (aggiunte a mano dalla scheda) contano come le altre.
  it('R35 #24 una fattura con XML (600) e una senza XML (400) nello stesso anno: fatturato 1000, incassato 250 + 100, da incassare 650', async () => {
    const XML_MINIMO =
      '<FatturaElettronica><FatturaElettronicaHeader><CedentePrestatore/><CessionarioCommittente/></FatturaElettronicaHeader><FatturaElettronicaBody><DatiBeniServizi><DettaglioLinee><NumeroLinea>1</NumeroLinea><Descrizione>Lavoro di prova</Descrizione><PrezzoTotale>300</PrezzoTotale></DettaglioLinee></DatiBeniServizi></FatturaElettronicaBody></FatturaElettronica>';
    const conXml = await nuovaFattura('2068-02-01', 600);
    await sql`UPDATE fatture SET xml = ${XML_MINIMO} WHERE id = ${conXml.id}`;
    const senzaXml = await nuovaFattura('2068-03-01', 400);
    await pagamento(conXml.id, '2068-02-10', 25000);
    await pagamento(senzaXml.id, '2068-03-10', 10000);
    const s = await strumento('statistiche', { anno: 2068 });
    expect(s.isError).toBe(false);
    expect(s.json.fatture.fatturato).toBe(1000);
    expect(s.json.fatture.incassato_nell_anno).toBe(350);
    expect(s.json.fatture.da_incassare).toBe(650);
  });

  // Regola S8: media per fattura all'euro; residuo della soglia = 85.000 − fatturato, mai sotto 0.
  it('R35 #27 media per fattura e residuo della soglia (S8): fatture 100 + 200 + 401 = 701 → numero 3, media 234 (233,67 all\'euro), residuo 84.299', async () => {
    await nuovaFattura('2081-02-01', 100);
    await nuovaFattura('2081-05-01', 200);
    await nuovaFattura('2081-09-01', 401);
    const s = await strumento('statistiche', { anno: 2081 });
    expect(s.isError).toBe(false);
    expect(s.json.fatture.fatturato).toBe(701);
    expect(s.json.fatture.numero).toBe(3);
    expect(s.json.fatture.media_per_fattura).toBe(234);
    expect(s.json.fatture.soglia_forfettario.limite).toBe(85000);
    expect(s.json.fatture.soglia_forfettario.residuo).toBe(84299);
  });

  // Regola S8: quota di un cliente = suo totale / fatturato × 100, all'unità.
  it('R35 #28 quota per cliente (S8): scheda A con una fattura di 100, scheda B con due da 100 → A 33 %, B 67 %', async () => {
    const A = await nuovaScheda();
    const B = await nuovaScheda();
    await fatturaDi(A, '2082-03-01', 100);
    await fatturaDi(B, '2082-04-01', 100);
    await fatturaDi(B, '2082-10-01', 100);
    const s = await strumento('statistiche', { anno: 2082 });
    expect(s.isError).toBe(false);
    const clienti = (s.json.fatture.clienti as any[])
      .map((c) => ({ cliente: c.cliente, totale: c.totale, fatture: c.fatture, quota_percentuale: c.quota_percentuale }))
      .sort((x, y) => x.totale - y.totale);
    expect(clienti).toEqual([
      { cliente: A.nome, totale: 100, fatture: 1, quota_percentuale: 33 },
      { cliente: B.nome, totale: 200, fatture: 2, quota_percentuale: 67 },
    ]);
  });

  // Regola S8: per_stato conta i preventivi creati nell'anno; tasso = accettati / (accettati + rifiutati) × 100, all'unità.
  it('R35 #29 per_stato e tasso di accettazione (S8): preventivi creati nel 2085 per stato; quelli del 2084 e del 2086 non contano; tasso 2 / 3 → 67', async () => {
    await nuovoPreventivo({ stato: 'inviato', totale: 300, creato: '2085-02-10T10:00:00Z' });
    await nuovoPreventivo({ stato: 'inviato', totale: 200, creato: '2085-03-10T10:00:00Z' });
    await nuovoPreventivo({ stato: 'accettato', totale: 1000, creato: '2085-04-10T10:00:00Z' });
    await nuovoPreventivo({ stato: 'accettato', totale: 500, creato: '2085-05-10T10:00:00Z' });
    await nuovoPreventivo({ stato: 'rifiutato', totale: 250, creato: '2085-06-10T10:00:00Z' });
    await nuovoPreventivo({ stato: 'archiviato', totale: 50, creato: '2085-07-10T10:00:00Z' });
    await nuovoPreventivo({ stato: 'rifiutato', totale: 4000, creato: '2084-12-31T10:00:00Z' });
    await nuovoPreventivo({ stato: 'accettato', totale: 9000, creato: '2086-01-01T12:00:00Z' });
    const s = await strumento('statistiche', { anno: 2085 });
    expect(s.isError).toBe(false);
    expect(s.json.preventivi.per_stato).toEqual({
      inviato: { n: 2, totale: 500 },
      accettato: { n: 2, totale: 1500 },
      rifiutato: { n: 1, totale: 250 },
      archiviato: { n: 1, totale: 50 },
    });
    expect(s.json.preventivi.tasso_accettazione_percentuale).toBe(67);
  });

  // Regola S8: valore in attesa = totale dei preventivi inviati non scaduti (senza scadenza non scade, E4).
  // Il database è condiviso nel file: si misura quanto cresce il valore dell'anno in corso con i preventivi creati adesso.
  it('R35 #30 valore in attesa (S8): inviato fra 5 giorni 400 e inviato senza scadenza 150 contano; inviato scaduto 1000, accettato 700, rifiutato 80, archiviato 90 no → +550', async () => {
    const anno = Number(oggiRoma().slice(0, 4));
    const prima = await strumento('statistiche', { anno });
    expect(prima.isError).toBe(false);
    const base = prima.json.preventivi.valore_in_attesa;
    expect(typeof base).toBe('number');
    await nuovoPreventivo({ stato: 'inviato', totale: 400, scadenza: giornoRoma(5) });
    await nuovoPreventivo({ stato: 'inviato', totale: 150, scadenza: null });
    await nuovoPreventivo({ stato: 'inviato', totale: 1000, scadenza: giornoRoma(-5) });
    await nuovoPreventivo({ stato: 'accettato', totale: 700, scadenza: giornoRoma(5) });
    await nuovoPreventivo({ stato: 'rifiutato', totale: 80, scadenza: giornoRoma(5) });
    await nuovoPreventivo({ stato: 'archiviato', totale: 90, scadenza: giornoRoma(5) });
    const dopo = await strumento('statistiche', { anno });
    expect(dopo.isError).toBe(false);
    expect(Math.round((dopo.json.preventivi.valore_in_attesa - base) * 100)).toBe(55000);
  });

  // Regola S8: lavori acquisiti per fonte = numero e valore dei preventivi accettati dell'anno; un archiviato non conta.
  it('R35 #31 lavori acquisiti per fonte (S8): diretto 1000 + 500 → 2 lavori, 1500; astrolancer 400 → 1, 400; archiviato, inviato, rifiutato e accettato di un altro anno no', async () => {
    const D = await nuovaScheda('diretto');
    const A = await nuovaScheda('astrolancer');
    const C = await nuovaScheda('cream');
    await nuovoPreventivo({ stato: 'accettato', totale: 1000, creato: '2087-02-01T10:00:00Z', cliente: D });
    await nuovoPreventivo({ stato: 'accettato', totale: 500, creato: '2087-03-01T10:00:00Z', cliente: D });
    await nuovoPreventivo({ stato: 'accettato', totale: 400, creato: '2087-04-01T10:00:00Z', cliente: A });
    await nuovoPreventivo({ stato: 'archiviato', totale: 3000, creato: '2087-05-01T10:00:00Z', cliente: D, firmato: true });
    await nuovoPreventivo({ stato: 'inviato', totale: 200, creato: '2087-06-01T10:00:00Z', cliente: A });
    await nuovoPreventivo({ stato: 'rifiutato', totale: 100, creato: '2087-07-01T10:00:00Z', cliente: C });
    await nuovoPreventivo({ stato: 'accettato', totale: 777, creato: '2088-06-15T10:00:00Z', cliente: C });
    const s = await strumento('statistiche', { anno: 2087 });
    expect(s.isError).toBe(false);
    const righe = s.json.preventivi.lavori_acquisiti_per_fonte as any[];
    expect(diFonte(righe, 'diretto')).toEqual([{ lavori: 2, valore: 1500 }]);
    expect(diFonte(righe, 'astrolancer')).toEqual([{ lavori: 1, valore: 400 }]);
    expect(diFonte(righe, 'cream').filter((r) => r.lavori !== 0)).toEqual([]);
    expect(righe.reduce((t, r) => t + r.lavori, 0)).toBe(3);
    expect(righe.reduce((t, r) => t + r.valore, 0)).toBe(1900);
  });
});
