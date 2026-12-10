import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Motore } from './motore';
import { TABELLA } from './livelli-bot';

// Stockfish finto: risponde ai comandi UCI come il Web Worker vero, con righe preparate dal test.
class FintoWorker {
  static ultimo: FintoWorker;
  onmessage: ((e: { data: string }) => void) | null = null;
  comandi: string[] = [];
  /** Righe da mandare al prossimo "go" (bestmove compreso). */
  risposte: string[][] = [];
  chiuso = false;
  constructor(public url: string) {
    FintoWorker.ultimo = this;
  }
  private manda(r: string) {
    queueMicrotask(() => this.onmessage?.({ data: r }));
  }
  postMessage(c: string) {
    this.comandi.push(c);
    if (c === 'uci') this.manda('uciok');
    else if (c === 'isready') this.manda('readyok');
    else if (c.startsWith('go')) for (const r of this.risposte.shift() ?? ['bestmove (none)']) this.manda(r);
  }
  terminate() {
    this.chiuso = true;
  }
}

const INIZIO = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const NERO = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';

beforeEach(() => {
  vi.stubGlobal('Worker', FintoWorker);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Motore.analizza', () => {
  it('carica il motore dal percorso pubblico e legge le due linee migliori', async () => {
    const m = new Motore();
    const w = FintoWorker.ultimo;
    expect(w.url).toBe('/scacchi/engine/stockfish-19-lite-single.js');
    w.risposte.push([
      'info depth 10 seldepth 12 multipv 1 score cp 35 nodes 1 pv e2e4 e7e5',
      'info depth 10 seldepth 12 multipv 2 score cp 20 nodes 1 pv d2d4 d7d5',
      'info depth 10 currmove e2e4',
      'bestmove e2e4 ponder e7e5',
    ]);
    const aggiornamenti: number[] = [];
    const a = await m.analizza(INIZIO, 10, (x) => aggiornamenti.push(x.eval.cp ?? 0));
    expect(a).toEqual({ fen: INIZIO, eval: { cp: 35, mate: null }, migliore: 'e2e4', pv: ['e2e4', 'e7e5'], seconda: { cp: 20, mate: null }, profondita: 10 });
    expect(aggiornamenti).toEqual([35]);
    expect(w.comandi).toContain('setoption name UCI_LimitStrength value false');
    expect(w.comandi).toContain('setoption name Skill Level value 20');
    expect(w.comandi).toContain('setoption name MultiPV value 2');
    expect(w.comandi).toContain(`position fen ${INIZIO}`);
    expect(w.comandi).toContain('go depth 10');
  });

  it('profondità predefinita 14', async () => {
    const m = new Motore();
    FintoWorker.ultimo.risposte.push(['bestmove e2e4']);
    await m.analizza(INIZIO);
    expect(FintoWorker.ultimo.comandi).toContain('go depth 14');
  });

  it('con il Nero al tratto gira le valutazioni dal punto di vista del Bianco', async () => {
    const m = new Motore();
    FintoWorker.ultimo.risposte.push(['info depth 8 multipv 1 score cp 50 pv e7e5', 'info depth 8 multipv 2 score mate 3 pv d7d5', 'bestmove e7e5']);
    const a = await m.analizza(NERO, 8);
    expect(a.eval).toEqual({ cp: -50, mate: null });
    expect(a.seconda).toEqual({ cp: null, mate: -3 });
  });

  it('matto per il Bianco resta positivo; "mate 0" diventa un valore enorme contro chi muove', async () => {
    const m = new Motore();
    FintoWorker.ultimo.risposte.push(['info depth 5 multipv 1 score mate 2 pv d1h5', 'bestmove d1h5']);
    expect((await m.analizza(INIZIO, 5)).eval).toEqual({ cp: null, mate: 2 });
    FintoWorker.ultimo.risposte.push(['info depth 5 score mate 0 pv a7a6', 'bestmove a7a6']);
    expect((await m.analizza(NERO, 5)).eval).toEqual({ cp: 100000, mate: null });
    FintoWorker.ultimo.risposte.push(['info depth 5 score mate 0 pv a2a3', 'bestmove a2a3']);
    expect((await m.analizza(INIZIO, 5)).eval).toEqual({ cp: -100000, mate: null });
  });

  it('senza righe di analisi: valutazione 0 e nessuna mossa', async () => {
    const m = new Motore();
    FintoWorker.ultimo.risposte.push(['bestmove (none)']);
    const a = await m.analizza(INIZIO, 6);
    expect(a).toEqual({ fen: INIZIO, eval: { cp: 0, mate: null }, migliore: null, pv: [], seconda: null, profondita: 0 });
  });

  it('a partita finita non interroga il motore', async () => {
    const m = new Motore();
    const matto = 'rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3';
    expect(await m.analizza(matto)).toEqual({ fen: matto, eval: { cp: -100000, mate: null }, migliore: null, pv: [], seconda: null, profondita: 0 });
    const mattoNero = 'rnbqkbnr/ppppp2p/5p2/6pQ/4P3/3P4/PPP2PPP/RNB1KBNR b KQkq - 1 3';
    expect((await m.analizza(mattoNero)).eval).toEqual({ cp: 100000, mate: null });
    const stallo = '7k/5Q2/6K1/8/8/8/8/8 b - - 0 1';
    expect((await m.analizza(stallo)).eval).toEqual({ cp: 0, mate: null });
    expect(FintoWorker.ultimo.comandi.some((c) => c.startsWith('go'))).toBe(false);
  });

  it('esegue un lavoro alla volta, in ordine', async () => {
    const m = new Motore();
    const w = FintoWorker.ultimo;
    w.risposte.push(['info depth 4 multipv 1 score cp 10 pv e2e4', 'bestmove e2e4'], ['info depth 4 multipv 1 score cp 20 pv d2d4', 'bestmove d2d4']);
    const [a, b] = await Promise.all([m.analizza(INIZIO, 4), m.analizza(INIZIO, 4)]);
    expect([a.migliore, b.migliore]).toEqual(['e2e4', 'd2d4']);
    const go = w.comandi.filter((c) => c.startsWith('go') || c.startsWith('position'));
    expect(go).toEqual([`position fen ${INIZIO}`, 'go depth 4', `position fen ${INIZIO}`, 'go depth 4']);
  });

  it('una FEN non valida si rifiuta subito, senza toccare il motore', () => {
    const m = new Motore();
    expect(() => m.analizza('fen sbagliata')).toThrow();
    expect(FintoWorker.ultimo.comandi.some((c) => c.startsWith('position'))).toBe(false);
  });
});

