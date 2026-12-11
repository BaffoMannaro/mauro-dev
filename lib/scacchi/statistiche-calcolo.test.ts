import { beforeEach, describe, expect, it, vi } from 'vitest';

// calcolaStatistiche su righe costruite a mano: ogni numero è contato dal test.

// Il modulo importa il database anche se qui non serve.
vi.mock('@/lib/db', () => ({ default: () => { throw new Error('niente database qui'); } }));

import { calcolaStatistiche, finale, pct } from './statistiche';
import { calcolaConfronto } from './confronto';
import type { Review } from './partita';

const INIZIO = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const FINALE = '8/8/4k3/8/8/4K3/4P3/8 w - - 0 1';
type V = { cp: number | null; mate: number | null };
const cp = (x: number): V => ({ cp: x, mate: null });
const matto = (x: number): V => ({ cp: null, mate: x });

function mossa(ply: number, colore: 'w' | 'b', o: { cls?: string; fen?: string; prima?: V; dopo?: V; uci?: string; migliore?: string } = {}) {
  return {
    ply, colore, san: 'x', uci: o.uci ?? 'a2a3', fenPrima: o.fen ?? INIZIO, fenDopo: o.fen ?? INIZIO,
    evalPrima: o.prima ?? cp(0), evalDopo: o.dopo ?? cp(0), migliore: o.migliore ?? o.uci ?? 'a2a3', migliorSan: 'x', pvMigliore: [],
    classificazione: o.cls ?? 'migliore', perdita: 0, accuratezza: 80,
  } as Review['mosse'][number];
}
const rev = (mosse: Review['mosse'], acc: { w: number | null; b: number | null }): Review => ({ versione: 2, mosse, accuratezza: acc, conteggi: {} as Review['conteggi'] });
const pgn = (t: string) => `[Termination "${t}"]\n\n1. e4 *`;

type Riga = Parameters<typeof calcolaStatistiche>[0][number];
const riga = (r: Partial<Riga> & Pick<Riga, 'colore_mio' | 'esito_mio'>): Riga => ({
  id: 0, pgn: pgn(''), cadenza: 'rapid', apertura: null, eco: null, elo_bianco: null, elo_nero: null, giocata_il: null, review: null, ...r,
});

const R1 = riga({
  id: 1, colore_mio: 'w', esito_mio: 'vinta', apertura: 'Italian Game: Giuoco Piano', elo_bianco: 1500, giocata_il: '2026-01-10T08:30:00.000Z', pgn: pgn('mauro won by checkmate'),
  review: rev([
    mossa(1, 'w', { cls: 'imprecisione' }),
    mossa(2, 'b', { cls: 'grave' }),
    // Matto in 3 non giocato e sparito: matto mancato.
    mossa(25, 'w', { cls: 'errore', prima: matto(3), uci: 'a2a3', migliore: 'e2e4', dopo: cp(50) }),
    // Matto ancora presente dopo, o vantaggio "infinito", o mossa del motore: non contano.
    mossa(27, 'w', { prima: matto(2), uci: 'a2a3', migliore: 'e2e4', dopo: matto(4) }),
    mossa(29, 'w', { prima: matto(1), uci: 'a2a3', migliore: 'e2e4', dopo: cp(100000) }),
    mossa(31, 'w', { prima: matto(1), uci: 'e2e4', migliore: 'e2e4', dopo: cp(0) }),
    // Matto per l'avversario: non è un matto mancato.
    mossa(43, 'w', { prima: matto(-3), uci: 'a2a3', migliore: 'e2e4', dopo: cp(0) }),
    mossa(41, 'w', { cls: 'grave', fen: FINALE }),
  ], { w: 80, b: 50 }),
});
const R2 = riga({
  id: 2, colore_mio: 'w', esito_mio: 'persa', cadenza: 'blitz', apertura: 'Italian Game: Two Knights', elo_bianco: 1520, giocata_il: '2026-01-20T13:00:00.000Z', pgn: pgn('x won on time'),
  review: rev([mossa(1, 'w', { cls: 'errore', prima: cp(900) }), mossa(3, 'w', { dopo: cp(300) })], { w: null, b: 70 }),
});
const R3 = riga({ id: 3, colore_mio: 'b', esito_mio: 'patta', elo_nero: 1480, giocata_il: '2026-02-05T20:00:00.000Z', pgn: pgn('Game drawn by stalemate') });
const R4 = riga({ id: 4, colore_mio: 'b', esito_mio: 'persa', cadenza: null, pgn: pgn('x won by resignation') });
const R5 = riga({ id: 5, colore_mio: 'w', esito_mio: 'vinta', cadenza: 'bot', elo_bianco: 800, giocata_il: '2025-12-31T23:30:00.000Z' });
const R6 = riga({
  id: 6, colore_mio: 'b', esito_mio: 'persa', elo_nero: 1490, giocata_il: '2026-01-25T03:00:00.000Z', pgn: pgn('x won - game abandoned'),
  // Matto per il Nero non giocato, ma ancora matto dopo: non conta.
  review: rev([mossa(1, 'w', { cls: 'grave' }), mossa(2, 'b', { cls: 'grave', prima: matto(-2), uci: 'e7e5', migliore: 'd7d5', dopo: matto(-1) })], { w: 10, b: 61.25 }),
});
const RIGHE = [R1, R2, R3, R4, R5, R6];
const e = (n: number, v: number, p: number, x: number) => ({ n, v, p, x });

