// Visibili · R48 · Scacchi, casi principali: impostazioni, partite (crea, doppione, filtro esito, lettura, colore, review, cancellazione), import da chess.com, drill, finali, puzzle, missioni; senza admin 401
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
import { GET as leggiImpostazioni, POST as salvaImpostazioni } from '@/app/api/scacchi/impostazioni/route';
import { GET as elencoPartite, POST as creaPartita } from '@/app/api/scacchi/partite/route';
import { GET as leggiPartita, PATCH as modificaPartita, DELETE as eliminaPartita } from '@/app/api/scacchi/partite/[id]/route';
import { POST as importa } from '@/app/api/scacchi/importa/route';
import { POST as drill } from '@/app/api/scacchi/drill/route';
import { POST as finali } from '@/app/api/scacchi/finali/route';
import { POST as puzzle } from '@/app/api/scacchi/puzzle/route';
import { POST as missioni } from '@/app/api/scacchi/missioni/route';

type Riga = Record<string, any>;
const sql = dbSql as unknown as Sql;

// ── Aiuti ──
const APP = 'https://app.esempio.test';
const ADMIN = { user: { email: 'admin@esempio.test' }, expires: '2099-01-01T00:00:00.000Z' };
const finisci = async () => {
  while (pendenti.length) await pendenti.shift();
};
let contatore = 0;
const uid = (p: string) => `${p}${++contatore}${Math.random().toString(36).slice(2, 7)}`;

// chess.com finto (contratto §7 D.3)
const CHESS_ARCHIVIO = 'https://api.chess.com/pub/player/giocatorefinto/games/2026/11';
const URL_PARTITA_CHESS = 'https://www.chess.com/game/live/1000000001';
const PGN_FINTO = `[Event "Live Chess"]\n[Site "Chess.com"]\n[Date "2026.11.20"]\n[White "giocatorefinto"]\n[Black "avversariofinto"]\n[Result "1-0"]\n[WhiteElo "1200"]\n[BlackElo "1180"]\n[TimeControl "600"]\n[ECO "C50"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. c3 Nf6 5. d3 d6 1-0`;

function fetchFinto() {
  const chiamate: { url: string; body: unknown }[] = [];
  const f = async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    chiamate.push({ url, body: init?.body });
    if (url.endsWith('/games/archives')) return Response.json({ archives: [CHESS_ARCHIVIO] });
    if (url === CHESS_ARCHIVIO)
      return Response.json({
        games: [
          {
            url: URL_PARTITA_CHESS,
            pgn: PGN_FINTO,
            time_class: 'rapid',
            rules: 'chess',
            end_time: Math.floor(Date.now() / 1000) - 86400,
            white: { username: 'giocatorefinto' },
            black: { username: 'avversariofinto' },
          },
        ],
      });
    return new Response('non trovato', { status: 404 });
  };
  return { f, chiamate };
}
let rete = fetchFinto();

