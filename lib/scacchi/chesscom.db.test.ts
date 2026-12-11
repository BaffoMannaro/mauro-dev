import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Import da chess.com con un'API finta: archivi, filtri, colore, errori e sincronizzazione.

vi.mock('@/lib/db', async () => {
  const { creaSql } = await import('@/test/db-pglite');
  return { default: creaSql().sql };
});

import { elencoArchivi, importaArchivi, importaChesscom, segnaSincronizzato } from './chesscom';
import { creaProfilo, leggiImpostazioni, leggiPartita, listaPartite, salvaImpostazioni } from './db';

const BASE = 'https://api.chess.com/pub/player';
const pgn = (w: string, b: string, n: number) => `[White "${w}"]\n[Black "${b}"]\n[Result "1-0"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bc4 Nf6 ${n}. a3 1-0`.replace(` ${n}. a3`, ' 4. a3');

type Risposta = { status?: number; corpo?: unknown };
let api: Record<string, Risposta> = {};
const chiamate: { url: string; init?: RequestInit }[] = [];
const veraFetch = globalThis.fetch;
globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
  chiamate.push({ url: String(url), init });
  const r = api[String(url)];
  if (!r) return new Response('nessuna', { status: 404 });
  return new Response(JSON.stringify(r.corpo ?? {}), { status: r.status ?? 200 });
}) as typeof fetch;
afterAll(() => {
  globalThis.fetch = veraFetch;
});

const arch = (u: string, m: string) => `${BASE}/${u}/games/${m}`;
const gioco = (u: string, extra: Record<string, unknown> = {}) => ({
  url: `https://www.chess.com/game/live/${u}`,
  pgn: pgn('Mina', 'Altro', 4).replace('Mina', `Mina${u}`),
  time_class: 'rapid',
  rules: 'chess',
  end_time: 1765000000,
  white: { username: 'Mina' },
  black: { username: 'Altro' },
  ...extra,
});

let pid: number;
beforeEach(async () => {
  api = {};
  chiamate.length = 0;
  pid = await creaProfilo({ nome: `P${Math.random().toString(36).slice(2, 8)}` });
});

describe('importaArchivi', () => {
  it('importa, scarta le varianti e i PGN mancanti o rotti, riconosce il colore', async () => {
    api[arch('mina', '2026/11')] = {
      corpo: {
        games: [
          gioco('1'),
          gioco('2', { white: { username: 'Altro' }, black: { username: 'MINA' } }),
          gioco('3', { white: { username: 'x' }, black: { username: 'y' }, time_class: undefined, end_time: undefined }),
          gioco('4', { rules: 'chess960' }),
          gioco('5', { pgn: undefined }),
          gioco('6', { pgn: 'non è un pgn {' }),
          gioco('7', { rules: undefined }),
        ],
      },
    };
    const e = await importaArchivi(pid, 'mina', [arch('mina', '2026/11')]);
    expect(e).toEqual({ importate: 4, gia_presenti: 0, scartate: 3, mesi: ['2026/11'] });
    const righe = await listaPartite(pid, {});
    const per = (n: string) => righe.find((r) => r.url === `https://www.chess.com/game/live/${n}`)!;
    expect(per('1').colore_mio).toBe('w');
    expect(per('2').colore_mio).toBe('b');
    expect(per('3').colore_mio).toBeNull();
    const p1 = (await leggiPartita(pid, per('1').id))!;
    expect(p1.cadenza).toBe('rapid');
    expect(p1.fonte).toBe('chesscom');
    expect(new Date(p1.giocata_il!).toISOString()).toBe(new Date(1765000000 * 1000).toISOString());
    expect((await leggiPartita(pid, per('3').id))!.cadenza).toBeNull();

    // Di nuovo: già presenti.
    const di = await importaArchivi(pid, 'mina', [arch('mina', '2026/11')]);
    expect(di).toMatchObject({ importate: 0, gia_presenti: 4, scartate: 3 });
  });

  it('accetta solo archivi del giocatore; nessun archivio, niente chiamate', async () => {
    await expect(importaArchivi(pid, 'mina', [arch('mina', '2026/11'), arch('altro', '2026/11')])).rejects.toThrow('Archivio non valido');
    await expect(importaArchivi(pid, 'mina', ['https://evil.test/pub/player/mina/games/2026/11'])).rejects.toThrow('Archivio non valido');
    expect(chiamate).toHaveLength(0);
    expect(await importaArchivi(pid, 'mina', [])).toEqual({ importate: 0, gia_presenti: 0, scartate: 0, mesi: [] });
  });

  it('chiama chess.com con le intestazioni giuste e riporta gli errori HTTP', async () => {
    api[arch('mina', '2026/10')] = { corpo: { games: [] } };
    await importaArchivi(pid, 'mina', [arch('mina', '2026/10')]);
    expect(chiamate[0].init).toMatchObject({ cache: 'no-store', headers: { 'User-Agent': 'maurodev-scacchi/1.0', Accept: 'application/json' } });
    api[arch('mina', '2026/09')] = { status: 500 };
    await expect(importaArchivi(pid, 'mina', [arch('mina', '2026/09')])).rejects.toThrow('chess.com ha risposto 500');
    await expect(importaArchivi(pid, 'mina', [arch('mina', '2026/08')])).rejects.toThrow('Utente chess.com non trovato');
  });
});

