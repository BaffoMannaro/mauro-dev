// Visibili · R43 · Canone dalla pagina del cliente (POST /api/clienti/[id]/canone): canone, interventi con durata ore:minuti, lavori, stima con email, stato della richiesta senza email, righe di altri clienti intoccabili, azione sconosciuta rifiutata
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
import { POST as canoneRotta } from '@/app/api/clienti/[id]/canone/route';
import { inserisciPreventivo } from '@/lib/preventivi';

type Riga = Record<string, any>;
const sql = dbSql as unknown as Sql;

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
    let body: unknown = init?.body;
    try {
      body = typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body;
    } catch {
      /* testo */
    }
    chiamate.push({ url, body });
    if (url.startsWith('https://api.resend.com/')) return Response.json({ id: `em_${chiamate.length}` });
    if (url.startsWith('https://api.pdfshift.io/')) return new Response(new Uint8Array([37, 80, 68, 70]), { status: 200 });
    return new Response('non trovato', { status: 404 });
  };
  return { f, chiamate };
}
let rete = fetchFinto();
const email = () =>
  rete.chiamate
    .filter((c) => c.url === 'https://api.resend.com/emails')
    .map((c) => c.body as { from: string; to: string[]; subject: string; html: string; text: string; reply_to?: string });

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
    canoni: await sql`SELECT * FROM canoni ORDER BY id`,
    interventi: await sql`SELECT * FROM interventi ORDER BY id`,
    lavori: await sql`SELECT * FROM lavori ORDER BY id`,
    richieste: await sql`SELECT * FROM richieste ORDER BY id`,
  };
}
/** Cliente con un canone già attivo (10 ore al mese da gennaio 2027). */
async function nuovoCliente() {
  const nome = uid('Cliente ');
  const [c] = await sql`INSERT INTO clienti (nome, email, portale_attivo) VALUES (${nome}, ${uid('cli') + '@esempio.test'}, true) RETURNING *`;
  await sql`INSERT INTO canoni (cliente_id, ore_mese, prezzo_mese, tariffa_extra, inizio, siti) VALUES (${c.id}, 10, 300, 50, '2027-01-01', ${['sito.esempio.test']})`;
  return c as Riga;
}
async function azione(clienteId: number, body: Record<string, unknown>) {
  sessione.valore = ADMIN;
  return chiama(() => canoneRotta(richiesta(`${APP}/api/clienti/${clienteId}/canone`, { method: 'POST', body }), parametri({ id: String(clienteId) })));
}
/** Preventivo della scheda, per collegarci un lavoro. */
async function nuovoPreventivo(clienteId: number) {
  const p = (await inserisciPreventivo({
    cliente: { nome: 'Cliente Finto', email: `${uid('prev')}@esempio.test` },
    oggetto: uid('Lavoro di prova '),
    voci: [{ descrizione: 'Sviluppo', quantita: 1, prezzo: 1000 }],
    scadenza: new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10),
  })) as Riga;
  await sql`UPDATE preventivi SET cliente_id = ${clienteId} WHERE id = ${p.id}`;
  return p;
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

