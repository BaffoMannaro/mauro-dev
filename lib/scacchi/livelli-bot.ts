// Livelli dei bot di "Gioca contro il computer".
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
};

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

/** Impostazioni per ogni livello, in ordine crescente di forza. */
export const TABELLA: Record<number, LivelloBot> = {
  200: p(0, 1, 10, 0.75),
  400: p(0, 1, 8, 0.6),
  600: p(0, 1, 6, 0.45),
  800: p(0, 1, 4, 0.3),
  1000: p(2, 2, 4, 0.25),
  1200: p(2, 2, 3, 0.2),
  1400: p(4, 4, 3, 0.12),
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
