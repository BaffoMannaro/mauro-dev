import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

// Rotta /api/scacchi/importa: controlli del corpo prima di qualsiasi chiamata a chess.com.
// chess.com, impostazioni e accesso sono finti: qui conta solo la validazione della rotta.

const finti = vi.hoisted(() => ({
  negato: false,
  username: 'Mina' as string | null,
  archivi: [] as string[],
}));
vi.mock('@/lib/scacchi/accesso', () => ({
  richiediGiocatore: vi.fn(async () =>
    finti.negato ? { g: null, negato: NextResponse.json({ error: 'Non autorizzato' }, { status: 401 }) } : { g: { pid: 7 }, negato: null }),
}));
vi.mock('@/lib/scacchi/db', () => ({ leggiImpostazioni: vi.fn(async () => ({ username: finti.username })) }));
vi.mock('@/lib/scacchi/chesscom', () => ({
  importaChesscom: vi.fn(async () => ({ importate: 1, gia_presenti: 0, scartate: 0, mesi: [] })),
  elencoArchivi: vi.fn(async () => ({ username: 'mina', archivi: finti.archivi })),
  importaArchivi: vi.fn(async () => ({ importate: 2, gia_presenti: 0, scartate: 0, mesi: ['2026/11'] })),
  segnaSincronizzato: vi.fn(async () => undefined),
}));

import { POST } from '@/app/api/scacchi/importa/route';
import { elencoArchivi, importaArchivi, importaChesscom, segnaSincronizzato } from './chesscom';

const ARCH = (u: string, mese = '2026/11') => `https://api.chess.com/pub/player/${u}/games/${mese}`;
const post = (corpo: unknown) =>
  POST(new NextRequest('https://app.esempio.test/api/scacchi/importa', {
    method: 'POST',
    body: typeof corpo === 'string' ? corpo : JSON.stringify(corpo),
    headers: { 'content-type': 'application/json' },
  }));
async function no(corpo: unknown, messaggio: string) {
  const r = await post(corpo);
  expect(r.status).toBe(400);
  expect(((await r.json()) as { error: string }).error).toBe(messaggio);
}

beforeEach(() => {
  vi.clearAllMocks();
  finti.negato = false;
  finti.username = 'Mina';
  finti.archivi = [ARCH('mina', '2026/10'), ARCH('mina')];
});

describe('richiesta e corpo', () => {
  it('senza accesso risponde il controllo di accesso', async () => {
    finti.negato = true;
    expect((await post({})).status).toBe(401);
    expect(importaChesscom).not.toHaveBeenCalled();
  });

  it('corpo non JSON: 400', async () => {
    await no('{rotto', 'Corpo JSON non valido');
  });

  it('username deve essere un testo (null o assente vanno bene)', async () => {
    await no({ username: 5 }, 'username: serve un testo');
    await no({ username: ['a'] }, 'username: serve un testo');
    expect((await post({ username: null })).status).toBe(200);
    expect(importaChesscom).toHaveBeenLastCalledWith(7, { username: undefined });
  });

  it('senza azione: import incrementale con lo username passato', async () => {
    const r = await post({ username: 'Altro' });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ importate: 1, gia_presenti: 0, scartate: 0, mesi: [] });
    expect(importaChesscom).toHaveBeenCalledWith(7, { username: 'Altro' });
    expect((await post({ azione: null })).status).toBe(200);
    expect(importaChesscom).toHaveBeenCalledTimes(2);
  });

  it('"elenco" passa lo username', async () => {
    const r = await post({ azione: 'elenco', username: 'x' });
    expect(await r.json()).toEqual({ username: 'mina', archivi: finti.archivi });
    expect(elencoArchivi).toHaveBeenCalledWith(7, 'x');
    expect(importaChesscom).not.toHaveBeenCalled();
  });

  it('azione sconosciuta: 400', async () => {
    await no({ azione: 'tutto' }, "Azione non valida: elenco, blocco o fine (o nessuna per l'import incrementale)");
  });

  it('un errore dentro l\'import diventa una risposta, non un crash', async () => {
    vi.mocked(importaChesscom).mockRejectedValueOnce(new Error('Username chess.com non trovato'));
    await no({}, 'Username chess.com non trovato');
  });
});

