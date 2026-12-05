// Nascosti · R36 · Listino: limite di voci_lavori, id inesistenti e argomenti non validi, modifica parziale, unione con voci da entrambe, riclassificazione, decimali, fonte «nessuna», sola lettura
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

// ── Dati finti del listino ──
async function nuovoCliente(fonte: string | null) {
  const nome = uid('Cliente ');
  const [c] = await sql`INSERT INTO clienti (nome, email, fonte, portale_attivo) VALUES (${nome}, ${uid('cli') + '@esempio.test'}, ${fonte}, true) RETURNING *`;
  return c as Riga;
}
async function preventivoConVoci(voci: { descrizione: string; prezzo: number }[], clienteId: number | null = null) {
  const p = (await inserisciPreventivo({
    cliente: { nome: 'Cliente Finto', email: `${uid('prev')}@esempio.test` },
    oggetto: uid('Lavoro di prova '),
    voci: voci.map((v) => ({ descrizione: v.descrizione, quantita: 1, prezzo: v.prezzo })),
    scadenza: traGiorni(10),
  })) as Riga;
  if (clienteId !== null) await sql`UPDATE preventivi SET cliente_id = ${clienteId} WHERE id = ${p.id}`;
  return p;
}
async function nuovaAzione(nome = uid('Azione ')) {
  const [a] = await sql`INSERT INTO azioni (nome, categoria, unita, note) VALUES (${nome}, 'Siti', 'progetto', 'Nota iniziale') RETURNING *`;
  return a as Riga;
}
const stessa = (a: unknown, b: string) => typeof a === 'string' && a.toLowerCase() === b.toLowerCase();
async function tutteLeVoci(): Promise<any[]> {
  const r = await strumento('voci_lavori', { limite: 500 });
  expect(r.isError).toBe(false);
  return r.json;
}
async function daClassificare(): Promise<any[]> {
  // Contratto §7 E.25: con da_classificare la risposta è un oggetto e le righe stanno in `voci`.
  const r = await strumento('voci_lavori', { da_classificare: true, limite: 500 });
  expect(r.isError).toBe(false);
  expect(Array.isArray(r.json)).toBe(false);
  expect(Array.isArray(r.json.voci)).toBe(true);
  return r.json.voci;
}
const righeCon = (righe: any[], descrizione: string) => righe.filter((r) => Object.values(r).some((v) => stessa(v, descrizione)));
async function azioneNelListino(azioneId: number, args: Record<string, unknown> = {}) {
  const r = await strumento('listino', { solo_svolti: false, ...args });
  expect(r.isError).toBe(false);
  return (r.json.azioni as any[]).find((a) => a.azione_id === azioneId);
}
// Risposta O42: una sola chiave numerica il cui nome contiene media/medio, mediana, min, max, ultimo.
const PROVE = {
  media: (k: string) => /medi[ao]/i.test(k) && !/mediana/i.test(k),
  mediana: (k: string) => /mediana/i.test(k),
  minimo: (k: string) => /min/i.test(k),
  massimo: (k: string) => /max/i.test(k),
  ultimo: (k: string) => /ultim/i.test(k),
};
function stat(o: any, quale: keyof typeof PROVE): number {
  const trovati: number[] = [];
  const giro = (x: any, d: number) => {
    if (!x || typeof x !== 'object' || Array.isArray(x) || d > 2) return;
    for (const [k, v] of Object.entries(x)) {
      if (typeof v === 'number' && PROVE[quale](k)) trovati.push(v);
      else if (v && typeof v === 'object') giro(v, d + 1);
    }
  };
  giro(o, 0);
  expect(trovati, `una sola chiave «${quale}» in ${JSON.stringify(o)}`).toHaveLength(1);
  return trovati[0] as number;
}

