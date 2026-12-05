// Nascosti · R48 · Scacchi: impostazioni risalvate, colore e fonte della partita, doppioni ripetuti, due partite distinte, filtro patta, id inesistente o non numerico, corpi non validi, import misto (nuova + già presente), elenco con due archivi, finale non riuscito, chiusura missione, senza admin 401 su lettura, import e impostazioni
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
import { POST as finali } from '@/app/api/scacchi/finali/route';
import { POST as missioni } from '@/app/api/scacchi/missioni/route';
import { POST as drill } from '@/app/api/scacchi/drill/route';
import { POST as puzzle } from '@/app/api/scacchi/puzzle/route';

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

// chess.com finto con due archivi: il secondo contiene la partita del primo e una nuova
const ARCHIVIO_1 = 'https://api.chess.com/pub/player/giocatorefinto/games/2026/10';
const ARCHIVIO_2 = 'https://api.chess.com/pub/player/giocatorefinto/games/2026/11';
const URL_G1 = 'https://www.chess.com/game/live/2000000001';
const URL_G2 = 'https://www.chess.com/game/live/2000000002';
const PGN_G1 = `[Event "Live Chess"]\n[Site "Chess.com"]\n[Date "2026.10.20"]\n[White "giocatorefinto"]\n[Black "avversariouno"]\n[Result "1-0"]\n[WhiteElo "1200"]\n[BlackElo "1180"]\n[TimeControl "600"]\n[ECO "C50"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. c3 Nf6 5. d3 d6 1-0`;
const PGN_G2 = `[Event "Live Chess"]\n[Site "Chess.com"]\n[Date "2026.11.21"]\n[White "avversariodue"]\n[Black "giocatorefinto"]\n[Result "1/2-1/2"]\n[WhiteElo "1210"]\n[BlackElo "1200"]\n[TimeControl "600"]\n[ECO "C50"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 1/2-1/2`;
const gioco = (url: string, pgn: string, bianco: string, nero: string) => ({
  url,
  pgn,
  time_class: 'rapid',
  rules: 'chess',
  end_time: Math.floor(Date.now() / 1000) - 86400,
  white: { username: bianco },
  black: { username: nero },
});

