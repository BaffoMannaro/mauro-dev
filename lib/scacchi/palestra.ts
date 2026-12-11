import BANCA from './palestra.json';
import { LEZIONI_BASE } from './lezioni-base';
import type { RigaAllenamento } from './allenamento';
import type { StatoPercorso } from './percorso';

// Palestra per chi comincia: esercizi a livelli, sfida del giorno, punti, gradi, serie e medaglie.
// Tutto si ricava dal registro degli allenamenti (nessuna tabella in più): niente doppi conteggi
// e lo stato è sempre coerente con quello che è stato fatto davvero.
// Puzzle dal database pubblico di Lichess (CC0), filtrati per tema e rating fino a circa 1000.

/** Puzzle Lichess: `fen` prima della mossa dell'avversario (mosse[0]); poi tocca a chi risolve (mosse[1], [3], ...). */
export type PuzzlePalestra = { id: string; fen: string; mosse: string[]; rating: number };

export const LIVELLI = [
  { id: 'matto1', nome: 'Matto in una', spiega: 'Trova la mossa che dà scacco matto subito.' },
  { id: 'presa', nome: 'Pezzi in presa', spiega: 'Un pezzo è indifeso: prendilo, oppure salva il tuo.' },
  { id: 'forchetta', nome: 'Forchette', spiega: 'Una mossa sola che attacca due pezzi insieme.' },
  { id: 'inchiodatura', nome: 'Inchiodature e infilate', spiega: 'Un pezzo non può muoversi senza scoprire qualcosa di più prezioso.' },
  { id: 'matto2', nome: 'Matto in due', spiega: 'Una mossa che prepara, poi il matto.' },
  { id: 'finali', nome: 'Finali semplici', spiega: 'Pochi pezzi in campo: promuovi il pedone o vinci materiale.' },
] as const;

export type IdLivello = (typeof LIVELLI)[number]['id'];

const banca = BANCA as Record<IdLivello, PuzzlePalestra[]>;

export function puzzleDelLivello(livello: string): PuzzlePalestra[] {
  return (banca as Record<string, PuzzlePalestra[] | undefined>)[livello] ?? [];
}

export function trovaPuzzle(livello: string, id: string) {
  return puzzleDelLivello(livello).find((p) => p.id === id) ?? null;
}

/** Per sbloccare il livello dopo: 8 giuste sulle ultime 10. */
export const SOGLIA = { finestra: 10, giuste: 8 };

export const PUNTI = { esercizio: 10, esercizioSbagliato: 2, puzzle: 10, finale: 30, drill: 15, partita: 20, vittoria: 30, lezione: 50, sfida: 100, tappa: 150 };

export const GRADI = [
  { nome: 'Pedone', da: 0 },
  { nome: 'Cavallo', da: 300 },
  { nome: 'Alfiere', da: 800 },
  { nome: 'Torre', da: 1600 },
  { nome: 'Donna', da: 3000 },
  { nome: 'Re', da: 5000 },
] as const;

export const SFIDA = { esercizi: 5, allenamento: 1, partita: 1 };

export type Medaglia = { id: string; nome: string; spiega: string; presa: boolean };

export function gradoDi(punti: number) {
  const i = GRADI.findLastIndex((x) => punti >= x.da);
  return { ...GRADI[i], prossimo: GRADI[i + 1] ?? null };
}

/** Aggiunge al conteggio della Palestra i punti e le medaglie delle tappe del percorso (pura). */
export function conPercorso(s: StatoPalestra, percorso: StatoPercorso): StatoPalestra & { percorso: StatoPercorso } {
  const punti = s.punti + percorso.fatte * PUNTI.tappa;
  const n = percorso.tappe.length;
  return {
    ...s,
    punti,
    grado: gradoDi(punti),
    medaglie: [
      ...s.medaglie,
      { id: 'prima-tappa', nome: 'In cammino', spiega: 'La prima tappa del percorso completata.', presa: percorso.fatte >= 1 },
      { id: 'meta-percorso', nome: 'Metà strada', spiega: `${Math.ceil(n / 2)} tappe del percorso completate.`, presa: percorso.fatte >= Math.ceil(n / 2) },
      { id: 'percorso', nome: 'Percorso completo', spiega: `Tutte le ${n} tappe completate.`, presa: percorso.fatte === n },
    ],
    percorso,
  };
}

/** Giorno di calendario a Roma (YYYY-MM-DD): la sfida cambia a mezzanotte italiana. */
export function giornoRoma(d: Date) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Rome' }).format(d);
}

