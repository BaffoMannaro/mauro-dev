import { describe, expect, it, vi } from 'vitest';

// Puzzle dai propri errori: scelta dei candidati (pura) e ripetizione spaziata sul DB.

vi.mock('@/lib/db', async () => {
  const { creaSql } = await import('@/test/db-pglite');
  return { default: creaSql().sql };
});

import sql from '@/lib/db';
import { candidatiPuzzle, puzzleDaFare, registraTentativo, riepilogoPuzzle, sincronizzaPuzzle, MARGINE_UNICA } from './puzzle';
import { creaProfilo, salvaPartita, salvaReview } from './db';
import type { Review } from './partita';

const FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
type V = { cp: number | null; mate: number | null };
const cp = (x: number): V => ({ cp: x, mate: null });

function m(ply: number, colore: 'w' | 'b', o: Partial<Review['mosse'][number]> = {}) {
  return {
    ply, colore, san: 'a3', uci: 'a2a3', fenPrima: `${FEN} ${ply}`, fenDopo: FEN,
    evalPrima: cp(0), secondaPrima: null, evalDopo: cp(0), migliore: 'e2e4', migliorSan: 'e4', pvMigliore: ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5', 'c3'],
    classificazione: 'errore', perdita: 0.12345, accuratezza: 50, ...o,
  } as Review['mosse'][number];
}
const rev = (mosse: Review['mosse']): Review => ({ versione: 2, mosse, accuratezza: { w: 50, b: 50 }, conteggi: {} as Review['conteggi'] });
// Seconda linea molto peggiore: la soluzione è unica.
const unica = { evalPrima: cp(300), secondaPrima: cp(-300) };

describe('candidatiPuzzle', () => {
  it('solo errori, gravi e mancate del proprio colore, con una mossa migliore diversa', () => {
    const r = rev([
      m(1, 'w', { ...unica, classificazione: 'errore' }),
      m(2, 'b', { evalPrima: cp(-300), secondaPrima: cp(300), classificazione: 'errore' }),
      m(4, 'b', { ...unica, classificazione: 'errore' }),
      m(3, 'w', { ...unica, classificazione: 'imprecisione' }),
      m(5, 'w', { ...unica, classificazione: 'grave' }),
      m(7, 'w', { ...unica, classificazione: 'mancata' }),
      m(9, 'w', { ...unica, migliore: null }),
      m(11, 'w', { ...unica, migliorSan: null }),
      m(13, 'w', { ...unica, migliore: 'a2a3' }),
      m(15, 'w', { ...unica, classificazione: 'buona' }),
    ]);
    expect(candidatiPuzzle(r, 'w').map((c) => c.ply)).toEqual([1, 5, 7]);
    expect(candidatiPuzzle(r, 'b').map((c) => c.ply)).toEqual([2]);
  });

  it('campi del puzzle: linea al massimo 6, perdita a 3 decimali', () => {
    const [c] = candidatiPuzzle(rev([m(1, 'w', unica)]), 'w');
    expect(c).toEqual({
      ply: 1, fen: `${FEN} 1`, colore: 'w', soluzione: 'e2e4', soluzione_san: 'e4', linea: ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5'], giocata_san: 'a3', perdita: 0.123, tema: 'Mossa tranquilla',
    });
  });

  it('soluzione unica: matto proprio, oppure seconda linea peggiore di almeno il margine', () => {
    const w = (o: Partial<Review['mosse'][number]>) => candidatiPuzzle(rev([m(1, 'w', o)]), 'w').length;
    const b = (o: Partial<Review['mosse'][number]>) => candidatiPuzzle(rev([m(2, 'b', o)]), 'b').length;
    expect(w({ evalPrima: { cp: null, mate: 3 } })).toBe(1);
    expect(w({ evalPrima: { cp: null, mate: -3 } })).toBe(0);
    expect(b({ evalPrima: { cp: null, mate: -3 } })).toBe(1);
    expect(b({ evalPrima: { cp: null, mate: 3 } })).toBe(0);
    // Senza seconda linea non si sa se è unica.
    expect(w({ evalPrima: cp(300), secondaPrima: null })).toBe(0);
    // Seconda linea quasi uguale: non è unica.
    expect(w({ evalPrima: cp(300), secondaPrima: cp(280) })).toBe(0);
    // Per il Nero la differenza si legge dal suo punto di vista.
    expect(b({ evalPrima: cp(-300), secondaPrima: cp(300) })).toBe(1);
    expect(b({ evalPrima: cp(300), secondaPrima: cp(-300) })).toBe(0);
    expect(MARGINE_UNICA).toBe(0.15);
  });

  it('tema: matto, cattura, scacco o mossa tranquilla', () => {
    const tema = (o: Partial<Review['mosse'][number]>) => candidatiPuzzle(rev([m(1, 'w', { ...unica, ...o })]), 'w')[0].tema;
    expect(tema({ evalPrima: { cp: null, mate: 2 }, migliorSan: 'Qxf7#' })).toBe('Matto');
    expect(tema({ migliorSan: 'Nxe5' })).toBe('Cattura');
    expect(tema({ migliorSan: 'Bxf7+' })).toBe('Cattura');
    expect(tema({ migliorSan: 'Bb5+' })).toBe('Scacco');
    expect(tema({ migliorSan: 'Nf3' })).toBe('Mossa tranquilla');
  });
});

// ── sul DB ──

const PGN = (n: number) => `[White "mauro"]\n[Black "x"]\n[Result "*"]\n\n1. a3 a6 2. b3 b6 3. c3 c6 4. d3 d6 ${n === 0 ? '' : `5. h3 h6`} *`;

