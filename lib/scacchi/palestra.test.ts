import { describe, expect, it } from 'vitest';
import { Chess } from 'chess.js';
import { giornoRoma, GRADI, LIVELLI, mossaGiusta, prossimiEsercizi, PUNTI, puzzleDelLivello, statoPalestra, superato, trovaPuzzle } from './palestra';
import { LEZIONI_BASE } from './lezioni-base';
import { leggiSegni } from './repertorio';
import type { RigaAllenamento } from './allenamento';

const r = (tipo: RigaAllenamento['tipo'], rif: string, esito: boolean, quando: string): RigaAllenamento => ({ tipo, rif, esito, quando: new Date(quando) });

/** Sfida completa in un giorno (ora di Roma a mezzogiorno). */
function giornata(giorno: string, livello = 'matto1') {
  const t = `${giorno}T11:00:00Z`;
  return [
    ...puzzleDelLivello(livello).slice(0, 5).map((p) => r('palestra', `${livello}:${p.id}`, true, t)),
    r('drill', 'n-d4-base', true, t),
    r('bot', '1:persa', false, t),
  ];
}

describe('banca degli esercizi', () => {
  it('6 livelli da 50, mosse legali, i matti finiscono in matto', () => {
    for (const l of LIVELLI) {
      const lista = puzzleDelLivello(l.id);
      expect(lista.length, l.id).toBe(50);
      expect(new Set(lista.map((p) => p.id)).size).toBe(50);
      for (const p of lista) {
        const c = new Chess(p.fen);
        for (const u of p.mosse) c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
        if (l.id.startsWith('matto')) expect(c.isCheckmate(), p.id).toBe(true);
        expect(p.rating).toBeLessThanOrEqual(1100);
      }
    }
    expect(trovaPuzzle('matto1', 'inesistente')).toBeNull();
    expect(puzzleDelLivello('altro')).toEqual([]);
  });

  it('mossa giusta: quella attesa, o un altro matto solo sull\'ultima mossa', () => {
    const p = { id: 'x', fen: '', mosse: ['a2a3', 'b2b3', 'c2c3', 'd2d4'], rating: 500 };
    expect(mossaGiusta(p, 1, 'b2b3', false)).toBe(true);
    expect(mossaGiusta(p, 1, 'h2h3', true)).toBe(false);
    expect(mossaGiusta(p, 3, 'h2h3', true)).toBe(true);
    expect(mossaGiusta(p, 3, 'h2h3', false)).toBe(false);
    expect(mossaGiusta(p, 9, 'd2d4', true)).toBe(false);
  });
});

describe('lezioni sui principi', () => {
  it('cinque lezioni, esempi e risposte legali, segni validi', () => {
    expect(LEZIONI_BASE).toHaveLength(5);
    for (const l of LEZIONI_BASE) {
      const c = new Chess();
      for (const m of l.esempio.mosse) c.move(m);
      expect(() => leggiSegni(l.esempio.segni)).not.toThrow();
      expect(l.domande.length).toBeGreaterThanOrEqual(2);
      for (const d of l.domande) {
        const q = new Chess();
        for (const m of d.mosse) q.move(m);
        const legali = q.moves();
        for (const g of d.giuste) expect(legali, `${l.id}: ${g}`).toContain(g);
      }
    }
  });
});

