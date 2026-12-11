import type { StatoPalestra } from './palestra';

// "Il tuo percorso": la strada consigliata per chi comincia, una tappa alla volta.
// Ordine: prima tattica e pezzi in presa, poi i matti base, i principi d'apertura e una sola linea,
// poi tattiche più ricche e finali di Re e pedone. Le tappe si completano da sole con quello che
// viene fatto nella Palestra, nei Finali, nel Repertorio e in Gioca. L'ordine è consigliato, non
// obbligato: una tappa fatta prima del suo turno vale lo stesso.

export type ContestoPercorso = {
  palestra: Pick<StatoPalestra, 'livelli' | 'lezioni'>;
  /** Id dei finali completati. */
  finali: string[];
  /** Id delle linee del repertorio con almeno un ripasso perfetto. */
  lineeImparate: string[];
  /** Vittorie contro il computer per Elo del bot (es. { 200: 3 }). */
  vittorieBot: Record<number, number>;
};

export type Azione = { testo: string; href: string };

export type Tappa = {
  id: string;
  titolo: string;
  /** Cosa impari, in una frase. */
  impari: string;
  /** Perché conta adesso. */
  perche: string;
  azioni: Azione[];
  /** Passi della tappa: ognuno fatto o no. */
  passi: (c: ContestoPercorso) => { testo: string; fatto: boolean }[];
};

const livello = (c: ContestoPercorso, id: string) => c.palestra.livelli.find((l) => l.id === id)?.superato ?? false;
const lezione = (c: ContestoPercorso, id: string) => c.palestra.lezioni.find((l) => l.id === id)?.fatta ?? false;
const vittorie = (c: ContestoPercorso, elo: number) => c.vittorieBot[elo] ?? 0;

/** Vittorie richieste contro un bot per superare la tappa. */
export const VITTORIE_TAPPA = 3;

function tappaBot(elo: number): Tappa['passi'] {
  return (c) => [{ testo: `${Math.min(vittorie(c, elo), VITTORIE_TAPPA)} / ${VITTORIE_TAPPA} vittorie col Bot ${elo}`, fatto: vittorie(c, elo) >= VITTORIE_TAPPA }];
}