async function partitaConPuzzle(pid: number, mosse: Review['mosse'], colore: 'w' | 'b' | null = 'w', pgn = PGN(0)) {
  const id = (await salvaPartita(pid, { fonte: 'pgn', pgn, coloreMio: colore }))!;
  await salvaReview(pid, id, rev(mosse));
  return id;
}

describe('puzzle sul DB', () => {
  it('sincronizza solo le partite analizzate con colore, una volta sola; ordine e riepilogo', async () => {
    const pid = await creaProfilo({ nome: 'Z1' });
    const altro = await creaProfilo({ nome: 'Z2' });
    await partitaConPuzzle(pid, [
      m(1, 'w', { ...unica, perdita: 0.2, migliorSan: 'Nxe5' }),
      m(3, 'w', { ...unica, perdita: 0.5, migliorSan: 'Bb5+' }),
      m(5, 'w', { ...unica, perdita: 0.3, migliorSan: 'Nxd4' }),
    ]);
    await partitaConPuzzle(pid, [m(1, 'w', unica)], null, PGN(1));
    await partitaConPuzzle(altro, [m(1, 'w', unica)]);
    expect(await sincronizzaPuzzle(pid)).toBe(3);
    expect(await sincronizzaPuzzle(pid)).toBe(0);

    let da = await puzzleDaFare(pid);
    // Stesso livello: prima la perdita più grande.
    expect(da.map((p) => p.perdita)).toEqual([0.5, 0.3, 0.2]);
    expect(da[0]).toMatchObject({ ply: 3, soluzione: 'e2e4', soluzione_san: 'Bb5+', tema: 'Scacco', livello: 0, tentativi: 0, risolti: 0, colore: 'w' });
    expect(da[0].linea).toEqual(['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5']);
    expect(await puzzleDaFare(pid, 2)).toHaveLength(2);
    expect(await puzzleDaFare(altro)).toEqual([]);

    expect(await riepilogoPuzzle(pid)).toEqual({
      totali: 3, da_fare: 3, imparati: 0, tentativi: 0, risolti: 0,
      temi: [{ tema: 'Cattura', n: 2 }, { tema: 'Scacco', n: 1 }],
    });

    // Sbagliato: torna domani a livello 0; risolto: sale.
    expect(await registraTentativo(pid, da[0].id, false)).toEqual({ livello: 0, prossimo_tra_giorni: 1 });
    expect(await registraTentativo(pid, da[1].id, true)).toEqual({ livello: 1, prossimo_tra_giorni: 1 });
    da = await puzzleDaFare(pid);
    expect(da.map((p) => p.perdita)).toEqual([0.2]);
    await sql`UPDATE scacchi_puzzle SET prossimo = NOW() - interval '1 minute'`;
    da = await puzzleDaFare(pid);
    // Prima i livelli bassi.
    expect(da.map((p) => [p.livello, p.perdita])).toEqual([[0, 0.5], [0, 0.2], [1, 0.3]]);
    expect(da[0]).toMatchObject({ tentativi: 1, risolti: 0 });
    expect(da[2]).toMatchObject({ tentativi: 1, risolti: 1 });
    const r = await riepilogoPuzzle(pid);
    expect(r).toMatchObject({ totali: 3, da_fare: 3, imparati: 0, tentativi: 2, risolti: 1 });
  });

  it('livelli 1, 3, 7, 14, 30 giorni fino al 5; un errore riparte da 0', async () => {
    const pid = await creaProfilo({ nome: 'Z3' });
    await partitaConPuzzle(pid, [m(1, 'w', unica)]);
    await sincronizzaPuzzle(pid);
    const [p] = await puzzleDaFare(pid);
    const attese = [[1, 1], [2, 3], [3, 7], [4, 14], [5, 30], [5, 30]];
    for (const [livello, giorni] of attese) expect(await registraTentativo(pid, p.id, true)).toEqual({ livello, prossimo_tra_giorni: giorni });
    expect((await riepilogoPuzzle(pid)).imparati).toBe(1);
    const [z] = await sql`SELECT prossimo FROM scacchi_puzzle WHERE id = ${p.id}`;
    expect(Math.round((new Date(z.prossimo).getTime() - Date.now()) / 86_400_000)).toBe(30);
    expect(await registraTentativo(pid, p.id, false)).toEqual({ livello: 0, prossimo_tra_giorni: 1 });
    // Ogni tentativo finisce nel registro allenamenti.
    const log = await sql`SELECT esito FROM scacchi_allenamento_log WHERE profilo_id = ${pid} AND tipo = 'puzzle' AND rif = ${String(p.id)} ORDER BY id`;
    expect(log.map((x) => x.esito)).toEqual([true, true, true, true, true, true, false]);
  });

  it('puzzle di un altro profilo o inesistente: errore', async () => {
    const pid = await creaProfilo({ nome: 'Z4' });
    const altro = await creaProfilo({ nome: 'Z5' });
    await partitaConPuzzle(pid, [m(1, 'w', unica)]);
    await sincronizzaPuzzle(pid);
    const [p] = await puzzleDaFare(pid);
    await expect(registraTentativo(altro, p.id, true)).rejects.toThrow('Puzzle non trovato');
    await expect(registraTentativo(pid, 999999, true)).rejects.toThrow('Puzzle non trovato');
    expect(await riepilogoPuzzle(altro)).toEqual({ totali: 0, da_fare: 0, imparati: 0, tentativi: 0, risolti: 0, temi: [] });
  });
});
