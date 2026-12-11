// Livelli dei bot di "Gioca contro il computer".
import { cpEquivalente, probVittoria, type Valutazione } from './classifica';
//
// Taratura del 10-11/12/2026.
// - Da 200 a 1600 i bot sbagliano come persone vere di quel livello: frequenza di imprecisioni, errori ed
//   errori gravi presa dalle partite analizzate di Mauro e Mina (circa 200, 850 e 1000 su chess.com) e
//   interpolata tra un livello e l'altro. Verifica: partite tra bot analizzate con la Game Review; a 200,
//   800 e 1000 errori gravi e accuratezza coincidono con quelli umani (es. 800: 7,3 errori gravi ogni 100
//   mosse contro 7,7). I numeri del profilo sono più alti di quelli misurati perché nelle posizioni già
//   decise nessuna mossa conta come errore.
// - Da 1800 in su il limite di forza di Stockfish, con un numero fisso di posizioni per mossa. Il limite
//   2000 fa il 77% contro il bot umano 1600 (circa 200 punti sopra), per questo il livello 1800 lo usa.
// - Ogni livello batte quello sotto (partite tra bot, 40 per coppia).
// Prima della taratura i bot bassi non sbagliavano mai di grosso (il "400" metteva in difficoltà anche un
// giocatore 880 di chess.com) e il "1400" perdeva 19 partite su 20 contro il "1200".

export type LivelloBot = {
  /**
   * Se presente si usa il limite di forza di Stockfish (UCI_Elo) e una ricerca di `nodi` posizioni.
   * Nodi e non tempo: con un tempo fisso un telefono lento cerca meno e il bot gioca più debole.
   */
  elo?: number;
  skill: number;
  depth: number;
  /** Quante mosse candidate chiedere al motore. */
  multipv: number;
  /** Posizioni da esplorare per mossa (solo col limite di Stockfish; 0 altrimenti). */
  nodi: number;
  /**
   * Livelli "umani": il motore valuta tutte le mosse e il bot sbaglia con la frequenza di un giocatore
   * vero di quel livello (vedi sceltaUmana).
   */
  profilo?: ProfiloErrori;
};

/** Errori ogni 100 mosse, con le soglie della Game Review (classifica.ts). */
export type ProfiloErrori = { imprecisioni: number; errori: number; gravi: number };

/** Una mossa valutata dal motore, dal punto di vista di chi muove. */
export type Candidata = { uci: string; eval: Valutazione };

/** Righe chieste al motore per i livelli umani: in pratica tutte le mosse legali. */
export const MULTIPV_UMANO = 60;
/** Profondità dei livelli umani: abbastanza per riconoscere un pezzo in presa (0,1-0,3 s a mossa). */
export const PROFONDITA_UMANO = 8;

export const BOT = [
  { elo: 200, nome: 'Primi passi' },
  { elo: 400, nome: 'Principiante' },
  { elo: 600, nome: 'Novizio' },
  { elo: 800, nome: 'Dilettante' },
  { elo: 1000, nome: 'Circolo' },
  { elo: 1200, nome: 'Agonista' },
  { elo: 1400, nome: 'Esperto' },
  { elo: 1600, nome: 'Avanzato' },
  { elo: 1800, nome: 'Candidato Maestro' },
  { elo: 2000, nome: 'Maestro' },
  { elo: 2200, nome: 'Maestro FIDE' },
  { elo: 2500, nome: 'Grande Maestro' },
  { elo: 3000, nome: 'Motore' },
];

/** Circa 0,6 secondi a mossa su un computer, un po' di più su un telefono. */
export const NODI_BOT = 250_000;

const s = (elo: number): LivelloBot => ({ elo, skill: 20, depth: 0, multipv: 1, nodi: NODI_BOT });
const u = (imprecisioni: number, errori: number, gravi: number): LivelloBot => ({
  skill: 20,
  depth: PROFONDITA_UMANO,
  multipv: MULTIPV_UMANO,
  nodi: 0,
  profilo: { imprecisioni, errori, gravi },
});

/** Impostazioni per ogni livello, in ordine crescente di forza. */
export const TABELLA: Record<number, LivelloBot> = {
  200: u(20, 20, 32),
  400: u(18, 17, 25),
  600: u(16, 13, 19),
  800: u(14, 5, 14),
  1000: u(12, 5, 10),
  1200: u(10, 4.5, 6.5),
  1400: u(8, 3.5, 4),
  1600: u(6, 2.5, 2.5),
  1800: s(2000),
  2000: s(2200),
  2200: s(2500),
  2500: s(2800),
  3000: s(3190),
};

/** Livello per un Elo: il più alto della tabella che non lo supera (sotto il minimo, il minimo). */
export function livelloBot(elo: number): LivelloBot {
  let scelto = BOT[0].elo;
  for (const b of BOT) if (b.elo <= elo) scelto = b.elo;
  return TABELLA[scelto];
}

type Fascia = 'buona' | 'imprecisione' | 'errore' | 'grave';
const DAL_PEGGIORE: Fascia[] = ['grave', 'errore', 'imprecisione', 'buona'];

/** Fascia di una mossa dalla probabilità di vittoria persa, con le soglie della Game Review. */
export function fasciaErrore(perdita: number): Fascia {
  if (perdita <= 0.05) return 'buona';
  if (perdita <= 0.1) return 'imprecisione';
  if (perdita <= 0.2) return 'errore';
  return 'grave';
}

/**
 * Mossa di un livello umano. Si estrae il tipo di mossa con le frequenze del profilo (errori ogni 100
 * mosse) e si sceglie una mossa di quel tipo; se nella posizione non ce n'è, si scende al tipo più lieve.
 * Tra gli errori gravi si sceglie uno dei tre meno pesanti: un pezzo lasciato in presa, non la donna
 * regalata senza motivo; tra le mosse buone si preferiscono le migliori. `caso` restituisce un numero in [0, 1).
 */
export function sceltaUmana(candidate: Candidata[], profilo: ProfiloErrori, caso: () => number = Math.random): string | null {
  const valide = candidate.filter((c) => c?.uci);
  if (valide.length === 0) return null;
  const prob = (c: Candidata) => probVittoria(c.eval);
  const massima = Math.max(...valide.map(prob));
  const gruppi: Record<Fascia, Candidata[]> = { buona: [], imprecisione: [], errore: [], grave: [] };
  for (const c of valide) gruppi[fasciaErrore(massima - prob(c))].push(c);
  const r = caso() * 100;
  const voluta: Fascia =
    r < profilo.gravi
      ? 'grave'
      : r < profilo.gravi + profilo.errori
        ? 'errore'
        : r < profilo.gravi + profilo.errori + profilo.imprecisioni
          ? 'imprecisione'
          : 'buona';
  for (const f of DAL_PEGGIORE.slice(DAL_PEGGIORE.indexOf(voluta))) {
    if (gruppi[f].length === 0) continue;
    const ordinate = [...gruppi[f]].sort((a, b) => cpEquivalente(b.eval) - cpEquivalente(a.eval));
    if (f === 'buona') {
      // Tra le buone preferisce le migliori (la prima circa 6 volte su 10, poi la seconda e la terza):
      // in vantaggio netto quasi tutte le mosse restano "buone" e, scegliendo a caso, il bot non darebbe mai matto.
      const prime = ordinate.slice(0, 3);
      return prime[Math.floor(caso() ** 2 * prime.length)].uci;
    }
    const scelta = f === 'grave' ? ordinate.slice(0, 3) : ordinate;
    return scelta[Math.floor(caso() * scelta.length)].uci;
  }
  return null;
}