describe('calcolaStatistiche', () => {
  // Calcolato dentro ogni test: così la copertura per test (Stryker) vede chi esegue cosa.
  let s: ReturnType<typeof calcolaStatistiche>;
  beforeEach(() => { s = calcolaStatistiche(RIGHE); });

  it('esiti per totale, colore, cadenza e anno', () => {
    expect(s.totale).toEqual(e(6, 2, 3, 1));
    expect(s.perColore).toEqual({ w: e(3, 2, 1, 0), b: e(3, 0, 2, 1) });
    expect(s.perCadenza).toEqual({ rapid: e(3, 1, 1, 1), blitz: e(1, 0, 1, 0), altro: e(1, 0, 1, 0), bot: e(1, 1, 0, 0) });
    // Il bot non entra nel rating; l'anno è quello UTC.
    expect(s.perAnno).toEqual([
      { anno: 2025, esiti: e(1, 1, 0, 0), rating: null },
      { anno: 2026, esiti: e(4, 1, 2, 1), rating: 1498 },
    ]);
  });

  it('rating medio per mese e cadenza, in ordine di mese', () => {
    expect(s.ratingMensile).toEqual([
      { mese: '2026-01', cadenza: 'rapid', rating: 1495 },
      { mese: '2026-01', cadenza: 'blitz', rating: 1520 },
      { mese: '2026-02', cadenza: 'rapid', rating: 1480 },
    ]);
  });

  it('fasce orarie con l\'ora di Roma', () => {
    expect(s.perFascia).toEqual([
      { fascia: 'Mattina (6-12)', esiti: e(1, 1, 0, 0) },
      { fascia: 'Pomeriggio (12-18)', esiti: e(1, 0, 1, 0) },
      { fascia: 'Sera (18-24)', esiti: e(1, 0, 0, 1) },
      { fascia: 'Notte (0-6)', esiti: e(2, 1, 1, 0) },
    ]);
  });

  it('aperture per colore e famiglia, le più giocate prima', () => {
    expect(s.aperture).toEqual([
      { colore: 'b', famiglia: 'Fuori catalogo', esiti: e(3, 0, 2, 1) },
      { colore: 'w', famiglia: 'Italian Game', esiti: e(2, 1, 1, 0) },
      { colore: 'w', famiglia: 'Fuori catalogo', esiti: e(1, 1, 0, 0) },
    ]);
  });

  it('come perde e come pareggia', () => {
    expect(s.comePerdo).toEqual({ tempo: 1, abbandono: 1, abbandonata: 1 });
    expect(s.comePareggio).toEqual({ stallo: 1 });
  });

  it('errori dalle partite analizzate: fasi, matti mancati, tempo e vantaggi buttati', () => {
    expect(s.analizzate).toBe(3);
    expect(s.errori).toEqual({
      perFase: {
        apertura: { mosse: 4, imprecisioni: 1, errori: 1, gravi: 1 },
        mediogioco: { mosse: 5, imprecisioni: 0, errori: 1, gravi: 0 },
        finale: { mosse: 1, imprecisioni: 0, errori: 0, gravi: 1 },
      },
      // (80 + 61.25) / 2 = 70.625 → una cifra decimale.
      accuratezzaMedia: 70.6,
      mattiMancati: 1,
      persePerTempoInVantaggio: 1,
      vantaggiButtati: 2,
    });
    expect(s.confronto).toEqual(calcolaConfronto(RIGHE));
  });

  it('nessuna partita: tutto vuoto', () => {
    const v = calcolaStatistiche([]);
    expect(v.totale).toEqual(e(0, 0, 0, 0));
    expect(v.perAnno).toEqual([]);
    expect(v.perFascia.map((f) => f.esiti.n)).toEqual([0, 0, 0, 0]);
    expect(v.errori.accuratezzaMedia).toBeNull();
    expect(v.analizzate).toBe(0);
  });

  it('persa per tempo in svantaggio o senza mosse analizzate: non è "in vantaggio"', () => {
    const svantaggio = riga({ colore_mio: 'w', esito_mio: 'persa', pgn: pgn('x won on time'), review: rev([mossa(1, 'w', { dopo: cp(-300) })], { w: 50, b: 50 }) });
    expect(calcolaStatistiche([svantaggio]).errori.persePerTempoInVantaggio).toBe(0);
    const vuota = riga({ colore_mio: 'w', esito_mio: 'persa', pgn: pgn('x won on time'), review: rev([], { w: null, b: null }) });
    const sv = calcolaStatistiche([vuota]);
    expect(sv.errori.persePerTempoInVantaggio).toBe(0);
    expect(sv.errori.vantaggiButtati).toBe(0);
    // Per il Nero il vantaggio si legge al contrario.
    const nero = riga({ colore_mio: 'b', esito_mio: 'persa', pgn: pgn('x won on time'), review: rev([mossa(2, 'b', { dopo: cp(-300) })], { w: 50, b: 50 }) });
    expect(calcolaStatistiche([nero]).errori.persePerTempoInVantaggio).toBe(1);
    // Vantaggio all'85% e patta: buttato; sotto l'85% no.
    const patta = (x: number) => riga({ colore_mio: 'w', esito_mio: 'patta', review: rev([mossa(1, 'w', { prima: cp(x) })], { w: 50, b: 50 }) });
    expect(calcolaStatistiche([patta(900)]).errori.vantaggiButtati).toBe(1);
    expect(calcolaStatistiche([patta(100)]).errori.vantaggiButtati).toBe(0);
  });
});

describe('finale e pct', () => {
  it('riconosce come è finita dal tag Termination', () => {
    expect(finale(pgn('mauro won by checkmate'))).toBe('matto');
    expect(finale(pgn('x won by RESIGNATION'))).toBe('abbandono');
    expect(finale(pgn('x won on time'))).toBe('tempo');
    expect(finale(pgn('x won - game abandoned'))).toBe('abbandonata');
    expect(finale(pgn('Game drawn by agreement'))).toBe('accordo');
    expect(finale(pgn('Game drawn by repetition'))).toBe('ripetizione');
    expect(finale(pgn('Game drawn by stalemate'))).toBe('stallo');
    expect(finale(pgn('Game drawn by insufficient material'))).toBe('materiale insufficiente');
    expect(finale(pgn('Game drawn by 50-move rule'))).toBe('50 mosse');
    expect(finale(pgn('qualcos\'altro'))).toBe('altro');
    expect(finale('1. e4 *')).toBe('altro');
  });

  it('pct: percentuale intera, null senza partite', () => {
    expect(pct(1, 3)).toBe(33);
    expect(pct(2, 3)).toBe(67);
    expect(pct(0, 0)).toBeNull();
  });
});
