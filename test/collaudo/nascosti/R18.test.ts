// Nascosti · R18 · Risposte ed errori degli strumenti: ogni tipo di id inesistente, argomenti fuori schema (tipo, elenco, limiti, obbligatori) con i limiti validi accettati, sola lettura su dati ricchi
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
const emailInviate = () => rete.chiamate.filter((c) => c.url === 'https://api.resend.com/emails').length;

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
async function erroreSenzaModifiche(name: string, args: Record<string, unknown>) {
  const prima = await fotografia();
  const r = await strumento(name, args);
  expect(r.isError, `${name} ${JSON.stringify(args)}`).toBe(true);
  expect(r.testo.trim().length, `${name}: testo dell'errore`).toBeGreaterThan(0);
  expect(await fotografia(), `${name}: database`).toEqual(prima);
}
async function fuoriSchema(name: string, args: Record<string, unknown>) {
  const prima = await fotografia();
  expect(await nonRiesce(name, args), `${name} ${JSON.stringify(args)}`).toBe(true);
  expect(await fotografia(), `${name}: database`).toEqual(prima);
}

async function nuovoCliente() {
  const nome = uid('Cliente ');
  const [c] = await sql`INSERT INTO clienti (nome, email, fonte, portale_attivo) VALUES (${nome}, ${uid('cli') + '@esempio.test'}, 'diretto', true) RETURNING *`;
  return c as Riga;
}
async function nuovoPreventivo(clienteId: number | null = null) {
  const p = (await inserisciPreventivo({
    cliente: { nome: 'Cliente Finto', email: `${uid('prev')}@esempio.test` },
    oggetto: uid('Lavoro di prova '),
    voci: [{ descrizione: 'Sviluppo', quantita: 1, prezzo: 1000 }],
    scadenza: traGiorni(10),
  })) as Riga;
  if (clienteId !== null) await sql`UPDATE preventivi SET cliente_id = ${clienteId} WHERE id = ${p.id}`;
  return p;
}
async function nuovaFattura(clienteId: number | null, importo = 1000, intestatarioId: number | null = null) {
  const [f] = await sql`INSERT INTO fatture (cliente_id, intestatario_id, numero, anno, importo, imponibile, data, stato, cliente_nome, cliente_piva)
    VALUES (${clienteId}, ${intestatarioId}, ${uid('F')}, 2026, ${importo}, ${importo}, '2026-11-10', 'da_pagare', 'Finta Srl', '09876543210') RETURNING *`;
  return f as Riga;
}
const XML_FATTURA = (numero: string, data: string, totale: string, imponibile: string) => `<?xml version="1.0" encoding="UTF-8"?>
<p:FatturaElettronica versione="FPR12" xmlns:p="http://ivaservizi.agenziaentrate.gov.it/docs/xsd/fatture/v1.2">
<FatturaElettronicaHeader>
<DatiTrasmissione><IdTrasmittente><IdPaese>IT</IdPaese><IdCodice>01234567890</IdCodice></IdTrasmittente><ProgressivoInvio>${numero}</ProgressivoInvio><FormatoTrasmissione>FPR12</FormatoTrasmissione><CodiceDestinatario>ABC1234</CodiceDestinatario></DatiTrasmissione>
<CedentePrestatore><DatiAnagrafici><IdFiscaleIVA><IdPaese>IT</IdPaese><IdCodice>01234567890</IdCodice></IdFiscaleIVA><Anagrafica><Nome>Mario</Nome><Cognome>Prova</Cognome></Anagrafica><RegimeFiscale>RF19</RegimeFiscale></DatiAnagrafici><Sede><Indirizzo>Via Finta 1</Indirizzo><CAP>00100</CAP><Comune>Roma</Comune><Provincia>RM</Provincia><Nazione>IT</Nazione></Sede></CedentePrestatore>
<CessionarioCommittente><DatiAnagrafici><IdFiscaleIVA><IdPaese>IT</IdPaese><IdCodice>09876543210</IdCodice></IdFiscaleIVA><Anagrafica><Denominazione>Finta Srl</Denominazione></Anagrafica></DatiAnagrafici><Sede><Indirizzo>Via Inventata 2</Indirizzo><CAP>20100</CAP><Comune>Milano</Comune><Provincia>MI</Provincia><Nazione>IT</Nazione></Sede></CessionarioCommittente>
</FatturaElettronicaHeader>
<FatturaElettronicaBody>
<DatiGenerali><DatiGeneraliDocumento><TipoDocumento>TD01</TipoDocumento><Divisa>EUR</Divisa><Data>${data}</Data><Numero>${numero}</Numero><ImportoTotaleDocumento>${totale}</ImportoTotaleDocumento><Causale>Sviluppo sito di prova</Causale></DatiGeneraliDocumento></DatiGenerali>
<DatiBeniServizi><DettaglioLinee><NumeroLinea>1</NumeroLinea><Descrizione>Sviluppo sito</Descrizione><Quantita>1.00</Quantita><PrezzoUnitario>${imponibile}</PrezzoUnitario><PrezzoTotale>${imponibile}</PrezzoTotale><AliquotaIVA>0.00</AliquotaIVA><Natura>N2.2</Natura></DettaglioLinee>
<DatiRiepilogo><AliquotaIVA>0.00</AliquotaIVA><Natura>N2.2</Natura><ImponibileImporto>${imponibile}</ImponibileImporto><Imposta>0.00</Imposta><RiferimentoNormativo>Regime forfettario</RiferimentoNormativo></DatiRiepilogo></DatiBeniServizi>
<DatiPagamento><CondizioniPagamento>TP02</CondizioniPagamento><DettaglioPagamento><ModalitaPagamento>MP05</ModalitaPagamento><DataScadenzaPagamento>${data}</DataScadenzaPagamento><ImportoPagamento>${totale}</ImportoPagamento><IBAN>IT00X0000000000000000000000</IBAN></DettaglioPagamento></DatiPagamento>
</FatturaElettronicaBody>
</p:FatturaElettronica>`;