describe('importaChesscom', () => {
  const archivi = (u: string, mesi: string[]) => {
    api[`${BASE}/${u}/games/archives`] = { corpo: { archives: mesi.map((m) => arch(u, m)) } };
    for (const m of mesi) api[arch(u, m)] = { corpo: { games: [] } };
  };

  it('senza username: errore', async () => {
    await expect(importaChesscom(pid)).rejects.toThrow('Imposta prima lo username chess.com');
    await expect(importaChesscom(pid, { username: '   ' })).rejects.toThrow('Imposta prima lo username chess.com');
  });

  it('primo import: ultimi 6 mesi (o mesiIniziali), salva username e ultimo archivio', async () => {
    const mesi = ['2026/01', '2026/02', '2026/03', '2026/04', '2026/05', '2026/06', '2026/07', '2026/08'];
    archivi('mina', mesi);
    const e = await importaChesscom(pid, { username: '  MINA ' });
    expect(e.mesi).toEqual(mesi.slice(-6));
    expect(chiamate[0].url).toBe(`${BASE}/mina/games/archives`);
    expect(await leggiImpostazioni(pid)).toMatchObject({ username: 'mina', ultimoArchivio: arch('mina', '2026/08') });

    const altro = await creaProfilo({ nome: `Q${Math.random().toString(36).slice(2, 8)}` });
    const e2 = await importaChesscom(altro, { username: 'mina', mesiIniziali: 2 });
    expect(e2.mesi).toEqual(['2026/07', '2026/08']);
  });

  it('import successivi: dal mese dell\'ultimo archivio in poi, lo stesso mese si rilegge', async () => {
    archivi('mina', ['2026/06', '2026/07', '2026/08']);
    await salvaImpostazioni(pid, { username: 'mina' });
    await salvaImpostazioni(pid, { username: 'mina', ultimoArchivio: arch('mina', '2026/07') });
    expect((await importaChesscom(pid)).mesi).toEqual(['2026/07', '2026/08']);
    expect((await leggiImpostazioni(pid)).ultimoArchivio).toBe(arch('mina', '2026/08'));
    // Ultimo archivio più recente di tutti: si rilegge comunque l'ultimo mese.
    await salvaImpostazioni(pid, { username: 'mina', ultimoArchivio: arch('mina', '2027/01') });
    expect((await importaChesscom(pid)).mesi).toEqual(['2026/08']);
  });

  it('cambiando username si riparte dall\'inizio', async () => {
    archivi('nuovo', ['2026/01', '2026/02']);
    await salvaImpostazioni(pid, { username: 'mina' });
    await salvaImpostazioni(pid, { username: 'mina', ultimoArchivio: arch('mina', '2026/08') });
    expect((await importaChesscom(pid, { username: 'nuovo' })).mesi).toEqual(['2026/01', '2026/02']);
    expect(await leggiImpostazioni(pid)).toMatchObject({ username: 'nuovo', ultimoArchivio: arch('nuovo', '2026/02') });
  });

  it('nessun archivio: niente da importare, ultimo archivio invariato', async () => {
    archivi('vuoto', []);
    const e = await importaChesscom(pid, { username: 'vuoto' });
    expect(e).toEqual({ importate: 0, gia_presenti: 0, scartate: 0, mesi: [] });
    expect((await leggiImpostazioni(pid)).ultimoArchivio).toBeNull();
  });

  it('username con caratteri speciali codificato nell\'URL; 404 = utente inesistente', async () => {
    await expect(importaChesscom(pid, { username: 'a b' })).rejects.toThrow('Utente chess.com non trovato');
    expect(chiamate[0].url).toBe(`${BASE}/a%20b/games/archives`);
  });
});

describe('elencoArchivi e segnaSincronizzato', () => {
  it('elenca gli archivi, salva lo username se cambia', async () => {
    api[`${BASE}/mina/games/archives`] = { corpo: { archives: [arch('mina', '2026/01')] } };
    await expect(elencoArchivi(pid)).rejects.toThrow('Imposta prima lo username chess.com');
    expect(await elencoArchivi(pid, ' Mina ')).toEqual({ username: 'mina', archivi: [arch('mina', '2026/01')] });
    expect((await leggiImpostazioni(pid)).username).toBe('mina');
    expect(await elencoArchivi(pid)).toEqual({ username: 'mina', archivi: [arch('mina', '2026/01')] });
  });

  it('segna sincronizzato fino all\'archivio indicato', async () => {
    await salvaImpostazioni(pid, { username: 'mina' });
    await segnaSincronizzato(pid, 'mina', arch('mina', '2026/05'));
    expect(await leggiImpostazioni(pid)).toMatchObject({ username: 'mina', ultimoArchivio: arch('mina', '2026/05') });
  });
});
