import { describe, expect, it } from 'vitest';

// Segni sulla scacchiera del repertorio e ricerca delle linee.

import { leggiSegni, trovaLinea, REPERTORIO, REPERTORIO_MINI } from './repertorio';

describe('leggiSegni', () => {
  it('niente segni: elenco vuoto', () => {
    expect(leggiSegni()).toEqual([]);
    expect(leggiSegni('')).toEqual([]);
    expect(leggiSegni('   ')).toEqual([]);
  });

  it('frecce e case, separate da spazi qualsiasi', () => {
    expect(leggiSegni('  g:c4f7\t r@c4\n\nb:a1h8 ')).toEqual([
      { c: 'g', da: 'c4', a: 'f7' },
      { c: 'r', casa: 'c4' },
      { c: 'b', da: 'a1', a: 'h8' },
    ]);
  });

  it('colori non validi', () => {
    expect(() => leggiSegni('x:c4f7')).toThrow('Colore non valido: x:c4f7');
    expect(() => leggiSegni('g:c4f7 y@c4')).toThrow('Colore non valido: y@c4');
  });

  it('case e frecce malformate', () => {
    for (const t of ['g@i4', 'g@c9', 'g@c44', 'g@', 'g:c4f', 'g:c4f77', 'g:c4i7', 'g:z4f7', 'g;c4f7', 'gc4f7', 'g@c4f7', 'g:c4']) {
      expect(() => leggiSegni(t), t).toThrow(`Segno non valido: ${t}`);
    }
  });
});

describe('linee', () => {
  it('trovaLinea: per id, null se non esiste', () => {
    expect(trovaLinea('b-italiana-piano')).toBe(REPERTORIO.find((l) => l.id === 'b-italiana-piano'));
    expect(trovaLinea('inventata')).toBeNull();
    expect(trovaLinea('')).toBeNull();
  });

  it('il repertorio mini: Bianco, Nero e contro 1.d4, tutte esistenti', () => {
    expect(REPERTORIO_MINI).toEqual(['b-italiana-piano', 'n-italiana-piano', 'n-d4-base']);
    for (const id of REPERTORIO_MINI) expect(trovaLinea(id)).not.toBeNull();
    expect(REPERTORIO_MINI.map((id) => trovaLinea(id)!.colore)).toEqual(['w', 'b', 'b']);
  });

  it('ogni segno del repertorio si legge', () => {
    for (const l of REPERTORIO) for (const [, , s] of l.mosse) expect(() => leggiSegni(s)).not.toThrow();
  });
});
