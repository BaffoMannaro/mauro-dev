// Cinque lezioni sui principi d'apertura per chi comincia.
// Ogni domanda è una posizione (mosse dall'inizio) in cui si gioca la mossa sulla scacchiera.
// Segni come nel repertorio: "g:e2e4" freccia, "b@d4" casa. Verificate nei test (legalità delle mosse).

export type DomandaLezione = {
  /** Mosse SAN dall'inizio fino alla posizione della domanda. */
  mosse: string[];
  domanda: string;
  /** Mosse SAN accettate. */
  giuste: string[];
  /** Spiegazione mostrata dopo la risposta giusta. */
  spiega: string;
};

export type LezioneBase = {
  id: string;
  titolo: string;
  /** Il principio in una frase. */
  regola: string;
  testo: string[];
  esempio: { mosse: string[]; segni: string };
  domande: DomandaLezione[];
};

export const LEZIONI_BASE: LezioneBase[] = [
  {
    id: 'centro',
    titolo: 'Prendi il centro',
    regola: 'Le quattro case in mezzo (d4, e4, d5, e5) sono le più importanti.',
    testo: [
      'Un pezzo al centro controlla più case di uno sul bordo, e da lì raggiunge in fretta entrambi i lati.',
      'Per questo la prima mossa quasi sempre è un pedone centrale: e4 o d4.',
    ],
    esempio: { mosse: ['e4'], segni: 'b@d4 b@e4 b@d5 b@e5 g:e4d5 g:e4f5' },
    domande: [
      { mosse: [], domanda: 'Sei il Bianco: muovi un pedone per occupare il centro.', giuste: ['e4', 'd4'], spiega: 'Il pedone al centro controlla due case importanti e libera la strada ai pezzi.' },
      { mosse: ['e4'], domanda: 'Ora sei il Nero: prendi anche tu un pezzo di centro.', giuste: ['e5', 'd5', 'c5'], spiega: 'Così il Bianco non resta padrone del centro da solo.' },
    ],
  },
  {
    id: 'sviluppo',
    titolo: 'Fuori i pezzi',
    regola: 'Nelle prime mosse porta fuori Cavalli e Alfieri, verso il centro.',
    testo: [
      'Un pezzo ancora sulla prima riga non lavora. Ogni mossa d\'apertura dovrebbe far entrare in gioco un pezzo nuovo.',
      'Cavalli prima degli Alfieri, e i Cavalli verso il centro (f3, c3), non sul bordo.',
    ],
    esempio: { mosse: ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4'], segni: 'g:f3e5 g:c4f7 r:c6e5' },
    domande: [
      { mosse: ['e4', 'e5'], domanda: 'Sviluppa un pezzo leggero verso il centro.', giuste: ['Nf3', 'Nc3', 'Bc4', 'Bb5'], spiega: 'Un pezzo in più in gioco, e già punta il centro.' },
      { mosse: ['e4', 'e5', 'Nf3'], domanda: 'Il Cavallo attacca il tuo pedone e5. Difendilo sviluppando un pezzo.', giuste: ['Nc6'], spiega: 'Difendi e intanto sviluppi: due cose con una mossa.' },
    ],
  },
  {
    id: 'arrocco',
    titolo: 'Arrocca presto',
    regola: 'Metti il Re al sicuro con l\'arrocco nelle prime dieci mosse.',
    testo: [
      'Il Re al centro è esposto: appena si aprono le colonne diventa un bersaglio.',
      'Per arroccare corto devi liberare f1 e g1 (o f8 e g8): sviluppa il Cavallo e l\'Alfiere di quel lato, poi arrocca.',
    ],
    esempio: { mosse: ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5', 'O-O'], segni: 'g@g1 g@f1 b:e1g1' },
    domande: [
      { mosse: ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5'], domanda: 'Le case tra Re e Torre sono libere: metti il Re al sicuro.', giuste: ['O-O'], spiega: 'Il Re va in g1 dietro ai pedoni e la Torre entra in gioco in f1.' },
      { mosse: ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5', 'O-O', 'Nf6', 'd3'], domanda: 'Ora tocca a te col Nero: arrocca.', giuste: ['O-O'], spiega: 'Entrambi i Re sono al sicuro: adesso si può pensare all\'attacco.' },
    ],
  },
  {
    id: 'una-volta',
    titolo: 'Un pezzo, una mossa',
    regola: 'In apertura non muovere lo stesso pezzo due volte senza un motivo.',
    testo: [
      'Ogni volta che rimuovi un pezzo già sviluppato, l\'avversario ne porta fuori uno nuovo e ti supera.',
      'Prima sviluppa tutto, poi fai piani.',
    ],
    esempio: { mosse: ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Nf6'], segni: 'g@f3 g@c4 b:b1c3 b:e1g1' },
    domande: [
      { mosse: ['e4', 'e5', 'Nf3', 'Nc6'], domanda: 'Muovi un pezzo che non hai ancora mosso.', giuste: ['Bc4', 'Bb5', 'Nc3', 'd4', 'Be2'], spiega: 'Un altro pezzo in gioco: sei avanti nello sviluppo.' },
      { mosse: ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Nf6', 'd3'], domanda: 'Col Nero: sviluppa un pezzo nuovo.', giuste: ['Bc5', 'Be7', 'd6', 'd5'], spiega: 'Alfiere fuori e arrocco pronto.' },
    ],
  },
  {
    id: 'donna',
    titolo: 'La Donna esce dopo',
    regola: 'Non portare fuori la Donna troppo presto, e sappi difenderti quando lo fa l\'avversario.',
    testo: [
      'La Donna vale tanto: se esce presto, l\'avversario la attacca con i pezzi leggeri e guadagna tempo.',
      'Il pericolo più comune per chi comincia è il "matto del barbiere": Donna e Alfiere contro f7.',
    ],
    esempio: { mosse: ['e4', 'e5', 'Qh5', 'Nc6', 'Bc4'], segni: 'r:h5f7 r:c4f7 r@f7' },
    domande: [
      { mosse: ['e4', 'e5', 'Qh5'], domanda: 'La Donna attacca e5. Difendilo sviluppando un pezzo.', giuste: ['Nc6'], spiega: 'Difendi e sviluppi. Attento però a f7.' },
      { mosse: ['e4', 'e5', 'Qh5', 'Nc6', 'Bc4'], domanda: 'Donna e Alfiere minacciano matto in f7! Fermali.', giuste: ['g6', 'Qe7', 'Qf6'], spiega: 'Con g6 cacci anche la Donna: ora è lei a dover perdere tempo.' },
      { mosse: ['e4', 'e5', 'Qh5', 'Nc6', 'Bc4', 'g6', 'Qf3'], domanda: 'La Donna torna su f7. Difendi e sviluppa insieme.', giuste: ['Nf6'], spiega: 'Il Cavallo chiude la diagonale verso f7 ed è un pezzo in più in gioco.' },
    ],
  },
];
