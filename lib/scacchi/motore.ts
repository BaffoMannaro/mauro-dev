'use client';
// Wrapper UCI su Stockfish (WASM, lite single-thread) in un Web Worker.
// Le valutazioni sono restituite dal punto di vista del Bianco.
import { Chess } from 'chess.js';
import type { Valutazione } from './classifica';
import type { AnalisiPosizione } from './partita';
import { livelloBot, sceltaBot, sceltaUmana, type Candidata } from './livelli-bot';

const PERCORSO = '/scacchi/engine/stockfish-19-lite-single.js';

type Linea = { multipv: number; depth: number; eval: Valutazione; pv: string[] };

function alBianco(fen: string, v: Valutazione): Valutazione {
  const nero = fen.split(' ')[1] === 'b';
  if (v.mate !== null) {
    if (v.mate === 0) return { cp: nero ? 100000 : -100000, mate: null }; // chi muove è matto
    return { cp: null, mate: nero ? -v.mate : v.mate };
  }
  return { cp: nero ? -(v.cp ?? 0) : v.cp, mate: null };
}

function leggiInfo(riga: string): Linea | null {
  if (!riga.startsWith('info') || !riga.includes(' pv ') || !riga.includes(' score ')) return null;
  const t = riga.split(' ');
  const get = (k: string) => {
    const i = t.indexOf(k);
    return i >= 0 ? t[i + 1] : undefined;
  };
  const tipo = get('score');
  const i = t.indexOf('score');
  const val = Number(t[i + 2]);
  const pvI = t.indexOf('pv');
  return {
    multipv: Number(get('multipv') ?? 1),
    depth: Number(get('depth') ?? 0),
    eval: tipo === 'mate' ? { cp: null, mate: val } : { cp: val, mate: null },
    pv: t.slice(pvI + 1),
  };
}

export class Motore {
  private w: Worker;
  private coda: Promise<unknown> = Promise.resolve();
  private ascoltatori = new Set<(r: string) => void>();
  private pronto: Promise<void>;

  constructor() {
    this.w = new Worker(PERCORSO);
    this.w.onmessage = (e) => {
      const r = String(e.data);
      for (const f of this.ascoltatori) f(r);
    };
    this.pronto = this.attendi('uci', (r) => r === 'uciok').then(() => undefined);
  }

  private invia(c: string) {
    this.w.postMessage(c);
  }

  private attendi(cmd: string, fine: (r: string) => boolean, onRiga?: (r: string) => void): Promise<string> {
    return new Promise((ok) => {
      const f = (r: string) => {
        onRiga?.(r);
        if (fine(r)) {
          this.ascoltatori.delete(f);
          ok(r);
        }
      };
      this.ascoltatori.add(f);
      this.invia(cmd);
    });
  }

  /** Esegue un lavoro alla volta, in ordine. */
  private inCoda<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.coda.then(fn, fn);
    this.coda = p.catch(() => undefined);
    return p;
  }

  private async opzioni(o: Record<string, string | number | boolean>) {
    await this.pronto;
    for (const [k, v] of Object.entries(o)) this.invia(`setoption name ${k} value ${v}`);
    await this.attendi('isready', (r) => r === 'readyok');
  }

  /** Analisi di una posizione (miglior linea + seconda linea). */
  analizza(fen: string, profondita = 14, onAggiorna?: (a: AnalisiPosizione) => void): Promise<AnalisiPosizione> {
    const fine = new Chess(fen);
    if (fine.isGameOver()) {
      // Matto: chi deve muovere ha perso. Stallo o patta: 0.
      const cp = fine.isCheckmate() ? (fine.turn() === 'w' ? -100000 : 100000) : 0;
      return Promise.resolve({ fen, eval: { cp, mate: null }, migliore: null, pv: [], seconda: null, profondita: 0 });
    }
    return this.inCoda(async () => {
      await this.opzioni({ UCI_LimitStrength: false, 'Skill Level': 20, MultiPV: 2 });
      const linee: Record<number, Linea> = {};
      const crea = (): AnalisiPosizione => {
        const l1 = linee[1];
        const l2 = linee[2];
        return {
          fen,
          eval: l1 ? alBianco(fen, l1.eval) : { cp: 0, mate: null },
          migliore: l1?.pv[0] ?? null,
          pv: l1?.pv ?? [],
          seconda: l2 ? alBianco(fen, l2.eval) : null,
          profondita: l1?.depth ?? 0,
        };
      };
      this.invia(`position fen ${fen}`);
      const best = await this.attendi(`go depth ${profondita}`, (r) => r.startsWith('bestmove'), (r) => {
        const l = leggiInfo(r);
        if (l) {
          linee[l.multipv] = l;
          if (l.multipv === 1) onAggiorna?.(crea());
        }
      });
      const a = crea();
      if (best.includes('(none)')) a.migliore = null;
      return a;
    });
  }

  /** Mossa del bot a un livello Elo. Restituisce la mossa in UCI. */
  mossaBot(fen: string, elo: number): Promise<string | null> {
    const liv = livelloBot(elo);
    return this.inCoda(async () => {
      if (liv.elo) {
        await this.opzioni({ MultiPV: 1, 'Skill Level': 20, UCI_LimitStrength: true, UCI_Elo: liv.elo });
      } else {
        await this.opzioni({ MultiPV: liv.multipv, UCI_LimitStrength: false, 'Skill Level': liv.skill });
      }
      this.invia(`position fen ${fen}`);
      const candidati: string[] = [];
      const valutate: Candidata[] = [];
      const best = await this.attendi(
        liv.elo ? `go nodes ${liv.nodi}` : `go depth ${liv.depth}`,
        (r) => r.startsWith('bestmove'),
        (r) => {
          const l = leggiInfo(r);
          if (!l || !l.pv[0]) return;
          candidati[l.multipv - 1] = l.pv[0];
          valutate[l.multipv - 1] = { uci: l.pv[0], eval: l.eval };
        }
      );
      const m = best.split(' ')[1];
      if (!m || m === '(none)') return null;
      // Livelli umani: sbaglia con la frequenza di un giocatore vero di quel livello.
      if (liv.profilo) return sceltaUmana(valutate, liv.profilo) ?? m;
      // Ai livelli bassi a volte sceglie una delle alternative: errori "umani".
      return sceltaBot(liv, m, candidati);
    });
  }

  stop() {
    this.invia('stop');
  }

  chiudi() {
    this.w.terminate();
  }
}