async function preventivoUnaVoce(
  descrizione: string,
  quantita: number,
  prezzo: number,
  { stato = 'inviato', creato = null as string | null }: { stato?: string; creato?: string | null } = {}
) {
  const p = (await inserisciPreventivo({
    cliente: { nome: 'Cliente Finto', email: `${uid('prev')}@esempio.test` },
    oggetto: uid('Lavoro di prova '),
    voci: [{ descrizione, quantita, prezzo }],
    scadenza: traGiorni(10),
  })) as Riga;
  await sql`UPDATE preventivi SET stato = ${stato} WHERE id = ${p.id}`;
  if (creato) await sql`UPDATE preventivi SET created_at = ${creato} WHERE id = ${p.id}`;
  return p;
}
type RigaXml = { descrizione: string; quantita: string; unitario: string; totale: string };
function xmlFattura(numero: string, data: string, totale: string, righe: RigaXml[]) {
  const linee = righe
    .map(
      (r, i) =>
        `<DettaglioLinee><NumeroLinea>${i + 1}</NumeroLinea><Descrizione>${r.descrizione}</Descrizione><Quantita>${r.quantita}</Quantita><PrezzoUnitario>${r.unitario}</PrezzoUnitario><PrezzoTotale>${r.totale}</PrezzoTotale><AliquotaIVA>0.00</AliquotaIVA><Natura>N2.2</Natura></DettaglioLinee>`
    )
    .join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<p:FatturaElettronica versione="FPR12" xmlns:p="http://ivaservizi.agenziaentrate.gov.it/docs/xsd/fatture/v1.2">
<FatturaElettronicaHeader>
<DatiTrasmissione><IdTrasmittente><IdPaese>IT</IdPaese><IdCodice>01234567890</IdCodice></IdTrasmittente><ProgressivoInvio>${numero}</ProgressivoInvio><FormatoTrasmissione>FPR12</FormatoTrasmissione><CodiceDestinatario>ABC1234</CodiceDestinatario></DatiTrasmissione>
<CedentePrestatore><DatiAnagrafici><IdFiscaleIVA><IdPaese>IT</IdPaese><IdCodice>01234567890</IdCodice></IdFiscaleIVA><Anagrafica><Nome>Mario</Nome><Cognome>Prova</Cognome></Anagrafica><RegimeFiscale>RF19</RegimeFiscale></DatiAnagrafici><Sede><Indirizzo>Via Finta 1</Indirizzo><CAP>00100</CAP><Comune>Roma</Comune><Provincia>RM</Provincia><Nazione>IT</Nazione></Sede></CedentePrestatore>
<CessionarioCommittente><DatiAnagrafici><IdFiscaleIVA><IdPaese>IT</IdPaese><IdCodice>09876543210</IdCodice></IdFiscaleIVA><Anagrafica><Denominazione>Finta Srl</Denominazione></Anagrafica></DatiAnagrafici><Sede><Indirizzo>Via Inventata 2</Indirizzo><CAP>20100</CAP><Comune>Milano</Comune><Provincia>MI</Provincia><Nazione>IT</Nazione></Sede></CessionarioCommittente>
</FatturaElettronicaHeader>
<FatturaElettronicaBody>
<DatiGenerali><DatiGeneraliDocumento><TipoDocumento>TD01</TipoDocumento><Divisa>EUR</Divisa><Data>${data}</Data><Numero>${numero}</Numero><ImportoTotaleDocumento>${totale}</ImportoTotaleDocumento><Causale>Lavori di prova</Causale></DatiGeneraliDocumento></DatiGenerali>
<DatiBeniServizi>${linee}</DatiBeniServizi>
</FatturaElettronicaBody>
</p:FatturaElettronica>`;
}
async function fatturaConRighe(data: string, totale: number, imponibile: number, righe: RigaXml[]) {
  const numero = uid('V');
  const [f] = await sql`INSERT INTO fatture (numero, anno, importo, imponibile, contributo, data, stato, xml, cliente_nome)
    VALUES (${numero}, ${Number(data.slice(0, 4))}, ${totale}, ${imponibile}, ${totale - imponibile}, ${data}, 'da_pagare',
      ${xmlFattura(numero, data, totale.toFixed(2), righe)}, 'Finta Srl') RETURNING *`;
  return f as Riga;
}
const riga1 = (descrizione: string, unitario: string): RigaXml => ({ descrizione, quantita: '1.00', unitario, totale: unitario });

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

describe('R36 · listino (casi nascosti)', () => {
  it('R36 #9 limite di voci_lavori: con 120 voci, limite 3 → 3, predefinito → 100, limite 500 → tutte le 120 con il loro prezzo', async () => {
    const pref = uid('Riga');
    const voci = Array.from({ length: 120 }, (_, i) => ({ descrizione: `${pref} n${i + 1}`, prezzo: i + 1 }));
    await preventivoConVoci(voci);
    const tre = await strumento('voci_lavori', { limite: 3 });
    expect(tre.isError).toBe(false);
    expect(tre.json).toHaveLength(3);
    const predefinito = await strumento('voci_lavori', {});
    expect(predefinito.json).toHaveLength(100);
    const tutte = await tutteLeVoci();
    const mie = tutte.filter((v) => typeof v.descrizione === 'string' && v.descrizione.startsWith(`${pref} n`));
    expect(mie).toHaveLength(120);
    expect(mie.find((v) => v.descrizione === `${pref} n57`).prezzo).toBe(57);
  });

  it('R36 #10 limite 0, 501, decimale o testo: voci_lavori non riesce', async () => {
    for (const limite of [0, 501, 2.5, 'dieci', -1]) {
      expect(await nonRiesce('voci_lavori', { limite })).toBe(true);
    }
  });

  it('R36 #11 classifica_voci con un\'azione che non esiste o senza descrizioni: non riesce e nulla cambia', async () => {
    const d = uid('Sitemap ');
    await preventivoConVoci([{ descrizione: d, prezzo: 40 }]);
    const prima = await fotografia();
    const r = await strumento('classifica_voci', { descrizioni: [d], azione_id: 999999 });
    expect(r.isError).toBe(true);
    expect(r.testo.trim().length).toBeGreaterThan(0);
    expect(await nonRiesce('classifica_voci', { descrizioni: [], azione_id: null })).toBe(true);
    expect(await nonRiesce('classifica_voci', { descrizioni: d, azione_nome: uid('Azione ') })).toBe(true);
    expect(await fotografia()).toEqual(prima);
  });

  it('R36 #12 modifica_azione con id inesistente o unisci_in inesistente: isError con messaggio, nulla cambia e l\'azione resta', async () => {
    const A = await nuovaAzione();
    const d = uid('Newsletter ');
    await preventivoConVoci([{ descrizione: d, prezzo: 60 }]);
    await strumento('classifica_voci', { descrizioni: [d], azione_id: A.id });
    const prima = await fotografia();
    const r1 = await strumento('modifica_azione', { id: 999999, nome: uid('Nuovo ') });
    expect(r1.isError).toBe(true);
    expect(r1.testo.trim().length).toBeGreaterThan(0);
    const r2 = await strumento('modifica_azione', { id: A.id, unisci_in: 999999 });
    expect(r2.isError).toBe(true);
    expect(r2.testo.trim().length).toBeGreaterThan(0);
    expect(await fotografia()).toEqual(prima);
    expect((await tutteLeVoci()).find((v) => v.descrizione === d).azione).toBe(A.nome);
  });

  it('R36 #13 modifica_azione con la sola categoria cambia solo quella: nome, unità e note restano', async () => {
    const A = await nuovaAzione();
    const r = await strumento('modifica_azione', { id: A.id, categoria: 'Grafica' });
    expect(r.isError).toBe(false);
    const [riga] = await sql`SELECT nome, categoria, unita, note FROM azioni WHERE id = ${A.id}`;
    expect(riga).toEqual({ nome: A.nome, categoria: 'Grafica', unita: 'progetto', note: 'Nota iniziale' });
  });

  it('R36 #14 unione di due azioni con voci: l\'azione che resta ha i prezzi di entrambe (100, 600 + 200, 300, 800)', async () => {
    const A = await nuovaAzione();
    const B = await nuovaAzione();
    const da = [uid('Seo '), uid('Seo ')];
    const db = [uid('Seo '), uid('Seo '), uid('Seo ')];
    await preventivoConVoci([{ descrizione: da[0], prezzo: 100 }, { descrizione: db[2], prezzo: 800 }]);
    await preventivoConVoci([{ descrizione: db[0], prezzo: 200 }, { descrizione: da[1], prezzo: 600 }, { descrizione: db[1], prezzo: 300 }]);
    await strumento('classifica_voci', { descrizioni: da, azione_id: A.id });
    await strumento('classifica_voci', { descrizioni: db, azione_id: B.id });
    const r = await strumento('modifica_azione', { id: A.id, unisci_in: B.id });
    expect(r.isError).toBe(false);
    expect(await azioneNelListino(A.id)).toBeUndefined();
    const az = await azioneNelListino(B.id);
    expect(stat(az.tutte, 'media')).toBe(400);
    expect(stat(az.tutte, 'mediana')).toBe(300);
    expect(stat(az.tutte, 'minimo')).toBe(100);
    expect(stat(az.tutte, 'massimo')).toBe(800);
  });

  it('R36 #15 la stessa descrizione in due preventivi conta due volte; le voci non classificate non entrano nell\'azione', async () => {
    const AZ = await nuovaAzione();
    const d1 = uid('Gallery ');
    const d2 = uid('Gallery ');
    const fuori = uid('Gallery ');
    await preventivoConVoci([{ descrizione: d1, prezzo: 100 }, { descrizione: fuori, prezzo: 99999 }]);
    await preventivoConVoci([{ descrizione: d1, prezzo: 600 }]);
    await preventivoConVoci([{ descrizione: d2, prezzo: 200 }]);
    await strumento('classifica_voci', { descrizioni: [d1, d2], azione_id: AZ.id });
    const az = await azioneNelListino(AZ.id);
    expect(stat(az.tutte, 'media')).toBe(300);
    expect(stat(az.tutte, 'mediana')).toBe(200);
    expect(stat(az.tutte, 'minimo')).toBe(100);
    expect(stat(az.tutte, 'massimo')).toBe(600);
  });

  it('R36 #16 riclassificare una descrizione la sposta: l\'azione di prima non la conta più', async () => {
    const A = await nuovaAzione();
    const B = await nuovaAzione();
    const sposta = uid('Blog ');
    const resta = uid('Blog ');
    await preventivoConVoci([{ descrizione: sposta, prezzo: 1000 }, { descrizione: resta, prezzo: 10 }]);
    await strumento('classifica_voci', { descrizioni: [sposta, resta], azione_id: A.id });
    const r = await strumento('classifica_voci', { descrizioni: [sposta], azione_id: B.id });
    expect(r.isError).toBe(false);
    expect((await tutteLeVoci()).find((v) => v.descrizione === sposta).azione).toBe(B.nome);
    const a = await azioneNelListino(A.id);
    expect(stat(a.tutte, 'media')).toBe(10);
    expect(stat(a.tutte, 'massimo')).toBe(10);
    const b = await azioneNelListino(B.id);
    expect(stat(b.tutte, 'media')).toBe(1000);
    expect(stat(b.tutte, 'minimo')).toBe(1000);
  });

  it('R36 #17 prezzi con decimali 10,50 · 20,25 · 30: media 20,25, mediana 20,25, minimo 10,5, massimo 30', async () => {
    const AZ = await nuovaAzione();
    const d = [uid('Icona '), uid('Icona '), uid('Icona ')];
    await preventivoConVoci([{ descrizione: d[0], prezzo: 30 }, { descrizione: d[1], prezzo: 10.5 }, { descrizione: d[2], prezzo: 20.25 }]);
    await strumento('classifica_voci', { descrizioni: d, azione_id: AZ.id });
    const az = await azioneNelListino(AZ.id);
    expect(stat(az.tutte, 'media')).toBe(20.25);
    expect(stat(az.tutte, 'mediana')).toBe(20.25);
    expect(stat(az.tutte, 'minimo')).toBe(10.5);
    expect(stat(az.tutte, 'massimo')).toBe(30);
  });

  it('R36 #18 fonte del cliente: scheda senza fonte in «nessuna», astrolancer in «Astrolancer»; con fonte astrolancer niente «nessuna»', async () => {
    const senza = await nuovoCliente(null);
    const astro = await nuovoCliente('astrolancer');
    const d = [uid('Traduzione '), uid('Traduzione ')];
    await preventivoConVoci([{ descrizione: d[0], prezzo: 70 }], senza.id);
    await preventivoConVoci([{ descrizione: d[1], prezzo: 90 }], astro.id);
    const AZ = await nuovaAzione();
    await strumento('classifica_voci', { descrizioni: d, azione_id: AZ.id });
    const az = await azioneNelListino(AZ.id);
    expect(stat(az.nessuna, 'media')).toBe(70);
    expect(stat(az.Astrolancer, 'media')).toBe(90);
    expect(stat(az.tutte, 'minimo')).toBe(70);
    expect(stat(az.tutte, 'massimo')).toBe(90);
    expect(az.Diretto ?? null).toBeNull();
    const solo = await azioneNelListino(AZ.id, { fonte: 'astrolancer' });
    expect(stat(solo.Astrolancer, 'media')).toBe(90);
    expect(solo.nessuna ?? null).toBeNull();
  });

  it('R36 #19 una sola voce: media, mediana, minimo e massimo sono quel prezzo', async () => {
    const AZ = await nuovaAzione();
    const d = uid('Favicon ');
    await preventivoConVoci([{ descrizione: d, prezzo: 35 }]);
    await strumento('classifica_voci', { descrizioni: [d], azione_id: AZ.id });
    const az = await azioneNelListino(AZ.id);
    expect([stat(az.tutte, 'media'), stat(az.tutte, 'mediana'), stat(az.tutte, 'minimo'), stat(az.tutte, 'massimo')]).toEqual([35, 35, 35, 35]);
  });

  it('R36 #20 listino e voci_lavori (sola lettura), in tutte le forme, non cambiano nulla nel database', async () => {
    const cli = await nuovoCliente('diretto');
    await preventivoConVoci([{ descrizione: uid('Chatbot '), prezzo: 500 }], cli.id);
    const prima = await fotografia();
    await strumento('listino', {});
    await strumento('listino', { fonte: 'diretto', solo_svolti: false });
    await strumento('voci_lavori', {});
    await strumento('voci_lavori', { da_classificare: true });
    expect(await fotografia()).toEqual(prima);
  });

  // Risposta O43.
  it('R36 #26 sei prezzi in disordine 50, 10, 1000, 30, 20, 40 → mediana 35 (media di 30 e 40), minimo 10, massimo 1000', async () => {
    const prezzi = [50, 10, 1000, 30, 20, 40];
    const d = prezzi.map(() => uid('Pari '));
    await preventivoConVoci(prezzi.map((prezzo, i) => ({ descrizione: d[i], prezzo })));
    const AZ = await nuovaAzione();
    await strumento('classifica_voci', { descrizioni: d, azione_id: AZ.id });
    const az = await azioneNelListino(AZ.id);
    expect(stat(az.tutte, 'mediana')).toBe(35);
    expect(stat(az.tutte, 'minimo')).toBe(10);
    expect(stat(az.tutte, 'massimo')).toBe(1000);
  });

  it('R36 #27 due prezzi 100 e 101 → mediana 100,5', async () => {
    const d = [uid('Due '), uid('Due ')];
    await preventivoConVoci([{ descrizione: d[0], prezzo: 101 }, { descrizione: d[1], prezzo: 100 }]);
    const AZ = await nuovaAzione();
    await strumento('classifica_voci', { descrizioni: d, azione_id: AZ.id });
    expect(stat((await azioneNelListino(AZ.id)).tutte, 'mediana')).toBe(100.5);
  });

  // Risposte O46 e O47.
  it('R36 #28 fattura con due righe (3 × 50 = 150 e 1 × 70) e rivalsa nel totale documento (228,80): prezzi 50 e 70, quantità 3', async () => {
    const [d3, d1] = [uid('Riga xml '), uid('Riga xml ')];
    await fatturaConRighe('2026-04-04', 228.8, 220, [
      { descrizione: d3, quantita: '3.00', unitario: '50.00', totale: '150.00' },
      riga1(d1, '70.00'),
    ]);
    const voci = await tutteLeVoci();
    const v3 = voci.find((v) => v.descrizione === d3);
    expect([v3.prezzo, v3.quantita]).toEqual([50, 3]);
    expect(voci.find((v) => v.descrizione === d1).prezzo).toBe(70);
    const AZ = await nuovaAzione();
    await strumento('classifica_voci', { descrizioni: [d3, d1], azione_id: AZ.id });
    const az = await azioneNelListino(AZ.id);
    expect(stat(az.tutte, 'media')).toBe(60);
    expect(stat(az.tutte, 'massimo')).toBe(70);
  });

  it('R36 #29 preventivo con quantità 4 × 25 e 0,5 × 300: nel listino 25 e 300, non 100 e 150', async () => {
    const [a, b] = [uid('Quantita '), uid('Quantita ')];
    await preventivoUnaVoce(a, 4, 25);
    await preventivoUnaVoce(b, 0.5, 300);
    const AZ = await nuovaAzione();
    await strumento('classifica_voci', { descrizioni: [a, b], azione_id: AZ.id });
    const az = await azioneNelListino(AZ.id);
    expect(stat(az.tutte, 'minimo')).toBe(25);
    expect(stat(az.tutte, 'massimo')).toBe(300);
  });

  // Risposta O45: svolte solo le voci di preventivi accettati e di fatture.
  it('R36 #30 listino predefinito: rifiutato 100, archiviato 900 e inviato 300 esclusi, solo l\'accettato 500 conta', async () => {
    const d = [uid('Stati '), uid('Stati '), uid('Stati '), uid('Stati ')];
    await preventivoUnaVoce(d[0], 1, 100, { stato: 'rifiutato' });
    await preventivoUnaVoce(d[1], 1, 900, { stato: 'archiviato' });
    await preventivoUnaVoce(d[2], 1, 300, { stato: 'inviato' });
    await preventivoUnaVoce(d[3], 1, 500, { stato: 'accettato' });
    const AZ = await nuovaAzione();
    await strumento('classifica_voci', { descrizioni: d, azione_id: AZ.id });
    const r = await strumento('listino', {});
    const az = (r.json.azioni as any[]).find((a) => a.azione_id === AZ.id);
    expect([stat(az.tutte, 'media'), stat(az.tutte, 'minimo'), stat(az.tutte, 'massimo')]).toEqual([500, 500, 500]);
    const voci = await tutteLeVoci();
    expect(d.map((x) => voci.find((v) => v.descrizione === x).svolto)).toEqual([false, false, false, true]);
  });

  // Risposta O44.
  it('R36 #31 ultimo prezzo: una fattura con data di ieri batte un preventivo creato 5 giorni fa ma inserito dopo', async () => {
    const d = [uid('Recente '), uid('Recente ')];
    const ieri = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    await fatturaConRighe(ieri, 640, 640, [riga1(d[0], '640.00')]);
    await preventivoUnaVoce(d[1], 1, 80, { stato: 'accettato', creato: new Date(Date.now() - 5 * 86400000).toISOString() });
    const AZ = await nuovaAzione();
    await strumento('classifica_voci', { descrizioni: d, azione_id: AZ.id });
    expect(stat((await azioneNelListino(AZ.id)).tutte, 'ultimo')).toBe(640);
  });

  it('R36 #32 ultimo prezzo: due fatture, quella con la data più recente (2025-09-01, 333) è stata salvata per prima', async () => {
    const d = [uid('Fatt '), uid('Fatt ')];
    await fatturaConRighe('2025-09-01', 333, 333, [riga1(d[0], '333.00')]);
    await fatturaConRighe('2025-02-01', 777, 777, [riga1(d[1], '777.00')]);
    const AZ = await nuovaAzione();
    await strumento('classifica_voci', { descrizioni: d, azione_id: AZ.id });
    expect(stat((await azioneNelListino(AZ.id)).tutte, 'ultimo')).toBe(333);
  });

  it('R36 #33 data delle voci: per la fattura la sua data, per il preventivo la data di creazione', async () => {
    const [df, dp] = [uid('Data '), uid('Data ')];
    await fatturaConRighe('2025-05-06', 90, 90, [riga1(df, '90.00')]);
    await preventivoUnaVoce(dp, 1, 60, { creato: '2026-02-03T12:00:00Z' });
    const voci = await tutteLeVoci();
    expect(voci.find((v) => v.descrizione === df).data).toBe('2025-05-06');
    expect(voci.find((v) => v.descrizione === dp).data).toBe('2026-02-03');
  });

  // Risposta O48: rinominare con il nome di un'altra azione è un errore e non cambia nulla.
  it('R36 #34 modifica_azione con il nome di un\'altra azione: isError, nessuna unione, nulla cambia', async () => {
    const A = await nuovaAzione();
    const B = await nuovaAzione();
    const d = uid('Nomi ');
    await preventivoConVoci([{ descrizione: d, prezzo: 45 }]);
    await strumento('classifica_voci', { descrizioni: [d], azione_id: A.id });
    const prima = await fotografia();
    const r = await strumento('modifica_azione', { id: A.id, nome: B.nome });
    expect(r.isError).toBe(true);
    expect(r.testo.trim().length).toBeGreaterThan(0);
    expect(await fotografia()).toEqual(prima);
  });

  // Risposta O49.
  it('R36 #35 classifica_voci con azione_nome nuovo e due descrizioni mai usate: classificate 2, l\'azione nasce', async () => {
    const nome = uid('Azione futura ');
    const d = [uid('Mai vista '), uid('Mai vista ')];
    const c = await strumento('classifica_voci', { descrizioni: d, azione_nome: nome });
    expect(c.isError).toBe(false);
    expect(c.json.classificate).toBe(2);
    const [az] = await sql`SELECT id FROM azioni WHERE nome = ${nome}`;
    expect(c.json.azione_id).toBe(az.id);
    await fatturaConRighe('2026-03-03', 120, 120, [riga1(d[1], '120.00')]);
    expect((await tutteLeVoci()).find((v) => v.descrizione === d[1]).azione).toBe(nome);
  });

  it('R36 #36 classifica_voci con descrizioni: [] e azione_id esistente o azione_nome: non riesce e nulla cambia', async () => {
    const A = await nuovaAzione();
    const prima = await fotografia();
    expect(await nonRiesce('classifica_voci', { descrizioni: [], azione_id: A.id })).toBe(true);
    expect(await nonRiesce('classifica_voci', { descrizioni: [], azione_nome: uid('Vuota ') })).toBe(true);
    expect(await fotografia()).toEqual(prima);
  });

  it('R36 #37 listino predefinito: un\'azione con sole voci di preventivi inviati o rifiutati non compare; con solo_svolti false compare (P11)', async () => {
    const d = [uid('Mai svolta '), uid('Mai svolta ')];
    await preventivoUnaVoce(d[0], 1, 150, { stato: 'inviato' });
    await preventivoUnaVoce(d[1], 1, 250, { stato: 'rifiutato' });
    const AZ = await nuovaAzione();
    expect((await strumento('classifica_voci', { descrizioni: d, azione_id: AZ.id })).isError).toBe(false);
    const r = await strumento('listino', {});
    expect(r.isError).toBe(false);
    expect((r.json.azioni as any[]).filter((a) => a.azione_id === AZ.id)).toEqual([]);
    const tutte = await azioneNelListino(AZ.id);
    expect(stat(tutte.tutte, 'minimo')).toBe(150);
    expect(stat(tutte.tutte, 'massimo')).toBe(250);
  });

  it('R36 #38 modifica_azione con il nome di un\'altra azione scritto in maiuscolo o con spazi intorno: isError, nulla cambia (P12)', async () => {
    const A = await nuovaAzione();
    const B = await nuovaAzione(uid('Sito vetrina '));
    const prima = await fotografia();
    for (const nome of [String(B.nome).toUpperCase(), `  ${B.nome}  `, String(B.nome).toLowerCase() + ' ']) {
      const r = await strumento('modifica_azione', { id: A.id, nome });
      expect({ nome, isError: r.isError }).toEqual({ nome, isError: true });
    }
    expect(await fotografia()).toEqual(prima);
  });

  it('R36 #39 classifica_voci con azione_id null su tre descrizioni (una classificata, una mai classificata, una mai usata): classificate 3 (P13)', async () => {
    const A = await nuovaAzione();
    const [classificata, libera, maiUsata] = [uid('Torna '), uid('Libera '), uid('Fantasma ')];
    await preventivoConVoci([{ descrizione: classificata, prezzo: 70 }, { descrizione: libera, prezzo: 80 }]);
    expect((await strumento('classifica_voci', { descrizioni: [classificata], azione_id: A.id })).isError).toBe(false);
    const r = await strumento('classifica_voci', { descrizioni: [classificata, libera, maiUsata], azione_id: null });
    expect(r.isError).toBe(false);
    expect(r.json.classificate).toBe(3);
    expect(righeCon(await daClassificare(), classificata)).toHaveLength(1);
  });

  // Decisione Q10: azione_nome uguale a un'azione esistente a meno di maiuscole e spazi ai lati usa quella (come P12).
  it('R36 #40 classifica_voci con azione_nome in maiuscolo, con spazi ai lati o in minuscolo: usa sempre l\'azione esistente e non ne crea altre', async () => {
    const AZ = await nuovaAzione(uid('Sito Vetrina '));
    const nome = String(AZ.nome);
    const varianti = [nome.toUpperCase(), `   ${nome}   `, nome.toLowerCase() + ' ', '  ' + nome.toUpperCase()];
    const [prima] = await sql`SELECT COUNT(*)::int AS n FROM azioni`;
    for (const variante of varianti) {
      const d = uid('Pagina chi siamo ');
      await preventivoConVoci([{ descrizione: d, prezzo: 75 }]);
      const c = await strumento('classifica_voci', { descrizioni: [d], azione_nome: variante });
      expect({ variante, isError: c.isError, azione_id: c.json?.azione_id }).toEqual({ variante, isError: false, azione_id: AZ.id });
      expect((await tutteLeVoci()).find((v) => v.descrizione === d).azione).toBe(nome);
    }
    const [dopo] = await sql`SELECT COUNT(*)::int AS n FROM azioni`;
    expect(dopo.n).toBe(prima.n);
    const [stessa] = await sql`SELECT COUNT(*)::int AS n FROM azioni WHERE lower(trim(nome)) = lower(trim(${nome}))`;
    expect(stessa.n).toBe(1);
  });

  it('R36 #41 classifica_voci con azione_nome che differisce anche per una lettera crea un\'azione nuova (il confronto ignora solo maiuscole e spazi ai lati)', async () => {
    const AZ = await nuovaAzione(uid('Logo Aziendale '));
    const nuovo = String(AZ.nome) + 'x';
    const d = uid('Bozzetto ');
    await preventivoConVoci([{ descrizione: d, prezzo: 45 }]);
    const c = await strumento('classifica_voci', { descrizioni: [d], azione_nome: nuovo });
    expect(c.isError).toBe(false);
    expect(c.json.azione_id).not.toBe(AZ.id);
    const [az] = await sql`SELECT id FROM azioni WHERE nome = ${nuovo}`;
    expect(c.json.azione_id).toBe(az.id);
  });

  // Caso A12 del giudice: «al massimo limite» vale anche con da_classificare (le righe stanno in `voci`, contratto §7 E.25).
  it('R36 #46 limite con da_classificare (A12): con tre descrizioni nuove senza azione, limite 2 → 2 righe in voci, limite 1 → 1', async () => {
    await preventivoConVoci([
      { descrizione: uid('Libera '), prezzo: 10 },
      { descrizione: uid('Libera '), prezzo: 20 },
      { descrizione: uid('Libera '), prezzo: 30 },
    ]);
    const due = await strumento('voci_lavori', { da_classificare: true, limite: 2 });
    expect(due.isError).toBe(false);
    expect(Array.isArray(due.json)).toBe(false);
    expect(due.json.voci).toHaveLength(2);
    const una = await strumento('voci_lavori', { da_classificare: true, limite: 1 });
    expect(una.isError).toBe(false);
    expect(una.json.voci).toHaveLength(1);
  });

  // Regola S9.
  it('R36 #47 cerca del listino (S9): lo stesso testo nel nome di un\'azione e nella categoria di un\'altra le trova tutte e due; un testo assente non trova nulla', async () => {
    const tok = uid('qx');
    const [A] = await sql`INSERT INTO azioni (nome, categoria, unita) VALUES (${'Sito ' + tok}, 'Siti', 'progetto') RETURNING *`;
    const [B] = await sql`INSERT INTO azioni (nome, categoria, unita) VALUES (${uid('Azione ')}, ${'Categoria ' + tok}, 'progetto') RETURNING *`;
    const [C] = await sql`INSERT INTO azioni (nome, categoria, unita) VALUES (${uid('Azione ')}, 'Siti', 'progetto') RETURNING *`;
    const d = [uid('Trova '), uid('Trova '), uid('Trova ')];
    await preventivoConVoci([{ descrizione: d[0], prezzo: 10 }, { descrizione: d[1], prezzo: 20 }, { descrizione: d[2], prezzo: 30 }]);
    const azioni = [A, B, C];
    for (let i = 0; i < azioni.length; i++) {
      expect((await strumento('classifica_voci', { descrizioni: [d[i]], azione_id: azioni[i].id })).isError).toBe(false);
    }
    const trovate = async (cerca: string) => {
      const r = await strumento('listino', { solo_svolti: false, cerca });
      expect(r.isError).toBe(false);
      return (r.json.azioni as any[]).map((a) => a.azione_id).sort((x, y) => x - y);
    };
    expect(await trovate(tok.toUpperCase())).toEqual([A.id, B.id].sort((x, y) => x - y));
    expect(await trovate(`categoria ${tok}`)).toEqual([B.id]);
    expect(await trovate(uid('nessuna-azione-'))).toEqual([]);
  });

  // Regola S9.
  it('R36 #48 cerca di voci_lavori (S9): un pezzo in mezzo alla descrizione in maiuscolo, un pezzo del nome del cliente, un testo assente', async () => {
    const cli = await nuovoCliente('astrolancer');
    const tok = uid('qy');
    const dCercata = `Pagina Prodotti ${tok} completa`;
    const dCliente = uid('Altra voce ');
    const p = await preventivoConVoci([{ descrizione: dCercata, prezzo: 50 }, { descrizione: dCliente, prezzo: 60 }], cli.id);
    await sql`UPDATE preventivi SET cliente_nome = ${cli.nome} WHERE id = ${p.id}`;
    const trovate = async (cerca: string) => {
      const r = await strumento('voci_lavori', { cerca, limite: 500 });
      expect(r.isError).toBe(false);
      return (r.json as any[]).map((v) => v.descrizione).sort();
    };
    expect(await trovate(`PRODOTTI ${tok.toUpperCase()} COMP`)).toEqual([dCercata]);
    // il nome della scheda è «Cliente <codice>»: il codice da solo, in maiuscolo, trova le due voci
    expect(await trovate(String(cli.nome).slice('Cliente '.length).toUpperCase())).toEqual([dCercata, dCliente].sort());
    expect(await trovate(uid('nessuna-voce-'))).toEqual([]);
  });

  // Regola S9.
  it('R36 #49 voci_lavori: azione_id con fonte che non ha voci → nessuna voce; fonte astrolancer tiene solo le voci di quella fonte; un\'azione senza voci → nessuna voce', async () => {
    const D = await nuovoCliente('diretto');
    const S = await nuovoCliente('astrolancer');
    const A = await nuovaAzione();
    const vuota = await nuovaAzione();
    const [dD, dS, dSenza] = [uid('Combo '), uid('Combo '), uid('Combo ')];
    await preventivoConVoci([{ descrizione: dD, prezzo: 100 }], D.id);
    await preventivoConVoci([{ descrizione: dS, prezzo: 200 }], S.id);
    await preventivoConVoci([{ descrizione: dSenza, prezzo: 300 }]);
    expect((await strumento('classifica_voci', { descrizioni: [dD, dS, dSenza], azione_id: A.id })).isError).toBe(false);
    const voci = async (args: Record<string, unknown>) => {
      const r = await strumento('voci_lavori', { limite: 500, ...args });
      expect(r.isError).toBe(false);
      return r.json as any[];
    };
    expect((await voci({ azione_id: A.id })).map((v) => v.descrizione).sort()).toEqual([dD, dS, dSenza].sort());
    expect(await voci({ azione_id: A.id, fonte: 'cream' })).toEqual([]);
    expect((await voci({ azione_id: A.id, fonte: 'astrolancer' })).map((v) => v.descrizione)).toEqual([dS]);
    const astro = await voci({ fonte: 'astrolancer' });
    expect(astro.every((v) => stessa(v.fonte, 'astrolancer'))).toBe(true);
    expect([dD, dS, dSenza].filter((d) => astro.some((v) => v.descrizione === d))).toEqual([dS]);
    expect(await voci({ azione_id: vuota.id })).toEqual([]);
  });
});