describe('"blocco"', () => {
  it('serve un elenco da 1 a 6 URL', async () => {
    const msg = 'archivi: serve un elenco da 1 a 6 URL';
    await no({ azione: 'blocco' }, msg);
    await no({ azione: 'blocco', archivi: ARCH('mina') }, msg);
    await no({ azione: 'blocco', archivi: [] }, msg);
    await no({ azione: 'blocco', archivi: Array.from({ length: 7 }, (_, i) => ARCH('mina', `2026/0${i + 1}`)) }, msg);
    const sei = Array.from({ length: 6 }, (_, i) => ARCH('mina', `2026/0${i + 1}`));
    expect((await post({ azione: 'blocco', archivi: sei })).status).toBe(200);
    expect(importaArchivi).toHaveBeenCalledWith(7, 'Mina', sei);
  });

  it('ogni archivio è un testo', async () => {
    await no({ azione: 'blocco', archivi: [ARCH('mina'), 3] }, 'archivi: ogni archivio è un URL');
    await no({ azione: 'blocco', archivi: [null] }, 'archivi: ogni archivio è un URL');
  });

  it('serve lo username salvato', async () => {
    finti.username = null;
    await no({ azione: 'blocco', archivi: [ARCH('mina')] }, 'Imposta prima lo username chess.com');
    finti.username = '';
    await no({ azione: 'blocco', archivi: [ARCH('mina')] }, 'Imposta prima lo username chess.com');
  });

  it('solo archivi https di chess.com del giocatore', async () => {
    const msg = 'archivi: solo URL https degli archivi chess.com del giocatore';
    for (const url of [
      ARCH('altro'),
      ARCH('mina').replace('https', 'http'),
      `x${ARCH('mina')}`,
      `${ARCH('mina')}/extra`,
      'https://api.chess.com/pub/player/mina/games/26/11',
      'https://api.chess.com/pub/player/mina/games/2026/1',
      'https://api.chess.com/pub/player/mi/na/games/2026/11',
      'https://api.chess.com/pub/player/%E0%A4%A/games/2026/11',
      'https://apixchess.com/pub/player/mina/games/2026/11',
    ]) {
      await no({ azione: 'blocco', archivi: [ARCH('mina'), url] }, msg);
    }
    expect(importaArchivi).not.toHaveBeenCalled();
  });

  it('lo username dell\'URL si confronta senza maiuscole e decodificato', async () => {
    finti.username = 'mina_x';
    const r = await post({ azione: 'blocco', archivi: [ARCH('MINA_X'), ARCH('mina%5Fx', '2026/10')] });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ importate: 2, gia_presenti: 0, scartate: 0, mesi: ['2026/11'] });
  });
});

describe('"fine"', () => {
  it('serve l\'URL dell\'ultimo archivio', async () => {
    const msg = 'ultimo: serve l’URL dell’ultimo archivio';
    await no({ azione: 'fine' }, msg);
    await no({ azione: 'fine', ultimo: '   ' }, msg);
    await no({ azione: 'fine', ultimo: 4 }, msg);
    expect(elencoArchivi).not.toHaveBeenCalled();
  });

  it('segna sincronizzato solo un archivio che esiste davvero', async () => {
    const r = await post({ azione: 'fine', ultimo: ARCH('mina') });
    expect(await r.json()).toEqual({ ok: true });
    expect(elencoArchivi).toHaveBeenCalledWith(7);
    expect(segnaSincronizzato).toHaveBeenCalledWith(7, 'mina', ARCH('mina'));

    vi.mocked(segnaSincronizzato).mockClear();
    const r2 = await post({ azione: 'fine', ultimo: ARCH('mina', '2020/01') });
    expect(r2.status).toBe(200);
    expect(segnaSincronizzato).not.toHaveBeenCalled();
  });
});