function richiesta(url: string, { method = 'GET', body }: { method?: string; body?: unknown } = {}) {
  const h: Record<string, string> = { 'user-agent': 'Mozilla/5.0 (Macintosh) Chrome/130', host: new URL(url).host };
  if (body !== undefined) h['content-type'] = 'application/json';
  return new NextRequest(url, { method, headers: h, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
}
const parametri = <T extends Record<string, string>>(p: T) => ({ params: Promise.resolve(p) });
async function chiama(f: () => Promise<Response>) {
  const r = await f().catch(() => null);
  await finisci();
  return r;
}

/** PGN valido con giocatori scelti dal test (5 mosse per lato). */
const pgnDi = (bianco: string, nero: string, risultato = '1-0') =>
  `[Event "Partita di prova"]\n[Site "Prova"]\n[Date "2026.11.20"]\n[White "${bianco}"]\n[Black "${nero}"]\n[Result "${risultato}"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. c3 Nf6 5. d3 d6 ${risultato}`;

async function nuovaPartita(bianco = uid('Bianco'), nero = uid('Nero'), risultato = '1-0') {
  const pgn = pgnDi(bianco, nero, risultato);
  const r = await chiama(() => creaPartita(richiesta(`${APP}/api/scacchi/partite`, { method: 'POST', body: { pgn } })));
  expect(r?.status).toBe(200);
  const corpo = (await r!.json()) as { id: number };
  return { id: corpo.id, pgn, bianco, nero };
}
const partita = async (id: number) => (await sql`SELECT * FROM scacchi_partite WHERE id = ${id}`)[0] as Riga | undefined;

async function fotografiaScacchi() {
  return {
    partite: await sql`SELECT * FROM scacchi_partite ORDER BY id`,
    commenti: await sql`SELECT * FROM scacchi_commenti ORDER BY id`,
    missioni: await sql`SELECT * FROM scacchi_missioni ORDER BY id`,
    drill: await sql`SELECT * FROM scacchi_drill ORDER BY linea_id`,
    puzzle: await sql`SELECT * FROM scacchi_puzzle ORDER BY id`,
    finali: await sql`SELECT * FROM scacchi_finali ORDER BY finale_id`,
    allenamento: await sql`SELECT * FROM scacchi_allenamento_log ORDER BY id`,
    impostazioni: await sql`SELECT * FROM impostazioni ORDER BY chiave`,
  };
}

// ── Aiuti per i rifiuti (R41 negli scacchi) ──
type Gestore = (req: NextRequest) => Promise<Response>;
const inviaA = (gestore: unknown, percorso: string, body: unknown) =>
  chiama(() => (gestore as Gestore)(richiesta(`${APP}${percorso}`, { method: 'POST', body })));
const patchPartita = (id: number, body: unknown) =>
  chiama(() => modificaPartita(richiesta(`${APP}/api/scacchi/partite/${id}`, { method: 'PATCH', body }), parametri({ id: String(id) })));
const salvaImp = (body: unknown) => inviaA(salvaImpostazioni, '/api/scacchi/impostazioni', body);
/** Rifiuto: 4xx (non un'eccezione) e corpo { error: string }. */
async function rifiutata(r: Response | null, etichetta: string) {
  expect(r, etichetta).not.toBeNull();
  expect(r!.status, etichetta).toBeGreaterThanOrEqual(400);
  expect(r!.status, etichetta).toBeLessThan(500);
  const corpo = (await r!.json().catch(() => null)) as Riga | null;
  expect(typeof corpo?.error, etichetta).toBe('string');
}
const chiamateChess = () => rete.chiamate.map((c) => c.url).filter((u) => u.includes('chess.com'));
function formaEsitoImport(e: Riga) {
  expect(typeof e.importate).toBe('number');
  expect(typeof e.gia_presenti).toBe('number');
  expect(typeof e.scartate).toBe('number');
  expect(Array.isArray(e.mesi)).toBe(true);
}
async function nuovoPuzzle() {
  const [pa] = await sql`INSERT INTO scacchi_partite (fonte, pgn, bianco, nero, mosse) VALUES ('pgn', ${pgnDi(uid('B'), uid('N'))}, 'Puzzle B', 'Puzzle N', 10) RETURNING id`;
  const [pz] = await sql`INSERT INTO scacchi_puzzle (partita_id, ply, fen, colore, soluzione, soluzione_san, giocata_san, tema, perdita)
    VALUES (${pa.id}, 6, 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3', 'b', 'g8f6', 'Nf6', 'Bc5', 'sviluppo', 0.2) RETURNING *`;
  return pz as Riga;
}

const CLASSI = ['libro', 'brillante', 'ottima', 'migliore', 'eccellente', 'buona', 'imprecisione', 'errore', 'grave', 'mancata'];
const zeri = () => Object.fromEntries(CLASSI.map((c) => [c, 0])) as Record<string, number>;
const REVIEW = {
  versione: 1,
  mosse: [
    {
      ply: 1,
      colore: 'w',
      san: 'e4',
      uci: 'e2e4',
      fenPrima: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
      fenDopo: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
      evalPrima: { cp: 20, mate: null },
      evalDopo: { cp: 25, mate: null },
      migliore: 'e2e4',
      migliorSan: 'e4',
      pvMigliore: ['e2e4'],
      classificazione: 'libro',
      perdita: 0,
      accuratezza: 100,
    },
  ],
  accuratezza: { w: 100, b: null },
  conteggi: { w: { ...zeri(), libro: 1 }, b: zeri() },
};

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
  sessione.valore = ADMIN;
  rete = fetchFinto();
  vi.stubGlobal('fetch', rete.f);
});
afterEach(async () => {
  await finisci();
});

