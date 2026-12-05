// Nascosti · R43 · Canone dalla pagina del cliente: riporto ai limiti, durate che un calcolo decimale sbaglierebbe, fuori canone e collegamenti, completamento della richiesta, righe di un altro cliente (lavori, richieste), stati in fila senza email, 401, azioni sconosciute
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
async function nuovoCliente(conCanone = true) {
  const nome = uid('Cliente ');
  const [c] = await sql`INSERT INTO clienti (nome, email, portale_attivo) VALUES (${nome}, ${uid('cli') + '@esempio.test'}, true) RETURNING *`;
  if (conCanone) {
    await sql`INSERT INTO canoni (cliente_id, ore_mese, prezzo_mese, tariffa_extra, inizio, siti) VALUES (${c.id}, 10, 300, 50, '2027-01-01', ${['sito.esempio.test']})`;
  }
  return c as Riga;
}
async function azione(clienteId: number, body: Record<string, unknown>, admin = true) {
  sessione.valore = admin ? ADMIN : null;
  return chiama(() => canoneRotta(richiesta(`${APP}/api/clienti/${clienteId}/canone`, { method: 'POST', body }), parametri({ id: String(clienteId) })));
}
async function nuovaRichiesta(clienteId: number, testo = 'Aggiungere una pagina') {
  const [r] = await sql`INSERT INTO richieste (cliente_id, testo) VALUES (${clienteId}, ${testo}) RETURNING *`;
  return r as Riga;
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

describe('R43 · canone dalla pagina del cliente (casi nascosti)', () => {
  it('R43 #11 riporto_mesi ai limiti 0 e 12, fine e siti si salvano', async () => {
    const A = await nuovoCliente(false);
    const r = await azione(A.id, {
      azione: 'canone',
      ore_mese: 5,
      prezzo_mese: 250,
      tariffa_extra: 60,
      inizio: '2027-03-01',
      fine: '2027-12-31',
      riporto_mesi: 0,
      siti: ['a.esempio.test', 'b.esempio.test'],
    });
    expect(r?.status).toBe(200);
    const [c] = await sql`SELECT riporto_mesi, siti, to_char(fine, 'YYYY-MM-DD') AS fine FROM canoni WHERE cliente_id = ${A.id}`;
    expect(c).toEqual({ riporto_mesi: 0, siti: ['a.esempio.test', 'b.esempio.test'], fine: '2027-12-31' });

    const r2 = await azione(A.id, { azione: 'canone', ore_mese: 5, prezzo_mese: 250, tariffa_extra: 60, inizio: '2027-03-01', riporto_mesi: 12 });
    expect(r2?.status).toBe(200);
    const righe = await sql`SELECT riporto_mesi FROM canoni WHERE cliente_id = ${A.id}`;
    expect(righe.map((x: Riga) => x.riporto_mesi)).toEqual([12]);
  });

  it('R43 #12 durate che un calcolo decimale sbaglierebbe: 1:05 → 65, 0:01 → 1, 10:00 → 600, 3:59 → 239', async () => {
    const A = await nuovoCliente();
    const casi: [string, number][] = [
      ['1:05', 65],
      ['0:01', 1],
      ['10:00', 600],
      ['3:59', 239],
    ];
    for (const [ore, minuti] of casi) {
      const descrizione = uid('Durata ');
      const r = await azione(A.id, { azione: 'intervento', data: '2027-01-20', ore, descrizione });
      expect(r?.status, ore).toBe(200);
      expect((await sql`SELECT minuti FROM interventi WHERE descrizione = ${descrizione}`)[0].minuti).toBe(minuti);
    }
  });

  it('R43 #13 intervento fuori canone con sito, richiesto_da e lavoro collegato: tutto si salva', async () => {
    const A = await nuovoCliente();
    const [L] = await sql`INSERT INTO lavori (cliente_id, titolo) VALUES (${A.id}, 'Restyling') RETURNING *`;
    const descrizione = uid('Fuori canone ');
    const r = await azione(A.id, {
      azione: 'intervento',
      data: '2027-02-03',
      ore: '0:30',
      descrizione,
      sito: 'sito.esempio.test',
      richiesto_da: 'Ufficio finto',
      fuori_canone: true,
      lavoro_id: L.id,
    });
    expect(r?.status).toBe(200);
    const [i] = await sql`SELECT minuti, fuori_canone, sito, richiesto_da, lavoro_id, richiesta_id FROM interventi WHERE descrizione = ${descrizione}`;
    expect(i).toEqual({ minuti: 30, fuori_canone: true, sito: 'sito.esempio.test', richiesto_da: 'Ufficio finto', lavoro_id: L.id, richiesta_id: null });
  });

  it('R43 #14 intervento con richiesta_id: completa la richiesta solo con completa_richiesta vero', async () => {
    const A = await nuovoCliente();
    const R1 = await nuovaRichiesta(A.id, 'Prima richiesta');
    const R2 = await nuovaRichiesta(A.id, 'Seconda richiesta');
    const d1 = uid('Con completamento ');
    const d2 = uid('Senza completamento ');
    expect((await azione(A.id, { azione: 'intervento', data: '2027-01-21', ore: '1:00', descrizione: d1, richiesta_id: R1.id, completa_richiesta: true }))?.status).toBe(200);
    expect((await azione(A.id, { azione: 'intervento', data: '2027-01-21', ore: '1:00', descrizione: d2, richiesta_id: R2.id }))?.status).toBe(200);
    expect((await sql`SELECT stato FROM richieste WHERE id = ${R1.id}`)[0].stato).toBe('completata');
    expect((await sql`SELECT stato FROM richieste WHERE id = ${R2.id}`)[0].stato).toBe('nuova');
    expect((await sql`SELECT richiesta_id FROM interventi WHERE descrizione = ${d2}`)[0].richiesta_id).toBe(R2.id);
  });

  it('R43 #15 lavoro senza id e senza titolo (con o senza altri campi): rifiutato, nessun lavoro creato', async () => {
    const A = await nuovoCliente();
    const prima = await fotografia();
    for (const body of [{ azione: 'lavoro', stato: 'in_corso' }, { azione: 'lavoro', sito: 'sito.esempio.test', ore_stimate: 2 }]) {
      const r = await azione(A.id, body);
      expect(e4xx(r), JSON.stringify(body)).toBe(true);
    }
    expect(await fotografia()).toEqual(prima);
  });

  it('R43 #16 lavoro con l\'id di un lavoro di un altro cliente: 4xx e nulla cambia', async () => {
    const A = await nuovoCliente();
    const B = await nuovoCliente();
    const [LB] = await sql`INSERT INTO lavori (cliente_id, titolo, stato) VALUES (${B.id}, 'Lavoro di B', 'da_avviare') RETURNING *`;
    const prima = await fotografia();
    const r = await azione(A.id, { azione: 'lavoro', id: LB.id, titolo: 'Preso da A', stato: 'completato' });
    expect(e4xx(r)).toBe(true);
    expect(await fotografia()).toEqual(prima);
  });

  it('R43 #17 elimina_lavoro con il lavoro di un altro cliente: 4xx e il lavoro resta', async () => {
    const A = await nuovoCliente();
    const B = await nuovoCliente();
    const [LB] = await sql`INSERT INTO lavori (cliente_id, titolo) VALUES (${B.id}, 'Lavoro di B') RETURNING *`;
    const prima = await fotografia();
    const r = await azione(A.id, { azione: 'elimina_lavoro', id: LB.id });
    expect(e4xx(r)).toBe(true);
    expect(await fotografia()).toEqual(prima);
  });

  it('R43 #18 stima sulla richiesta di un altro cliente: 4xx, nulla cambia e nessuna email', async () => {
    const A = await nuovoCliente();
    const B = await nuovoCliente();
    const RB = await nuovaRichiesta(B.id);
    const prima = await fotografia();
    const r = await azione(A.id, { azione: 'stima', id: RB.id, ore_stimate: 2, risposta: 'Stima sbagliata' });
    expect(e4xx(r)).toBe(true);
    expect(await fotografia()).toEqual(prima);
    expect(email().length).toBe(0);
  });

  it('R43 #19 stato_richiesta sulla richiesta di un altro cliente: 4xx e nulla cambia', async () => {
    const A = await nuovoCliente();
    const B = await nuovoCliente();
    const RB = await nuovaRichiesta(B.id);
    const prima = await fotografia();
    const r = await azione(A.id, { azione: 'stato_richiesta', id: RB.id, stato: 'rifiutata' });
    expect(e4xx(r)).toBe(true);
    expect(await fotografia()).toEqual(prima);
    expect(email().length).toBe(0);
  });

  it('R43 #20 tutti gli stati della richiesta in fila: ognuno si salva e non parte nessuna email', async () => {
    const A = await nuovoCliente();
    const R = await nuovaRichiesta(A.id);
    for (const stato of ['stimata', 'approvata', 'rifiutata', 'completata', 'nuova']) {
      const r = await azione(A.id, { azione: 'stato_richiesta', id: R.id, stato });
      expect(r?.status, stato).toBe(200);
      expect((await sql`SELECT stato FROM richieste WHERE id = ${R.id}`)[0].stato).toBe(stato);
    }
    expect(email().length).toBe(0);
  });

  it('R43 #21 la stima va al cliente della scheda, non a Mauro né a un altro cliente', async () => {
    const A = await nuovoCliente();
    const B = await nuovoCliente();
    await nuovaRichiesta(B.id);
    const RA = await nuovaRichiesta(A.id);
    const r = await azione(A.id, { azione: 'stima', id: RA.id, ore_stimate: 1.5 });
    expect(r?.status).toBe(200);
    const inviate = email();
    expect(inviate.length).toBe(1);
    expect(inviate[0].to).toEqual([A.email]);
    const [dopo] = await sql`SELECT stato, ore_stimate FROM richieste WHERE id = ${RA.id}`;
    expect(dopo.stato).toBe('stimata');
    expect(Number(dopo.ore_stimate)).toBe(1.5);
  });

  it('R43 #22 elimina_intervento due volte: la seconda è rifiutata (id che non esiste più) e non cambia nulla', async () => {
    const A = await nuovoCliente();
    const [i] = await sql`INSERT INTO interventi (cliente_id, data, descrizione, minuti) VALUES (${A.id}, '2027-01-10', 'Doppio', 30) RETURNING *`;
    expect((await azione(A.id, { azione: 'elimina_intervento', id: i.id }))?.status).toBe(200);
    const prima = await fotografia();
    const r = await azione(A.id, { azione: 'elimina_intervento', id: i.id });
    expect(e4xx(r)).toBe(true);
    expect(await fotografia()).toEqual(prima);
  });

  it('R43 #23 senza sessione admin: ogni azione risponde 401, nulla cambia e nessuna email', async () => {
    const A = await nuovoCliente();
    const R = await nuovaRichiesta(A.id);
    const [i] = await sql`INSERT INTO interventi (cliente_id, data, descrizione, minuti) VALUES (${A.id}, '2027-01-10', 'Protetto', 30) RETURNING *`;
    const prima = await fotografia();
    const corpi: Record<string, unknown>[] = [
      { azione: 'canone', ore_mese: 1, prezzo_mese: 1, tariffa_extra: 1, inizio: '2027-01-01' },
      { azione: 'intervento', data: '2027-01-12', ore: '1:00', descrizione: 'Intruso' },
      { azione: 'elimina_intervento', id: i.id },
      { azione: 'lavoro', titolo: 'Intruso' },
      { azione: 'stima', id: R.id, ore_stimate: 2 },
      { azione: 'stato_richiesta', id: R.id, stato: 'approvata' },
    ];
    for (const body of corpi) {
      const r = await azione(A.id, body, false);
      expect(r?.status, String(body.azione)).toBe(401);
    }
    expect(await fotografia()).toEqual(prima);
    expect(email().length).toBe(0);
  });

  it('R43 #24 azione assente, in maiuscolo o simile a una vera: rifiutata, nulla cambia', async () => {
    const A = await nuovoCliente();
    const R = await nuovaRichiesta(A.id);
    const prima = await fotografia();
    const corpi: Record<string, unknown>[] = [
      { ore_mese: 3, prezzo_mese: 100, tariffa_extra: 40, inizio: '2027-01-01' },
      { azione: 'CANONE', ore_mese: 3, prezzo_mese: 100, tariffa_extra: 40, inizio: '2027-01-01' },
      { azione: 'elimina', id: R.id },
      { azione: 'richiesta', id: R.id, stato: 'approvata' },
      { azione: null },
    ];
    for (const body of corpi) {
      const r = await azione(A.id, body);
      expect(e4xx(r), JSON.stringify(body)).toBe(true);
    }
    expect(await fotografia()).toEqual(prima);
    expect(email().length).toBe(0);
  });

  it('R43 #25 il canone di un cliente non tocca quello di un altro', async () => {
    const A = await nuovoCliente();
    const B = await nuovoCliente(false);
    const canoneAPrima = await sql`SELECT * FROM canoni WHERE cliente_id = ${A.id}`;
    expect((await azione(B.id, { azione: 'canone', ore_mese: 3, prezzo_mese: 90, tariffa_extra: 30, inizio: '2027-04-01' }))?.status).toBe(200);
    expect(await sql`SELECT * FROM canoni WHERE cliente_id = ${A.id}`).toEqual(canoneAPrima);
    const righeB = await sql`SELECT ore_mese FROM canoni WHERE cliente_id = ${B.id}`;
    expect(righeB.map((x: Riga) => Number(x.ore_mese))).toEqual([3]);
  });

  it('R43 #26 intervento registrato sull\'URL di A appartiene ad A, non ad altri clienti', async () => {
    const A = await nuovoCliente();
    const B = await nuovoCliente();
    const descrizione = uid('Solo di A ');
    expect((await azione(A.id, { azione: 'intervento', data: '2027-01-25', ore: '0:15', descrizione }))?.status).toBe(200);
    const righe = await sql`SELECT cliente_id, minuti FROM interventi WHERE descrizione = ${descrizione}`;
    expect(righe.map((x: Riga) => [x.cliente_id, x.minuti])).toEqual([[A.id, 15]]);
    expect((await sql`SELECT COUNT(*)::int AS n FROM interventi WHERE cliente_id = ${B.id}`)[0].n).toBe(0);
  });

  it('R43 #29 stessi limiti degli strumenti (risposta O67): riporto 13 e −1, ore_mese 0, stato del lavoro o della richiesta fuori elenco, stima di 0 ore → 4xx, nulla cambia, nessuna email', async () => {
    const A = await nuovoCliente();
    const R = await nuovaRichiesta(A.id);
    const [L] = await sql`INSERT INTO lavori (cliente_id, titolo) VALUES (${A.id}, 'Lavoro dei limiti') RETURNING *`;
    const prima = await fotografia();
    const corpi: Record<string, unknown>[] = [
      { azione: 'canone', ore_mese: 10, prezzo_mese: 300, tariffa_extra: 50, inizio: '2027-01-01', riporto_mesi: 13 },
      { azione: 'canone', ore_mese: 10, prezzo_mese: 300, tariffa_extra: 50, inizio: '2027-01-01', riporto_mesi: -1 },
      { azione: 'canone', ore_mese: 0, prezzo_mese: 300, tariffa_extra: 50, inizio: '2027-01-01' },
      { azione: 'lavoro', id: L.id, titolo: 'Lavoro dei limiti', stato: 'chiuso' },
      { azione: 'lavoro', titolo: 'Lavoro nuovo', stato: 'COMPLETATO' },
      { azione: 'stima', id: R.id, ore_stimate: 0 },
      { azione: 'stato_richiesta', id: R.id, stato: 'chiusa' },
    ];
    for (const body of corpi) {
      const r = await azione(A.id, body);
      expect(e4xx(r), JSON.stringify(body)).toBe(true);
    }
    expect(await fotografia()).toEqual(prima);
    expect(email().length).toBe(0);
  });

  it('R43 #30 lavoro con titolo vuoto o di soli spazi, nuovo o esistente: 4xx, nulla cambia (risposta O60)', async () => {
    const A = await nuovoCliente();
    const [L] = await sql`INSERT INTO lavori (cliente_id, titolo) VALUES (${A.id}, 'Titolo da tenere') RETURNING *`;
    const prima = await fotografia();
    for (const titolo of ['', '   ', '\t']) {
      expect(e4xx(await azione(A.id, { azione: 'lavoro', titolo, stato: 'in_corso' })), JSON.stringify(titolo)).toBe(true);
      expect(e4xx(await azione(A.id, { azione: 'lavoro', id: L.id, titolo })), JSON.stringify(titolo)).toBe(true);
    }
    expect(await fotografia()).toEqual(prima);
  });

  it('R43 #31 stima su una richiesta approvata, rifiutata o completata: 4xx, nulla cambia; su una già stimata: ammessa con una nuova email (risposta O63)', async () => {
    const A = await nuovoCliente();
    for (const stato of ['approvata', 'rifiutata', 'completata']) {
      const R = await nuovaRichiesta(A.id, `Richiesta ${stato}`);
      await sql`UPDATE richieste SET stato = ${stato} WHERE id = ${R.id}`;
      const prima = await fotografia();
      expect(e4xx(await azione(A.id, { azione: 'stima', id: R.id, ore_stimate: 2 })), stato).toBe(true);
      expect(await fotografia()).toEqual(prima);
    }
    expect(email().length).toBe(0);

    const S = await nuovaRichiesta(A.id, 'Richiesta da stimare due volte');
    expect((await azione(A.id, { azione: 'stima', id: S.id, ore_stimate: 1 }))?.status).toBe(200);
    expect((await azione(A.id, { azione: 'stima', id: S.id, ore_stimate: 3, risposta: 'Rivista' }))?.status).toBe(200);
    const [dopo] = await sql`SELECT stato, ore_stimate::float AS ore, risposta FROM richieste WHERE id = ${S.id}`;
    expect(dopo).toEqual({ stato: 'stimata', ore: 3, risposta: 'Rivista' });
    expect(email().map((m) => m.to)).toEqual([[A.email], [A.email]]);
  });

  it('R43 #32 stima per una scheda senza email valida (NULL, vuota, di spazi): 200, richiesta stimata, nessuna email (risposta O61)', async () => {
    for (const vuota of [null, '', '   ']) {
      const A = await nuovoCliente();
      await sql`UPDATE clienti SET email = ${vuota} WHERE id = ${A.id}`;
      const R = await nuovaRichiesta(A.id);
      const r = await azione(A.id, { azione: 'stima', id: R.id, ore_stimate: 2 });
      expect(r?.status, JSON.stringify(vuota)).toBe(200);
      const [dopo] = await sql`SELECT stato, ore_stimate::float AS ore FROM richieste WHERE id = ${R.id}`;
      expect(dopo).toEqual({ stato: 'stimata', ore: 2 });
    }
    expect(email().length).toBe(0);
  });

  it('R43 #33 azione canone su un canone esistente senza riporto_mesi, siti e fine: restano com\'erano (risposta O53)', async () => {
    const A = await nuovoCliente(false);
    expect((await azione(A.id, {
      azione: 'canone', ore_mese: 5, prezzo_mese: 250, tariffa_extra: 60, inizio: '2027-03-01', fine: '2027-12-31', riporto_mesi: 4,
      siti: ['a.esempio.test', 'b.esempio.test'],
    }))?.status).toBe(200);
    expect((await azione(A.id, { azione: 'canone', ore_mese: 7, prezzo_mese: 280, tariffa_extra: 60, inizio: '2027-03-01' }))?.status).toBe(200);
    const righe = await sql`SELECT ore_mese::float AS ore_mese, riporto_mesi, siti, to_char(fine, 'YYYY-MM-DD') AS fine FROM canoni WHERE cliente_id = ${A.id}`;
    expect(righe).toEqual([{ ore_mese: 7, riporto_mesi: 4, siti: ['a.esempio.test', 'b.esempio.test'], fine: '2027-12-31' }]);
  });

  it('R43 #34 lavoro senza stato nasce «da_avviare»; portato a «completato» prende la data di oggi, riportato a «in_corso» la perde (risposta O60)', async () => {
    const A = await nuovoCliente();
    const titolo = uid('Lavoro dalla pagina ');
    expect((await azione(A.id, { azione: 'lavoro', titolo }))?.status).toBe(200);
    const [L] = await sql`SELECT id, stato, completato_il FROM lavori WHERE titolo = ${titolo}`;
    expect({ stato: L.stato, completato_il: L.completato_il }).toEqual({ stato: 'da_avviare', completato_il: null });

    const oggiRoma = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    expect((await azione(A.id, { azione: 'lavoro', id: L.id, titolo, stato: 'completato' }))?.status).toBe(200);
    const [fatto] = await sql`SELECT stato, to_char(completato_il, 'YYYY-MM-DD') AS completato_il FROM lavori WHERE id = ${L.id}`;
    expect(fatto.stato).toBe('completato');
    expect(fatto.completato_il).toBe(oggiRoma); // calendario di Roma (P14)

    expect((await azione(A.id, { azione: 'lavoro', id: L.id, titolo, stato: 'in_corso' }))?.status).toBe(200);
    const [riaperto] = await sql`SELECT stato, completato_il FROM lavori WHERE id = ${L.id}`;
    expect(riaperto).toEqual({ stato: 'in_corso', completato_il: null });
  });

  it('R43 #35 durate al bordo e scritte in modi diversi: \'0:59\' → 59, \'1,25\' → 75, \'2\' → 120 (risposta O68)', async () => {
    const A = await nuovoCliente();
    const casi: [string, number][] = [
      ['0:59', 59],
      ['1,25', 75],
      ['2', 120],
    ];
    for (const [ore, minuti] of casi) {
      const descrizione = uid('Bordo ');
      const r = await azione(A.id, { azione: 'intervento', data: '2027-01-22', ore, descrizione });
      expect(r?.status, ore).toBe(200);
      expect((await sql`SELECT minuti FROM interventi WHERE descrizione = ${descrizione}`).map((x: Riga) => x.minuti)).toEqual([minuti]);
    }
  });

  it('R43 #37 segni e minuti fuori da 0–59 (\'0:60\', \'2:99\', \'+1:00\', \'1:-30\', \'-0:30\'): 4xx, nessun intervento salvato (P17)', async () => {
    const A = await nuovoCliente();
    const prima = await fotografia();
    for (const ore of ['0:60', '2:99', '+1:00', '1:-30', '-0:30']) {
      const r = await azione(A.id, { azione: 'intervento', data: '2027-01-22', ore, descrizione: 'Durata non valida' });
      expect(e4xx(r), JSON.stringify(ore)).toBe(true);
    }
    expect(await fotografia()).toEqual(prima);
  });

  it('R43 #42 azione canone con note \'Nota canone\': la nota si salva in canoni.note (caso canone 23, imposta_canone ha note)', async () => {
    const A = await nuovoCliente(false);
    const r = await azione(A.id, { azione: 'canone', ore_mese: 10, prezzo_mese: 100, tariffa_extra: 50, inizio: '2027-01-01', note: 'Nota canone' });
    expect(r?.status).toBe(200);
    const righe = await sql`SELECT ore_mese::float AS ore_mese, prezzo_mese::float AS prezzo_mese, tariffa_extra::float AS tariffa_extra,
      to_char(inizio, 'YYYY-MM-DD') AS inizio, note FROM canoni WHERE cliente_id = ${A.id}`;
    expect(righe).toEqual([{ ore_mese: 10, prezzo_mese: 100, tariffa_extra: 50, inizio: '2027-01-01', note: 'Nota canone' }]);
  });

  it('R43 #43 canone esistente con fine 2027-12-31, rimandato con fine null: 200 e canoni.fine NULL, sempre una riga sola (caso canone 24)', async () => {
    const A = await nuovoCliente(false);
    const base = { azione: 'canone', ore_mese: 10, prezzo_mese: 100, tariffa_extra: 50, inizio: '2027-01-01' };
    expect((await azione(A.id, { ...base, fine: '2027-12-31' }))?.status).toBe(200);
    expect((await sql`SELECT to_char(fine, 'YYYY-MM-DD') AS fine FROM canoni WHERE cliente_id = ${A.id}`)[0].fine).toBe('2027-12-31');
    const r = await azione(A.id, { ...base, fine: null });
    expect(r?.status).toBe(200);
    const righe = await sql`SELECT fine FROM canoni WHERE cliente_id = ${A.id}`;
    expect(righe).toEqual([{ fine: null }]);
  });

  it('R43 #44 lavoro esistente portato a completato con completato_il 2027-02-01: la data è quella mandata, non oggi (caso canone 27)', async () => {
    const A = await nuovoCliente();
    const [L] = await sql`INSERT INTO lavori (cliente_id, titolo, stato) VALUES (${A.id}, 'Lavoro da chiudere', 'in_corso') RETURNING *`;
    const r = await azione(A.id, { azione: 'lavoro', id: L.id, stato: 'completato', completato_il: '2027-02-01' });
    expect(r?.status).toBe(200);
    const [dopo] = await sql`SELECT stato, titolo, to_char(completato_il, 'YYYY-MM-DD') AS completato_il FROM lavori WHERE id = ${L.id}`;
    expect(dopo).toEqual({ stato: 'completato', titolo: 'Lavoro da chiudere', completato_il: '2027-02-01' });
  });

  it('R43 #45 lavoro esistente con titolo «T», azione lavoro con id e stato in_corso senza titolo: 200, stato in_corso, titolo ancora «T» (caso canone 28, R39)', async () => {
    const A = await nuovoCliente();
    const [L] = await sql`INSERT INTO lavori (cliente_id, titolo, sito, stato) VALUES (${A.id}, 'T', 'sito.esempio.test', 'da_avviare') RETURNING *`;
    const r = await azione(A.id, { azione: 'lavoro', id: L.id, stato: 'in_corso' });
    expect(r?.status).toBe(200);
    const [dopo] = await sql`SELECT titolo, stato, sito, cliente_id FROM lavori WHERE id = ${L.id}`;
    expect(dopo).toEqual({ titolo: 'T', stato: 'in_corso', sito: 'sito.esempio.test', cliente_id: A.id });
  });

  it('R43 #46 lavoro collegato a P con sito e ore stimate: preventivo_id null scollega, sito null svuota il sito, ore_stimate null svuota le ore; ogni volta 200 e il resto resta (caso canone 29)', async () => {
    const A = await nuovoCliente();
    const P = await nuovoPreventivo(A.id);
    const [L] = await sql`INSERT INTO lavori (cliente_id, titolo, preventivo_id, sito, ore_stimate)
      VALUES (${A.id}, 'Lavoro da svuotare', ${P.id}, 'www.esempio.test', 6) RETURNING *`;
    const leggi = async () => (await sql`SELECT titolo, preventivo_id, sito, ore_stimate::float AS ore FROM lavori WHERE id = ${L.id}`)[0];

    expect((await azione(A.id, { azione: 'lavoro', id: L.id, preventivo_id: null }))?.status).toBe(200);
    expect(await leggi()).toEqual({ titolo: 'Lavoro da svuotare', preventivo_id: null, sito: 'www.esempio.test', ore: 6 });

    expect((await azione(A.id, { azione: 'lavoro', id: L.id, sito: null }))?.status).toBe(200);
    expect(await leggi()).toEqual({ titolo: 'Lavoro da svuotare', preventivo_id: null, sito: null, ore: 6 });

    expect((await azione(A.id, { azione: 'lavoro', id: L.id, ore_stimate: null }))?.status).toBe(200);
    expect(await leggi()).toEqual({ titolo: 'Lavoro da svuotare', preventivo_id: null, sito: null, ore: null });
  });

  it('R43 #47 intervento con ore numeriche 0.25 e 3, anche fuori canone: 15 e 180 minuti (S24)', async () => {
    const A = await nuovoCliente();
    const casi: [number, boolean, number][] = [
      [0.25, false, 15],
      [3, true, 180],
    ];
    for (const [ore, fuori_canone, minuti] of casi) {
      const descrizione = uid('Ore numeriche ');
      const r = await azione(A.id, { azione: 'intervento', data: '2027-01-19', ore, descrizione, fuori_canone });
      expect(r?.status, String(ore)).toBe(200);
      const righe = await sql`SELECT cliente_id, minuti, fuori_canone FROM interventi WHERE descrizione = ${descrizione}`;
      expect(righe).toEqual([{ cliente_id: A.id, minuti, fuori_canone }]);
    }
  });

  it('R43 #48 \'\' nei campi numerici facoltativi vale vuoto: lavoro nuovo con preventivo_id \'\' e ore_stimate \'\', intervento con richiesta_id \'\' e lavoro_id \'\' → 200 e colonne NULL (S26)', async () => {
    const A = await nuovoCliente();
    const titolo = uid('Lavoro senza numeri ');
    const r1 = await azione(A.id, { azione: 'lavoro', titolo, preventivo_id: '', ore_stimate: '' });
    expect(r1?.status).toBe(200);
    const lavori = await sql`SELECT cliente_id, preventivo_id, ore_stimate FROM lavori WHERE titolo = ${titolo}`;
    expect(lavori).toEqual([{ cliente_id: A.id, preventivo_id: null, ore_stimate: null }]);

    const descrizione = uid('Intervento senza legami ');
    const r2 = await azione(A.id, { azione: 'intervento', data: '2027-01-19', ore: '1:00', descrizione, richiesta_id: '', lavoro_id: '' });
    expect(r2?.status).toBe(200);
    const interventi = await sql`SELECT cliente_id, minuti, richiesta_id, lavoro_id FROM interventi WHERE descrizione = ${descrizione}`;
    expect(interventi).toEqual([{ cliente_id: A.id, minuti: 60, richiesta_id: null, lavoro_id: null }]);
  });
});