function giornoPrima(g: string) {
  const d = new Date(`${g}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

/** Vero se in una finestra qualsiasi di 10 risposte consecutive ce ne sono almeno 8 giuste (8 su 8 basta). */
export function superato(risposte: boolean[]) {
  if (risposte.length < SOGLIA.finestra) return risposte.filter(Boolean).length >= SOGLIA.giuste;
  for (let i = 0; i + SOGLIA.finestra <= risposte.length; i++) {
    if (risposte.slice(i, i + SOGLIA.finestra).filter(Boolean).length >= SOGLIA.giuste) return true;
  }
  return false;
}

export type CompitiGiorno = { esercizi: number; allenamento: number; partita: number; completa: boolean };

function compitiDi(righe: RigaAllenamento[]): CompitiGiorno {
  const esercizi = righe.filter((r) => r.tipo === 'palestra' && r.esito).length;
  const allenamento = righe.filter((r) => (r.tipo === 'finale' && r.esito) || r.tipo === 'drill' || (r.tipo === 'lezione' && r.esito)).length;
  const partita = righe.filter((r) => r.tipo === 'bot').length;
  return {
    esercizi,
    allenamento,
    partita,
    completa: esercizi >= SFIDA.esercizi && allenamento >= SFIDA.allenamento && partita >= SFIDA.partita,
  };
}

export type StatoLivello = {
  id: IdLivello;
  nome: string;
  spiega: string;
  sbloccato: boolean;
  superato: boolean;
  totali: number;
  risolti: number;
  /** Giuste nelle ultime 10 risposte del livello. */
  ultime: { giuste: number; su: number };
};

export type StatoPalestra = {
  oggi: CompitiGiorno;
  punti: number;
  grado: { nome: string; da: number; prossimo: { nome: string; da: number } | null };
  serie: { attuale: number; record: number };
  livelli: StatoLivello[];
  lezioni: { id: string; titolo: string; fatta: boolean }[];
  medaglie: Medaglia[];
  /** Ultimi 14 giorni: sfida completata o no (per il calendario). */
  giorni: { giorno: string; completa: boolean }[];
};

/** Stato completo della Palestra dal registro allenamenti (pura). */
export function statoPalestra(righe: RigaAllenamento[], adesso = new Date()): StatoPalestra {
  const oggi = giornoRoma(adesso);
  const perGiorno = new Map<string, RigaAllenamento[]>();
  for (const r of righe) {
    const g = giornoRoma(r.quando);
    perGiorno.set(g, [...(perGiorno.get(g) ?? []), r]);
  }
  const completi = new Set([...perGiorno].filter(([, rr]) => compitiDi(rr).completa).map(([g]) => g));

  // Serie: giorni consecutivi con la sfida completata, fino a oggi (o ieri, se oggi non è ancora fatta).
  let attuale = 0;
  let g = completi.has(oggi) ? oggi : giornoPrima(oggi);
  while (completi.has(g)) {
    attuale++;
    g = giornoPrima(g);
  }
  let record = 0;
  for (const d of completi) {
    if (completi.has(giornoPrima(d))) continue; // non è l'inizio di una serie
    let n = 0;
    let x = d;
    while (completi.has(x)) {
      n++;
      const dopo = new Date(`${x}T12:00:00Z`);
      dopo.setUTCDate(dopo.getUTCDate() + 1);
      x = dopo.toISOString().slice(0, 10);
    }
    record = Math.max(record, n);
  }

  // Punti: ogni lezione vale una volta sola.
  const lezioniFatte = new Set(righe.filter((r) => r.tipo === 'lezione' && r.esito).map((r) => r.rif));
  let punti = lezioniFatte.size * PUNTI.lezione + completi.size * PUNTI.sfida;
  for (const r of righe) {
    if (r.tipo === 'palestra') punti += r.esito ? PUNTI.esercizio : PUNTI.esercizioSbagliato;
    else if (r.tipo === 'puzzle' && r.esito) punti += PUNTI.puzzle;
    else if (r.tipo === 'finale' && r.esito) punti += PUNTI.finale;
    else if (r.tipo === 'drill') punti += PUNTI.drill;
    else if (r.tipo === 'bot') punti += PUNTI.partita + (r.esito ? PUNTI.vittoria : 0);
  }
  const grado = gradoDi(punti);

  // Livelli: risposte in ordine per livello.
  const palestra = righe.filter((r) => r.tipo === 'palestra');
  const livelli: StatoLivello[] = [];
  let aperto = true;
  for (const l of LIVELLI) {
    const mie = palestra.filter((r) => r.rif.startsWith(`${l.id}:`));
    const risposte = mie.map((r) => r.esito);
    const ultime = risposte.slice(-SOGLIA.finestra);
    const fatto = superato(risposte);
    livelli.push({
      ...l,
      sbloccato: aperto,
      superato: fatto,
      totali: puzzleDelLivello(l.id).length,
      risolti: new Set(mie.filter((r) => r.esito).map((r) => r.rif)).size,
      ultime: { giuste: ultime.filter(Boolean).length, su: ultime.length },
    });
    aperto = aperto && fatto;
  }

  const giuste = palestra.filter((r) => r.esito).length;
  const medaglie: Medaglia[] = [
    { id: 'primo-passo', nome: 'Primo passo', spiega: 'Il primo esercizio giusto.', presa: giuste >= 1 },
    { id: 'primo-matto', nome: 'Primo matto', spiega: 'Un matto in una trovato.', presa: palestra.some((r) => r.esito && r.rif.startsWith('matto1:')) },
    { id: 'prima-lezione', nome: 'Studente', spiega: 'Una lezione sui principi completata.', presa: lezioniFatte.size >= 1 },
    { id: 'tutte-lezioni', nome: 'Principi chiari', spiega: 'Tutte e cinque le lezioni completate.', presa: LEZIONI_BASE.every((x) => lezioniFatte.has(x.id)) },
    { id: 'prima-sfida', nome: 'Sfida vinta', spiega: 'La prima sfida del giorno completata.', presa: completi.size >= 1 },
    { id: 'settimana', nome: 'Una settimana', spiega: 'Sette giorni di fila con la sfida completata.', presa: record >= 7 },
    { id: 'cinquanta', nome: 'Cinquanta', spiega: 'Cinquanta esercizi giusti.', presa: giuste >= 50 },
    { id: 'livello', nome: 'Livello superato', spiega: 'Il primo livello superato (8 giuste su 10).', presa: livelli.some((l) => l.superato) },
    { id: 'finale', nome: 'Finale vinto', spiega: 'Un finale della sezione Finali completato.', presa: righe.some((r) => r.tipo === 'finale' && r.esito) },
    { id: 'vittoria', nome: 'Prima vittoria', spiega: 'Una partita vinta contro il computer.', presa: righe.some((r) => r.tipo === 'bot' && r.esito) },
    { id: 'tutti-livelli', nome: 'Palestra completa', spiega: 'Tutti e sei i livelli superati.', presa: livelli.every((l) => l.superato) },
  ];

  const giorni: StatoPalestra['giorni'] = [];
  let x = oggi;
  for (let i = 0; i < 14; i++) {
    giorni.unshift({ giorno: x, completa: completi.has(x) });
    x = giornoPrima(x);
  }

  return {
    oggi: compitiDi(perGiorno.get(oggi) ?? []),
    punti,
    grado,
    serie: { attuale, record },
    livelli,
    lezioni: LEZIONI_BASE.map((l) => ({ id: l.id, titolo: l.titolo, fatta: lezioniFatte.has(l.id) })),
    medaglie,
    giorni,
  };
}

/**
 * Prossimi esercizi di un livello: prima quelli mai risolti (dal più facile), poi quelli sbagliati
 * l'ultima volta, poi il ripasso di tutti dal meno recente.
 */
export function prossimiEsercizi(livello: string, righe: RigaAllenamento[], quanti = 10): PuzzlePalestra[] {
  const ultimo = new Map<string, { esito: boolean; i: number }>();
  const risolti = new Set<string>();
  righe.forEach((r, i) => {
    if (r.tipo !== 'palestra' || !r.rif.startsWith(`${livello}:`)) return;
    const id = r.rif.slice(livello.length + 1);
    ultimo.set(id, { esito: r.esito, i });
    if (r.esito) risolti.add(id);
  });
  const tutti = puzzleDelLivello(livello);
  const nuovi = tutti.filter((p) => !ultimo.has(p.id));
  const sbagliati = tutti.filter((p) => ultimo.has(p.id) && !ultimo.get(p.id)!.esito);
  const ripasso = tutti.filter((p) => ultimo.get(p.id)?.esito).sort((a, b) => ultimo.get(a.id)!.i - ultimo.get(b.id)!.i);
  return [...nuovi, ...sbagliati, ...ripasso].slice(0, quanti);
}

/** Verifica una mossa del giocatore (pura): giusta se è quella attesa o se dà matto all'ultima mossa. */
export function mossaGiusta(p: PuzzlePalestra, indice: number, uci: string, daMatto: boolean) {
  const attesa = p.mosse[indice];
  if (!attesa) return false;
  if (uci === attesa) return true;
  return indice === p.mosse.length - 1 && daMatto;
}
