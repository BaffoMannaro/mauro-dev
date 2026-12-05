// Nascosti · R42 · Schede cliente: data d'inizio indicata, nomi di soli spazi bianchi, tutte le fonti, link_email esatto e insensibile alle maiuscole, link_ids da un'altra scheda, modifiche ripetute, unlink misti, cancellazione come R16
/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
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
import * as rottaClienti from '@/app/api/clienti/route';
import { GET as leggiClienteRotta, PATCH as modificaClienteRotta, DELETE as eliminaClienteRotta } from '@/app/api/clienti/[id]/route';

type Riga = Record<string, any>;
const sql = dbSql as unknown as Sql;
const creaCliente = rottaClienti.POST as unknown as (req: NextRequest) => Promise<Response>;
const listaClienti = rottaClienti.GET as unknown as (req?: NextRequest) => Promise<Response>;

const APP = 'https://app.esempio.test';
const ADMIN = { user: { email: 'admin@esempio.test' }, expires: '2099-01-01T00:00:00.000Z' };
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

function richiesta(
  url: string,
  { method = 'GET', body, headers = {}, cookie }: { method?: string; body?: unknown; headers?: Record<string, string>; cookie?: string } = {}
) {
  const h: Record<string, string> = { 'user-agent': 'Mozilla/5.0 (Macintosh) Chrome/130', host: new URL(url).host, ...headers };
  if (cookie) h.cookie = cookie;
  if (body !== undefined && !h['content-type']) h['content-type'] = 'application/json';
  return new NextRequest(url, { method, headers: h, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
}
const parametri = <T extends Record<string, string>>(p: T) => ({ params: Promise.resolve(p) });
async function chiama(f: () => Promise<Response>) {
  const r = await f().catch(() => null);
  await finisci();
  return r;
}
const e4xx = (r: Response | null) => r !== null && r.status >= 400 && r.status <= 499;

async function fotografia() {
  return {
    clienti: await sql`SELECT * FROM clienti ORDER BY id`,
    preventivi: await sql`SELECT * FROM preventivi ORDER BY id`,
    fatture: await sql`SELECT * FROM fatture ORDER BY id`,
    preventivi_visite: await sql`SELECT * FROM preventivi_visite ORDER BY id`,
  };
}
async function nuovoCliente() {
  const nome = uid('Cliente ');
  const [c] = await sql`INSERT INTO clienti (nome, email, portale_attivo) VALUES (${nome}, ${uid('cli') + '@esempio.test'}, true) RETURNING *`;
  return c as Riga;
}
async function nuovoPreventivo(clienteId: number | null, mail?: string) {
  const p = (await inserisciPreventivo({
    cliente: { nome: 'Cliente Finto', email: mail ?? `${uid('prev')}@esempio.test` },
    oggetto: uid('Lavoro di prova '),
    voci: [{ descrizione: 'Sviluppo', quantita: 1, prezzo: 1000 }],
    scadenza: new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10),
  })) as Riga;
  await sql`UPDATE preventivi SET cliente_id = ${clienteId} WHERE id = ${p.id}`;
  if (mail !== undefined) await sql`UPDATE preventivi SET cliente_email = ${mail} WHERE id = ${p.id}`;
  return p;
}
const schedaDi = async (preventivoId: number) => (await sql`SELECT cliente_id FROM preventivi WHERE id = ${preventivoId}`)[0].cliente_id as number | null;
async function crea(body: unknown) {
  sessione.valore = ADMIN;
  return chiama(() => creaCliente(richiesta(`${APP}/api/clienti`, { method: 'POST', body })));
}
async function modifica(id: number, body: unknown) {
  sessione.valore = ADMIN;
  return chiama(() => modificaClienteRotta(richiesta(`${APP}/api/clienti/${id}`, { method: 'PATCH', body }), parametri({ id: String(id) })));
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
beforeEach(() => {
  sessione.valore = null;
  rete = fetchFinto();
  vi.stubGlobal('fetch', rete.f);
});
afterEach(async () => {
  await finisci();
});

describe('R42 · schede cliente (casi nascosti)', () => {
  it('R42 #10 data_inizio indicata si salva identica', async () => {
    const nome = uid('Lia Finta ');
    const r = await crea({ nome, data_inizio: '2025-02-03' });
    expect(r?.status).toBe(200);
    expect((await sql`SELECT to_char(data_inizio, 'YYYY-MM-DD') AS di FROM clienti WHERE nome = ${nome}`)[0].di).toBe('2025-02-03');
  });

  it('R42 #11 nome fatto di tabulazioni e a capo: rifiutato, nessuna scheda', async () => {
    sessione.valore = ADMIN;
    const prima = await fotografia();
    for (const nome of ['\t', ' \n ', '\t \r\n']) {
      const r = await crea({ nome, email: 'vuoto@esempio.test' });
      expect(e4xx(r), JSON.stringify(nome)).toBe(true);
    }
    expect(await fotografia()).toEqual(prima);
  });

  it('R42 #12 tutte e tre le fonti e la fonte null si salvano; valori simili ma diversi sono rifiutati', async () => {
    for (const fonte of ['diretto', 'astrolancer', 'cream', null]) {
      const nome = uid('Fonte Finta ');
      const r = await crea({ nome, fonte });
      expect(r?.status, String(fonte)).toBe(200);
      expect((await sql`SELECT fonte FROM clienti WHERE nome = ${nome}`)[0].fonte).toBe(fonte);
    }
    sessione.valore = ADMIN;
    const prima = await fotografia();
    for (const fonte of ['Diretto', 'CREAM', 'astro', 'cliente', 'diretto,cream']) {
      const r = await crea({ nome: uid('Fonte Sbagliata '), fonte });
      expect(e4xx(r), fonte).toBe(true);
    }
    expect(await fotografia()).toEqual(prima);
  });

  it('R42 #13 link_email in minuscolo trova un preventivo salvato con maiuscole', async () => {
    const base = uid('bea.finta');
    const p = await nuovoPreventivo(null, `${base.toUpperCase()}@ESEMPIO.Test`);
    const r = await crea({ nome: uid('Bea Finta '), link_email: `${base.toLowerCase()}@esempio.test` });
    expect(r?.status).toBe(200);
    const { id } = await r!.json();
    expect(await schedaDi(p.id)).toBe(id);
  });

  it('R42 #14 link_email confronta l\'indirizzo intero: niente sottostringhe né caratteri jolly', async () => {
    const base = `${uid('ugo')}@esempio.test`;
    const esatto = await nuovoPreventivo(null, base);
    const piuLungo = await nuovoPreventivo(null, `x${base}`);
    const dominioPiuLungo = await nuovoPreventivo(null, `${base}.it`);
    const r = await crea({ nome: uid('Ugo Finto '), link_email: base });
    expect(r?.status).toBe(200);
    const { id } = await r!.json();
    expect(await schedaDi(esatto.id)).toBe(id);
    expect(await schedaDi(piuLungo.id)).toBe(null);
    expect(await schedaDi(dominioPiuLungo.id)).toBe(null);

    const altro = await nuovoPreventivo(null, `${uid('vera')}@esempio.test`);
    const simile = await nuovoPreventivo(null, 'k' + base.slice(1));
    const r2 = await crea({ nome: uid('Jolly Finto '), link_email: '%@esempio.test' });
    // l'indirizzo con il jolly può essere accettato (nessun preventivo corrisponde) o rifiutato: in nessun caso sposta preventivi
    expect(r2?.status === 200 || e4xx(r2)).toBe(true);
    expect(await schedaDi(altro.id)).toBe(null);
    expect(await schedaDi(simile.id)).toBe(null);
    const r3 = await crea({ nome: uid('Jolly Finto '), link_email: '_' + base.slice(1) });
    expect(r3?.status === 200 || e4xx(r3)).toBe(true);
    expect(await schedaDi(simile.id)).toBe(null);
    expect(await schedaDi(piuLungo.id)).toBe(null);
  });

  it('R42 #15 link_email senza preventivi corrispondenti: la scheda si crea e nessun preventivo cambia', async () => {
    const p = await nuovoPreventivo(null);
    const preventiviPrima = await sql`SELECT * FROM preventivi ORDER BY id`;
    const nome = uid('Nessuno Finto ');
    const r = await crea({ nome, link_email: `${uid('nessuno')}@esempio.test` });
    expect(r?.status).toBe(200);
    expect((await sql`SELECT COUNT(*)::int AS n FROM clienti WHERE nome = ${nome}`)[0].n).toBe(1);
    expect(await sql`SELECT * FROM preventivi ORDER BY id`).toEqual(preventiviPrima);
    expect(await schedaDi(p.id)).toBe(null);
  });

  it('R42 #16 link_ids e link_email insieme: passano entrambi i gruppi', async () => {
    const indirizzo = `${uid('olga')}@esempio.test`;
    const perId = await nuovoPreventivo(null);
    const perEmail1 = await nuovoPreventivo(null, indirizzo);
    const perEmail2 = await nuovoPreventivo(null, indirizzo);
    const r = await crea({ nome: uid('Olga Finta '), link_ids: [perId.id], link_email: indirizzo });
    expect(r?.status).toBe(200);
    const { id } = await r!.json();
    expect([await schedaDi(perId.id), await schedaDi(perEmail1.id), await schedaDi(perEmail2.id)]).toEqual([id, id, id]);
  });

  it('R42 #17 link_ids con un preventivo di un\'altra scheda: anche quello passa alla scheda nuova', async () => {
    const B = await nuovoCliente();
    const diB = await nuovoPreventivo(B.id);
    const altroDiB = await nuovoPreventivo(B.id);
    const r = await crea({ nome: uid('Pia Finta '), link_ids: [diB.id] });
    expect(r?.status).toBe(200);
    const { id } = await r!.json();
    expect(await schedaDi(diB.id)).toBe(id);
    expect(await schedaDi(altroDiB.id)).toBe(B.id);
  });

  it('R42 #18 GET /api/clienti/[id] di una scheda senza preventivi: lista vuota; di una scheda inesistente: 4xx', async () => {
    const A = await nuovoCliente();
    await nuovoPreventivo(null);
    sessione.valore = ADMIN;
    const r = await chiama(() => leggiClienteRotta(richiesta(`${APP}/api/clienti/${A.id}`), parametri({ id: String(A.id) })));
    expect(r?.status).toBe(200);
    const corpo = await r!.json();
    expect(corpo.cliente.id).toBe(A.id);
    expect(corpo.preventivi).toEqual([]);
    const r2 = await chiama(() => leggiClienteRotta(richiesta(`${APP}/api/clienti/987654`), parametri({ id: '987654' })));
    expect(e4xx(r2)).toBe(true);
  });

  it('R42 #19 modifiche ripetute: ognuna cambia solo i suoi campi', async () => {
    const [A] = await sql`INSERT INTO clienti (nome, azienda, email, piva, fonte) VALUES (${uid('Rita Finta ')}, 'Rita Srl', 'rita@esempio.test', '12312312312', 'diretto') RETURNING *`;
    expect((await modifica(A.id, { email: 'rita.nuova@esempio.test' }))?.status).toBe(200);
    expect((await modifica(A.id, { note: 'paga a 30 giorni' }))?.status).toBe(200);
    expect((await modifica(A.id, { fonte: 'cream' }))?.status).toBe(200);
    const [dopo] = await sql`SELECT nome, azienda, email, piva, note, fonte FROM clienti WHERE id = ${A.id}`;
    expect(dopo).toEqual({ nome: A.nome, azienda: 'Rita Srl', email: 'rita.nuova@esempio.test', piva: '12312312312', note: 'paga a 30 giorni', fonte: 'cream' });
  });

  it('R42 #20 PATCH con link_ids: passano a questa scheda sia un preventivo senza scheda sia uno di un\'altra scheda; la scheda non cambia', async () => {
    const A = await nuovoCliente();
    const B = await nuovoCliente();
    const libero = await nuovoPreventivo(null);
    const diB = await nuovoPreventivo(B.id);
    const r = await modifica(A.id, { link_ids: [libero.id, diB.id] });
    expect(r?.status).toBe(200);
    expect(await schedaDi(libero.id)).toBe(A.id);
    expect(await schedaDi(diB.id)).toBe(A.id);
    const [dopo] = await sql`SELECT nome, email FROM clienti WHERE id = ${A.id}`;
    expect(dopo).toEqual({ nome: A.nome, email: A.email });
  });

  it('R42 #21 unlink_ids misti (suoi, di altre schede, senza scheda): si staccano solo i suoi', async () => {
    const A = await nuovoCliente();
    const B = await nuovoCliente();
    const mio1 = await nuovoPreventivo(A.id);
    const mio2 = await nuovoPreventivo(A.id);
    const mio3 = await nuovoPreventivo(A.id);
    const diB = await nuovoPreventivo(B.id);
    const libero = await nuovoPreventivo(null);
    const r = await modifica(A.id, { unlink_ids: [diB.id, mio1.id, libero.id, mio3.id] });
    expect(r?.status).toBe(200);
    expect(await schedaDi(mio1.id)).toBe(null);
    expect(await schedaDi(mio3.id)).toBe(null);
    expect(await schedaDi(mio2.id)).toBe(A.id);
    expect(await schedaDi(diB.id)).toBe(B.id);
    expect(await schedaDi(libero.id)).toBe(null);
  });

  it('R42 #22 la cancellazione segue R16: senza fatture la scheda sparisce con i suoi preventivi; con una fattura è rifiutata e nulla cambia', async () => {
    const A = await nuovoCliente();
    const pA = await nuovoPreventivo(A.id);
    sessione.valore = ADMIN;
    const r = await chiama(() => eliminaClienteRotta(richiesta(`${APP}/api/clienti/${A.id}`, { method: 'DELETE' }), parametri({ id: String(A.id) })));
    expect(r?.status).toBe(200);
    expect((await sql`SELECT COUNT(*)::int AS n FROM clienti WHERE id = ${A.id}`)[0].n).toBe(0);
    expect((await sql`SELECT COUNT(*)::int AS n FROM preventivi WHERE id = ${pA.id}`)[0].n).toBe(0);

    const B = await nuovoCliente();
    await nuovoPreventivo(B.id);
    await sql`INSERT INTO fatture (cliente_id, numero, anno, importo, data, stato) VALUES (${B.id}, ${uid('N')}, 2026, 500, '2026-10-01', 'da_pagare')`;
    const prima = await fotografia();
    const r2 = await chiama(() => eliminaClienteRotta(richiesta(`${APP}/api/clienti/${B.id}`, { method: 'DELETE' }), parametri({ id: String(B.id) })));
    expect(e4xx(r2)).toBe(true);
    expect(String((await r2!.json()).error)).toContain('fatture');
    expect(await fotografia()).toEqual(prima);
  });

  it('R42 #23 GET /api/clienti: le schede create dalla rotta compaiono, una volta sola ciascuna', async () => {
    const nomi = [uid('Elenco A '), uid('Elenco B '), uid('Elenco C ')];
    for (const nome of nomi) expect((await crea({ nome }))?.status).toBe(200);
    sessione.valore = ADMIN;
    const r = await chiama(() => listaClienti(richiesta(`${APP}/api/clienti`)));
    expect(r?.status).toBe(200);
    const corpo = (await r!.json()) as Riga[];
    for (const nome of nomi) expect(corpo.filter((c) => c.nome === nome).length).toBe(1);
    expect(corpo.length).toBe((await sql`SELECT COUNT(*)::int AS n FROM clienti`)[0].n);
  });

  it('R42 #28 PATCH: nome di tabulazioni, fonte con maiuscole o sconosciuta, anche insieme a campi validi: 4xx e nulla cambia (risposta O64)', async () => {
    const [A] = await sql`INSERT INTO clienti (nome, email, note, fonte) VALUES (${uid('Pino Finto ')}, 'pino@esempio.test', 'nota', 'cream') RETURNING *`;
    const prima = await fotografia();
    const corpi = [{ nome: '\t' }, { nome: ' \n ' }, { fonte: 'Diretto' }, { fonte: 'agenzia', note: 'nuova nota' }, { nome: '  ', email: 'altro@esempio.test' }];
    for (const body of corpi) {
      const r = await modifica(A.id, body);
      expect(e4xx(r), JSON.stringify(body)).toBe(true);
    }
    expect(await fotografia()).toEqual(prima);
  });

  it('R42 #29 PATCH con fonte stringa vuota toglie la fonte; con una fonte ammessa la cambia (risposte O64, O65)', async () => {
    const [A] = await sql`INSERT INTO clienti (nome, fonte) VALUES (${uid('Quinto Finto ')}, 'astrolancer') RETURNING *`;
    expect((await modifica(A.id, { fonte: '' }))?.status).toBe(200);
    expect((await sql`SELECT fonte FROM clienti WHERE id = ${A.id}`)[0].fonte).toBe(null);
    expect((await modifica(A.id, { fonte: 'diretto' }))?.status).toBe(200);
    expect((await sql`SELECT fonte, nome FROM clienti WHERE id = ${A.id}`)[0]).toEqual({ fonte: 'diretto', nome: A.nome });
  });

  it('R42 #30 unlink_ids con un id che non esiste: si ignora e i suoi preventivi si staccano lo stesso (risposta O65)', async () => {
    const A = await nuovoCliente();
    const mio = await nuovoPreventivo(A.id);
    const resta = await nuovoPreventivo(A.id);
    const r = await modifica(A.id, { unlink_ids: [987654320, mio.id] });
    expect(r?.status).toBe(200);
    expect(await schedaDi(mio.id)).toBe(null);
    expect(await schedaDi(resta.id)).toBe(A.id);
  });

  it('R42 #31 PATCH con link_ids di soli id inesistenti: 200 e nessun preventivo cambia (risposta O65)', async () => {
    const A = await nuovoCliente();
    await nuovoPreventivo(null);
    await nuovoPreventivo(A.id);
    const preventiviPrima = await sql`SELECT * FROM preventivi ORDER BY id`;
    const r = await modifica(A.id, { link_ids: [987654319, 987654318] });
    expect(r?.status).toBe(200);
    expect(await sql`SELECT * FROM preventivi ORDER BY id`).toEqual(preventiviPrima);
  });

  it('R42 #32 link_email con spazi e maiuscole insieme collega solo i preventivi senza scheda di quell\'indirizzo (risposte O66 e R42)', async () => {
    const indirizzo = `${uid('teo.finto')}@esempio.test`;
    const B = await nuovoCliente();
    const libero1 = await nuovoPreventivo(null, indirizzo);
    const libero2 = await nuovoPreventivo(null, indirizzo);
    const diB = await nuovoPreventivo(B.id, indirizzo);
    const r = await crea({ nome: uid('Teo Finto '), link_email: `   ${indirizzo.toUpperCase()}   ` });
    expect(r?.status).toBe(200);
    const { id } = await r!.json();
    expect([await schedaDi(libero1.id), await schedaDi(libero2.id), await schedaDi(diB.id)]).toEqual([id, id, B.id]);
  });

  it('R42 #33 link_ids e unlink_ids con id inesistenti insieme a id veri nella stessa PATCH: gli id veri si applicano (risposta O65)', async () => {
    const A = await nuovoCliente();
    const daStaccare = await nuovoPreventivo(A.id);
    const daAttaccare = await nuovoPreventivo(null);
    const r = await modifica(A.id, { link_ids: [987654317, daAttaccare.id], unlink_ids: [daStaccare.id, 987654316] });
    expect(r?.status).toBe(200);
    expect([await schedaDi(daAttaccare.id), await schedaDi(daStaccare.id)]).toEqual([A.id, null]);
  });

  it('R42 #34 POST con il nome tra tabulazioni e spazi: si salva senza gli spazi all\'inizio e alla fine, quelli interni restano (P18)', async () => {
    const pulito = uid('Mara  Finta ');
    const r = await crea({ nome: `\t  ${pulito}   ` });
    expect(r?.status).toBe(200);
    const { id } = await r!.json();
    expect((await sql`SELECT nome FROM clienti WHERE id = ${id}`)[0].nome).toBe(pulito);
  });

  it('R42 #35 PATCH con fonte null toglie la fonte e lascia il nome; PATCH senza fonte la lascia com\'era (P19)', async () => {
    const [A] = await sql`INSERT INTO clienti (nome, fonte) VALUES (${uid('Sesto Finto ')}, 'cream') RETURNING *`;
    expect((await modifica(A.id, { email: `${uid('sesto')}@esempio.test` }))?.status).toBe(200);
    expect((await sql`SELECT fonte FROM clienti WHERE id = ${A.id}`)[0].fonte).toBe('cream');
    expect((await modifica(A.id, { fonte: null }))?.status).toBe(200);
    expect((await sql`SELECT fonte, nome FROM clienti WHERE id = ${A.id}`)[0]).toEqual({ fonte: null, nome: A.nome });
  });

  it('R42 #38 PATCH con nuovi codice_fiscale, indirizzo, pec e codice_sdi: si salvano, nella risposta e nel database; nome e telefono restano (caso clienti 21)', async () => {
    const [A] = await sql`INSERT INTO clienti (nome, telefono, codice_fiscale, indirizzo, pec, codice_sdi)
      VALUES (${uid('Vito Finto ')}, '067777777', 'VTIFNT60C03L219K', 'Via Vecchia 3, Torino', 'vecchia@pec.esempio.test', 'OLD0001') RETURNING *`;
    const nuovi = {
      codice_fiscale: 'VTIFNT61D04L219Q',
      indirizzo: 'Piazza Nuova 4, Torino',
      pec: 'nuova@pec.esempio.test',
      codice_sdi: 'NEW0002',
    };
    const r = await modifica(A.id, nuovi);
    expect(r?.status).toBe(200);
    const corpo = await r!.json();
    expect(corpo.id).toBe(A.id);
    for (const [k, v] of Object.entries(nuovi)) expect(corpo[k], `risposta ${k}`).toBe(v);
    const [dopo] = await sql`SELECT nome, telefono, codice_fiscale, indirizzo, pec, codice_sdi FROM clienti WHERE id = ${A.id}`;
    expect(dopo).toEqual({ nome: A.nome, telefono: '067777777', ...nuovi });
  });

  it('R42 #39 PATCH con data_inizio 2027-01-15 la cambia; una PATCH dopo senza data_inizio la lascia a 2027-01-15 (caso clienti 22)', async () => {
    const [A] = await sql`INSERT INTO clienti (nome, data_inizio) VALUES (${uid('Walter Finto ')}, '2025-03-01') RETURNING *`;
    const r1 = await modifica(A.id, { data_inizio: '2027-01-15' });
    expect(r1?.status).toBe(200);
    const di = async () => (await sql`SELECT to_char(data_inizio, 'YYYY-MM-DD') AS di FROM clienti WHERE id = ${A.id}`)[0].di;
    expect(await di()).toBe('2027-01-15');
    const r2 = await modifica(A.id, { telefono: '065555555' });
    expect(r2?.status).toBe(200);
    expect(await di()).toBe('2027-01-15');
    expect((await sql`SELECT telefono FROM clienti WHERE id = ${A.id}`)[0].telefono).toBe('065555555');
  });
});