describe('R43 · canone dalla pagina del cliente', () => {
  it('R43 #1 azione canone su un cliente senza canone: lo crea con i valori passati e riporto 1', async () => {
    const [c] = await sql`INSERT INTO clienti (nome, email) VALUES (${uid('Senza Canone ')}, 'senza.canone@esempio.test') RETURNING *`;
    const r = await azione(c.id, { azione: 'canone', ore_mese: 8, prezzo_mese: 320, tariffa_extra: 45, inizio: '2027-02-01', siti: ['uno.esempio.test'] });
    expect(r?.status).toBe(200);
    expect(await r!.json()).toEqual({ ok: true });
    const righe = await sql`SELECT ore_mese, prezzo_mese, tariffa_extra, to_char(inizio, 'YYYY-MM-DD') AS inizio, riporto_mesi, siti FROM canoni WHERE cliente_id = ${c.id}`;
    expect(righe.length).toBe(1);
    expect(Number(righe[0].ore_mese)).toBe(8);
    expect(Number(righe[0].prezzo_mese)).toBe(320);
    expect(Number(righe[0].tariffa_extra)).toBe(45);
    expect(righe[0].inizio).toBe('2027-02-01');
    expect(righe[0].riporto_mesi).toBe(1);
    expect(righe[0].siti).toEqual(['uno.esempio.test']);
  });

  it('R43 #2 azione canone su un cliente che ha già il canone: lo modifica, mai un secondo canone', async () => {
    const A = await nuovoCliente();
    const r = await azione(A.id, { azione: 'canone', ore_mese: 12, prezzo_mese: 360, tariffa_extra: 55, inizio: '2027-01-01' });
    expect(r?.status).toBe(200);
    const righe = await sql`SELECT ore_mese, prezzo_mese, tariffa_extra FROM canoni WHERE cliente_id = ${A.id}`;
    expect(righe.length).toBe(1);
    expect([Number(righe[0].ore_mese), Number(righe[0].prezzo_mese), Number(righe[0].tariffa_extra)]).toEqual([12, 360, 55]);
  });

  it('R43 #3 intervento: la durata ore:minuti diventa minuti (1:30 → 90, 0:45 → 45, 2:00 → 120)', async () => {
    const A = await nuovoCliente();
    const casi: [string, number][] = [
      ['1:30', 90],
      ['0:45', 45],
      ['2:00', 120],
    ];
    for (const [ore, minuti] of casi) {
      const descrizione = uid('Intervento ');
      const r = await azione(A.id, { azione: 'intervento', data: '2027-01-15', ore, descrizione });
      expect(r?.status, ore).toBe(200);
      const righe = await sql`SELECT cliente_id, minuti, fuori_canone, to_char(data, 'YYYY-MM-DD') AS data FROM interventi WHERE descrizione = ${descrizione}`;
      expect(righe.length).toBe(1);
      expect(righe[0]).toEqual({ cliente_id: A.id, minuti, fuori_canone: false, data: '2027-01-15' });
    }
  });

  it('R43 #4 elimina_intervento toglie l\'intervento del cliente', async () => {
    const A = await nuovoCliente();
    const [i] = await sql`INSERT INTO interventi (cliente_id, data, descrizione, minuti) VALUES (${A.id}, '2027-01-10', 'Backup', 30) RETURNING *`;
    const [resta] = await sql`INSERT INTO interventi (cliente_id, data, descrizione, minuti) VALUES (${A.id}, '2027-01-11', 'Aggiornamento', 60) RETURNING *`;
    const r = await azione(A.id, { azione: 'elimina_intervento', id: i.id });
    expect(r?.status).toBe(200);
    expect((await sql`SELECT id FROM interventi WHERE cliente_id = ${A.id} ORDER BY id`).map((x: Riga) => x.id)).toEqual([resta.id]);
  });

  it('R43 #5 lavoro: senza id lo crea; con id cambia solo i campi passati', async () => {
    const A = await nuovoCliente();
    const titolo = uid('Pagina servizi ');
    const r = await azione(A.id, { azione: 'lavoro', titolo, stato: 'in_corso', ore_stimate: 4 });
    expect(r?.status).toBe(200);
    const creati = await sql`SELECT * FROM lavori WHERE titolo = ${titolo}`;
    expect(creati.length).toBe(1);
    expect(creati[0].cliente_id).toBe(A.id);
    expect(creati[0].stato).toBe('in_corso');
    expect(Number(creati[0].ore_stimate)).toBe(4);

    const [L] = await sql`INSERT INTO lavori (cliente_id, titolo, sito, note, stato) VALUES (${A.id}, 'Vecchio titolo', 'vecchio.esempio.test', 'nota da tenere', 'da_avviare') RETURNING *`;
    const r2 = await azione(A.id, { azione: 'lavoro', id: L.id, titolo: 'Nuovo titolo', stato: 'attesa_cliente' });
    expect(r2?.status).toBe(200);
    const [dopo] = await sql`SELECT titolo, sito, note, stato, cliente_id FROM lavori WHERE id = ${L.id}`;
    expect(dopo).toEqual({ titolo: 'Nuovo titolo', sito: 'vecchio.esempio.test', note: 'nota da tenere', stato: 'attesa_cliente', cliente_id: A.id });
  });

  it('R43 #6 elimina_lavoro toglie il lavoro del cliente', async () => {
    const A = await nuovoCliente();
    const [L] = await sql`INSERT INTO lavori (cliente_id, titolo) VALUES (${A.id}, 'Da togliere') RETURNING *`;
    const r = await azione(A.id, { azione: 'elimina_lavoro', id: L.id });
    expect(r?.status).toBe(200);
    expect((await sql`SELECT COUNT(*)::int AS n FROM lavori WHERE id = ${L.id}`)[0].n).toBe(0);
  });

  it('R43 #7 stima: la richiesta diventa stimata con ore e risposta, e parte una sola email, all\'email della scheda', async () => {
    const A = await nuovoCliente();
    const [R] = await sql`INSERT INTO richieste (cliente_id, testo) VALUES (${A.id}, 'Aggiungere una pagina') RETURNING *`;
    const r = await azione(A.id, { azione: 'stima', id: R.id, ore_stimate: 3, risposta: 'Fattibile in settimana', consegna_prevista: '2027-01-20' });
    expect(r?.status).toBe(200);
    const [dopo] = await sql`SELECT stato, ore_stimate, risposta, to_char(consegna_prevista, 'YYYY-MM-DD') AS consegna FROM richieste WHERE id = ${R.id}`;
    expect(dopo.stato).toBe('stimata');
    expect(Number(dopo.ore_stimate)).toBe(3);
    expect(dopo.risposta).toBe('Fattibile in settimana');
    expect(dopo.consegna).toBe('2027-01-20');
    expect(email().map((m) => m.to)).toEqual([[A.email]]);
  });

  it('R43 #8 stato_richiesta: imposta lo stato e non manda email', async () => {
    const A = await nuovoCliente();
    const [R] = await sql`INSERT INTO richieste (cliente_id, testo) VALUES (${A.id}, 'Cambiare il logo') RETURNING *`;
    const r = await azione(A.id, { azione: 'stato_richiesta', id: R.id, stato: 'approvata' });
    expect(r?.status).toBe(200);
    expect((await sql`SELECT stato FROM richieste WHERE id = ${R.id}`)[0].stato).toBe('approvata');
    expect(email().length).toBe(0);
  });

  it('R43 #9 elimina_intervento con l\'intervento di un altro cliente: 4xx e nulla cambia, né su A né su B', async () => {
    const A = await nuovoCliente();
    const B = await nuovoCliente();
    const [iB] = await sql`INSERT INTO interventi (cliente_id, data, descrizione, minuti) VALUES (${B.id}, '2027-01-10', 'Intervento di B', 30) RETURNING *`;
    await sql`INSERT INTO interventi (cliente_id, data, descrizione, minuti) VALUES (${A.id}, '2027-01-10', 'Intervento di A', 30)`;
    const prima = await fotografia();
    const r = await azione(A.id, { azione: 'elimina_intervento', id: iB.id });
    expect(e4xx(r)).toBe(true);
    expect(await fotografia()).toEqual(prima);
  });

  it('R43 #10 un\'azione che non è nell\'elenco è rifiutata e non cambia nulla', async () => {
    const A = await nuovoCliente();
    const prima = await fotografia();
    const r = await azione(A.id, { azione: 'cancella_tutto', id: A.id });
    expect(e4xx(r)).toBe(true);
    expect(await fotografia()).toEqual(prima);
    expect(email().length).toBe(0);
  });

  it('R43 #27 altre durate ammesse (risposta O68): \'1,5\' vale 1,5 ore (90 minuti), \'90\' senza i due punti vale 90 ore (5400 minuti)', async () => {
    const A = await nuovoCliente();
    const casi: [string, number][] = [
      ['1,5', 90],
      ['90', 5400],
    ];
    for (const [ore, minuti] of casi) {
      const descrizione = uid('Durata ');
      const r = await azione(A.id, { azione: 'intervento', data: '2027-01-16', ore, descrizione });
      expect(r?.status, ore).toBe(200);
      const righe = await sql`SELECT minuti FROM interventi WHERE descrizione = ${descrizione}`;
      expect({ ore, minuti: righe.map((x: Riga) => x.minuti) }).toEqual({ ore, minuti: [minuti] });
    }
  });

  it('R43 #28 durate non valide (\'abc\', \'1:75\', \'0:00\', \'\'): rifiutate con 4xx, nessun intervento salvato (risposta O68)', async () => {
    const A = await nuovoCliente();
    const prima = await fotografia();
    for (const ore of ['abc', '1:75', '0:00', '']) {
      const r = await azione(A.id, { azione: 'intervento', data: '2027-01-16', ore, descrizione: 'Durata non valida' });
      expect(e4xx(r), JSON.stringify(ore)).toBe(true);
    }
    expect(await fotografia()).toEqual(prima);
  });

  it('R43 #36 minuti da 0 a 59 e niente segni (P17): \'1:60\' e \'-1:00\' rifiutati con 4xx, nessun intervento salvato', async () => {
    const A = await nuovoCliente();
    const prima = await fotografia();
    for (const ore of ['1:60', '-1:00']) {
      const r = await azione(A.id, { azione: 'intervento', data: '2027-01-16', ore, descrizione: 'Durata non valida' });
      expect(e4xx(r), JSON.stringify(ore)).toBe(true);
    }
    expect(await fotografia()).toEqual(prima);
  });

  it('R43 #38 stima con ore_stimate \'1:30\' (testo): 200, richiesta stimata con 1,5 ore e una email; su un\'altra richiesta ore_stimate 2 (numero): 2 ore (caso canone 25, R40)', async () => {
    const A = await nuovoCliente();
    const [R1] = await sql`INSERT INTO richieste (cliente_id, testo) VALUES (${A.id}, 'Pagina contatti') RETURNING *`;
    const r1 = await azione(A.id, { azione: 'stima', id: R1.id, ore_stimate: '1:30' });
    expect(r1?.status).toBe(200);
    const [d1] = await sql`SELECT stato, ore_stimate::float AS ore FROM richieste WHERE id = ${R1.id}`;
    expect(d1).toEqual({ stato: 'stimata', ore: 1.5 });
    expect(email().map((m) => m.to)).toEqual([[A.email]]);

    const [R2] = await sql`INSERT INTO richieste (cliente_id, testo) VALUES (${A.id}, 'Pagina servizi') RETURNING *`;
    const r2 = await azione(A.id, { azione: 'stima', id: R2.id, ore_stimate: 2 });
    expect(r2?.status).toBe(200);
    const [d2] = await sql`SELECT stato, ore_stimate::float AS ore FROM richieste WHERE id = ${R2.id}`;
    expect(d2).toEqual({ stato: 'stimata', ore: 2 });
    expect(email().map((m) => m.to)).toEqual([[A.email], [A.email]]);
  });

  it('R43 #39 lavoro nuovo con titolo, sito, inizio, consegna_prevista, attesa_cliente, note e preventivo_id: ogni campo è nella riga del lavoro (caso canone 26)', async () => {
    const A = await nuovoCliente();
    const P = await nuovoPreventivo(A.id);
    const titolo = uid('T ');
    const r = await azione(A.id, {
      azione: 'lavoro',
      titolo,
      sito: 'www.esempio.test',
      inizio: '2027-02-01',
      consegna_prevista: '2027-02-20',
      attesa_cliente: 'testi',
      note: 'n',
      preventivo_id: P.id,
    });
    expect(r?.status).toBe(200);
    const righe = await sql`SELECT cliente_id, titolo, sito, to_char(inizio, 'YYYY-MM-DD') AS inizio,
      to_char(consegna_prevista, 'YYYY-MM-DD') AS consegna_prevista, attesa_cliente, note, preventivo_id FROM lavori WHERE titolo = ${titolo}`;
    expect(righe).toEqual([
      { cliente_id: A.id, titolo, sito: 'www.esempio.test', inizio: '2027-02-01', consegna_prevista: '2027-02-20', attesa_cliente: 'testi', note: 'n', preventivo_id: P.id },
    ]);
  });

  it('R43 #40 intervento con ore come numero, come lo strumento: 2 → 120 minuti, 1.5 → 90 minuti (S24)', async () => {
    const A = await nuovoCliente();
    const casi: [number, number][] = [
      [2, 120],
      [1.5, 90],
    ];
    for (const [ore, minuti] of casi) {
      const descrizione = uid('Ore numeriche ');
      const r = await azione(A.id, { azione: 'intervento', data: '2027-01-18', ore, descrizione });
      expect(r?.status, String(ore)).toBe(200);
      const righe = await sql`SELECT cliente_id, minuti FROM interventi WHERE descrizione = ${descrizione}`;
      expect(righe).toEqual([{ cliente_id: A.id, minuti }]);
    }
  });

  it('R43 #41 lavoro esistente con preventivo_id \'\' e poi ore_stimate \'\': 200, valgono come null, il collegamento e le ore stimate si svuotano (S26)', async () => {
    const A = await nuovoCliente();
    const P = await nuovoPreventivo(A.id);
    const [L] = await sql`INSERT INTO lavori (cliente_id, titolo, preventivo_id, ore_stimate) VALUES (${A.id}, 'Lavoro collegato', ${P.id}, 4) RETURNING *`;
    const r1 = await azione(A.id, { azione: 'lavoro', id: L.id, titolo: 'Lavoro collegato', preventivo_id: '' });
    expect(r1?.status).toBe(200);
    const [d1] = await sql`SELECT preventivo_id, ore_stimate::float AS ore, titolo FROM lavori WHERE id = ${L.id}`;
    expect(d1).toEqual({ preventivo_id: null, ore: 4, titolo: 'Lavoro collegato' });

    const r2 = await azione(A.id, { azione: 'lavoro', id: L.id, titolo: 'Lavoro collegato', ore_stimate: '' });
    expect(r2?.status).toBe(200);
    const [d2] = await sql`SELECT preventivo_id, ore_stimate, titolo FROM lavori WHERE id = ${L.id}`;
    expect(d2).toEqual({ preventivo_id: null, ore_stimate: null, titolo: 'Lavoro collegato' });
  });
});
