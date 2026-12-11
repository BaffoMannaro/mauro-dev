import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// Tool MCP scacchi: profili, errori, forma delle risposte. Completa scacchi.db.test.ts.

vi.hoisted(() => {
  process.env.AUTH_SECRET = 'segreto-finto-auth';
  process.env.APP_HOST = 'app.esempio.test';
});
vi.mock('@/lib/db', async () => {
  const { creaSql } = await import('@/test/db-pglite');
  return { default: creaSql().sql };
});
const importa = vi.hoisted(() => ({ errore: null as string | null }));
vi.mock('@/lib/scacchi/chesscom', () => ({
  importaChesscom: vi.fn(async (pid: number, o: { username?: string }) => {
    if (importa.errore) throw new Error(importa.errore);
    return { pid, username: o.username ?? null, importate: 2 };
  }),
}));

import { McpServer, InMemoryTransport } from '@modelcontextprotocol/server';
import { Client } from '@modelcontextprotocol/client';
import { registraScacchi } from './scacchi';
import { creaProfilo, salvaImpostazioni, salvaPartita, salvaReview } from '@/lib/scacchi/db';
import { consumaLink } from '@/lib/scacchi/accesso-token';
import { leggiPgn, type Review } from '@/lib/scacchi/partita';
import { registraRipasso } from '@/lib/scacchi/missioni';
import { REPERTORIO } from '@/lib/scacchi/repertorio';
import { FINALI } from '@/lib/scacchi/finali';
import { PROGRAMMA } from '@/lib/scacchi/coach';

