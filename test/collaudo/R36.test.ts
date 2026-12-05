// Visibili · R36 · Listino: voci_lavori, voci da classificare raggruppate, classifica_voci (azione_id, azione_nome, null), modifica_azione (rinomina, unisci_in), statistiche del listino per azione e per fonte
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

// ── Dati finti del listino ──
async function nuovoCliente(fonte: string | null) {
  const nome = uid('Cliente ');
  const [c] = await sql`INSERT INTO clienti (nome, email, fonte, portale_attivo) VALUES (${nome}, ${uid('cli') + '@esempio.test'}, ${fonte}, true) RETURNING *`;
  return c as Riga;
}
/** Un preventivo con le voci indicate (quantità 1), legato alla scheda se c'è. */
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
  const [a] = await sql`INSERT INTO azioni (nome, categoria, unita) VALUES (${nome}, 'Siti', 'progetto') RETURNING *`;
  return a as Riga;
}
const stessa = (a: unknown, b: string) => typeof a === 'string' && a.toLowerCase() === b.toLowerCase();
/** Tutte le voci (limite massimo). */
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

/** Preventivo con una voce di quantità e prezzo dati; stato e data di creazione scritti con SQL. */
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
/** XML FatturaPA finto (forma del contratto §7 E.2) con le righe indicate. */
function xmlFattura(numero: string, data: string, totale: string, righe: { descrizione: string; quantita: string; unitario: string; totale: string }[]) {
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
/** Fattura salvata con SQL, con il suo XML: totale documento `totale`, imponibile `imponibile`. */
async function fatturaConRighe(data: string, totale: number, imponibile: number, righe: { descrizione: string; quantita: string; unitario: string; totale: string }[]) {
  const numero = uid('V');
  const [f] = await sql`INSERT INTO fatture (numero, anno, importo, imponibile, contributo, data, stato, xml, cliente_nome)
    VALUES (${numero}, ${Number(data.slice(0, 4))}, ${totale}, ${imponibile}, ${totale - imponibile}, ${data}, 'da_pagare',
      ${xmlFattura(numero, data, totale.toFixed(2), righe)}, 'Finta Srl') RETURNING *`;
  return f as Riga;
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

describe('R36 · listino', () => {
  it('R36 #1 esempio del requisito: un\'azione con prezzi 100, 200, 600 → media 300, mediana 200, minimo 100, massimo 600', async () => {
    const d = [uid('Voce '), uid('Voce '), uid('Voce ')];
    await preventivoConVoci([{ descrizione: d[0], prezzo: 600 }]);
    await preventivoConVoci([{ descrizione: d[1], prezzo: 100 }]);
    await preventivoConVoci([{ descrizione: d[2], prezzo: 200 }]);
    const nome = uid('Landing page ');
    const c = await strumento('classifica_voci', { descrizioni: d, azione_nome: nome });
    expect(c.isError).toBe(false);
    const az = await azioneNelListino(c.json.azione_id);
    expect(az.azione).toBe(nome);
    expect(stat(az.tutte, 'media')).toBe(300);
    expect(stat(az.tutte, 'mediana')).toBe(200);
    expect(stat(az.tutte, 'minimo')).toBe(100);
    expect(stat(az.tutte, 'massimo')).toBe(600);
  });

  it('R36 #2 voci_lavori elenca la voce con prezzo e fonte del cliente; dopo classifica_voci con azione_id mostra l\'azione', async () => {
    const cli = await nuovoCliente('cream');
    const d = uid('Restyling ');
    await preventivoConVoci([{ descrizione: d, prezzo: 450 }], cli.id);
    let voce = (await tutteLeVoci()).find((v) => v.descrizione === d);
    expect(voce.prezzo).toBe(450);
    expect(stessa(voce.fonte, 'cream')).toBe(true);
    expect(voce.azione).toBeNull();
    const AZ = await nuovaAzione();
    const c = await strumento('classifica_voci', { descrizioni: [d], azione_id: AZ.id });
    expect(c.isError).toBe(false);
    expect(c.json.azione_id).toBe(AZ.id);
    voce = (await tutteLeVoci()).find((v) => v.descrizione === d);
    expect(voce.azione).toBe(AZ.nome);
  });

  it('R36 #3 da_classificare: una riga per descrizione senza azione, anche se compare in due preventivi; le classificate non ci sono', async () => {
    const libera = uid('Banner ');
    const classificata = uid('Logo ');
    await preventivoConVoci([{ descrizione: libera, prezzo: 80 }, { descrizione: classificata, prezzo: 300 }]);
    await preventivoConVoci([{ descrizione: libera, prezzo: 120 }]);
    const AZ = await nuovaAzione();
    await strumento('classifica_voci', { descrizioni: [classificata], azione_id: AZ.id });
    const righe = await daClassificare();
    expect(righeCon(righe, libera)).toHaveLength(1);
    expect(righeCon(righe, classificata)).toHaveLength(0);
  });

  it('R36 #4 classifica_voci con azione_nome di un\'azione che esiste usa quella e non ne crea un\'altra', async () => {
    const AZ = await nuovaAzione(uid('Manutenzione ordinaria '));
    const d = uid('Aggiornamento ');
    await preventivoConVoci([{ descrizione: d, prezzo: 90 }]);
    const c = await strumento('classifica_voci', { descrizioni: [d], azione_nome: AZ.nome });
    expect(c.isError).toBe(false);
    expect(c.json.azione_id).toBe(AZ.id);
    const [n] = await sql`SELECT COUNT(*) AS n FROM azioni WHERE nome = ${AZ.nome}`;
    expect(Number(n.n)).toBe(1);
    expect((await tutteLeVoci()).find((v) => v.descrizione === d).azione).toBe(AZ.nome);
  });

  it('R36 #5 classifica_voci con azione_id null rimette la descrizione da classificare', async () => {
    const AZ = await nuovaAzione();
    const d = uid('Hosting ');
    await preventivoConVoci([{ descrizione: d, prezzo: 120 }]);
    await strumento('classifica_voci', { descrizioni: [d], azione_id: AZ.id });
    expect(righeCon(await daClassificare(), d)).toHaveLength(0);
    const c = await strumento('classifica_voci', { descrizioni: [d], azione_id: null });
    expect(c.isError).toBe(false);
    expect(righeCon(await daClassificare(), d)).toHaveLength(1);
    expect((await tutteLeVoci()).find((v) => v.descrizione === d).azione).toBeNull();
  });

  it('R36 #6 modifica_azione rinomina, cambia unità e note e con null svuota la categoria; le voci restano sull\'azione', async () => {
    const AZ = await nuovaAzione();
    const d = uid('Pagina ');
    await preventivoConVoci([{ descrizione: d, prezzo: 250 }]);
    await strumento('classifica_voci', { descrizioni: [d], azione_id: AZ.id });
    const nuovo = uid('Pagina aggiuntiva ');
    const r = await strumento('modifica_azione', { id: AZ.id, nome: nuovo, categoria: null, unita: 'pagina', note: 'Prezzo a pagina' });
    expect(r.isError).toBe(false);
    const [riga] = await sql`SELECT nome, categoria, unita, note FROM azioni WHERE id = ${AZ.id}`;
    expect(riga).toEqual({ nome: nuovo, categoria: null, unita: 'pagina', note: 'Prezzo a pagina' });
    expect((await tutteLeVoci()).find((v) => v.descrizione === d).azione).toBe(nuovo);
  });

  it('R36 #7 modifica_azione con unisci_in: le voci passano all\'altra azione e quella unita non esiste più', async () => {
    const A = await nuovaAzione();
    const B = await nuovaAzione();
    const da = uid('Popup ');
    const db = uid('Modulo ');
    await preventivoConVoci([{ descrizione: da, prezzo: 70 }, { descrizione: db, prezzo: 130 }]);
    await strumento('classifica_voci', { descrizioni: [da], azione_id: A.id });
    await strumento('classifica_voci', { descrizioni: [db], azione_id: B.id });
    const r = await strumento('modifica_azione', { id: A.id, unisci_in: B.id });
    expect(r.isError).toBe(false);
    expect(await sql`SELECT id FROM azioni WHERE id = ${A.id}`).toHaveLength(0);
    const voci = await tutteLeVoci();
    expect(voci.find((v) => v.descrizione === da).azione).toBe(B.nome);
    expect(voci.find((v) => v.descrizione === db).azione).toBe(B.nome);
  });

  it('R36 #8 listino per fonte: diretto 100 e 300, cream 500; con fonte cream solo cream', async () => {
    const dir = await nuovoCliente('diretto');
    const cre = await nuovoCliente('cream');
    const d = [uid('Ecommerce '), uid('Ecommerce '), uid('Ecommerce ')];
    await preventivoConVoci([{ descrizione: d[0], prezzo: 100 }], dir.id);
    await preventivoConVoci([{ descrizione: d[1], prezzo: 300 }], dir.id);
    await preventivoConVoci([{ descrizione: d[2], prezzo: 500 }], cre.id);
    const AZ = await nuovaAzione();
    await strumento('classifica_voci', { descrizioni: d, azione_id: AZ.id });
    const az = await azioneNelListino(AZ.id);
    expect(stat(az.tutte, 'media')).toBe(300);
    expect(stat(az.tutte, 'mediana')).toBe(300);
    expect(stat(az.tutte, 'minimo')).toBe(100);
    expect(stat(az.tutte, 'massimo')).toBe(500);
    expect(stat(az.Diretto, 'media')).toBe(200);
    expect(stat(az.Diretto, 'minimo')).toBe(100);
    expect(stat(az.Diretto, 'massimo')).toBe(300);
    expect(stat(az.Cream, 'media')).toBe(500);
    expect(az.Astrolancer ?? null).toBeNull();
    const soloCream = await azioneNelListino(AZ.id, { fonte: 'cream' });
    expect(stat(soloCream.Cream, 'media')).toBe(500);
    expect(soloCream.Diretto ?? null).toBeNull();
  });

  // Risposta O43: con un numero pari di prezzi la mediana è la media dei due centrali.
  it('R36 #21 prezzi 300, 1000, 100, 200 → mediana 250, media 400', async () => {
    const d = [uid('Mediana '), uid('Mediana '), uid('Mediana '), uid('Mediana ')];
    await preventivoConVoci([{ descrizione: d[0], prezzo: 300 }, { descrizione: d[1], prezzo: 1000 }]);
    await preventivoConVoci([{ descrizione: d[2], prezzo: 100 }, { descrizione: d[3], prezzo: 200 }]);
    const AZ = await nuovaAzione();
    await strumento('classifica_voci', { descrizioni: d, azione_id: AZ.id });
    const az = await azioneNelListino(AZ.id);
    expect(stat(az.tutte, 'mediana')).toBe(250);
    expect(stat(az.tutte, 'media')).toBe(400);
  });

  // Risposte O46 e O47: prezzo unitario così com'è, senza rivalsa; le voci delle fatture vengono dalle righe dell'XML.
  it('R36 #22 prezzo unitario senza rivalsa: preventivo 2 × 100 → 100; fattura con riga da 1000 e totale documento 1040 → 1000', async () => {
    const dp = uid('Unitario ');
    const df = uid('Unitario ');
    await preventivoUnaVoce(dp, 2, 100, { stato: 'accettato' });
    await fatturaConRighe('2026-05-05', 1040, 1000, [{ descrizione: df, quantita: '1.00', unitario: '1000.00', totale: '1000.00' }]);
    const voci = await tutteLeVoci();
    expect(voci.find((v) => v.descrizione === dp).prezzo).toBe(100);
    expect(voci.find((v) => v.descrizione === df).prezzo).toBe(1000);
    const AZ = await nuovaAzione();
    await strumento('classifica_voci', { descrizioni: [dp, df], azione_id: AZ.id });
    const az = await azioneNelListino(AZ.id);
    expect(stat(az.tutte, 'minimo')).toBe(100);
    expect(stat(az.tutte, 'massimo')).toBe(1000);
    expect(stat(az.tutte, 'media')).toBe(550);
  });

  // Risposta O45: una voce è «svolta» se viene da un preventivo accettato o da una fattura; il listino predefinito conta solo quelle.
  it('R36 #23 listino predefinito: preventivo inviato 900 escluso, accettato 200 e fattura 400 inclusi; con solo_svolti false entra anche 900', async () => {
    const [dInv, dAcc, dFat] = [uid('Svolto '), uid('Svolto '), uid('Svolto ')];
    await preventivoUnaVoce(dInv, 1, 900, { stato: 'inviato' });
    await preventivoUnaVoce(dAcc, 1, 200, { stato: 'accettato' });
    await fatturaConRighe('2026-06-06', 400, 400, [{ descrizione: dFat, quantita: '1.00', unitario: '400.00', totale: '400.00' }]);
    const AZ = await nuovaAzione();
    await strumento('classifica_voci', { descrizioni: [dInv, dAcc, dFat], azione_id: AZ.id });
    const r = await strumento('listino', {});
    expect(r.isError).toBe(false);
    const svolte = (r.json.azioni as any[]).find((a) => a.azione_id === AZ.id);
    expect(stat(svolte.tutte, 'media')).toBe(300);
    expect(stat(svolte.tutte, 'minimo')).toBe(200);
    expect(stat(svolte.tutte, 'massimo')).toBe(400);
    const tutte = await azioneNelListino(AZ.id);
    expect(stat(tutte.tutte, 'media')).toBe(500);
    expect(stat(tutte.tutte, 'massimo')).toBe(900);
    const voci = await tutteLeVoci();
    expect([dInv, dAcc, dFat].map((d) => voci.find((v) => v.descrizione === d).svolto)).toEqual([false, true, true]);
  });

  // Risposta O44: l'ultimo prezzo è quello della voce con la data del documento più recente
  // (data della fattura; data di creazione per i preventivi), non quella inserita per ultima.
  it('R36 #24 ultimo prezzo: preventivo creato 10 giorni fa 500, fattura del 2026-01-15 a 700, preventivo creato 2 giorni fa 150, inserito per primo → ultimo 150', async () => {
    const d = [uid('Ultimo '), uid('Ultimo '), uid('Ultimo ')];
    const quando = (giorni: number) => new Date(Date.now() - giorni * 86400000).toISOString();
    await preventivoUnaVoce(d[0], 1, 150, { stato: 'accettato', creato: quando(2) });
    await preventivoUnaVoce(d[1], 1, 500, { stato: 'accettato', creato: quando(10) });
    await fatturaConRighe('2026-01-15', 700, 700, [{ descrizione: d[2], quantita: '1.00', unitario: '700.00', totale: '700.00' }]);
    const AZ = await nuovaAzione();
    await strumento('classifica_voci', { descrizioni: d, azione_id: AZ.id });
    const az = await azioneNelListino(AZ.id);
    expect(stat(az.tutte, 'ultimo')).toBe(150);
  });

  // Risposta O49: contano le descrizioni passate, anche se non compaiono in nessuna voce; la classificazione vale per il futuro.
  it('R36 #25 classifica_voci con tre descrizioni, una mai usata: classificate 3; una voce creata dopo con quella descrizione nasce già classificata', async () => {
    const [d1, d2] = [uid('Futuro '), uid('Futuro ')];
    const nuova = uid('Futuro mai usato ');
    await preventivoConVoci([{ descrizione: d1, prezzo: 10 }, { descrizione: d2, prezzo: 20 }]);
    const AZ = await nuovaAzione();
    const c = await strumento('classifica_voci', { descrizioni: [d1, d2, nuova], azione_id: AZ.id });
    expect(c.isError).toBe(false);
    expect(c.json.classificate).toBe(3);
    await preventivoConVoci([{ descrizione: nuova, prezzo: 30 }]);
    expect((await tutteLeVoci()).find((v) => v.descrizione === nuova).azione).toBe(AZ.nome);
    expect(righeCon(await daClassificare(), nuova)).toHaveLength(0);
  });

  // Decisione Q10: il nome dell'azione si confronta senza maiuscole e senza spazi all'inizio e alla fine.
  it('R36 #26 classifica_voci con azione_nome «sito vetrina …» in minuscolo e con uno spazio in fondo usa l\'azione esistente «Sito vetrina …»', async () => {
    const AZ = await nuovaAzione(uid('Sito vetrina '));
    const d = uid('Galleria foto ');
    await preventivoConVoci([{ descrizione: d, prezzo: 110 }]);
    const c = await strumento('classifica_voci', { descrizioni: [d], azione_nome: String(AZ.nome).toLowerCase() + ' ' });
    expect(c.isError).toBe(false);
    expect(c.json.azione_id).toBe(AZ.id);
    const [n] = await sql`SELECT COUNT(*)::int AS n FROM azioni WHERE lower(nome) = lower(${AZ.nome})`;
    expect(n.n).toBe(1);
    expect((await tutteLeVoci()).find((v) => v.descrizione === d).azione).toBe(AZ.nome);
  });

  // Regola S9: «cerca» del listino trova le azioni il cui nome o la cui categoria contiene il testo, senza maiuscole.
  it('R36 #42 cerca del listino (S9): un testo del nome in maiuscolo trova l\'azione per nome; un testo della categoria trova l\'azione per categoria', async () => {
    const tn = uid('qn');
    const tc = uid('qc');
    const [perNome] = await sql`INSERT INTO azioni (nome, categoria, unita) VALUES (${'Restyling ' + tn}, 'Siti', 'progetto') RETURNING *`;
    const [perCategoria] = await sql`INSERT INTO azioni (nome, categoria, unita) VALUES (${uid('Azione ')}, ${'Grafica ' + tc}, 'progetto') RETURNING *`;
    const d = [uid('Cerca '), uid('Cerca ')];
    await preventivoConVoci([{ descrizione: d[0], prezzo: 100 }, { descrizione: d[1], prezzo: 200 }]);
    expect((await strumento('classifica_voci', { descrizioni: [d[0]], azione_id: perNome.id })).isError).toBe(false);
    expect((await strumento('classifica_voci', { descrizioni: [d[1]], azione_id: perCategoria.id })).isError).toBe(false);
    const trovate = async (cerca: string) => {
      const r = await strumento('listino', { solo_svolti: false, cerca });
      expect(r.isError).toBe(false);
      return (r.json.azioni as any[]).map((a) => a.azione_id);
    };
    expect(await trovate(tn.toUpperCase())).toEqual([perNome.id]);
    expect(await trovate(`rEsTyLiNg ${tn}`)).toEqual([perNome.id]);
    expect(await trovate(tc.toUpperCase())).toEqual([perCategoria.id]);
    expect(await trovate(`GRAFICA ${tc.toUpperCase()}`)).toEqual([perCategoria.id]);
  });

  // Regola S9: «cerca» di voci_lavori trova le voci la cui descrizione o il cui cliente contiene il testo, senza maiuscole.
  it('R36 #43 cerca di voci_lavori (S9): un testo della descrizione trova quella voce; il nome del cliente in maiuscolo trova le sue due voci', async () => {
    const cli = await nuovoCliente('diretto');
    const altro = await nuovoCliente('diretto');
    const tok = uid('qv');
    const dCercata = `Impaginazione ${tok}`;
    const [d1, d2] = [uid('Voce del cliente '), uid('Voce del cliente ')];
    const dAltro = uid('Voce di un altro ');
    const p1 = await preventivoConVoci([{ descrizione: d1, prezzo: 10 }, { descrizione: d2, prezzo: 20 }], cli.id);
    const p2 = await preventivoConVoci([{ descrizione: dCercata, prezzo: 30 }, { descrizione: dAltro, prezzo: 40 }], altro.id);
    // Il nome del cliente nel preventivo è quello della scheda: «cliente» è lo stesso testo comunque lo si legga.
    await sql`UPDATE preventivi SET cliente_nome = ${cli.nome} WHERE id = ${p1.id}`;
    await sql`UPDATE preventivi SET cliente_nome = ${altro.nome} WHERE id = ${p2.id}`;
    const trovate = async (cerca: string) => {
      const r = await strumento('voci_lavori', { cerca, limite: 500 });
      expect(r.isError).toBe(false);
      return (r.json as any[]).map((v) => v.descrizione).sort();
    };
    expect(await trovate(`IMPAGINAZIONE ${tok.toUpperCase()}`)).toEqual([dCercata]);
    expect(await trovate(tok)).toEqual([dCercata]);
    expect(await trovate(String(cli.nome).toUpperCase())).toEqual([d1, d2].sort());
  });

  // Regola S9: azione_id tiene le voci di quell'azione, fonte quelle dei clienti di quella fonte, insieme valgono tutti e due.
  it('R36 #44 voci_lavori con azione_id, con fonte e con tutti e due (S9)', async () => {
    const D = await nuovoCliente('diretto');
    const C = await nuovoCliente('cream');
    const A = await nuovaAzione();
    const B = await nuovaAzione();
    const [d1, d2, d3, d4] = [uid('Filtro '), uid('Filtro '), uid('Filtro '), uid('Filtro ')];
    await preventivoConVoci([{ descrizione: d1, prezzo: 100 }, { descrizione: d3, prezzo: 300 }, { descrizione: d4, prezzo: 400 }], D.id);
    await preventivoConVoci([{ descrizione: d2, prezzo: 200 }], C.id);
    expect((await strumento('classifica_voci', { descrizioni: [d1, d2], azione_id: A.id })).isError).toBe(false);
    expect((await strumento('classifica_voci', { descrizioni: [d3], azione_id: B.id })).isError).toBe(false);
    const voci = async (args: Record<string, unknown>) => {
      const r = await strumento('voci_lavori', { limite: 500, ...args });
      expect(r.isError).toBe(false);
      return r.json as any[];
    };
    const perAzione = await voci({ azione_id: A.id });
    expect(perAzione.map((v) => v.descrizione).sort()).toEqual([d1, d2].sort());
    const dirette = await voci({ fonte: 'diretto' });
    expect(dirette.every((v) => stessa(v.fonte, 'diretto'))).toBe(true);
    const nomi = dirette.map((v) => v.descrizione);
    expect([d1, d2, d3, d4].filter((d) => nomi.includes(d))).toEqual([d1, d3, d4]);
    const insieme = await voci({ azione_id: A.id, fonte: 'diretto' });
    expect(insieme.map((v) => v.descrizione)).toEqual([d1]);
    const crema = await voci({ azione_id: A.id, fonte: 'cream' });
    expect(crema.map((v) => v.descrizione)).toEqual([d2]);
  });

  // Caso A13 del giudice (contratto §7 E.3 n. 27): modifica_azione risponde con l'azione.
  it('R36 #45 risposta di modifica_azione (A13): con categoria «Siti web» l\'azione con lo stesso id e lo stesso nome; con un nome nuovo quel nome', async () => {
    const AZ = await nuovaAzione();
    const r1 = await strumento('modifica_azione', { id: AZ.id, categoria: 'Siti web' });
    expect(r1.isError).toBe(false);
    expect(r1.json).toMatchObject({ id: AZ.id, nome: AZ.nome, categoria: 'Siti web', unita: 'progetto', note: null });
    const nuovo = uid('Nuovo nome ');
    const r2 = await strumento('modifica_azione', { id: AZ.id, nome: nuovo });
    expect(r2.isError).toBe(false);
    expect(r2.json).toMatchObject({ id: AZ.id, nome: nuovo, categoria: 'Siti web', unita: 'progetto' });
  });
});