export const TAPPE: Tappa[] = [
  {
    id: 'centro',
    titolo: 'Centro e pezzi fuori',
    impari: 'Come si comincia una partita: pedoni al centro, Cavalli e Alfieri fuori.',
    perche: 'Un buon inizio ti dà una posizione comoda senza dover studiare aperture.',
    azioni: [
      { testo: 'Lezione: Prendi il centro', href: '/scacchi/palestra/lezione/centro' },
      { testo: 'Lezione: Fuori i pezzi', href: '/scacchi/palestra/lezione/sviluppo' },
    ],
    passi: (c) => [
      { testo: 'Lezione "Prendi il centro"', fatto: lezione(c, 'centro') },
      { testo: 'Lezione "Fuori i pezzi"', fatto: lezione(c, 'sviluppo') },
    ],
  },
  {
    id: 'matto1',
    titolo: 'Matto in una',
    impari: 'A vedere lo scacco matto quando c\'è già.',
    perche: 'È l\'errore più frequente nelle tue partite: il matto c\'era e non è stato visto.',
    azioni: [{ testo: 'Esercizi: Matto in una', href: '/scacchi/palestra/matto1' }],
    passi: (c) => [{ testo: 'Livello 1 superato (8 giuste su 10)', fatto: livello(c, 'matto1') }],
  },
  {
    id: 'presa',
    titolo: 'Guarda i pezzi in presa',
    impari: 'A non lasciare pezzi indifesi e a prendere quelli lasciati dall\'avversario.',
    perche: 'A questo livello le partite si decidono quasi sempre per un pezzo regalato.',
    azioni: [{ testo: 'Esercizi: Pezzi in presa', href: '/scacchi/palestra/presa' }],
    passi: (c) => [{ testo: 'Livello 2 superato', fatto: livello(c, 'presa') }],
  },
  {
    id: 'matto-donna',
    titolo: 'Matto con la Donna',
    impari: 'A dare matto con Donna e Re contro il Re da solo.',
    perche: 'Quando sei in vantaggio devi saper chiudere la partita, senza stallo.',
    azioni: [{ testo: 'Finale: Donna e Re contro Re', href: '/scacchi/finali/donna-re' }],
    passi: (c) => [{ testo: 'Finale "Donna e Re contro Re" completato', fatto: c.finali.includes('donna-re') }],
  },
  {
    id: 're-sicuro',
    titolo: 'Re al sicuro',
    impari: 'Arroccare presto, non muovere due volte lo stesso pezzo, tenere la Donna a casa.',
    perche: 'Il Re al centro è il bersaglio preferito degli avversari.',
    azioni: [
      { testo: 'Lezione: Arrocca presto', href: '/scacchi/palestra/lezione/arrocco' },
      { testo: 'Lezione: Un pezzo, una mossa', href: '/scacchi/palestra/lezione/una-volta' },
      { testo: 'Lezione: La Donna esce dopo', href: '/scacchi/palestra/lezione/donna' },
    ],
    passi: (c) => [
      { testo: 'Lezione "Arrocca presto"', fatto: lezione(c, 'arrocco') },
      { testo: 'Lezione "Un pezzo, una mossa"', fatto: lezione(c, 'una-volta') },
      { testo: 'Lezione "La Donna esce dopo"', fatto: lezione(c, 'donna') },
    ],
  },
  {
    id: 'bot200',
    titolo: 'Prime vittorie',
    impari: 'A mettere insieme tutto in una partita vera.',
    perche: 'Vincere contro un avversario alla tua portata dà fiducia e mostra cosa funziona.',
    azioni: [{ testo: 'Gioca col Bot 200', href: '/scacchi/gioca?elo=200' }],
    passi: tappaBot(200),
  },
  {
    id: 'forchetta',
    titolo: 'Forchette',
    impari: 'Una mossa che attacca due pezzi insieme: uno lo vinci.',
    perche: 'È la tattica più comune; il Cavallo è il re delle forchette.',
    azioni: [{ testo: 'Esercizi: Forchette', href: '/scacchi/palestra/forchetta' }],
    passi: (c) => [{ testo: 'Livello 3 superato', fatto: livello(c, 'forchetta') }],
  },
  {
    id: 'matto-torre',
    titolo: 'Matto con la Torre',
    impari: 'Il matto con Torre e Re, e quello con due Torri a scala.',
    perche: 'Spesso la Donna non c\'è più: le Torri bastano, se sai come.',
    azioni: [
      { testo: 'Finale: Torre e Re contro Re', href: '/scacchi/finali/torre-re' },
      { testo: 'Finale: Le due Torri', href: '/scacchi/finali/due-torri' },
    ],
    passi: (c) => [
      { testo: 'Finale "Torre e Re contro Re"', fatto: c.finali.includes('torre-re') },
      { testo: 'Finale "Le due Torri"', fatto: c.finali.includes('due-torri') },
    ],
  },
  {
    id: 'apertura',
    titolo: 'La tua prima apertura',
    impari: 'L\'Italiana col Bianco: poche mosse, tutte con un perché.',
    perche: 'Una sola apertura, imparata bene, ti porta a posizioni che conosci.',
    azioni: [{ testo: 'Repertorio: Italiana', href: '/scacchi/aperture/b-italiana-piano' }],
    passi: (c) => [{ testo: 'Un ripasso dell\'Italiana senza errori', fatto: c.lineeImparate.includes('b-italiana-piano') }],
  },
  {
    id: 'inchiodatura',
    titolo: 'Inchiodature e infilate',
    impari: 'Quando un pezzo non può muoversi senza scoprire qualcosa di più prezioso.',
    perche: 'Ti fa vincere materiale senza rischi, e ti insegna a non farti inchiodare.',
    azioni: [{ testo: 'Esercizi: Inchiodature e infilate', href: '/scacchi/palestra/inchiodatura' }],
    passi: (c) => [{ testo: 'Livello 4 superato', fatto: livello(c, 'inchiodatura') }],
  },
  {
    id: 'bot400',
    titolo: 'Vincere col 400',
    impari: 'A giocare contro chi sbaglia meno.',
    perche: 'Il 400 punisce i pezzi lasciati in presa: è il banco di prova delle tappe fatte.',
    azioni: [{ testo: 'Gioca col Bot 400', href: '/scacchi/gioca?elo=400' }],
    passi: tappaBot(400),
  },
  {
    id: 'matto2',
    titolo: 'Matto in due',
    impari: 'A vedere due mosse avanti: una che prepara, una che chiude.',
    perche: 'Il primo passo per calcolare, non solo vedere.',
    azioni: [{ testo: 'Esercizi: Matto in due', href: '/scacchi/palestra/matto2' }],
    passi: (c) => [{ testo: 'Livello 5 superato', fatto: livello(c, 'matto2') }],
  },
  {
    id: 'pedoni',
    titolo: 'Re e pedone',
    impari: 'La regola del quadrato, l\'opposizione e i finali semplici.',
    perche: 'Quando restano pochi pezzi vince chi conosce queste regole.',
    azioni: [
      { testo: 'Finale: La regola del quadrato', href: '/scacchi/finali/quadrato' },
      { testo: 'Finale: L\'opposizione', href: '/scacchi/finali/pedone-opposizione' },
      { testo: 'Esercizi: Finali semplici', href: '/scacchi/palestra/finali' },
    ],
    passi: (c) => [
      { testo: 'Finale "La regola del quadrato"', fatto: c.finali.includes('quadrato') },
      { testo: 'Finale "L\'opposizione"', fatto: c.finali.includes('pedone-opposizione') },
      { testo: 'Livello 6 superato', fatto: livello(c, 'finali') },
    ],
  },
  {
    id: 'bot600',
    titolo: 'Vincere col 600',
    impari: 'A vincere con costanza: poi si passa alle partite rapid su chess.com.',
    perche: 'Hai tutte le basi: adesso conta giocare tanto e rivedere le partite.',
    azioni: [{ testo: 'Gioca col Bot 600', href: '/scacchi/gioca?elo=600' }],
    passi: tappaBot(600),
  },
];

export type StatoTappa = { id: string; titolo: string; impari: string; perche: string; azioni: Azione[]; passi: { testo: string; fatto: boolean }[]; fatta: boolean };

export type StatoPercorso = {
  tappe: StatoTappa[];
  fatte: number;
  /** Indice della prima tappa non fatta; null se il percorso è finito. */
  attuale: number | null;
};

export function statoPercorso(c: ContestoPercorso): StatoPercorso {
  const tappe = TAPPE.map((t) => {
    const passi = t.passi(c);
    return { id: t.id, titolo: t.titolo, impari: t.impari, perche: t.perche, azioni: t.azioni, passi, fatta: passi.every((p) => p.fatto) };
  });
  const i = tappe.findIndex((t) => !t.fatta);
  return { tappe, fatte: tappe.filter((t) => t.fatta).length, attuale: i < 0 ? null : i };
}