describe('Motore.mossaBot', () => {
  it('livelli manuali: skill, MultiPV e profondità della tabella, poi la migliore', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.99);
    const m = new Motore();
    const w = FintoWorker.ultimo;
    const l = TABELLA[1200];
    w.risposte.push(['info depth 1 multipv 1 score cp 30 pv e2e4', 'info depth 1 multipv 2 score cp 10 pv a2a3', 'bestmove e2e4']);
    expect(await m.mossaBot(INIZIO, 1200)).toBe('e2e4');
    expect(w.comandi).toContain(`setoption name MultiPV value ${l.multipv}`);
    expect(w.comandi).toContain('setoption name UCI_LimitStrength value false');
    expect(w.comandi).toContain(`setoption name Skill Level value ${l.skill}`);
    expect(w.comandi).toContain(`go depth ${l.depth}`);
  });

  it('livelli manuali: a volte gioca una delle candidate', async () => {
    const numeri = [0, 0.6];
    vi.spyOn(Math, 'random').mockImplementation(() => numeri.shift() ?? 0);
    const m = new Motore();
    FintoWorker.ultimo.risposte.push(['info depth 1 multipv 1 score cp 30 pv e2e4', 'info depth 1 multipv 2 score cp 10 pv a2a3', 'info depth 1 score cp 5 pv h2h3', 'bestmove e2e4']);
    // candidate: [h2h3 (riga senza multipv = 1), a2a3] -> 0.6 * 2 = 1 -> a2a3
    expect(await m.mossaBot(INIZIO, 1200)).toBe('a2a3');
  });

  it('livelli umani: valuta tutte le mosse e sceglie con il profilo di errori', async () => {
    const m = new Motore();
    const w = FintoWorker.ultimo;
    const l = TABELLA[200];
    expect(l.profilo).toBeDefined();
    const righe = [
      'info depth 8 multipv 1 score cp 100 pv e2e4 e7e5',
      'info depth 8 multipv 2 score cp -150 pv f2f3 e7e5',
      'info depth 8 multipv 3 score cp -300 pv g2g4 d7d5',
      'bestmove e2e4',
    ];
    // Primo numero sotto la soglia degli errori gravi, secondo per la scelta tra i gravi.
    const numeri = [0, 0];
    vi.spyOn(Math, 'random').mockImplementation(() => numeri.shift() ?? 0.99);
    w.risposte.push(righe);
    expect(await m.mossaBot(INIZIO, 200)).toBe('f2f3');
    expect(w.comandi).toContain(`setoption name MultiPV value ${l.multipv}`);
    expect(w.comandi).toContain('setoption name UCI_LimitStrength value false');
    expect(w.comandi).toContain(`setoption name Skill Level value ${l.skill}`);
    expect(w.comandi).toContain(`go depth ${l.depth}`);
    // Numero alto: nessun errore, gioca la migliore.
    w.risposte.push(righe);
    expect(await m.mossaBot(INIZIO, 200)).toBe('e2e4');
  });

  it('livelli umani: senza righe valutate gioca la mossa del motore', async () => {
    const m = new Motore();
    FintoWorker.ultimo.risposte.push(['bestmove d2d4']);
    expect(await m.mossaBot(INIZIO, 400)).toBe('d2d4');
  });

  it('livelli alti: limite di forza di Stockfish con un numero fisso di posizioni', async () => {
    const m = new Motore();
    const w = FintoWorker.ultimo;
    const l = TABELLA[3000];
    w.risposte.push(['info depth 12 score cp 40 pv g1f3', 'bestmove g1f3']);
    expect(await m.mossaBot(INIZIO, 3000)).toBe('g1f3');
    expect(w.comandi).toContain('setoption name UCI_LimitStrength value true');
    expect(w.comandi).toContain(`setoption name UCI_Elo value ${l.elo}`);
    expect(w.comandi).toContain('setoption name MultiPV value 1');
    expect(w.comandi).toContain('setoption name Skill Level value 20');
    expect(w.comandi).toContain(`go nodes ${l.nodi}`);
    expect(l.nodi).toBe(250000);
  });

  it('senza mosse restituisce null', async () => {
    const m = new Motore();
    FintoWorker.ultimo.risposte.push(['bestmove (none)']);
    expect(await m.mossaBot(INIZIO, 1600)).toBe(null);
    FintoWorker.ultimo.risposte.push(['bestmove']);
    expect(await m.mossaBot(INIZIO, 1600)).toBe(null);
  });
});

describe('Motore: stop e chiusura', () => {
  it('stop manda il comando, chiudi termina il worker', () => {
    const m = new Motore();
    m.stop();
    expect(FintoWorker.ultimo.comandi).toContain('stop');
    m.chiudi();
    expect(FintoWorker.ultimo.chiuso).toBe(true);
  });
});
