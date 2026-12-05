// Visibili · R42 · Schede cliente dalle rotte admin: creazione (nome, data d'inizio, fonte, link_ids, link_email), elenco, lettura con solo i suoi preventivi, modifica parziale, unlink_ids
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
import { GET as leggiClienteRotta, PATCH as modificaClienteRotta } from '@/app/api/clienti/[id]/route';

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
const oggiRoma = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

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

describe('R42 · schede cliente', () => {
  it('R42 #1 POST /api/clienti con il solo nome: crea la scheda con data d\'inizio oggi e senza fonte', async () => {
    const nome = uid('Bruno Finto ');
    const r = await crea({ nome });
    expect(r?.status).toBe(200);
    const corpo = await r!.json();
    const righe = await sql`SELECT id, nome, fonte, to_char(data_inizio, 'YYYY-MM-DD') AS di FROM clienti WHERE nome = ${nome}`;
    expect(righe.length).toBe(1);
    expect(righe[0].id).toBe(corpo.id);
    expect(righe[0].fonte).toBe(null);
    expect(righe[0].di).toBe(oggiRoma()); // calendario di Roma (P14)
  });

  it('R42 #2 nome vuoto, di soli spazi o assente: rifiutato e nessuna scheda creata', async () => {
    sessione.valore = ADMIN;
    const prima = await fotografia();
    for (const body of [{ nome: '' }, { nome: '    ' }, { email: 'senzanome@esempio.test' }]) {
      const r = await crea(body);
      expect(e4xx(r), JSON.stringify(body)).toBe(true);
    }
    expect(await fotografia()).toEqual(prima);
  });

  it('R42 #3 la fonte ammessa si salva; un valore fuori elenco è rifiutato', async () => {
    const nome = uid('Carla Finta ');
    const ok = await crea({ nome, fonte: 'astrolancer' });
    expect(ok?.status).toBe(200);
    expect((await sql`SELECT fonte FROM clienti WHERE nome = ${nome}`)[0].fonte).toBe('astrolancer');

    const prima = await fotografia();
    const ko = await crea({ nome: uid('Dino Finto '), fonte: 'agenzia' });
    expect(e4xx(ko)).toBe(true);
    expect(await fotografia()).toEqual(prima);
  });

  it('R42 #4 link_ids: i preventivi indicati passano alla scheda nuova, gli altri no', async () => {
    const p1 = await nuovoPreventivo(null);
    const p2 = await nuovoPreventivo(null);
    const p3 = await nuovoPreventivo(null);
    const r = await crea({ nome: uid('Elena Finta '), link_ids: [p1.id, p3.id] });
    expect(r?.status).toBe(200);
    const { id } = await r!.json();
    expect(await schedaDi(p1.id)).toBe(id);
    expect(await schedaDi(p3.id)).toBe(id);
    expect(await schedaDi(p2.id)).toBe(null);
  });

  it('R42 #5 link_email: passano i preventivi senza scheda con quell\'indirizzo (maiuscole ignorate); quelli di un\'altra scheda restano', async () => {
    const indirizzo = `${uid('fabio')}@esempio.test`;
    const altra = await nuovoCliente();
    const senza = await nuovoPreventivo(null, indirizzo);
    const diAltra = await nuovoPreventivo(altra.id, indirizzo);
    const altroIndirizzo = await nuovoPreventivo(null, `${uid('gina')}@esempio.test`);
    const r = await crea({ nome: uid('Fabio Finto '), link_email: indirizzo.toUpperCase() });
    expect(r?.status).toBe(200);
    const { id } = await r!.json();
    expect(await schedaDi(senza.id)).toBe(id);
    expect(await schedaDi(diAltra.id)).toBe(altra.id);
    expect(await schedaDi(altroIndirizzo.id)).toBe(null);
  });

  it('R42 #6 GET /api/clienti/[id] restituisce la scheda e solo i suoi preventivi', async () => {
    const A = await nuovoCliente();
    const B = await nuovoCliente();
    const a1 = await nuovoPreventivo(A.id);
    const a2 = await nuovoPreventivo(A.id);
    await nuovoPreventivo(B.id);
    await nuovoPreventivo(null);
    sessione.valore = ADMIN;
    const r = await chiama(() => leggiClienteRotta(richiesta(`${APP}/api/clienti/${A.id}`), parametri({ id: String(A.id) })));
    expect(r?.status).toBe(200);
    const corpo = await r!.json();
    expect(corpo.cliente.id).toBe(A.id);
    expect(corpo.cliente.nome).toBe(A.nome);
    expect(corpo.preventivi.map((p: Riga) => p.id).sort((x: number, y: number) => x - y)).toEqual([a1.id, a2.id].sort((x, y) => x - y));
  });

  it('R42 #7 PATCH /api/clienti/[id] cambia solo i campi passati', async () => {
    const [A] = await sql`INSERT INTO clienti (nome, azienda, email, telefono, note, fonte, data_inizio)
      VALUES (${uid('Ivo Finto ')}, 'Finta Snc', 'ivo@esempio.test', '061111111', 'nota vecchia', 'diretto', '2025-06-01') RETURNING *`;
    sessione.valore = ADMIN;
    const r = await chiama(() =>
      modificaClienteRotta(richiesta(`${APP}/api/clienti/${A.id}`, { method: 'PATCH', body: { telefono: '069999999' } }), parametri({ id: String(A.id) }))
    );
    expect(r?.status).toBe(200);
    const [dopo] = await sql`SELECT nome, azienda, email, telefono, note, fonte, to_char(data_inizio, 'YYYY-MM-DD') AS di FROM clienti WHERE id = ${A.id}`;
    expect(dopo).toEqual({ nome: A.nome, azienda: 'Finta Snc', email: 'ivo@esempio.test', telefono: '069999999', note: 'nota vecchia', fonte: 'diretto', di: '2025-06-01' });
  });

  it('R42 #8 unlink_ids: il preventivo di questa scheda resta senza scheda, quello di un\'altra scheda non cambia', async () => {
    const A = await nuovoCliente();
    const B = await nuovoCliente();
    const mio = await nuovoPreventivo(A.id);
    const suo = await nuovoPreventivo(B.id);
    sessione.valore = ADMIN;
    const r = await chiama(() =>
      modificaClienteRotta(richiesta(`${APP}/api/clienti/${A.id}`, { method: 'PATCH', body: { unlink_ids: [mio.id, suo.id] } }), parametri({ id: String(A.id) }))
    );
    expect(r?.status).toBe(200);
    expect(await schedaDi(mio.id)).toBe(null);
    expect(await schedaDi(suo.id)).toBe(B.id);
  });

  it('R42 #9 GET /api/clienti restituisce tutte le schede', async () => {
    await nuovoCliente();
    await nuovoCliente();
    sessione.valore = ADMIN;
    const r = await chiama(() => listaClienti(richiesta(`${APP}/api/clienti`)));
    expect(r?.status).toBe(200);
    const corpo = (await r!.json()) as Riga[];
    const ids = (await sql`SELECT id FROM clienti ORDER BY id`).map((x: Riga) => x.id);
    expect(corpo.map((c) => c.id).sort((x: number, y: number) => x - y)).toEqual(ids);
  });

  it('R42 #24 PATCH con nome vuoto o di soli spazi, o con una fonte fuori elenco: 4xx e la scheda non cambia (risposta O64)', async () => {
    const [A] = await sql`INSERT INTO clienti (nome, telefono, fonte) VALUES (${uid('Lea Finta ')}, '061234567', 'diretto') RETURNING *`;
    sessione.valore = ADMIN;
    const prima = await fotografia();
    for (const body of [{ nome: '' }, { nome: '   ' }, { fonte: 'agenzia' }, { nome: '', telefono: '069999999' }]) {
      const r = await chiama(() =>
        modificaClienteRotta(richiesta(`${APP}/api/clienti/${A.id}`, { method: 'PATCH', body }), parametri({ id: String(A.id) }))
      );
      expect(e4xx(r), JSON.stringify(body)).toBe(true);
    }
    expect(await fotografia()).toEqual(prima);
    const [dopo] = await sql`SELECT nome, telefono, fonte FROM clienti WHERE id = ${A.id}`;
    expect(dopo).toEqual({ nome: A.nome, telefono: '061234567', fonte: 'diretto' });
  });

  it('R42 #25 POST con fonte stringa vuota: la scheda si crea senza fonte (risposta O65)', async () => {
    const nome = uid('Nina Finta ');
    const r = await crea({ nome, fonte: '' });
    expect(r?.status).toBe(200);
    const righe = await sql`SELECT fonte FROM clienti WHERE nome = ${nome}`;
    expect(righe.length).toBe(1);
    expect(righe[0].fonte).toBe(null);
  });

  it('R42 #26 link_email con spazi intorno collega i preventivi di quell\'indirizzo (risposta O66)', async () => {
    const indirizzo = `${uid('ada')}@esempio.test`;
    const p = await nuovoPreventivo(null, indirizzo);
    const r = await crea({ nome: uid('Ada Finta '), link_email: `  ${indirizzo} ` });
    expect(r?.status).toBe(200);
    const { id } = await r!.json();
    expect(await schedaDi(p.id)).toBe(id);
  });

  it('R42 #27 link_ids con un id che non esiste: si ignora, la scheda si crea e gli altri preventivi passano (risposta O65)', async () => {
    const p1 = await nuovoPreventivo(null);
    const p2 = await nuovoPreventivo(null);
    const nome = uid('Oreste Finto ');
    const r = await crea({ nome, link_ids: [p1.id, 987654321, p2.id] });
    expect(r?.status).toBe(200);
    const { id } = await r!.json();
    expect((await sql`SELECT COUNT(*)::int AS n FROM clienti WHERE nome = ${nome}`)[0].n).toBe(1);
    expect([await schedaDi(p1.id), await schedaDi(p2.id)]).toEqual([id, id]);
    expect((await sql`SELECT COUNT(*)::int AS n FROM preventivi WHERE id = 987654321`)[0].n).toBe(0);
  });

  it('R42 #36 POST /api/clienti con il nome e tutti i campi di testo: la risposta e la riga riletta hanno ognuno di quei valori, nessuno NULL (caso clienti 19)', async () => {
    const nome = uid('Zeno Finto ');
    const campi: Record<string, string> = {
      azienda: 'Zeno Finto Srl',
      email: `${uid('zeno')}@esempio.test`,
      telefono: '061234000',
      piva: '01234567890',
      codice_fiscale: 'ZNEFNT80A01H501Z',
      indirizzo: 'Via Inventata 9, Roma',
      pec: 'zeno@pec.esempio.test',
      codice_sdi: 'ABC1234',
      note: 'Nota della scheda',
    };
    const r = await crea({ nome, ...campi });
    expect(r?.status).toBe(200);
    const corpo = await r!.json();
    const righe = await sql`SELECT * FROM clienti WHERE nome = ${nome}`;
    expect(righe.length).toBe(1);
    expect(corpo.id).toBe(righe[0].id);
    expect(corpo.nome).toBe(nome);
    for (const [k, v] of Object.entries(campi)) {
      expect(corpo[k], `risposta ${k}`).toBe(v);
      expect(righe[0][k], `riga ${k}`).toBe(v);
    }
  });

  it('R42 #37 PATCH con il solo nome: il nome cambia, codice_fiscale, indirizzo, pec e codice_sdi restano uguali (caso clienti 20)', async () => {
    const [A] = await sql`INSERT INTO clienti (nome, codice_fiscale, indirizzo, pec, codice_sdi)
      VALUES (${uid('Ugo Finto ')}, 'GUOFNT70B02F205X', 'Via Finta 1, Milano', 'ugo@pec.esempio.test', 'XYZ7890') RETURNING *`;
    const nuovo = uid('Nome nuovo ');
    sessione.valore = ADMIN;
    const r = await chiama(() =>
      modificaClienteRotta(richiesta(`${APP}/api/clienti/${A.id}`, { method: 'PATCH', body: { nome: nuovo } }), parametri({ id: String(A.id) }))
    );
    expect(r?.status).toBe(200);
    const [dopo] = await sql`SELECT nome, codice_fiscale, indirizzo, pec, codice_sdi FROM clienti WHERE id = ${A.id}`;
    expect(dopo).toEqual({
      nome: nuovo,
      codice_fiscale: 'GUOFNT70B02F205X',
      indirizzo: 'Via Finta 1, Milano',
      pec: 'ugo@pec.esempio.test',
      codice_sdi: 'XYZ7890',
    });
  });
});