function fetchFinto() {
  const chiamate: { url: string; body: unknown }[] = [];
  const f = async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    chiamate.push({ url, body: init?.body });
    if (url.endsWith('/games/archives')) return Response.json({ archives: [ARCHIVIO_1, ARCHIVIO_2] });
    if (url === ARCHIVIO_1) return Response.json({ games: [gioco(URL_G1, PGN_G1, 'giocatorefinto', 'avversariouno')] });
    if (url === ARCHIVIO_2)
      return Response.json({ games: [gioco(URL_G1, PGN_G1, 'giocatorefinto', 'avversariouno'), gioco(URL_G2, PGN_G2, 'avversariodue', 'giocatorefinto')] });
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
const e4xx = (r: Response | null) => r !== null && r.status >= 400 && r.status <= 499;

const pgnDi = (bianco: string, nero: string, risultato = '1-0') =>
  `[Event "Partita di prova"]\n[Site "Prova"]\n[Date "2026.11.20"]\n[White "${bianco}"]\n[Black "${nero}"]\n[Result "${risultato}"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. c3 Nf6 5. d3 d6 ${risultato}`;

async function nuovaPartita(corpo: Record<string, unknown> = {}, bianco = uid('Bianco'), nero = uid('Nero'), risultato = '1-0') {
  const pgn = pgnDi(bianco, nero, risultato);
  const r = await chiama(() => creaPartita(richiesta(`${APP}/api/scacchi/partite`, { method: 'POST', body: { pgn, ...corpo } })));
  expect(r?.status).toBe(200);
  const c = (await r!.json()) as { id: number };
  return { id: c.id, pgn, bianco, nero };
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
const leggi = (id: number) => chiama(() => leggiPartita(richiesta(`${APP}/api/scacchi/partite/${id}`), parametri({ id: String(id) })));
const salvaImp = (body: unknown) => inviaA(salvaImpostazioni, '/api/scacchi/impostazioni', body);
const elenco = async (query: string) => {
  const r = await chiama(() => elencoPartite(richiesta(`${APP}/api/scacchi/partite${query}`)));
  expect(r?.status, query).toBe(200);
  return ((await r!.json()) as { partite: Riga[] }).partite;
};
/** Rifiuto: 4xx (non un'eccezione) e corpo { error: string }. */
async function rifiutata(r: Response | null, etichetta: string) {
  expect(r, etichetta).not.toBeNull();
  expect(r!.status, etichetta).toBeGreaterThanOrEqual(400);
  expect(r!.status, etichetta).toBeLessThan(500);
  const corpo = (await r!.json().catch(() => null)) as Riga | null;
  expect(typeof corpo?.error, etichetta).toBe('string');
}
const chiamateChess = () => rete.chiamate.map((c) => c.url).filter((u) => u.includes('chess.com'));
async function nuovoPuzzle() {
  const [pa] = await sql`INSERT INTO scacchi_partite (fonte, pgn, bianco, nero, mosse) VALUES ('pgn', ${pgnDi(uid('B'), uid('N'))}, 'Puzzle B', 'Puzzle N', 10) RETURNING id`;
  const [pz] = await sql`INSERT INTO scacchi_puzzle (partita_id, ply, fen, colore, soluzione, soluzione_san, giocata_san, tema, perdita)
    VALUES (${pa.id}, 6, 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3', 'b', 'g8f6', 'Nf6', 'Bc5', 'sviluppo', 0.2) RETURNING *`;
  return pz as Riga;
}
const CLASSI = ['libro', 'brillante', 'ottima', 'migliore', 'eccellente', 'buona', 'imprecisione', 'errore', 'grave', 'mancata'];
const zeri = () => Object.fromEntries(CLASSI.map((c) => [c, 0])) as Record<string, number>;
/** Review valida del contratto §A.6 (una mossa). */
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

describe('R48 · scacchi (casi nascosti)', () => {
  it('R48 #16 impostazioni salvate due volte: vale l\'ultimo set di pezzi', async () => {
    await chiama(() => salvaImpostazioni(richiesta(`${APP}/api/scacchi/impostazioni`, { method: 'POST', body: { username: 'GiocatoreFinto', pezzi: 'classico' } })));
    const r = await chiama(() => salvaImpostazioni(richiesta(`${APP}/api/scacchi/impostazioni`, { method: 'POST', body: { username: 'GiocatoreFinto', pezzi: 'staunty' } })));
    expect(r?.status).toBe(200);
    const g = await chiama(() => leggiImpostazioni());
    const c = (await g!.json()) as Riga;
    expect(c.pezzi).toBe('staunty');
    expect(String(c.username).toLowerCase()).toBe('giocatorefinto');
  });

  it('R48 #17 POST partite con coloreMio b e fonte bot: si salvano nella riga', async () => {
    const p = await nuovaPartita({ coloreMio: 'b', fonte: 'bot' });
    const riga = await partita(p.id);
    expect(riga?.colore_mio).toBe('b');
    expect(riga?.fonte).toBe('bot');
    expect(riga?.bianco).toBe(p.bianco);
  });

  it('R48 #18 la stessa partita mandata tre volte resta una riga sola', async () => {
    const p = await nuovaPartita();
    for (let i = 0; i < 2; i++) await chiama(() => creaPartita(richiesta(`${APP}/api/scacchi/partite`, { method: 'POST', body: { pgn: p.pgn } })));
    const righe = await sql`SELECT id FROM scacchi_partite WHERE bianco = ${p.bianco}`;
    expect(righe.map((x) => x.id)).toEqual([p.id]);
  });

  it('R48 #19 due PGN diversi creano due partite distinte, con risultati propri', async () => {
    const a = await nuovaPartita({}, uid('BiancoA'), uid('NeroA'), '1-0');
    const b = await nuovaPartita({}, uid('BiancoB'), uid('NeroB'), '1/2-1/2');
    expect(a.id).not.toBe(b.id);
    expect((await partita(a.id))?.risultato).toBe('1-0');
    expect((await partita(b.id))?.risultato).toBe('1/2-1/2');
  });

  it('R48 #20 filtro esito patta: tiene solo le patte, esclude vinte e perse', async () => {
    const patta = await nuovaPartita();
    const vinta = await nuovaPartita();
    const persa = await nuovaPartita();
    await sql`UPDATE scacchi_partite SET esito_mio = 'patta' WHERE id = ${patta.id}`;
    await sql`UPDATE scacchi_partite SET esito_mio = 'vinta' WHERE id = ${vinta.id}`;
    await sql`UPDATE scacchi_partite SET esito_mio = 'persa' WHERE id = ${persa.id}`;
    const r = await chiama(() => elencoPartite(richiesta(`${APP}/api/scacchi/partite?esito=patta&limite=200`)));
    expect(r?.status).toBe(200);
    const ids = ((await r!.json()) as { partite: Riga[] }).partite;
    expect(ids.map((x) => x.id)).toContain(patta.id);
    expect(ids.map((x) => x.id)).not.toContain(vinta.id);
    expect(ids.map((x) => x.id)).not.toContain(persa.id);
    expect(ids.every((x) => x.esito_mio === 'patta')).toBe(true);
  });

  it('R48 #21 filtro esito persa: le partite restituite sono esattamente le perse del database', async () => {
    const persa = await nuovaPartita();
    await sql`UPDATE scacchi_partite SET esito_mio = 'persa' WHERE id = ${persa.id}`;
    const attese = (await sql`SELECT id FROM scacchi_partite WHERE esito_mio = 'persa'`).map((x) => x.id).sort((x: number, y: number) => x - y);
    const r = await chiama(() => elencoPartite(richiesta(`${APP}/api/scacchi/partite?esito=persa&limite=200`)));
    const ids = ((await r!.json()) as { partite: Riga[] }).partite.map((x) => x.id).sort((x: number, y: number) => x - y);
    expect(ids).toEqual(attese);
  });

  it('R48 #22 GET partita con id inesistente o non numerico: 4xx', async () => {
    const r1 = await chiama(() => leggiPartita(richiesta(`${APP}/api/scacchi/partite/999999`), parametri({ id: '999999' })));
    expect(e4xx(r1)).toBe(true);
    const r2 = await chiama(() => leggiPartita(richiesta(`${APP}/api/scacchi/partite/abc`), parametri({ id: 'abc' })));
    expect(e4xx(r2)).toBe(true);
  });

  it('R48 #23 PATCH colore due volte: vale l\'ultimo, e il resto della partita non cambia', async () => {
    const p = await nuovaPartita();
    const prima = await partita(p.id);
    await chiama(() => modificaPartita(richiesta(`${APP}/api/scacchi/partite/${p.id}`, { method: 'PATCH', body: { colore: 'b' } }), parametri({ id: String(p.id) })));
    await chiama(() => modificaPartita(richiesta(`${APP}/api/scacchi/partite/${p.id}`, { method: 'PATCH', body: { colore: 'w' } }), parametri({ id: String(p.id) })));
    const dopo = await partita(p.id);
    expect(dopo?.colore_mio).toBe('w');
    expect(dopo?.bianco).toBe(prima?.bianco);
    expect(dopo?.nero).toBe(prima?.nero);
    expect(dopo?.pgn).toBe(prima?.pgn);
    expect(dopo?.risultato).toBe(prima?.risultato);
  });

  it('R48 #24 DELETE di una partita non tocca le altre', async () => {
    const a = await nuovaPartita();
    const b = await nuovaPartita();
    const bPrima = await partita(b.id);
    const r = await chiama(() => eliminaPartita(richiesta(`${APP}/api/scacchi/partite/${a.id}`, { method: 'DELETE' }), parametri({ id: String(a.id) })));
    expect(r?.status).toBe(200);
    expect(await partita(a.id)).toBeUndefined();
    expect(await partita(b.id)).toEqual(bPrima);
  });

  it('R48 #25 POST partite con corpo non JSON, senza pgn o con pgn non stringa: 4xx e nessuna riga', async () => {
    const prima = await fotografiaScacchi();
    for (const body of ['non json', {}, { pgn: 123 }]) {
      const r = await chiama(() => creaPartita(richiesta(`${APP}/api/scacchi/partite`, { method: 'POST', body })));
      expect(e4xx(r)).toBe(true);
    }
    expect(await fotografiaScacchi()).toEqual(prima);
  });

  it('R48 #26 elenco con due archivi: li restituisce tutti e due, nell\'ordine di chess.com', async () => {
    await chiama(() => salvaImpostazioni(richiesta(`${APP}/api/scacchi/impostazioni`, { method: 'POST', body: { username: 'GiocatoreFinto' } })));
    const r = await chiama(() => importa(richiesta(`${APP}/api/scacchi/importa`, { method: 'POST', body: { azione: 'elenco' } })));
    expect(r?.status).toBe(200);
    expect(((await r!.json()) as Riga).archivi).toEqual([ARCHIVIO_1, ARCHIVIO_2]);
  });

  it('R48 #27 blocco misto: una partita già importata e una nuova → importate 1, gia_presenti 1, nessun doppione', async () => {
    await chiama(() => salvaImpostazioni(richiesta(`${APP}/api/scacchi/impostazioni`, { method: 'POST', body: { username: 'GiocatoreFinto' } })));
    const r1 = await chiama(() => importa(richiesta(`${APP}/api/scacchi/importa`, { method: 'POST', body: { azione: 'blocco', archivi: [ARCHIVIO_1] } })));
    const e1 = (await r1!.json()) as Riga;
    expect(e1.importate).toBe(1);
    expect(e1.gia_presenti).toBe(0);
    const r2 = await chiama(() => importa(richiesta(`${APP}/api/scacchi/importa`, { method: 'POST', body: { azione: 'blocco', archivi: [ARCHIVIO_2] } })));
    expect(r2?.status).toBe(200);
    const e2 = (await r2!.json()) as Riga;
    expect(e2.importate).toBe(1);
    expect(e2.gia_presenti).toBe(1);
    expect((await sql`SELECT id FROM scacchi_partite WHERE url = ${URL_G1}`).length).toBe(1);
    const g2 = await sql`SELECT bianco, nero, risultato FROM scacchi_partite WHERE url = ${URL_G2}`;
    expect(g2.length).toBe(1);
    expect(g2[0].bianco).toBe('avversariodue');
    expect(g2[0].nero).toBe('giocatorefinto');
    expect(g2[0].risultato).toBe('1/2-1/2');
  });

  it('R48 #28 finale non riuscito: risponde { ok: true } e lascia la riga del finale', async () => {
    const r = await chiama(() => finali(richiesta(`${APP}/api/scacchi/finali`, { method: 'POST', body: { id: 'donna-re', riuscito: false, mosse: 30 } })));
    expect(r?.status).toBe(200);
    expect(await r!.json()).toEqual({ ok: true });
    const righe = await sql`SELECT * FROM scacchi_finali WHERE finale_id = 'donna-re'`;
    expect(righe.length).toBe(1);
    expect(righe[0].tentativi).toBeGreaterThanOrEqual(1);
  });

  it('R48 #29 missione attivata e poi chiusa come completata: { ok: true } e stato completata nella tabella', async () => {
    const a = await chiama(() => missioni(richiesta(`${APP}/api/scacchi/missioni`, { method: 'POST', body: { azione: 'attiva_prossima' } })));
    expect(a?.status).toBe(200);
    const { id } = (await a!.json()) as { id: number };
    const r = await chiama(() => missioni(richiesta(`${APP}/api/scacchi/missioni`, { method: 'POST', body: { azione: 'chiudi', id, stato: 'completata' } })));
    expect(r?.status).toBe(200);
    expect(await r!.json()).toEqual({ ok: true });
    const [m] = await sql`SELECT stato FROM scacchi_missioni WHERE id = ${id}`;
    expect(m.stato).toBe('completata');
  });

  it('R48 #30 senza admin: GET partite risponde 401 e non restituisce partite', async () => {
    await nuovaPartita();
    sessione.valore = null;
    const r = await chiama(() => elencoPartite(richiesta(`${APP}/api/scacchi/partite`)));
    expect(r?.status).toBe(401);
    const corpo = (await r!.json().catch(() => ({}))) as Riga;
    expect(corpo.partite).toBeUndefined();
  });

  it('R48 #31 senza admin: importa risponde 401, non chiama chess.com e non cambia nulla', async () => {
    const prima = await fotografiaScacchi();
    sessione.valore = null;
    const r = await chiama(() => importa(richiesta(`${APP}/api/scacchi/importa`, { method: 'POST', body: { azione: 'blocco', archivi: [ARCHIVIO_2] } })));
    expect(r?.status).toBe(401);
    expect(rete.chiamate.length).toBe(0);
    expect(await fotografiaScacchi()).toEqual(prima);
  });

  it('R48 #32 senza admin: POST impostazioni e DELETE partita rispondono 401 e non cambiano nulla', async () => {
    const p = await nuovaPartita();
    const prima = await fotografiaScacchi();
    sessione.valore = null;
    const r1 = await chiama(() => salvaImpostazioni(richiesta(`${APP}/api/scacchi/impostazioni`, { method: 'POST', body: { username: 'Intruso', pezzi: 'gioco' } })));
    expect(r1?.status).toBe(401);
    const r2 = await chiama(() => eliminaPartita(richiesta(`${APP}/api/scacchi/partite/${p.id}`, { method: 'DELETE' }), parametri({ id: String(p.id) })));
    expect(r2?.status).toBe(401);
    expect(await fotografiaScacchi()).toEqual(prima);
  });

  it('R48 #35 senza coloreMio l\'esito viene dall\'username salvato: col nero 0-1 vinta, col bianco 0-1 persa, patta (risposta O80)', async () => {
    const io = uid('mauro').toLowerCase();
    const s = await chiama(() => salvaImpostazioni(richiesta(`${APP}/api/scacchi/impostazioni`, { method: 'POST', body: { username: io } })));
    expect(s?.status).toBe(200);
    const vinta = await nuovaPartita({}, uid('Avversario'), io, '0-1');
    const persa = await nuovaPartita({}, io, uid('Avversario'), '0-1');
    const patta = await nuovaPartita({}, uid('Avversario'), io, '1/2-1/2');
    expect([(await partita(vinta.id))?.esito_mio, (await partita(persa.id))?.esito_mio, (await partita(patta.id))?.esito_mio]).toEqual([
      'vinta',
      'persa',
      'patta',
    ]);
  });

  it('R48 #36 coloreMio vale prima dell\'username salvato (risposta O80)', async () => {
    const io = uid('mauro').toLowerCase();
    await chiama(() => salvaImpostazioni(richiesta(`${APP}/api/scacchi/impostazioni`, { method: 'POST', body: { username: io } })));
    // l'username è il bianco, ma la partita dice che Mauro aveva il nero
    const p = await nuovaPartita({ coloreMio: 'b' }, io, uid('Avversario'), '1-0');
    expect((await partita(p.id))?.esito_mio).toBe('persa');
    const q = await nuovaPartita({ coloreMio: 'w' }, uid('Avversario'), io, '1-0');
    expect((await partita(q.id))?.esito_mio).toBe('vinta');
  });

  it('R48 #37 le partite importate da chess.com prendono l\'esito dall\'username: vinta col bianco 1-0, patta; il filtro le trova (risposta O80)', async () => {
    await sql`DELETE FROM scacchi_partite WHERE url IN (${URL_G1}, ${URL_G2})`;
    await chiama(() => salvaImpostazioni(richiesta(`${APP}/api/scacchi/impostazioni`, { method: 'POST', body: { username: 'giocatorefinto' } })));
    const r = await chiama(() => importa(richiesta(`${APP}/api/scacchi/importa`, { method: 'POST', body: { azione: 'blocco', archivi: [ARCHIVIO_2] } })));
    expect(r?.status).toBe(200);
    const [g1] = await sql`SELECT id, esito_mio FROM scacchi_partite WHERE url = ${URL_G1}`;
    const [g2] = await sql`SELECT id, esito_mio FROM scacchi_partite WHERE url = ${URL_G2}`;
    expect([g1.esito_mio, g2.esito_mio]).toEqual(['vinta', 'patta']);
    const f = await chiama(() => elencoPartite(richiesta(`${APP}/api/scacchi/partite?esito=vinta&limite=200`)));
    const ids = ((await f!.json()) as { partite: Riga[] }).partite.map((x) => x.id);
    expect(ids).toContain(g1.id);
    expect(ids).not.toContain(g2.id);
  });

  it('R48 #38 l\'username salvato con maiuscole riconosce il giocatore del PGN scritto in minuscolo o in maiuscolo (P23)', async () => {
    const base = uid('Mauro');
    const salvato = base.charAt(0).toUpperCase() + base.slice(1).toLowerCase(); // es. «Mauro12abcde» con la M maiuscola
    const s = await chiama(() => salvaImpostazioni(richiesta(`${APP}/api/scacchi/impostazioni`, { method: 'POST', body: { username: salvato } })));
    expect(s?.status).toBe(200);
    const vinta = await nuovaPartita({}, uid('Avversario'), salvato.toLowerCase(), '0-1');
    const persa = await nuovaPartita({}, salvato.toUpperCase(), uid('Avversario'), '0-1');
    expect([(await partita(vinta.id))?.esito_mio, (await partita(persa.id))?.esito_mio]).toEqual(['vinta', 'persa']);
  });

  it('R48 #39 senza coloreMio e con un username salvato che non è né il bianco né il nero: esito_mio resta NULL (P24)', async () => {
    const io = uid('mauro').toLowerCase();
    await chiama(() => salvaImpostazioni(richiesta(`${APP}/api/scacchi/impostazioni`, { method: 'POST', body: { username: io } })));
    const a = await nuovaPartita({}, uid('Estraneo'), uid('Estraneo'), '1-0');
    const b = await nuovaPartita({}, uid('Estraneo'), uid('Estraneo'), '1/2-1/2');
    expect([(await partita(a.id))?.esito_mio, (await partita(b.id))?.esito_mio]).toEqual([null, null]);
  });

  it('R48 #40 partite importate da chess.com con l\'username salvato «GiocatoreFinto»: riconosce «giocatorefinto», vinta e patta (P23)', async () => {
    await sql`DELETE FROM scacchi_partite WHERE url IN (${URL_G1}, ${URL_G2})`;
    await chiama(() => salvaImpostazioni(richiesta(`${APP}/api/scacchi/impostazioni`, { method: 'POST', body: { username: 'GiocatoreFinto' } })));
    const r = await chiama(() => importa(richiesta(`${APP}/api/scacchi/importa`, { method: 'POST', body: { azione: 'blocco', archivi: [ARCHIVIO_2] } })));
    expect(r?.status).toBe(200);
    const [g1] = await sql`SELECT esito_mio FROM scacchi_partite WHERE url = ${URL_G1}`;
    const [g2] = await sql`SELECT esito_mio FROM scacchi_partite WHERE url = ${URL_G2}`;
    expect([g1.esito_mio, g2.esito_mio]).toEqual(['vinta', 'patta']);
  });

  it('R48 #50 (R41) impostazioni: username 123 e pezzi \'arcobaleno\' → 4xx e nulla cambia; { pezzi: \'gioco\' } da solo → 200, pezzi gioco e lo stesso username di prima (caso scacchi 4)', async () => {
    expect((await salvaImp({ username: 'GiocatoreFinto', pezzi: 'fresca' }))?.status).toBe(200);
    const prima = await fotografiaScacchi();
    const lette = async () => {
      const g = await chiama(() => leggiImpostazioni());
      expect(g?.status).toBe(200);
      return (await g!.json()) as Riga;
    };
    await rifiutata(await salvaImp({ username: 123 }), 'username 123');
    let g = await lette();
    expect({ username: String(g.username).toLowerCase(), pezzi: g.pezzi }).toEqual({ username: 'giocatorefinto', pezzi: 'fresca' });
    await rifiutata(await salvaImp({ pezzi: 'arcobaleno' }), 'pezzi arcobaleno');
    expect(await fotografiaScacchi()).toEqual(prima);

    const r = await salvaImp({ pezzi: 'gioco' });
    expect(r?.status).toBe(200);
    const risposta = (await r!.json()) as Riga;
    expect({ username: String(risposta.username).toLowerCase(), pezzi: risposta.pezzi }).toEqual({ username: 'giocatorefinto', pezzi: 'gioco' });
    g = await lette();
    expect({ username: String(g.username).toLowerCase(), pezzi: g.pezzi }).toEqual({ username: 'giocatorefinto', pezzi: 'gioco' });
  });

  it('R48 #51 (R41) PATCH di una partita con colore \'rosso\', review {} o review null → 4xx, riga invariata e non analizzata; review valida da sola non cambia colore_mio né esito_mio (caso scacchi 5)', async () => {
    const p = await nuovaPartita();
    const prima = await partita(p.id);
    await rifiutata(await patchPartita(p.id, { colore: 'rosso' }), 'colore rosso');
    await rifiutata(await patchPartita(p.id, { review: {} }), 'review {}');
    await rifiutata(await patchPartita(p.id, { review: null }), 'review null');
    const dopo = await partita(p.id);
    expect(dopo).toEqual(prima);
    expect(dopo?.review).toBeNull();
    const g = await leggi(p.id);
    expect(g?.status).toBe(200);
    expect(((await g!.json()) as Riga).analizzata).toBe(false);

    const q = await nuovaPartita({ coloreMio: 'w' }, uid('Bianco'), uid('Nero'), '1-0');
    expect((await partita(q.id))?.esito_mio).toBe('vinta');
    const r = await patchPartita(q.id, { review: REVIEW });
    expect(r?.status).toBe(200);
    const riga = await partita(q.id);
    expect({ colore_mio: riga?.colore_mio, esito_mio: riga?.esito_mio }).toEqual({ colore_mio: 'w', esito_mio: 'vinta' });
  });

  it('R48 #52 (R41) DELETE di una partita che non esiste (999999) e POST di un PGN di soli spazi: 4xx, { error: string }, nulla cambia (caso scacchi 6)', async () => {
    await nuovaPartita();
    const prima = await fotografiaScacchi();
    const r = await chiama(() => eliminaPartita(richiesta(`${APP}/api/scacchi/partite/999999`, { method: 'DELETE' }), parametri({ id: '999999' })));
    await rifiutata(r, 'DELETE 999999');
    await rifiutata(await inviaA(creaPartita, '/api/scacchi/partite', { pgn: '   ' }), 'pgn di soli spazi');
    expect(await fotografiaScacchi()).toEqual(prima);
  });

  it('R48 #53 GET /api/scacchi/partite con limite e offset: senza query c\'è l\'ultima creata; limite 1 e 11 danno 1 e 11 partite; limite=1&offset=1 è la seconda di limite=2 (caso scacchi 9)', async () => {
    for (let i = 0; i < 11; i++) await nuovaPartita();
    // l'ultima con la data più recente, così è in testa a qualunque ordine per data
    const pgn = pgnDi(uid('Ultima'), uid('Nero')).replace('[Date "2026.11.20"]', '[Date "2030.01.01"]');
    const ru = await chiama(() => creaPartita(richiesta(`${APP}/api/scacchi/partite`, { method: 'POST', body: { pgn } })));
    expect(ru?.status).toBe(200);
    const ultima = ((await ru!.json()) as { id: number }).id;

    expect((await elenco('')).map((x) => x.id)).toContain(ultima);
    expect((await elenco('?limite=1')).length).toBe(1);
    expect((await elenco('?limite=11')).length).toBe(11);
    const due = await elenco('?limite=2');
    expect(due.length).toBe(2);
    expect((await elenco('?limite=1&offset=1')).map((x) => x.id)).toEqual([due[1].id]);
  });

  it('R48 #54 POST /api/scacchi/partite con fonte \'bot\': 200 con { id } intero e la riga ha fonte bot (caso scacchi 10)', async () => {
    const r = await inviaA(creaPartita, '/api/scacchi/partite', { pgn: pgnDi(uid('Bot'), uid('Nero')), fonte: 'bot' });
    expect(r?.status).toBe(200);
    const { id } = (await r!.json()) as { id: number };
    expect(Number.isInteger(id)).toBe(true);
    expect((await partita(id))?.fonte).toBe('bot');
  });

  it('R48 #55 PGN che non si leggono (testo qualunque, mossa su una casa che non esiste, JSON): 4xx, { error: string }, nulla si salva (S28)', async () => {
    const prima = await fotografiaScacchi();
    const illeggibili = [
      'xyz 123 !!!',
      `[White "${uid('Bianco')}"]\n[Black "${uid('Nero')}"]\n[Result "1-0"]\n\n1. e4 e5 2. Ke9 1-0`,
      '{"mosse": []}',
    ];
    for (const pgn of illeggibili) await rifiutata(await inviaA(creaPartita, '/api/scacchi/partite', { pgn }), pgn);
    expect(await fotografiaScacchi()).toEqual(prima);
  });

  it('R48 #56 importa blocco con un archivio di un sito che imita chess.com, di un altro giocatore o misto a uno valido: 4xx, l\'URL estraneo non viene chiamato, nulla cambia (S29)', async () => {
    expect((await salvaImp({ username: 'GiocatoreFinto' }))?.status).toBe(200);
    const prima = await fotografiaScacchi();
    const casi: [string, string[]][] = [
      ['https://api.chess.com.esempio.test/pub/player/giocatorefinto/games/2026/11', ['https://api.chess.com.esempio.test/pub/player/giocatorefinto/games/2026/11']],
      ['https://api.chess.com/pub/player/qualcunaltro/games/2026/11', ['https://api.chess.com/pub/player/qualcunaltro/games/2026/11']],
      ['https://esempio.test/archivio/2026/11', [ARCHIVIO_1, 'https://esempio.test/archivio/2026/11']],
    ];
    for (const [estraneo, archivi] of casi) {
      rete = fetchFinto();
      vi.stubGlobal('fetch', rete.f);
      await rifiutata(await inviaA(importa, '/api/scacchi/importa', { azione: 'blocco', archivi }), estraneo);
      expect(rete.chiamate.map((c) => c.url)).not.toContain(estraneo);
    }
    expect(await fotografiaScacchi()).toEqual(prima);
  });

  it('R48 #57 id che non esistono più o mai esistiti (puzzle cancellato, missione oltre l\'ultima, linea e finale inventati): 4xx, { error: string }, nulla cambia (S30)', async () => {
    const pz = await nuovoPuzzle();
    await sql`DELETE FROM scacchi_puzzle WHERE id = ${pz.id}`;
    const m = Number((await sql`SELECT COALESCE(MAX(id), 0)::int AS m FROM scacchi_missioni`)[0].m);
    const prima = await fotografiaScacchi();
    const casi: [string, unknown, unknown][] = [
      ['/api/scacchi/puzzle', puzzle, { id: pz.id, risolto: false }],
      ['/api/scacchi/missioni', missioni, { azione: 'chiudi', id: m + 1000, stato: 'annullata' }],
      ['/api/scacchi/drill', drill, { linea: 'b-italiana-piano-inventata', errori: 1 }],
      ['/api/scacchi/finali', finali, { id: 'donna-re-inventato', riuscito: false, mosse: 5 }],
    ];
    for (const [percorso, gestore, body] of casi) await rifiutata(await inviaA(gestore, percorso, body), `${percorso} ${JSON.stringify(body)}`);
    expect(await fotografiaScacchi()).toEqual(prima);
  });

  it('R48 #58 R41 alla lettera, altre varianti: errori \'0\', false, {}; coloreMio \'W\' o \'white\'; fonte \'PGN\' o \'chess.com\'; importa con archivi null o {}, azione \'ELENCO\', username elenco o oggetto → 4xx, nessuna chiamata a chess.com, nulla scritto (S31)', async () => {
    expect((await salvaImp({ username: 'GiocatoreFinto' }))?.status).toBe(200);
    const prima = await fotografiaScacchi();
    rete = fetchFinto();
    vi.stubGlobal('fetch', rete.f);
    const pgn = () => pgnDi(uid('Bianco'), uid('Nero'));
    const casi: [string, unknown, unknown][] = [
      ['/api/scacchi/drill', drill, { linea: 'b-italiana-piano', errori: '0' }],
      ['/api/scacchi/drill', drill, { linea: 'b-italiana-piano', errori: false }],
      ['/api/scacchi/drill', drill, { linea: 'b-italiana-piano', errori: {} }],
      ['/api/scacchi/partite', creaPartita, { pgn: pgn(), coloreMio: 'W' }],
      ['/api/scacchi/partite', creaPartita, { pgn: pgn(), coloreMio: 'white' }],
      ['/api/scacchi/partite', creaPartita, { pgn: pgn(), fonte: 'PGN' }],
      ['/api/scacchi/partite', creaPartita, { pgn: pgn(), fonte: 'chess.com' }],
      ['/api/scacchi/importa', importa, { azione: 'blocco', archivi: null }],
      ['/api/scacchi/importa', importa, { azione: 'blocco', archivi: {} }],
      ['/api/scacchi/importa', importa, { azione: 'ELENCO' }],
      ['/api/scacchi/importa', importa, { username: ['GiocatoreFinto'] }],
      ['/api/scacchi/importa', importa, { username: {} }],
    ];
    for (const [percorso, gestore, body] of casi) await rifiutata(await inviaA(gestore, percorso, body), `${percorso} ${JSON.stringify(body)}`);
    expect(chiamateChess()).toEqual([]);
    expect(await fotografiaScacchi()).toEqual(prima);
  });

  it('R48 #59 importa blocco con archivi [123], [ARCHIVIO, 123] o un URL d\'archivio con http://: 4xx, nessun URL http:// chiamato, nessuna chiamata a chess.com per [123], nulla scritto (S31, T19)', async () => {
    expect((await salvaImp({ username: 'GiocatoreFinto' }))?.status).toBe(200);
    const prima = await fotografiaScacchi();
    const http = 'http://api.chess.com/pub/player/giocatorefinto/games/2026/11';
    rete = fetchFinto();
    vi.stubGlobal('fetch', rete.f);
    await rifiutata(await inviaA(importa, '/api/scacchi/importa', { azione: 'blocco', archivi: [123] }), 'archivi [123]');
    expect(chiamateChess()).toEqual([]);
    await rifiutata(await inviaA(importa, '/api/scacchi/importa', { azione: 'blocco', archivi: [ARCHIVIO_1, 123] }), 'archivi [ARCHIVIO_1, 123]');
    await rifiutata(await inviaA(importa, '/api/scacchi/importa', { azione: 'blocco', archivi: [http] }), 'http://');
    expect(rete.chiamate.map((c) => c.url)).not.toContain(http);
    expect(rete.chiamate.some((c) => c.url.startsWith('http://'))).toBe(false);
    expect(await fotografiaScacchi()).toEqual(prima);
  });

  it('R48 #60 importa con username: null vale «non mandato»: 200, forma EsitoImport, chiama gli archivi dell\'username salvato (giocatorefinto) (T19)', async () => {
    expect((await salvaImp({ username: 'GiocatoreFinto' }))?.status).toBe(200);
    rete = fetchFinto();
    vi.stubGlobal('fetch', rete.f);
    const r = await inviaA(importa, '/api/scacchi/importa', { username: null });
    expect(r?.status).toBe(200);
    const e = (await r!.json()) as Riga;
    expect([typeof e.importate, typeof e.gia_presenti, typeof e.scartate, Array.isArray(e.mesi)]).toEqual(['number', 'number', 'number', true]);
    const urls = chiamateChess().map((u) => u.toLowerCase());
    expect(urls).toContain('https://api.chess.com/pub/player/giocatorefinto/games/archives');
  });
});