const NON_ESISTE = 999999;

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

describe('R18 · risposte ed errori degli strumenti (casi nascosti)', () => {
  it('R18 #9 cliente che non esiste: imposta_fonte_cliente, leggi_canone, imposta_canone, registra_intervento, salva_lavoro danno errore senza scrivere', async () => {
    await nuovoCliente();
    await erroreSenzaModifiche('imposta_fonte_cliente', { cliente_id: NON_ESISTE, fonte: 'cream' });
    await erroreSenzaModifiche('leggi_canone', { cliente_id: NON_ESISTE });
    await erroreSenzaModifiche('imposta_canone', { cliente_id: NON_ESISTE, ore_mese: 5, prezzo_mese: 250, tariffa_extra: 60, inizio: '2026-11-01' });
    await erroreSenzaModifiche('registra_intervento', { cliente_id: NON_ESISTE, data: '2026-11-20', ore: 1, descrizione: 'Backup' });
    await erroreSenzaModifiche('salva_lavoro', { cliente_id: NON_ESISTE, titolo: 'Lavoro orfano' });
  });

  it('R18 #10 società che non esiste: collega_societa_cliente dà errore; cliente che non esiste con una società vera: errore e la società resta com\'era', async () => {
    const c = await nuovoCliente();
    const [s] = await sql`INSERT INTO intestatari (chiave, denominazione, piva, cliente_id) VALUES (${uid('IT')}, 'Società Finta Srl', '55566677788', ${c.id}) RETURNING *`;
    await nuovaFattura(c.id, 500, s.id);
    await erroreSenzaModifiche('collega_societa_cliente', { societa_id: NON_ESISTE, cliente_id: c.id });
    await erroreSenzaModifiche('collega_societa_cliente', { societa_id: s.id, cliente_id: NON_ESISTE });
  });

  it('R18 #11 azione che non esiste: modifica_azione, unisci_in verso un\'azione inesistente, classifica_voci con azione_id inesistente', async () => {
    const [az] = await sql`INSERT INTO azioni (nome, categoria) VALUES (${uid('Azione ')}, 'Siti') RETURNING *`;
    await erroreSenzaModifiche('modifica_azione', { id: NON_ESISTE, nome: 'Nuovo nome' });
    await erroreSenzaModifiche('modifica_azione', { id: az.id, unisci_in: NON_ESISTE });
    await erroreSenzaModifiche('classifica_voci', { descrizioni: ['Sviluppo sito'], azione_id: NON_ESISTE });
    const [ancora] = await sql`SELECT COUNT(*)::int AS n FROM azioni WHERE id = ${az.id}`;
    expect(ancora.n).toBe(1);
  });

  it('R18 #12 intervento, lavoro e richiesta che non esistono (cliente vero): errore, nulla cambia e nessuna email', async () => {
    const c = await nuovoCliente();
    await sql`INSERT INTO interventi (cliente_id, data, descrizione, minuti) VALUES (${c.id}, '2026-11-10', 'Backup', 30)`;
    await sql`INSERT INTO lavori (cliente_id, titolo) VALUES (${c.id}, 'Lavoro vero')`;
    await sql`INSERT INTO richieste (cliente_id, testo) VALUES (${c.id}, 'Richiesta vera')`;
    await erroreSenzaModifiche('elimina_intervento', { cliente_id: c.id, id: NON_ESISTE });
    await erroreSenzaModifiche('salva_lavoro', { cliente_id: c.id, id: NON_ESISTE, stato: 'completato' });
    await erroreSenzaModifiche('elimina_lavoro', { cliente_id: c.id, id: NON_ESISTE });
    await erroreSenzaModifiche('rispondi_richiesta', { cliente_id: c.id, id: NON_ESISTE, ore_stimate: 2 });
    await erroreSenzaModifiche('aggiorna_richiesta', { cliente_id: c.id, id: NON_ESISTE, stato: 'approvata' });
    expect(emailInviate()).toBe(0);
  });

  it('R18 #13 fattura che non esiste: pdf_fattura, aggiorna_stato_fattura, collega_fattura_preventivo, preventivi_per_fattura', async () => {
    const p = await nuovoPreventivo();
    await erroreSenzaModifiche('pdf_fattura', { id: NON_ESISTE });
    await erroreSenzaModifiche('aggiorna_stato_fattura', { id: NON_ESISTE, stato: 'pagata', pagata_il: '2026-11-20' });
    await erroreSenzaModifiche('aggiorna_stato_fattura', { id: NON_ESISTE, stato: 'da_pagare' });
    await erroreSenzaModifiche('collega_fattura_preventivo', { fattura_id: NON_ESISTE, preventivo_id: p.id });
    await erroreSenzaModifiche('preventivi_per_fattura', { fattura_id: NON_ESISTE });
  });

  it('R18 #14 preventivo che non esiste dentro altri strumenti: collega_fattura_preventivo lascia la fattura scollegata, importa_fattura non salva la fattura', async () => {
    const f = await nuovaFattura(null);
    await erroreSenzaModifiche('collega_fattura_preventivo', { fattura_id: f.id, preventivo_id: NON_ESISTE });
    const [riga] = await sql`SELECT preventivo_id FROM fatture WHERE id = ${f.id}`;
    expect(riga.preventivo_id).toBeNull();
    const numero = String(800000 + Math.floor(Math.random() * 99999));
    await erroreSenzaModifiche('importa_fattura', { xml: XML_FATTURA(numero, '2026-11-12', '600.00', '600.00'), preventivo_id: NON_ESISTE });
    const [n] = await sql`SELECT COUNT(*)::int AS n FROM fatture WHERE numero = ${numero}`;
    expect(n.n).toBe(0);
  });

  it('R18 #15 elimina_pagamento due volte sullo stesso pagamento: la seconda è un errore e lo stato della fattura non cambia', async () => {
    const f = await nuovaFattura(null, 1000);
    const [p1] = await sql`INSERT INTO pagamenti_fattura (fattura_id, data, importo) VALUES (${f.id}, '2026-11-15', 30000) RETURNING *`;
    await sql`INSERT INTO pagamenti_fattura (fattura_id, data, importo) VALUES (${f.id}, '2026-11-16', 10000)`;
    const primo = await strumento('elimina_pagamento', { pagamento_id: p1.id });
    expect(primo.isError).toBe(false);
    await erroreSenzaModifiche('elimina_pagamento', { pagamento_id: p1.id });
    const [n] = await sql`SELECT COUNT(*)::int AS n, SUM(importo)::int AS s FROM pagamenti_fattura WHERE fattura_id = ${f.id}`;
    expect(n.n).toBe(1);
    expect(n.s).toBe(10000);
  });

  it('R18 #16 registra_intervento con richiesta_id o lavoro_id che non esistono: errore e nessun intervento salvato', async () => {
    const c = await nuovoCliente();
    await erroreSenzaModifiche('registra_intervento', { cliente_id: c.id, data: '2026-11-20', ore: 1, descrizione: 'Con richiesta finta', richiesta_id: NON_ESISTE, completa_richiesta: true });
    await erroreSenzaModifiche('registra_intervento', { cliente_id: c.id, data: '2026-11-20', ore: 1, descrizione: 'Con lavoro finto', lavoro_id: NON_ESISTE });
    const [n] = await sql`SELECT COUNT(*)::int AS n FROM interventi WHERE cliente_id = ${c.id}`;
    expect(n.n).toBe(0);
  });

  it('R18 #17 registra_pagamento fuori schema (importo 0, negativo, testo, mancante; data in altro formato; metodo di 61 caratteri) non riesce; il limite di 60 caratteri passa', async () => {
    const f = await nuovaFattura(null, 1000);
    await fuoriSchema('registra_pagamento', { fattura_id: f.id, importo: 0 });
    await fuoriSchema('registra_pagamento', { fattura_id: f.id, importo: -10 });
    await fuoriSchema('registra_pagamento', { fattura_id: f.id, importo: '50' });
    await fuoriSchema('registra_pagamento', { fattura_id: f.id });
    await fuoriSchema('registra_pagamento', { fattura_id: f.id, importo: 50, data: '20/11/2026' });
    await fuoriSchema('registra_pagamento', { fattura_id: f.id, importo: 50, data: '2026-11-20T10:00:00Z' });
    await fuoriSchema('registra_pagamento', { fattura_id: f.id, importo: 50, metodo: 'b'.repeat(61) });
    await fuoriSchema('registra_pagamento', { fattura_id: f.id, importo: 50, nota: 'n'.repeat(301) });
    const ok = await strumento('registra_pagamento', { fattura_id: f.id, importo: 10, data: '2026-11-20', metodo: 'b'.repeat(60), nota: 'n'.repeat(300) });
    expect(ok.isError).toBe(false);
    const [n] = await sql`SELECT COUNT(*)::int AS n, SUM(importo)::int AS s FROM pagamenti_fattura WHERE fattura_id = ${f.id}`;
    expect(n.n).toBe(1);
    expect(n.s).toBe(1000);
  });

  it('R18 #18 valori fuori dall\'elenco ammesso: stato fattura, fonte, stato richiesta, stato lavoro, stato del preventivo', async () => {
    const c = await nuovoCliente();
    const f = await nuovaFattura(c.id);
    const p = await nuovoPreventivo(c.id);
    const [ric] = await sql`INSERT INTO richieste (cliente_id, testo) VALUES (${c.id}, 'Richiesta') RETURNING *`;
    const [lav] = await sql`INSERT INTO lavori (cliente_id, titolo) VALUES (${c.id}, 'Lavoro') RETURNING *`;
    await fuoriSchema('aggiorna_stato_fattura', { id: f.id, stato: 'parziale' });
    await fuoriSchema('imposta_fonte_cliente', { cliente_id: c.id, fonte: 'agenzia' });
    await fuoriSchema('imposta_fonte_cliente', { cliente_id: c.id, fonte: 'Diretto' });
    await fuoriSchema('lista_fatture', { stato: 'pagato' });
    await fuoriSchema('aggiorna_richiesta', { cliente_id: c.id, id: ric.id, stato: 'chiusa' });
    await fuoriSchema('salva_lavoro', { cliente_id: c.id, id: lav.id, stato: 'sospeso' });
    await fuoriSchema('modifica_preventivo', { id: p.id, stato: 'scaduto' });
    await fuoriSchema('listino', { fonte: 'agenzia' });
  });

  it('R18 #19 limiti numerici: fuori non riesce, ai bordi riesce (voci_lavori 1 e 500, lista_preventivi 1 e 200)', async () => {
    const c = await nuovoCliente();
    await nuovoPreventivo(c.id);
    await fuoriSchema('voci_lavori', { limite: 0 });
    await fuoriSchema('voci_lavori', { limite: 501 });
    await fuoriSchema('lista_preventivi', { limite: -1 });
    await fuoriSchema('lista_preventivi', { limite: 2.5 });
    await fuoriSchema('imposta_canone', { cliente_id: c.id, ore_mese: 5, prezzo_mese: 250, tariffa_extra: 60, inizio: '2026-11-01', riporto_mesi: 13 });
    await fuoriSchema('imposta_canone', { cliente_id: c.id, ore_mese: 5, prezzo_mese: 250, tariffa_extra: 60, inizio: '2026-11-01', riporto_mesi: -1 });
    await fuoriSchema('imposta_canone', { cliente_id: c.id, ore_mese: 0, prezzo_mese: 250, tariffa_extra: 60, inizio: '2026-11-01' });
    await fuoriSchema('imposta_dati_fiscali', { anno: 1999, imposta: 0, acconti_imposta: 0, contributi: 0, acconti_contributi: 0 });
    await fuoriSchema('imposta_dati_fiscali', { anno: 2030, imposta: -1, acconti_imposta: 0, contributi: 0, acconti_contributi: 0 });
    await fuoriSchema('imposta_dati_fiscali', { anno: 2030, imposta: 0, acconti_imposta: 0, contributi: 0, acconti_contributi: -0.01 });
    for (const args of [{ limite: 1 }, { limite: 500 }]) {
      const r = await strumento('voci_lavori', args);
      expect(r.isError, JSON.stringify(args)).toBe(false);
    }
    for (const args of [{ limite: 1 }, { limite: 200 }]) {
      const r = await strumento('lista_preventivi', args);
      expect(r.isError, JSON.stringify(args)).toBe(false);
      expect(Array.isArray(r.json)).toBe(true);
    }
    const uno = await strumento('lista_preventivi', { limite: 1 });
    expect(uno.json.length).toBe(1);
  });

  it('R18 #20 tipi sbagliati e campi obbligatori mancanti: id come testo o decimale, bozza senza cliente, voci vuote o quantità 0, descrizioni vuote', async () => {
    const c = await nuovoCliente();
    const p = await nuovoPreventivo(c.id);
    const f = await nuovaFattura(c.id);
    const bozza = {
      cliente: { nome: 'Dario Finto', email: 'dario@esempio.test' },
      preventivo: { oggetto: 'Landing di prova' },
      sezioni: { voci: { items: [{ descrizione: 'Landing page', quantita: 1, prezzo: 800 }] } },
      conferma_incompleto: true,
    };
    await fuoriSchema('leggi_preventivo', { id: String(p.id) });
    await fuoriSchema('leggi_preventivo', { id: p.id + 0.5 });
    await fuoriSchema('registra_pagamento', { fattura_id: f.id + 0.5, importo: 10 });
    await fuoriSchema('crea_preventivo', { preventivo: bozza.preventivo, sezioni: bozza.sezioni, conferma_incompleto: true });
    await fuoriSchema('crea_preventivo', { ...bozza, sezioni: { voci: { items: [] } } });
    await fuoriSchema('crea_preventivo', { ...bozza, sezioni: { voci: { items: [{ descrizione: 'Landing page', quantita: 0, prezzo: 800 }] } } });
    await fuoriSchema('crea_preventivo', { ...bozza, cliente: { nome: 'Dario Finto' } });
    await fuoriSchema('classifica_voci', { descrizioni: [], azione_nome: 'Vuota' });
    await fuoriSchema('aggiorna_stato_fattura', { id: f.id });
    await fuoriSchema('rispondi_richiesta', { cliente_id: c.id, id: 1, ore_stimate: 0 });
    await fuoriSchema('importa_fattura', { xml: '<a/>' });
  });

  it('R18 #21 gli strumenti di sola lettura, anche con filtri e su dati con pagamenti, visite, canone, interventi e voci classificate, non cambiano nulla', async () => {
    const c = await nuovoCliente();
    const p = await nuovoPreventivo(c.id);
    const [s] = await sql`INSERT INTO intestatari (chiave, denominazione, piva, cliente_id) VALUES (${uid('IT')}, 'Lettura Srl', '12312312312', ${c.id}) RETURNING *`;
    const f = await nuovaFattura(c.id, 1000, s.id);
    await sql`UPDATE fatture SET preventivo_id = ${p.id}, stato = 'parziale' WHERE id = ${f.id}`;
    await sql`INSERT INTO pagamenti_fattura (fattura_id, data, importo) VALUES (${f.id}, '2026-11-15', 40000)`;
    await sql`INSERT INTO preventivi_visite (preventivo_id, visita_id, durata_s, pdf) VALUES (${p.id}, ${uid('v')}, 40, true)`;
    await sql`INSERT INTO canoni (cliente_id, ore_mese, prezzo_mese, tariffa_extra, inizio) VALUES (${c.id}, 4, 200, 50, '2026-01-01')`;
    await sql`INSERT INTO interventi (cliente_id, data, descrizione, minuti) VALUES (${c.id}, '2026-11-10', 'Backup', 300)`;
    await sql`INSERT INTO richieste (cliente_id, testo) VALUES (${c.id}, 'Nuova pagina')`;
    const [az] = await sql`INSERT INTO azioni (nome) VALUES (${uid('Azione ')}) RETURNING *`;
    await strumento('classifica_voci', { descrizioni: ['Sviluppo'], azione_id: az.id });
    const chiamate: [string, Record<string, unknown>][] = [
      ['lista_preventivi', { stato: 'inviato', cerca: 'lavoro', limite: 5 }],
      ['leggi_preventivo', { id: p.id }],
      ['leggi_preventivo', { id: NON_ESISTE }],
      ['controlla_preventivo', {}],
      ['controlla_preventivo', { sezioni: { tranches: [{ descrizione: 'Firma', percentuale: 30 }] } }],
      ['leggi_modello_preventivo', {}],
      ['lista_fatture', { anno: 2026, stato: 'parziale', cerca: 'Finta' }],
      ['preventivi_per_fattura', { fattura_id: f.id }],
      ['lista_societa', { cerca: 'Lettura' }],
      ['statistiche', {}],
      ['statistiche', { anno: 2026 }],
      ['lista_clienti', { cerca: 'Cliente' }],
      ['listino', { fonte: 'diretto', solo_svolti: false }],
      ['voci_lavori', { da_classificare: true }],
      ['voci_lavori', { azione_id: az.id, fonte: 'diretto', limite: 3 }],
      ['leggi_canone', { cliente_id: c.id }],
    ];
    for (const [nome, args] of chiamate) {
      const prima = await fotografia();
      await strumento(nome, args);
      expect(await fotografia(), `${nome} ${JSON.stringify(args)}`).toEqual(prima);
    }
  });

  it('R18 #22 dopo un errore lo strumento resta usabile: lo stesso strumento con un id valido riesce e risponde con un solo blocco JSON', async () => {
    const p = await nuovoPreventivo();
    const errato = await strumento('leggi_preventivo', { id: NON_ESISTE });
    expect(errato.isError).toBe(true);
    const r = (await client.callTool({ name: 'leggi_preventivo', arguments: { id: p.id } })) as { content: { type: string; text: string }[]; isError?: boolean };
    expect(r.isError === undefined || r.isError === false).toBe(true);
    expect(r.content.length).toBe(1);
    expect(r.content[0].type).toBe('text');
    expect(JSON.parse(r.content[0].text).id).toBe(p.id);
  });

  it('R18 #25 importa_fattura (S2, O24): con salva vero (predefinito ed esplicito) → salvata: true e la fattura è nel database; con salva: false → salvata: false e nulla si salva', async () => {
    const n1 = String(700000 + Math.floor(Math.random() * 99999));
    const predefinito = await strumento('importa_fattura', { xml: XML_FATTURA(n1, '2026-11-12', '600.00', '600.00') });
    expect(predefinito.isError).toBe(false);
    expect(predefinito.json.salvata).toBe(true);
    const [c1] = await sql`SELECT COUNT(*)::int AS n FROM fatture WHERE numero = ${n1}`;
    expect(c1.n).toBe(1);

    const n2 = String(600000 + Math.floor(Math.random() * 99999));
    const esplicito = await strumento('importa_fattura', { xml: XML_FATTURA(n2, '2026-11-13', '400.00', '400.00'), salva: true });
    expect(esplicito.isError).toBe(false);
    expect(esplicito.json.salvata).toBe(true);
    const [c2] = await sql`SELECT COUNT(*)::int AS n FROM fatture WHERE numero = ${n2}`;
    expect(c2.n).toBe(1);

    const n3 = String(500000 + Math.floor(Math.random() * 99999));
    const prima = await fotografia();
    const anteprima = await strumento('importa_fattura', { xml: XML_FATTURA(n3, '2026-11-14', '300.00', '300.00'), salva: false });
    expect(anteprima.isError).toBe(false);
    expect(anteprima.json.salvata).toBe(false);
    expect(await fotografia()).toEqual(prima);
  });

  it('R18 #26 collega_fattura_preventivo (S2): collegando → collegata: true e fattura_id; con preventivo_id null → { scollegata: true, fattura_id } e la fattura resta senza preventivo', async () => {
    const c = await nuovoCliente();
    const p = await nuovoPreventivo(c.id);
    const [s] = await sql`INSERT INTO intestatari (chiave, denominazione, piva, cliente_id) VALUES (${uid('IT')}, 'Finta Srl', '09876543210', ${c.id}) RETURNING *`;
    const f = await nuovaFattura(c.id, 600, s.id);

    const r = await strumento('collega_fattura_preventivo', { fattura_id: f.id, preventivo_id: p.id });
    expect(r.isError).toBe(false);
    expect(r.json.collegata).toBe(true);
    expect(r.json.fattura_id).toBe(f.id);
    const [dopo] = await sql`SELECT preventivo_id FROM fatture WHERE id = ${f.id}`;
    expect(dopo.preventivo_id).toBe(p.id);

    const s2 = await strumento('collega_fattura_preventivo', { fattura_id: f.id, preventivo_id: null });
    expect(s2.isError).toBe(false);
    expect(s2.json).toMatchObject({ scollegata: true, fattura_id: f.id });
    const [fine] = await sql`SELECT preventivo_id FROM fatture WHERE id = ${f.id}`;
    expect(fine.preventivo_id).toBeNull();
  });

  it('R18 #27 i link fissi non cambiano con gli argomenti (A11): statistiche senza anno e del 2019, listino con fonte, imposta_dati_fiscali di un altro anno, leggi_canone di due clienti', async () => {
    for (const args of [{}, { anno: 2019 }]) {
      const st = await strumento('statistiche', args);
      expect(st.isError, JSON.stringify(args)).toBe(false);
      expect(st.json.gestionale, JSON.stringify(args)).toBe('https://app.esempio.test/statistiche');
    }
    const df = await strumento('imposta_dati_fiscali', { anno: 2024, imposta: 0, acconti_imposta: 0, contributi: 0, acconti_contributi: 0 });
    expect(df.isError).toBe(false);
    expect(df.json.gestionale).toBe('https://app.esempio.test/statistiche');
    for (const args of [{ fonte: 'cream' }, { solo_svolti: false }]) {
      const li = await strumento('listino', args);
      expect(li.isError, JSON.stringify(args)).toBe(false);
      expect(li.json.gestionale, JSON.stringify(args)).toBe('https://app.esempio.test/listino');
    }
    for (let i = 0; i < 2; i++) {
      const c = await nuovoCliente();
      await sql`INSERT INTO canoni (cliente_id, ore_mese, prezzo_mese, tariffa_extra, inizio) VALUES (${c.id}, 6, 300, 60, '2026-02-01')`;
      const lc = await strumento('leggi_canone', { cliente_id: c.id });
      expect(lc.isError).toBe(false);
      expect(lc.json.pagina_cliente).toBe('https://area.esempio.test/canone');
    }
  });
});