describe('R48 · scacchi: casi principali', () => {
  it('R48 #1 POST /api/scacchi/impostazioni salva username e pezzi; GET li restituisce', async () => {
    const r = await chiama(() => salvaImpostazioni(richiesta(`${APP}/api/scacchi/impostazioni`, { method: 'POST', body: { username: 'GiocatoreFinto', pezzi: 'fresca' } })));
    expect(r?.status).toBe(200);
    const salvate = (await r!.json()) as Riga;
    expect(salvate.pezzi).toBe('fresca');
    expect(String(salvate.username).toLowerCase()).toBe('giocatorefinto');
    const g = await chiama(() => leggiImpostazioni());
    expect(g?.status).toBe(200);
    const lette = (await g!.json()) as Riga;
    expect(lette.pezzi).toBe('fresca');
    expect(lette.username).toBe(salvate.username);
  });

  it('R48 #2 POST /api/scacchi/partite con un PGN valido crea la partita con bianco, nero, risultato e mosse dal PGN', async () => {
    const bianco = uid('Bianco');
    const nero = uid('Nero');
    const p = await nuovaPartita(bianco, nero, '0-1');
    expect(Number.isInteger(p.id)).toBe(true);
    const riga = await partita(p.id);
    expect(riga?.bianco).toBe(bianco);
    expect(riga?.nero).toBe(nero);
    expect(riga?.risultato).toBe('0-1');
    // 5 mosse per lato: 5 mosse o 10 semimosse (risposta O78), mai 0
    expect([5, 10]).toContain(riga?.mosse);
  });

  it('R48 #3 la stessa partita mandata due volte non crea un doppione', async () => {
    const bianco = uid('Doppio');
    const p = await nuovaPartita(bianco, uid('Nero'));
    await chiama(() => creaPartita(richiesta(`${APP}/api/scacchi/partite`, { method: 'POST', body: { pgn: p.pgn } })));
    const righe = await sql`SELECT id FROM scacchi_partite WHERE bianco = ${bianco}`;
    expect(righe.length).toBe(1);
    expect(righe[0].id).toBe(p.id);
  });

  it('R48 #4 GET /api/scacchi/partite elenca le partite; il filtro esito tiene solo quell\'esito', async () => {
    const vinta = await nuovaPartita();
    const persa = await nuovaPartita();
    await sql`UPDATE scacchi_partite SET esito_mio = 'vinta' WHERE id = ${vinta.id}`;
    await sql`UPDATE scacchi_partite SET esito_mio = 'persa' WHERE id = ${persa.id}`;
    const tutte = await chiama(() => elencoPartite(richiesta(`${APP}/api/scacchi/partite?limite=200`)));
    expect(tutte?.status).toBe(200);
    const idTutte = ((await tutte!.json()) as { partite: Riga[] }).partite.map((x) => x.id);
    expect(idTutte).toContain(vinta.id);
    expect(idTutte).toContain(persa.id);
    const r = await chiama(() => elencoPartite(richiesta(`${APP}/api/scacchi/partite?esito=vinta&limite=200`)));
    expect(r?.status).toBe(200);
    const filtrate = ((await r!.json()) as { partite: Riga[] }).partite;
    expect(filtrate.map((x) => x.id)).toContain(vinta.id);
    expect(filtrate.map((x) => x.id)).not.toContain(persa.id);
    expect(filtrate.every((x) => x.esito_mio === 'vinta')).toBe(true);
  });

  it('R48 #5 GET /api/scacchi/partite/[id] restituisce la partita con il PGN', async () => {
    const p = await nuovaPartita();
    const r = await chiama(() => leggiPartita(richiesta(`${APP}/api/scacchi/partite/${p.id}`), parametri({ id: String(p.id) })));
    expect(r?.status).toBe(200);
    const c = (await r!.json()) as Riga;
    expect(c.id).toBe(p.id);
    expect(c.bianco).toBe(p.bianco);
    expect(c.nero).toBe(p.nero);
    expect(String(c.pgn)).toContain(`[White "${p.bianco}"]`);
    expect(String(c.pgn)).toContain('1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. c3 Nf6 5. d3 d6');
  });

  it('R48 #6 PATCH /api/scacchi/partite/[id] con colore lo salva', async () => {
    const p = await nuovaPartita();
    const r = await chiama(() => modificaPartita(richiesta(`${APP}/api/scacchi/partite/${p.id}`, { method: 'PATCH', body: { colore: 'b' } }), parametri({ id: String(p.id) })));
    expect(r?.status).toBe(200);
    expect(await r!.json()).toEqual({ ok: true });
    expect((await partita(p.id))?.colore_mio).toBe('b');
  });

  it('R48 #7 PATCH con review: la partita risulta analizzata', async () => {
    const p = await nuovaPartita();
    const prima = await chiama(() => leggiPartita(richiesta(`${APP}/api/scacchi/partite/${p.id}`), parametri({ id: String(p.id) })));
    expect(((await prima!.json()) as Riga).analizzata).toBe(false);
    const r = await chiama(() => modificaPartita(richiesta(`${APP}/api/scacchi/partite/${p.id}`, { method: 'PATCH', body: { review: REVIEW } }), parametri({ id: String(p.id) })));
    expect(r?.status).toBe(200);
    const dopo = await chiama(() => leggiPartita(richiesta(`${APP}/api/scacchi/partite/${p.id}`), parametri({ id: String(p.id) })));
    const c = (await dopo!.json()) as Riga;
    expect(c.analizzata).toBe(true);
    expect(c.review?.mosse?.[0]?.san).toBe('e4');
    expect((await partita(p.id))?.review).not.toBeNull();
  });

  it('R48 #8 DELETE /api/scacchi/partite/[id] toglie la partita', async () => {
    const p = await nuovaPartita();
    const r = await chiama(() => eliminaPartita(richiesta(`${APP}/api/scacchi/partite/${p.id}`, { method: 'DELETE' }), parametri({ id: String(p.id) })));
    expect(r?.status).toBe(200);
    expect(await r!.json()).toEqual({ ok: true });
    expect(await partita(p.id)).toBeUndefined();
  });

  it('R48 #9 POST /api/scacchi/importa con azione elenco restituisce gli archivi del giocatore', async () => {
    await chiama(() => salvaImpostazioni(richiesta(`${APP}/api/scacchi/impostazioni`, { method: 'POST', body: { username: 'GiocatoreFinto' } })));
    const r = await chiama(() => importa(richiesta(`${APP}/api/scacchi/importa`, { method: 'POST', body: { azione: 'elenco' } })));
    expect(r?.status).toBe(200);
    const c = (await r!.json()) as { username: string; archivi: string[] };
    expect(c.archivi).toEqual([CHESS_ARCHIVIO]);
    expect(rete.chiamate.some((x) => x.url.endsWith('/games/archives'))).toBe(true);
  });

  it('R48 #10 importa con azione blocco importa le partite; rifatto con gli stessi archivi non le duplica', async () => {
    await chiama(() => salvaImpostazioni(richiesta(`${APP}/api/scacchi/impostazioni`, { method: 'POST', body: { username: 'GiocatoreFinto' } })));
    const r1 = await chiama(() => importa(richiesta(`${APP}/api/scacchi/importa`, { method: 'POST', body: { azione: 'blocco', archivi: [CHESS_ARCHIVIO] } })));
    expect(r1?.status).toBe(200);
    const e1 = (await r1!.json()) as Riga;
    expect(e1.importate).toBe(1);
    expect(e1.gia_presenti).toBe(0);
    const r2 = await chiama(() => importa(richiesta(`${APP}/api/scacchi/importa`, { method: 'POST', body: { azione: 'blocco', archivi: [CHESS_ARCHIVIO] } })));
    expect(r2?.status).toBe(200);
    const e2 = (await r2!.json()) as Riga;
    expect(e2.importate).toBe(0);
    expect(e2.gia_presenti).toBe(1);
    const righe = await sql`SELECT bianco, nero, risultato FROM scacchi_partite WHERE url = ${URL_PARTITA_CHESS}`;
    expect(righe.length).toBe(1);
    expect(righe[0].risultato).toBe('1-0');
  });

  it('R48 #11 POST /api/scacchi/drill risponde livello e prossimo_tra_giorni e lascia la riga della linea', async () => {
    const r = await chiama(() => drill(richiesta(`${APP}/api/scacchi/drill`, { method: 'POST', body: { linea: 'b-italiana-piano', errori: 0 } })));
    expect(r?.status).toBe(200);
    const c = (await r!.json()) as Riga;
    expect(Number.isInteger(c.livello)).toBe(true);
    expect(typeof c.prossimo_tra_giorni).toBe('number');
    const righe = await sql`SELECT * FROM scacchi_drill WHERE linea_id = 'b-italiana-piano'`;
    expect(righe.length).toBe(1);
    expect(righe[0].livello).toBe(c.livello);
    expect(righe[0].prossimo).not.toBeNull();
  });

  it('R48 #12 POST /api/scacchi/finali risponde { ok: true } e lascia la riga del finale', async () => {
    const r = await chiama(() => finali(richiesta(`${APP}/api/scacchi/finali`, { method: 'POST', body: { id: 'donna-re', riuscito: true, mosse: 12 } })));
    expect(r?.status).toBe(200);
    expect(await r!.json()).toEqual({ ok: true });
    const righe = await sql`SELECT * FROM scacchi_finali WHERE finale_id = 'donna-re'`;
    expect(righe.length).toBe(1);
    expect(righe[0].tentativi).toBeGreaterThanOrEqual(1);
  });

  it('R48 #13 POST /api/scacchi/puzzle risponde livello e prossimo_tra_giorni e scrive sul puzzle', async () => {
    const [pa] = await sql`INSERT INTO scacchi_partite (fonte, pgn, bianco, nero, mosse) VALUES ('pgn', ${pgnDi(uid('B'), uid('N'))}, 'Puzzle B', 'Puzzle N', 10) RETURNING id`;
    const [pz] = await sql`INSERT INTO scacchi_puzzle (partita_id, ply, fen, colore, soluzione, soluzione_san, giocata_san, tema, perdita)
      VALUES (${pa.id}, 6, 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3', 'b', 'g8f6', 'Nf6', 'Bc5', 'sviluppo', 0.2) RETURNING *`;
    const r = await chiama(() => puzzle(richiesta(`${APP}/api/scacchi/puzzle`, { method: 'POST', body: { id: pz.id, risolto: true } })));
    expect(r?.status).toBe(200);
    const c = (await r!.json()) as Riga;
    expect(Number.isInteger(c.livello)).toBe(true);
    expect(typeof c.prossimo_tra_giorni).toBe('number');
    const [dopo] = await sql`SELECT * FROM scacchi_puzzle WHERE id = ${pz.id}`;
    expect(dopo.livello).toBe(c.livello);
    expect({ tentativi: dopo.tentativi, risolti: dopo.risolti, prossimo: dopo.prossimo }).not.toEqual({ tentativi: pz.tentativi, risolti: pz.risolti, prossimo: pz.prossimo });
  });

  it('R48 #14 POST /api/scacchi/missioni con attiva_prossima risponde { id } e la missione è nella tabella', async () => {
    const r = await chiama(() => missioni(richiesta(`${APP}/api/scacchi/missioni`, { method: 'POST', body: { azione: 'attiva_prossima' } })));
    expect(r?.status).toBe(200);
    const c = (await r!.json()) as { id: number };
    expect(Number.isInteger(c.id)).toBe(true);
    const righe = await sql`SELECT * FROM scacchi_missioni WHERE id = ${c.id}`;
    expect(righe.length).toBe(1);
    expect(righe[0].stato).toBe('attiva');
  });

  it('R48 #15 senza sessione admin POST /api/scacchi/partite risponde 401 e non cambia nulla', async () => {
    const prima = await fotografiaScacchi();
    sessione.valore = null;
    const r = await chiama(() => creaPartita(richiesta(`${APP}/api/scacchi/partite`, { method: 'POST', body: { pgn: pgnDi(uid('B'), uid('N')) } })));
    expect(r?.status).toBe(401);
    expect(await fotografiaScacchi()).toEqual(prima);
  });

  it('R48 #33 l\'esito si ricava dal risultato e da coloreMio: 1-0 col bianco vinta, 1-0 col nero persa, 0-1 col nero vinta, patta (risposta O80)', async () => {
    const casi: [string, 'w' | 'b', string][] = [
      ['1-0', 'w', 'vinta'],
      ['1-0', 'b', 'persa'],
      ['0-1', 'b', 'vinta'],
      ['0-1', 'w', 'persa'],
      ['1/2-1/2', 'w', 'patta'],
    ];
    for (const [risultato, coloreMio, atteso] of casi) {
      const pgn = pgnDi(uid('Bianco'), uid('Nero'), risultato);
      const r = await chiama(() => creaPartita(richiesta(`${APP}/api/scacchi/partite`, { method: 'POST', body: { pgn, coloreMio } })));
      expect(r?.status).toBe(200);
      const { id } = (await r!.json()) as { id: number };
      expect((await partita(id))?.esito_mio, `${risultato} ${coloreMio}`).toBe(atteso);
    }
  });

  it('R48 #34 il filtro esito trova le partite col loro esito ricavato, senza scriverlo a mano (risposta O80)', async () => {
    const crea = async (risultato: string, coloreMio: 'w' | 'b') => {
      const r = await chiama(() => creaPartita(richiesta(`${APP}/api/scacchi/partite`, { method: 'POST', body: { pgn: pgnDi(uid('Bianco'), uid('Nero'), risultato), coloreMio } })));
      return ((await r!.json()) as { id: number }).id;
    };
    const vinta = await crea('0-1', 'b');
    const persa = await crea('0-1', 'w');
    const r = await chiama(() => elencoPartite(richiesta(`${APP}/api/scacchi/partite?esito=vinta&limite=200`)));
    expect(r?.status).toBe(200);
    const ids = ((await r!.json()) as { partite: Riga[] }).partite.map((x) => x.id);
    expect(ids).toContain(vinta);
    expect(ids).not.toContain(persa);
  });

  it('R48 #41 (R41) corpo che non è JSON su drill, finali, puzzle, missioni, importa, impostazioni e PATCH di una partita: 4xx, { error: string }, nulla cambia, nessuna chiamata a chess.com (caso scacchi 1)', async () => {
    const p = await nuovaPartita();
    const prima = await fotografiaScacchi();
    const NON_JSON = 'non è json';
    const rotte: [string, unknown][] = [
      ['/api/scacchi/drill', drill],
      ['/api/scacchi/finali', finali],
      ['/api/scacchi/puzzle', puzzle],
      ['/api/scacchi/missioni', missioni],
      ['/api/scacchi/importa', importa],
      ['/api/scacchi/impostazioni', salvaImpostazioni],
    ];
    for (const [percorso, gestore] of rotte) await rifiutata(await inviaA(gestore, percorso, NON_JSON), percorso);
    await rifiutata(await patchPartita(p.id, NON_JSON), 'PATCH /api/scacchi/partite/[id]');
    expect(await fotografiaScacchi()).toEqual(prima);
    expect(chiamateChess()).toEqual([]);
  });

  it('R48 #42 (R41) campo del tipo sbagliato: drill errori 1.5, finali riuscito \'true\' o mosse \'12\', puzzle risolto \'true\' o id come testo → 4xx, { error: string }, nulla cambia (caso scacchi 2)', async () => {
    const pz = await nuovoPuzzle();
    const prima = await fotografiaScacchi();
    const casi: [string, unknown, unknown][] = [
      ['/api/scacchi/drill', drill, { linea: 'b-italiana-piano', errori: 1.5 }],
      ['/api/scacchi/finali', finali, { id: 'donna-re', riuscito: 'true', mosse: 12 }],
      ['/api/scacchi/finali', finali, { id: 'donna-re', riuscito: true, mosse: '12' }],
      ['/api/scacchi/puzzle', puzzle, { id: pz.id, risolto: 'true' }],
      ['/api/scacchi/puzzle', puzzle, { id: String(pz.id), risolto: true }],
    ];
    for (const [percorso, gestore, body] of casi) await rifiutata(await inviaA(gestore, percorso, body), `${percorso} ${JSON.stringify(body)}`);
    expect(await fotografiaScacchi()).toEqual(prima);
  });

  it('R48 #43 (R41) missioni: azione sconosciuta, id come testo, stato sospesa → 4xx e resta attiva; chiudi annullata → { ok: true }; accetta_proposta dopo una completata → { id } con la riga (caso scacchi 3)', async () => {
    const rA = await inviaA(missioni, '/api/scacchi/missioni', { azione: 'attiva_prossima' });
    expect(rA?.status).toBe(200);
    const { id } = (await rA!.json()) as { id: number };
    const stato = async (mid: number) => (await sql`SELECT stato FROM scacchi_missioni WHERE id = ${mid}`)[0]?.stato;
    expect(await stato(id)).toBe('attiva');

    const prima = await fotografiaScacchi();
    const sbagliati: unknown[] = [
      { azione: 'sconosciuta', id, stato: 'completata' },
      { azione: 'chiudi', id: String(id), stato: 'completata' },
      { azione: 'chiudi', id, stato: 'sospesa' },
    ];
    for (const body of sbagliati) await rifiutata(await inviaA(missioni, '/api/scacchi/missioni', body), JSON.stringify(body));
    expect(await fotografiaScacchi()).toEqual(prima);
    expect(await stato(id)).toBe('attiva');

    const rChiudi = await inviaA(missioni, '/api/scacchi/missioni', { azione: 'chiudi', id, stato: 'annullata' });
    expect(rChiudi?.status).toBe(200);
    expect(await rChiudi!.json()).toEqual({ ok: true });
    expect(await stato(id)).toBe('annullata');

    const rB = await inviaA(missioni, '/api/scacchi/missioni', { azione: 'attiva_prossima' });
    expect(rB?.status).toBe(200);
    const idB = ((await rB!.json()) as { id: number }).id;
    const rFatta = await inviaA(missioni, '/api/scacchi/missioni', { azione: 'chiudi', id: idB, stato: 'completata' });
    expect(rFatta?.status).toBe(200);
    expect(await stato(idB)).toBe('completata');
    const rP = await inviaA(missioni, '/api/scacchi/missioni', { azione: 'accetta_proposta' });
    expect(rP?.status).toBe(200);
    const nuova = (await rP!.json()) as Riga;
    expect(Number.isInteger(nuova.id)).toBe(true);
    expect((await sql`SELECT COUNT(*)::int AS n FROM scacchi_missioni WHERE id = ${nuova.id}`)[0].n).toBe(1);
  });

  it('R48 #44 la seconda copia della stessa partita risponde 409 con { error: string } oppure 200 con l\'id della prima; mai una seconda riga (caso scacchi 7, O81)', async () => {
    const bianco = uid('Copia');
    const p = await nuovaPartita(bianco, uid('Nero'));
    const r = await chiama(() => creaPartita(richiesta(`${APP}/api/scacchi/partite`, { method: 'POST', body: { pgn: p.pgn } })));
    expect(r).not.toBeNull();
    expect([200, 409]).toContain(r!.status);
    const corpo = (await r!.json().catch(() => null)) as Riga | null;
    if (r!.status === 409) expect(typeof corpo?.error).toBe('string');
    else expect(corpo?.id).toBe(p.id);
    expect((await sql`SELECT id FROM scacchi_partite WHERE bianco = ${bianco}`).map((x: Riga) => x.id)).toEqual([p.id]);
  });

  it('R48 #45 importa: { azione: \'fine\', ultimo } → esattamente { ok: true }; { username } del corpo importa quel giocatore anche con un altro username salvato; {} importa con l\'username salvato; la partita della finta resta una sola (caso scacchi 8)', async () => {
    expect((await salvaImp({ username: 'GiocatoreFinto' }))?.status).toBe(200);
    const r1 = await inviaA(importa, '/api/scacchi/importa', { azione: 'fine', ultimo: CHESS_ARCHIVIO });
    expect(r1?.status).toBe(200);
    expect(await r1!.json()).toEqual({ ok: true });

    expect((await salvaImp({ username: 'qualcunaltro' }))?.status).toBe(200);
    rete = fetchFinto();
    vi.stubGlobal('fetch', rete.f);
    const r2 = await inviaA(importa, '/api/scacchi/importa', { username: 'GiocatoreFinto' });
    expect(r2?.status).toBe(200);
    formaEsitoImport((await r2!.json()) as Riga);
    const urls = chiamateChess().map((u) => u.toLowerCase());
    expect(urls).toContain('https://api.chess.com/pub/player/giocatorefinto/games/archives');
    expect(urls.some((u) => u.includes('/player/qualcunaltro/'))).toBe(false);
    const quante = async () => (await sql`SELECT COUNT(*)::int AS n FROM scacchi_partite WHERE url = ${URL_PARTITA_CHESS}`)[0].n;
    expect(await quante()).toBe(1);

    expect((await salvaImp({ username: 'GiocatoreFinto' }))?.status).toBe(200);
    const r3 = await inviaA(importa, '/api/scacchi/importa', {});
    expect(r3?.status).toBe(200);
    formaEsitoImport((await r3!.json()) as Riga);
    expect(await quante()).toBe(1);
  });

  it('R48 #46 un PGN che non si legge: 4xx, { error: string }, nulla si salva (S28)', async () => {
    const prima = await fotografiaScacchi();
    await rifiutata(await inviaA(creaPartita, '/api/scacchi/partite', { pgn: 'questo testo non è una partita a scacchi' }), 'testo qualunque');
    expect(await fotografiaScacchi()).toEqual(prima);
  });

  it('R48 #47 importa blocco con un URL d\'archivio non di chess.com o di un altro giocatore: 4xx, quell\'URL non viene chiamato, nulla si salva (S29)', async () => {
    expect((await salvaImp({ username: 'GiocatoreFinto' }))?.status).toBe(200);
    const prima = await fotografiaScacchi();
    const estranei = ['https://esempio.test/pub/player/giocatorefinto/games/2026/11', 'https://api.chess.com/pub/player/altrogiocatore/games/2026/11'];
    for (const url of estranei) {
      rete = fetchFinto();
      vi.stubGlobal('fetch', rete.f);
      await rifiutata(await inviaA(importa, '/api/scacchi/importa', { azione: 'blocco', archivi: [url] }), url);
      expect(rete.chiamate.map((c) => c.url)).not.toContain(url);
    }
    expect(await fotografiaScacchi()).toEqual(prima);
  });

  it('R48 #48 id nel corpo che non esiste (linea del drill, finale, puzzle, missione da chiudere): 4xx, { error: string }, nulla cambia (S30)', async () => {
    const prima = await fotografiaScacchi();
    const casi: [string, unknown, unknown][] = [
      ['/api/scacchi/drill', drill, { linea: 'linea-che-non-esiste', errori: 0 }],
      ['/api/scacchi/finali', finali, { id: 'finale-che-non-esiste', riuscito: true, mosse: 10 }],
      ['/api/scacchi/puzzle', puzzle, { id: 999999, risolto: true }],
      ['/api/scacchi/missioni', missioni, { azione: 'chiudi', id: 999999, stato: 'completata' }],
    ];
    for (const [percorso, gestore, body] of casi) await rifiutata(await inviaA(gestore, percorso, body), `${percorso} ${JSON.stringify(body)}`);
    expect(await fotografiaScacchi()).toEqual(prima);
  });

  it('R48 #49 R41 alla lettera: errori del drill testo/null/booleano, coloreMio e fonte fuori elenco, corpi malformati di importa → 4xx, nessuna chiamata a chess.com, nulla scritto (S31)', async () => {
    expect((await salvaImp({ username: 'GiocatoreFinto' }))?.status).toBe(200);
    const prima = await fotografiaScacchi();
    rete = fetchFinto();
    vi.stubGlobal('fetch', rete.f);
    const casi: [string, unknown, unknown][] = [
      ['/api/scacchi/drill', drill, { linea: 'b-italiana-piano', errori: '1' }],
      ['/api/scacchi/drill', drill, { linea: 'b-italiana-piano', errori: null }],
      ['/api/scacchi/drill', drill, { linea: 'b-italiana-piano', errori: true }],
      ['/api/scacchi/partite', creaPartita, { pgn: pgnDi(uid('Bianco'), uid('Nero')), coloreMio: 'x' }],
      ['/api/scacchi/partite', creaPartita, { pgn: pgnDi(uid('Bianco'), uid('Nero')), fonte: 'chesscom' }],
      ['/api/scacchi/importa', importa, { azione: 'blocco' }],
      ['/api/scacchi/importa', importa, { azione: 'blocco', archivi: CHESS_ARCHIVIO }],
      ['/api/scacchi/importa', importa, { azione: 'fine' }],
      ['/api/scacchi/importa', importa, { azione: 'sconosciuta' }],
      ['/api/scacchi/importa', importa, { username: 123 }],
    ];
    for (const [percorso, gestore, body] of casi) await rifiutata(await inviaA(gestore, percorso, body), `${percorso} ${JSON.stringify(body)}`);
    expect(chiamateChess()).toEqual([]);
    expect(await fotografiaScacchi()).toEqual(prima);
  });
});
