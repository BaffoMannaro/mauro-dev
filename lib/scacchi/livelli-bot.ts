// Livelli dei bot di "Gioca contro il computer".
import { probVittoria, type Valutazione } from './classifica';
//
// Taratura del 10/12/2026: ogni livello è stato fatto giocare contro quello sotto con le stesse
// impostazioni della pagina (Stockfish 19 lite single-thread). Tra due livelli vicini il più forte fa
// circa 3 punti su 4 (circa 200 punti Elo di differenza). Ancora: il bot 200 è il livello di chi ha
// appena iniziato (circa 200 su chess.com). Prima della taratura il bot 1400 perdeva 19 partite su 20
// contro il 1200: il limite di forza di Stockfish, con questo motore e 0,6 secondi a mossa, gioca molto
// più debole del numero che dichiara.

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
  /** Probabilità di scegliere a caso tra le candidate invece della migliore: errori "umani". */
  casuale: number;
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

const p = (skill: number, depth: number, multipv: number, casuale: number): LivelloBot => ({ skill, depth, multipv, casuale, nodi: 0 });
const s = (elo: number): LivelloBot => ({ elo, skill: 20, depth: 0, multipv: 1, casuale: 0, nodi: NODI_BOT });
const u = (imprecisioni: number, errori: number, gravi: number): LivelloBot => ({
  skill: 20,
  depth: PROFONDITA_UMANO,
  multipv: MULTIPV_UMANO,
  casuale: 0,
  nodi: 0,
  profilo: { imprecisioni, errori, gravi },
});

/** Impostazioni per ogni livello, in ordine crescente di forza. */
export const TABELLA: Record<number, LivelloBot> = {
  200: u(14, 15, 18),
  400: u(12, 11, 13.5),
  600: u(11, 8, 10),
  800: u(10, 5.5, 7.5),
  1000: u(8, 5, 5),
  1200: p(3, 3, 3, 0.15),
  1400: p(5, 4, 3, 0.08),
  1600: p(6, 5, 2, 0.06),
  1800: s(1900),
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

/**
 * Mossa finale del bot: la migliore del motore oppure, con probabilità `casuale`, una delle candidate.
 * `caso` restituisce un numero in [0, 1) (Math.random nella pagina, fisso nei test).
 */
export function sceltaBot(liv: LivelloBot, migliore: string, candidati: string[], caso: () => number = Math.random): string {
  if (liv.elo !== undefined || liv.casuale <= 0) return migliore;
  const alt = candidati.filter(Boolean);
  if (alt.length < 2 || caso() >= liv.casuale) return migliore;
  return alt[Math.floor(caso() * alt.length)];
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
 * regalata senza motivo. `caso` restituisce un numero in [0, 1).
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
    const ordinate = [...gruppi[f]].sort((a, b) => prob(b) - prob(a));
    const scelta = f === 'grave' ? ordinate.slice(0, 3) : ordinate;
    return scelta[Math.floor(caso() * scelta.length)].uci;
  }
  return null;
}