describe('stato della Palestra', () => {
  it('vuoto: grado Pedone, solo il primo livello aperto, nessuna medaglia', () => {
    const s = statoPalestra([], new Date('2026-12-09T10:00:00Z'));
    expect(s.punti).toBe(0);
    expect(s.grado.nome).toBe('Pedone');
    expect(s.grado.prossimo?.nome).toBe('Cavallo');
    expect(s.livelli.map((l) => l.sbloccato)).toEqual([true, false, false, false, false, false]);
    expect(s.medaglie.every((m) => !m.presa)).toBe(true);
    expect(s.giorni).toHaveLength(14);
    expect(s.serie).toEqual({ attuale: 0, record: 0 });
  });

  it('8 giuste su 10 aprono il livello dopo; 7 no', () => {
    const ids = puzzleDelLivello('matto1').map((p) => p.id);
    const risp = (giuste: number) => ids.slice(0, 10).map((id, i) => r('palestra', `matto1:${id}`, i < giuste, '2026-12-09T10:00:00Z'));
    expect(statoPalestra(risp(7)).livelli[1].sbloccato).toBe(false);
    const s = statoPalestra(risp(8));
    expect(s.livelli[0].superato).toBe(true);
    expect(s.livelli[1].sbloccato).toBe(true);
    expect(s.livelli[2].sbloccato).toBe(false);
    expect(s.livelli[0].ultime).toEqual({ giuste: 8, su: 10 });
    expect(s.medaglie.find((m) => m.id === 'livello')?.presa).toBe(true);
    expect(superato([true, true])).toBe(false);
  });

  it('sfida del giorno, serie e record con il giorno di Roma', () => {
    const righe = [...giornata('2026-12-01'), ...giornata('2026-12-02'), ...giornata('2026-12-07'), ...giornata('2026-12-08')];
    // Oggi (9) non ancora fatta: la serie conta fino a ieri.
    const s = statoPalestra(righe, new Date('2026-12-09T10:00:00Z'));
    expect(s.serie).toEqual({ attuale: 2, record: 2 });
    expect(s.oggi).toEqual({ esercizi: 0, allenamento: 0, partita: 0, completa: false });
    // Alle 23:30 UTC dell'8 a Roma è già il 9.
    expect(giornoRoma(new Date('2026-12-08T23:30:00Z'))).toBe('2026-12-09');
    const conOggi = statoPalestra([...righe, ...giornata('2026-12-09')], new Date('2026-12-09T20:00:00Z'));
    expect(conOggi.serie).toEqual({ attuale: 3, record: 3 });
    expect(conOggi.oggi.completa).toBe(true);
    expect(conOggi.giorni.at(-1)).toEqual({ giorno: '2026-12-09', completa: true });
    // Un buco di due giorni azzera la serie.
    expect(statoPalestra(righe, new Date('2026-12-11T10:00:00Z')).serie.attuale).toBe(0);
  });

  it('punti, gradi e medaglie', () => {
    const t = '2026-12-09T10:00:00Z';
    const righe = [
      r('palestra', `matto1:${puzzleDelLivello('matto1')[0].id}`, true, t),
      r('palestra', `matto1:${puzzleDelLivello('matto1')[1].id}`, false, t),
      r('puzzle', '4', true, t),
      r('finale', 'donna-re', true, t),
      r('drill', 'n-d4-base', false, t),
      r('bot', '7:vinta', true, t),
      r('lezione', 'centro', true, t),
      r('lezione', 'centro', true, t), // ripetuta: vale una volta
    ];
    const s = statoPalestra(righe, new Date(t));
    const atteso = PUNTI.esercizio + PUNTI.esercizioSbagliato + PUNTI.puzzle + PUNTI.finale + PUNTI.drill + PUNTI.partita + PUNTI.vittoria + PUNTI.lezione;
    expect(s.punti).toBe(atteso);
    expect(s.oggi.completa).toBe(false); // 1 esercizio giusto su 5
    const prese = s.medaglie.filter((m) => m.presa).map((m) => m.id);
    expect(prese).toEqual(['primo-passo', 'primo-matto', 'prima-lezione', 'finale', 'vittoria']);
    expect(s.lezioni.find((l) => l.id === 'centro')?.fatta).toBe(true);
    const ricco = statoPalestra(Array.from({ length: 400 }, () => r('drill', 'x', true, t)), new Date(t));
    expect(ricco.grado.nome).toBe(GRADI.findLast((g) => 400 * PUNTI.drill >= g.da)!.nome);
  });

  it('prossimi esercizi: nuovi, poi sbagliati, poi ripasso dal meno recente', () => {
    const lista = puzzleDelLivello('forchetta');
    const t = '2026-12-09T10:00:00Z';
    const righe = [
      ...lista.slice(0, 48).map((p) => r('palestra', `forchetta:${p.id}`, true, t)),
      r('palestra', `forchetta:${lista[48].id}`, false, t),
    ];
    const prossimi = prossimiEsercizi('forchetta', righe, 4).map((p) => p.id);
    expect(prossimi).toEqual([lista[49].id, lista[48].id, lista[0].id, lista[1].id]);
    expect(prossimiEsercizi('forchetta', [], 3).map((p) => p.id)).toEqual(lista.slice(0, 3).map((p) => p.id));
  });
});