type Risposta = { content: { type: string; text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean };

const PGN = `[White "mauro"]\n[Black "x"]\n[WhiteElo "1500"]\n[BlackElo "1400"]\n[Result "1-0"]\n[TimeControl "600"]\n\n1. e4 e5 2. Bc4 Nc6 3. Qh5 Nf6 4. Qxf7# 1-0`;
const PGN_NERO = `[White "y"]\n[Black "mauro"]\n[Result "0-1"]\n\n1. f3 e5 2. g4 Qh4# 0-1`;

let client: Client;
let mina: number;
let partita: number;
let analizzata: number;
let nera: number;

const chiama = async (name: string, args: Record<string, unknown> = {}) => (await client.callTool({ name, arguments: args })) as unknown as Risposta;
const json = async (name: string, args: Record<string, unknown> = {}) => {
  const r = await chiama(name, args);
  expect(r.isError, r.content[0]?.text).toBeFalsy();
  return JSON.parse(r.content[0].text);
};
async function errore(name: string, args: Record<string, unknown>, msg: string) {
  const r = await chiama(name, args);
  expect(r.isError).toBe(true);
  expect(r.content[0].text).toBe(msg);
}

/** Review finta: la mossa 2 di Mauro (Bc4) è un errore, le altre sono le migliori. */
function review(pgn: string): Review {
  const mosse = leggiPgn(pgn).mosse.map((m) => ({
    ...m,
    evalPrima: { cp: 20, mate: null },
    evalDopo: { cp: m.ply === 3 ? -150 : 30, mate: null },
    migliore: m.ply === 3 ? 'g1f3' : m.uci,
    migliorSan: m.ply === 3 ? 'Nf3' : m.san,
    pvMigliore: m.ply === 3 ? ['Nf3', 'Nc6', 'd4', 'exd4', 'Nxd4', 'Nf6', 'Nc3'] : [m.san],
    classificazione: (m.ply === 3 ? 'errore' : m.ply === 4 ? 'grave' : 'migliore') as Review['mosse'][number]['classificazione'],
    perdita: m.ply === 3 ? 0.236 : 0,
    accuratezza: 90,
  }));
  return { versione: 2, mosse, accuratezza: { w: 81.5, b: 60 }, conteggi: { w: {} as never, b: {} as never } };
}

beforeAll(async () => {
  const server = new McpServer({ name: 'test', version: '1.0.0' });
  registraScacchi(server);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  client = new Client({ name: 'c', version: '1.0.0' });
  await client.connect(b);
  await salvaImpostazioni(1, { username: 'mauro' });
  mina = await creaProfilo({ nome: 'Mina', username: 'scientificanime', principiante: true });
  partita = (await salvaPartita(1, { fonte: 'pgn', pgn: PGN }))!;
  analizzata = (await salvaPartita(1, { fonte: 'pgn', pgn: PGN.replace('[Result', '[Event "r"]\n[Result') }))!;
  await salvaReview(1, analizzata, review(PGN));
  nera = (await salvaPartita(1, { fonte: 'pgn', pgn: PGN_NERO }))!;
});

afterAll(() => {
  delete process.env.APP_HOST;
});

describe('profili', () => {
  it('scacchi_profili elenca i campi, repertorio "completo" se non ristretto', async () => {
    const p = await json('scacchi_profili');
    expect(p.find((x: { id: number }) => x.id === 1)).toMatchObject({ id: 1, repertorio: 'completo', principiante: false });
    const m = p.find((x: { id: number }) => x.id === mina);
    expect(m).toMatchObject({ nome: 'Mina', username: 'scientificanime', principiante: true });
    expect(Array.isArray(m.repertorio)).toBe(true);
    expect(Object.keys(m).sort()).toEqual(['id', 'nome', 'principiante', 'repertorio', 'username']);
  });

  it('il profilo si sceglie per id o per nome, senza maiuscole e spazi', async () => {
    expect(await json('scacchi_lista_partite', { profilo: mina })).toEqual([]);
    expect(await json('scacchi_lista_partite', { profilo: '  MINA ' })).toEqual([]);
    expect((await json('scacchi_lista_partite', { profilo: 'mauro' })).length).toBe(3);
    expect((await json('scacchi_lista_partite', { profilo: 1 })).length).toBe(3);
  });

  it('profilo inesistente: ogni tool risponde con lo stesso errore', async () => {
    const msg = 'Profilo non trovato: vedi scacchi_profili';
    for (const profilo of ['Nessuno', 999]) {
      await errore('scacchi_lista_partite', { profilo }, msg);
      await errore('scacchi_leggi_partita', { profilo, id: partita }, msg);
      await errore('scacchi_commenta', { profilo, partita_id: partita, commenti: [{ ply: 1, testo: 'x' }] }, msg);
      await errore('scacchi_importa_chesscom', { profilo }, msg);
      await errore('scacchi_repertorio', { profilo }, msg);
      await errore('scacchi_coach_stato', { profilo }, msg);
      await errore('scacchi_bilancio_missione', { profilo }, msg);
      await errore('scacchi_feedback_missione', { profilo, id: 1, feedback: 'x' }, msg);
      await errore('scacchi_crea_missione', { profilo, titolo: 'Tre', descrizione: 'Dieci partite rapid', linee: ['b-italiana-piano'], partite: 1 }, msg);
      await errore('scacchi_statistiche', { profilo }, msg);
      await errore('scacchi_mostra_partita', { profilo, id: partita }, msg);
    }
  });

  it('gestisci_profilo "crea": serve il nome, il resto ha i predefiniti', async () => {
    await errore('scacchi_gestisci_profilo', { azione: 'crea' }, 'nome obbligatorio');
    const r = await json('scacchi_gestisci_profilo', { azione: 'crea', nome: 'Ospite' });
    expect(r.pagina).toBe('https://app.esempio.test/scacchi/profili');
    const p = (await json('scacchi_profili')).find((x: { id: number }) => x.id === r.id);
    expect(p).toMatchObject({ nome: 'Ospite', username: null, principiante: false });
    const r2 = await json('scacchi_gestisci_profilo', { azione: 'crea', nome: 'Altra', username: 'Altra_1', principiante: true });
    expect((await json('scacchi_profili')).find((x: { id: number }) => x.id === r2.id)).toMatchObject({ username: 'altra_1', principiante: true });
  });

  it('gestisci_profilo "link": mai per Mauro, monouso per gli altri', async () => {
    const msg = 'Indica il profilo della persona (non quello di Mauro)';
    await errore('scacchi_gestisci_profilo', { azione: 'link' }, msg);
    await errore('scacchi_gestisci_profilo', { azione: 'link', profilo: 1 }, msg);
    await errore('scacchi_gestisci_profilo', { azione: 'link', profilo: 'Nessuno' }, msg);
    const r = await json('scacchi_gestisci_profilo', { azione: 'link', profilo: 'Mina' });
    expect(r.link.startsWith('https://app.esempio.test/scacchi/entra?token=')).toBe(true);
    expect(r.nota).toBe('Vale una volta sola. Dopo il primo accesso la sessione dura 6 mesi su quel dispositivo.');
    expect(new Date(r.scade).getTime()).toBeGreaterThan(Date.now());
    const token = new URL(r.link).searchParams.get('token')!;
    expect((await consumaLink(token))?.pid).toBe(mina);
  });
});

describe('partite', () => {
  it('lista: campi compatti e filtri', async () => {
    const l = await json('scacchi_lista_partite', { esito: 'vinta', colore: 'w', analizzate: false });
    expect(l).toHaveLength(1);
    expect(l[0]).toMatchObject({ id: partita, bianco: 'mauro 1500', nero: 'x 1400', mauro_col: 'w', esito: 'vinta', mosse: 7, analizzata: false, commenti: 0 });
    const n = (await json('scacchi_lista_partite', { colore: 'b' }))[0];
    expect(n).toMatchObject({ id: nera, bianco: 'y', nero: 'mauro', mauro_col: 'b' });
    expect((await json('scacchi_lista_partite', { limite: 1 })).length).toBe(1);
  });

  it('leggi: partita non analizzata', async () => {
    const p = await json('scacchi_leggi_partita', { id: partita });
    expect(p).toMatchObject({
      id: partita,
      link: `https://app.esempio.test/scacchi/partita/${partita}`,
      bianco: 'mauro (1500)',
      nero: 'x (1400)',
      mauro_col: 'bianco',
      risultato: '1-0',
      esito_mauro: 'vinta',
      analizzata: false,
      accuratezza: null,
      errori_di_mauro: [],
      commenti_salvati: [],
    });
    expect(p.mosse[0]).toEqual({ ply: 1, mossa: '1. e4', di: 'Mauro', fen_prima: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1' });
    expect(p.pgn).toBe(PGN);
  });

  it('leggi: con la review mostra valutazioni, mossa migliore ed errori di Mauro', async () => {
    const p = await json('scacchi_leggi_partita', { id: analizzata });
    expect(p.analizzata).toBe(true);
    expect(p.accuratezza).toEqual({ bianco: 81.5, nero: 60 });
    // La mossa migliore compare solo se diversa da quella giocata; la linea al massimo 6 mosse.
    expect(p.mosse[0]).toMatchObject({ classificazione: 'migliore', valutazione_dopo: '+0.3' });
    expect(p.mosse[0].migliore).toBeUndefined();
    expect(p.mosse[2]).toMatchObject({ mossa: '2. Bc4', classificazione: 'errore', valutazione_dopo: '-1.5', migliore: 'Nf3', linea_migliore: 'Nf3 Nc6 d4 exd4 Nxd4 Nf6' });
    // Solo gli errori del colore di Mauro (il "grave" del Nero non conta).
    expect(p.errori_di_mauro).toEqual([{ ply: 3, mossa: 'Bc4', classificazione: 'errore', migliore: 'Nf3', perdita_pct: 24 }]);
  });

  it('leggi: senza Elo e colore sconosciuto', async () => {
    const id = (await salvaPartita(mina, { fonte: 'pgn', pgn: '[Result "*"]\n\n1. d4 d5 *' }))!;
    const p = await json('scacchi_leggi_partita', { id, profilo: mina });
    expect(p).toMatchObject({ bianco: '?', nero: '?', mauro_col: 'sconosciuto' });
    expect(p.mosse[1].di).toBe('avversario');
    // Una partita di un altro profilo non si vede.
    await errore('scacchi_leggi_partita', { id: partita, profilo: mina }, 'Partita non trovata');
    await errore('scacchi_leggi_partita', { id: 99999 }, 'Partita non trovata');
  });

  it('mostra: testo e dati del widget', async () => {
    const r0 = await chiama('scacchi_mostra_partita', { id: partita });
    expect(r0.content[0].text).toMatch(/^Scacchiera aperta: mauro \(1500\) - x \(1400\)/);
    expect(r0.content[0].text.endsWith('. La partita non è ancora analizzata dal motore.')).toBe(true);
    expect(r0.structuredContent).toMatchObject({ id: partita, ply: 0, colore_mio: 'w', accuratezza: null, bianco: 'mauro (1500)', nero: 'x (1400)' });
    const m = (r0.structuredContent!.mosse as Record<string, unknown>[])[0];
    expect(m).toEqual({
      ply: 1, san: 'e4', uci: 'e2e4', fen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
      fenPrima: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', cls: null, eval: null, evalPrima: null, best: null, bestSan: null, pv: [],
    });

    const r = await chiama('scacchi_mostra_partita', { id: analizzata, ply: 4 });
    expect(r.content[0].text).toContain(', alla mossa 2... Nc6 (grave).');
    expect(r.content[0].text).not.toContain('non è ancora analizzata');
    expect(r.structuredContent!.accuratezza).toEqual({ w: 81.5, b: 60 });
    const x = (r.structuredContent!.mosse as Record<string, unknown>[])[2];
    expect(x).toMatchObject({ cls: 'errore', eval: { cp: -150, mate: null }, evalPrima: { cp: 20, mate: null }, best: 'g1f3', bestSan: 'Nf3' });
    expect((await chiama('scacchi_mostra_partita', { id: analizzata, ply: 3 })).content[0].text).toContain(', alla mossa 2. Bc4 (errore).');

    const ignoto = (await salvaPartita(mina, { fonte: 'pgn', pgn: '[Result "*"]\n\n1. c4 *' }))!;
    const s = await chiama('scacchi_mostra_partita', { id: ignoto, profilo: mina });
    expect(s.structuredContent).toMatchObject({ bianco: '?', nero: '?', apertura: 'A10 English Opening' });
    await errore('scacchi_mostra_partita', { id: 99999 }, 'Partita non trovata');
  });

  it('commenta: fuori partita, ply 0 senza controllo, partita inesistente', async () => {
    await errore('scacchi_commenta', { partita_id: partita, commenti: [{ ply: 9, testo: 'x', linea: ['e4'] }] }, 'Ply 9 fuori dalla partita (1-7)');
    await errore(
      'scacchi_commenta',
      { partita_id: partita, commenti: [{ ply: 2, testo: 'x', linea: ['e4', 'Kxe8'] }] },
      'La linea del ply 2 (e4 Kxe8) non è legale dalla posizione prima della mossa'
    );
    await errore('scacchi_commenta', { partita_id: 99999, commenti: [{ ply: 1, testo: 'x' }] }, 'Partita non trovata');
    const r = await json('scacchi_commenta', {
      partita_id: partita,
      commenti: [{ ply: 0, testo: 'Generale', linea: ['nonsense'] }, { ply: 1, testo: 'Centro' }, { ply: 2, testo: 'Simmetria', linea: [] }],
    });
    expect(r).toEqual({ salvati: 3, link: `https://app.esempio.test/scacchi/partita/${partita}` });
    const p = await json('scacchi_leggi_partita', { id: partita });
    expect(p.commenti_salvati.map((c: { ply: number }) => c.ply)).toEqual([0, 1, 2]);
  });

  it('commenta: un errore del salvataggio torna come errore del tool', async () => {
    const r = await chiama('scacchi_commenta', { partita_id: partita, commenti: [{ ply: 50, testo: 'oltre la fine' }] });
    expect(r.isError).toBe(true);
  });

  it('importa: passa profilo e username, gli errori tornano come testo', async () => {
    expect(await json('scacchi_importa_chesscom', { profilo: 'Mina', username: 'altro' })).toEqual({ pid: mina, username: 'altro', importate: 2 });
    importa.errore = 'chess.com non risponde';
    await errore('scacchi_importa_chesscom', {}, 'chess.com non risponde');
    importa.errore = null;
  });
});

describe('analisi della posizione', () => {
  it('FEN o mosse non valide: errore', async () => {
    const r = await chiama('scacchi_analizza_posizione', { fen: 'non una fen' });
    expect(r.isError).toBe(true);
    expect(r.content[0].text.startsWith('Mossa o FEN non valida: ')).toBe(true);
    const m = await chiama('scacchi_analizza_posizione', { fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', mosse: ['e5'] });
    expect(m.isError).toBe(true);
  });

  it('mosse in UCI con promozione, tratto e seconda linea', async () => {
    const r = await chiama('scacchi_analizza_posizione', { fen: '8/P7/8/8/8/8/k7/4K3 w - - 0 1', mosse: ['a7a8q', 'Kb3'], profondita: 6, linee: 2 });
    expect(r.isError).toBeFalsy();
    const t = JSON.parse(r.content[0].text);
    expect(t.fen).toBe('Q7/8/8/8/8/1k6/8/4K3 w - - 1 2');
    expect(t.tratto).toBe('bianco');
    expect(typeof t.seconda_linea).toBe('string');
    expect(r.structuredContent).toMatchObject({ fen: t.fen, linea: t.linea, bestSan: t.linea[0] });
    expect(t.linea.length).toBeGreaterThan(0);
    expect(t.linea.length).toBeLessThanOrEqual(10);
    const n = JSON.parse((await chiama('scacchi_analizza_posizione', { fen: '8/8/8/8/8/k7/8/4K2Q b - - 0 1', profondita: 6, linee: 1 })).content[0].text);
    expect(n.tratto).toBe('nero');
    expect(n.seconda_linea).toBeNull();
  });
});

describe('coach', () => {
  it('repertorio: elenco con drill e linea singola', async () => {
    await registraRipasso(1, REPERTORIO[0].id, 1);
    const l = await json('scacchi_repertorio');
    expect(l).toHaveLength(REPERTORIO.length);
    const primo = l[0];
    expect(primo).toMatchObject({ id: REPERTORIO[0].id, titolo: REPERTORIO[0].titolo, gruppo: REPERTORIO[0].gruppo, colore_mauro: REPERTORIO[0].colore === 'w' ? 'bianco' : 'nero' });
    expect(primo.mosse).toBe(REPERTORIO[0].mosse.map(([m]) => m).join(' '));
    expect(Object.keys(primo.drill).sort()).toEqual(['errori', 'livello', 'prossimo', 'ripassi']);
    expect(primo.drill.errori).toBe(1);
    expect(l[1].drill).toBe('mai fatto');
    const nero = l.find((x: { id: string }) => REPERTORIO.find((r) => r.id === x.id)!.colore === 'b');
    expect(nero.colore_mauro).toBe('nero');

    const una = await json('scacchi_repertorio', { id: REPERTORIO[1].id });
    expect(una).toMatchObject({ id: REPERTORIO[1].id, drill: null, link: `https://app.esempio.test/scacchi/aperture/${REPERTORIO[1].id}` });
    expect((await json('scacchi_repertorio', { id: REPERTORIO[0].id })).drill.errori).toBe(1);
    await errore('scacchi_repertorio', { id: 'linea-inventata' }, 'Linea non trovata');
  });

  it('stato del coach di un principiante: palestra e percorso, nessuna missione', async () => {
    const s = await json('scacchi_coach_stato', { profilo: 'Mina' });
    expect(s.missione_attiva).toBeNull();
    expect(s.storico).toEqual([]);
    expect(s.pagina).toBe('https://app.esempio.test/scacchi/coach');
    expect(s.programma).toHaveLength(PROGRAMMA.length);
    expect(s.programma[0]).toEqual({ codice: PROGRAMMA[0].codice, titolo: PROGRAMMA[0].titolo, completata: false });
    expect(s.palestra).toMatchObject({ punti: 0, grado: 'Pedone', lezioni_fatte: [], medaglie: [] });
    expect(s.palestra.livelli[0]).toMatchObject({ aperto: true, superato: false });
    expect(s.palestra.livelli[0].risolti).toMatch(/^0\/\d+$/);
    expect(s.palestra.percorso.tappe_fatte).toMatch(/^0\/14$/);
    expect(s.palestra.percorso.tappa_attuale).toMatchObject({ numero: 1, fatta: false });
    expect(s.palestra.percorso.fatte).toEqual([]);
  });

  it('missione: crea con le regole, stato, bilancio, feedback e prossima', async () => {
    await errore('scacchi_bilancio_missione', { profilo: 'Mina' }, 'Nessuna missione');
    const c = await json('scacchi_crea_missione', {
      profilo: 'Mina', titolo: 'Prime partite', descrizione: 'Cinque partite rapid con la regola dei tre controlli',
      linee: ['b-italiana-piano'], cadenze: ['rapid', 'blitz'], partite: 5, min_in_regola: 3, max_perse_per_tempo: 1, max_gravi_medi: 2, drill: ['b-italiana-piano'], puzzle: 10, finali: ['donna-re'],
    });
    expect(c.pagina).toBe('https://app.esempio.test/scacchi/coach');
    const s = await json('scacchi_coach_stato', { profilo: 'Mina' });
    expect(s.missione_attiva).toMatchObject({
      id: c.id, titolo: 'Prime partite', giocate: 0, vinte: 0, perse: 0, patte: 0, perse_per_tempo: 0, partite: [], feedback_salvato: null,
      regole: { linee: ['b-italiana-piano'], cadenze: ['rapid', 'blitz'], partite: 5, minInRegola: 3, maxPersePerTempo: 1, maxGraviMedi: 2, drill: ['b-italiana-piano'], puzzle: 10, finali: ['donna-re'] },
    });
    expect(s.storico[0]).toMatchObject({ id: c.id, stato: 'attiva' });

    const b = await json('scacchi_bilancio_missione', { profilo: 'Mina' });
    expect(b.missione).toEqual({ id: c.id, titolo: 'Prime partite', stato: 'attiva' });
    expect((await json('scacchi_bilancio_missione', { profilo: 'Mina', id: c.id })).missione.id).toBe(c.id);
    await errore('scacchi_bilancio_missione', { profilo: 'Mina', id: 99999 }, 'Nessuna missione');

    const f = await json('scacchi_feedback_missione', { profilo: 'Mina', id: c.id, feedback: 'Brava', chiudi: 'completata', attiva_prossima: true });
    expect(f.ok).toBe(true);
    expect(f.nuova_missione).not.toBeNull();
    expect(f.pagina).toBe('https://app.esempio.test/scacchi/coach');
    const dopo = await json('scacchi_coach_stato', { profilo: 'Mina' });
    expect(dopo.storico.find((x: { id: number }) => x.id === c.id)).toMatchObject({ stato: 'completata', feedback: 'Brava' });
    // Con l'ultima chiusa e una nuova attiva, il bilancio predefinito è quello della missione attiva.
    expect((await json('scacchi_bilancio_missione', { profilo: 'Mina' })).missione.stato).toBe('attiva');
    const senza = await json('scacchi_feedback_missione', { profilo: 'Mina', id: c.id, feedback: 'Ancora' });
    expect(senza.nuova_missione).toBeNull();

    // Missione di un altro profilo: errore.
    const r = await chiama('scacchi_feedback_missione', { id: c.id, feedback: 'x' });
    expect(r.isError).toBe(true);
  });
});

describe('statistiche', () => {
  it('profilo senza partite: percentuali nulle, finali e puzzle', async () => {
    const id = (await json('scacchi_gestisci_profilo', { azione: 'crea', nome: 'Vuoto' })).id;
    const s = await json('scacchi_statistiche', { profilo: id });
    expect(s).toMatchObject({ partite: 0, analizzate: 0, vittorie_pct: null, aperture: [], pagina: 'https://app.esempio.test/scacchi/statistiche' });
    expect(s.finali).toHaveLength(FINALI.length);
    expect(s.finali[0]).toEqual({ id: FINALI[0].id, titolo: FINALI[0].titolo, completato: false, record_mosse: null, tentativi: 0 });
    expect(s.puzzle).toBeDefined();
  });

  it('con le partite di Mauro: vittorie in percentuale', async () => {
    const s = await json('scacchi_statistiche');
    expect(s.partite).toBe(3);
    expect(s.vittorie_pct).toBe(100);
    expect(s.analizzate).toBe(1);
    expect(s.per_colore.bianco).toBeDefined();
    expect(s.per_colore.nero).toBeDefined();
  });
});
