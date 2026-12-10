import { describe, expect, it } from 'vitest';
import { BOT, NODI_BOT, TABELLA, livelloBot, sceltaBot, type LivelloBot } from './livelli-bot';

describe('livelli dei bot', () => {
  it('ogni bot in elenco ha le sue impostazioni', () => {
    for (const b of BOT) expect(TABELLA[b.elo], `bot ${b.elo}`).toBeDefined();
    expect(Object.keys(TABELLA).map(Number)).toEqual(BOT.map((b) => b.elo));
  });

  it('i bot sono in ordine crescente di Elo', () => {
    for (let i = 1; i < BOT.length; i++) expect(BOT[i].elo).toBeGreaterThan(BOT[i - 1].elo);
  });

  it('livelloBot prende il livello esatto', () => {
    for (const b of BOT) expect(livelloBot(b.elo)).toBe(TABELLA[b.elo]);
  });

  it('un Elo tra due livelli prende quello sotto; sotto il minimo il minimo, sopra il massimo il massimo', () => {
    expect(livelloBot(1399)).toBe(TABELLA[1200]);
    expect(livelloBot(1401)).toBe(TABELLA[1400]);
    expect(livelloBot(0)).toBe(TABELLA[200]);
    expect(livelloBot(-50)).toBe(TABELLA[200]);
    expect(livelloBot(5000)).toBe(TABELLA[3000]);
  });

  it('i livelli con le impostazioni manuali crescono senza salti indietro', () => {
    // Sotto il limite di Stockfish la forza cresce con profondità e skill e cala con la casualità.
    const manuali = BOT.map((b) => TABELLA[b.elo]).filter((l) => l.elo === undefined);
    expect(manuali.length).toBeGreaterThan(3);
    for (let i = 1; i < manuali.length; i++) {
      const a = manuali[i - 1];
      const b = manuali[i];
      expect(b.depth).toBeGreaterThanOrEqual(a.depth);
      expect(b.skill).toBeGreaterThanOrEqual(a.skill);
      expect(b.casuale).toBeLessThanOrEqual(a.casuale);
      expect(b.depth > a.depth || b.skill > a.skill || b.casuale < a.casuale || b.multipv < a.multipv).toBe(true);
    }
  });

  it('i livelli col limite di Stockfish stanno sopra quelli manuali e salgono', () => {
    const lim = BOT.map((b) => TABELLA[b.elo]);
    const primo = lim.findIndex((l) => l.elo !== undefined);
    expect(primo).toBeGreaterThan(0);
    for (let i = primo; i < lim.length; i++) {
      expect(lim[i].elo, `livello ${BOT[i].elo}`).toBeDefined();
      expect(lim[i].nodi).toBe(NODI_BOT);
      expect(lim[i].casuale).toBe(0);
      if (i > primo) expect(lim[i].elo!).toBeGreaterThan(lim[i - 1].elo!);
    }
    // Il limite di Stockfish va da 1320 a 3190.
    for (const l of lim.slice(primo)) {
      expect(l.elo!).toBeGreaterThanOrEqual(1320);
      expect(l.elo!).toBeLessThanOrEqual(3190);
    }
  });

  it('i livelli manuali hanno profondità e candidate validi', () => {
    for (const b of BOT) {
      const l = TABELLA[b.elo];
      if (l.elo !== undefined) continue;
      expect(l.depth).toBeGreaterThanOrEqual(1);
      expect(l.multipv).toBeGreaterThanOrEqual(2);
      expect(l.skill).toBeGreaterThanOrEqual(0);
      expect(l.skill).toBeLessThanOrEqual(20);
      expect(l.casuale).toBeGreaterThan(0);
      expect(l.casuale).toBeLessThan(1);
      expect(l.nodi).toBe(0);
    }
  });
});

describe('sceltaBot', () => {
  const manuale: LivelloBot = { skill: 0, depth: 1, multipv: 4, casuale: 0.5, nodi: 0 };
  const candidati = ['e2e4', 'd2d4', 'g1f3', 'c2c4'];

  it('sopra la soglia di casualità gioca la migliore', () => {
    expect(sceltaBot(manuale, 'e2e4', candidati, () => 0.5)).toBe('e2e4');
    expect(sceltaBot(manuale, 'e2e4', candidati, () => 0.9)).toBe('e2e4');
  });

  it('sotto la soglia sceglie tra le candidate con il secondo numero casuale', () => {
    const numeri = [0.1, 0.6];
    expect(sceltaBot(manuale, 'e2e4', candidati, () => numeri.shift()!)).toBe('g1f3');
    const altri = [0.49, 0.99];
    expect(sceltaBot(manuale, 'e2e4', candidati, () => altri.shift()!)).toBe('c2c4');
    const primi = [0, 0];
    expect(sceltaBot(manuale, 'e2e4', candidati, () => primi.shift()!)).toBe('e2e4');
  });

  it('salta i buchi tra le candidate', () => {
    const buchi = ['e2e4', '', 'g1f3'];
    const numeri = [0, 0.75];
    expect(sceltaBot(manuale, 'e2e4', buchi, () => numeri.shift()!)).toBe('g1f3');
  });

  it('con una sola candidata gioca la migliore', () => {
    expect(sceltaBot(manuale, 'e2e4', ['e2e4'], () => 0)).toBe('e2e4');
    expect(sceltaBot(manuale, 'e2e4', ['e2e4', ''], () => 0)).toBe('e2e4');
    expect(sceltaBot(manuale, 'e2e4', [], () => 0)).toBe('e2e4');
  });

  it('col limite di Stockfish o senza casualità non sceglie mai a caso', () => {
    const limite: LivelloBot = { elo: 2000, skill: 20, depth: 0, multipv: 1, casuale: 0.9, nodi: 250000 };
    expect(sceltaBot(limite, 'e2e4', candidati, () => 0)).toBe('e2e4');
    const senza: LivelloBot = { ...manuale, casuale: 0 };
    expect(sceltaBot(senza, 'e2e4', candidati, () => 0)).toBe('e2e4');
  });

  it('senza generatore usa Math.random e restituisce sempre una delle candidate', () => {
    const tutto: LivelloBot = { ...manuale, casuale: 0.99 };
    for (let i = 0; i < 50; i++) expect(candidati).toContain(sceltaBot(tutto, 'e2e4', candidati));
  });
});
