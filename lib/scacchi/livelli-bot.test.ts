import { describe, expect, it } from 'vitest';
import { BOT, MULTIPV_UMANO, NODI_BOT, PROFONDITA_UMANO, TABELLA, fasciaErrore, livelloBot, sceltaBot, sceltaUmana, type Candidata, type LivelloBot } from './livelli-bot';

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

  it('in fondo i livelli umani, poi quelli manuali, poi il limite di Stockfish', () => {
    const tipo = (l: LivelloBot) => (l.profilo ? 0 : l.elo === undefined ? 1 : 2);
    const tipi = BOT.map((b) => tipo(TABELLA[b.elo]));
    expect(tipi[0]).toBe(0);
    expect(tipi.at(-1)).toBe(2);
    for (let i = 1; i < tipi.length; i++) expect(tipi[i]).toBeGreaterThanOrEqual(tipi[i - 1]);
    expect(tipi.filter((t) => t === 1).length).toBeGreaterThan(0);
  });

  it('i livelli umani sbagliano sempre meno salendo e valutano tutte le mosse', () => {
    const umani = BOT.map((b) => TABELLA[b.elo]).filter((l) => l.profilo);
    expect(umani.length).toBeGreaterThanOrEqual(4);
    for (const l of umani) {
      expect(l.depth).toBe(PROFONDITA_UMANO);
      expect(l.multipv).toBe(MULTIPV_UMANO);
      expect(l.skill).toBe(20);
      expect(l.casuale).toBe(0);
      expect(l.nodi).toBe(0);
      expect(l.elo).toBeUndefined();
      const p = l.profilo!;
      expect(p.imprecisioni + p.errori + p.gravi).toBeLessThan(100);
      expect(Math.min(p.imprecisioni, p.errori, p.gravi)).toBeGreaterThan(0);
    }
    for (let i = 1; i < umani.length; i++) {
      const a = umani[i - 1].profilo!;
      const b = umani[i].profilo!;
      expect(b.gravi).toBeLessThan(a.gravi);
      expect(b.errori).toBeLessThanOrEqual(a.errori);
      expect(b.imprecisioni).toBeLessThanOrEqual(a.imprecisioni);
    }
  });

  it('i livelli manuali crescono senza salti indietro', () => {
    // Sotto il limite di Stockfish la forza cresce con profondità e skill e cala con la casualità.
    const manuali = BOT.map((b) => TABELLA[b.elo]).filter((l) => l.elo === undefined && !l.profilo);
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
      if (l.elo !== undefined || l.profilo) continue;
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

describe('fasciaErrore', () => {
  it('usa le soglie della Game Review', () => {
    expect(fasciaErrore(0)).toBe('buona');
    expect(fasciaErrore(0.05)).toBe('buona');
    expect(fasciaErrore(0.0501)).toBe('imprecisione');
    expect(fasciaErrore(0.1)).toBe('imprecisione');
    expect(fasciaErrore(0.1001)).toBe('errore');
    expect(fasciaErrore(0.2)).toBe('errore');
    expect(fasciaErrore(0.2001)).toBe('grave');
    expect(fasciaErrore(1)).toBe('grave');
  });
});

describe('sceltaUmana', () => {
  const cp = (uci: string, v: number): Candidata => ({ uci, eval: { cp: v, mate: null } });
  // Dal punto di vista di chi muove: perdite di probabilità rispetto alla migliore (+100 cp, 59%).
  const mosse: Candidata[] = [
    cp('buona1', 100), // 0
    cp('buona2', 80), // ~1,8%
    cp('impre', 20), // ~7,2%
    cp('errore', -60), // ~14,3%
    cp('grave1', -150), // ~22%
    cp('grave2', -300), // ~35%
    cp('grave3', -500), // ~46%
    cp('grave4', -900), // ~55%
  ];
  const profilo = { imprecisioni: 10, errori: 10, gravi: 10 };
  const seq = (...n: number[]) => () => n.shift() ?? 0;

  it('estrae il tipo di mossa con le frequenze del profilo', () => {
    expect(sceltaUmana(mosse, profilo, seq(0.05, 0))).toBe('grave1');
    expect(sceltaUmana(mosse, profilo, seq(0.15, 0))).toBe('errore');
    expect(sceltaUmana(mosse, profilo, seq(0.25, 0))).toBe('impre');
    expect(sceltaUmana(mosse, profilo, seq(0.35, 0))).toBe('buona1');
    expect(sceltaUmana(mosse, profilo, seq(0.35, 0.99))).toBe('buona2');
  });

  it('ai confini del profilo passa al tipo successivo', () => {
    expect(sceltaUmana(mosse, profilo, seq(0.0999, 0))).toBe('grave1');
    expect(sceltaUmana(mosse, profilo, seq(0.1, 0))).toBe('errore');
    expect(sceltaUmana(mosse, profilo, seq(0.2, 0))).toBe('impre');
    expect(sceltaUmana(mosse, profilo, seq(0.3, 0))).toBe('buona1');
  });

  it('tra gli errori gravi sceglie uno dei tre meno pesanti', () => {
    expect(sceltaUmana(mosse, profilo, seq(0, 0.34))).toBe('grave2');
    expect(sceltaUmana(mosse, profilo, seq(0, 0.99))).toBe('grave3');
    for (let i = 0; i < 30; i++) expect(sceltaUmana(mosse, profilo, seq(0, i / 30))).not.toBe('grave4');
  });

  it('se il tipo voluto non c\'è scende a quello più lieve', () => {
    const senzaGravi = mosse.slice(0, 4);
    expect(sceltaUmana(senzaGravi, profilo, seq(0.05, 0))).toBe('errore');
    const soloBuone = mosse.slice(0, 2);
    expect(sceltaUmana(soloBuone, profilo, seq(0.05, 0))).toBe('buona1');
    expect(sceltaUmana([cp('unica', 0)], profilo, seq(0, 0))).toBe('unica');
  });

  it("l'ordine delle candidate non conta", () => {
    const rovescio = [...mosse].reverse();
    expect(sceltaUmana(rovescio, profilo, seq(0.35, 0))).toBe('buona1');
    expect(sceltaUmana(rovescio, profilo, seq(0.05, 0))).toBe('grave1');
  });

  it('ignora i buchi e senza candidate restituisce null', () => {
    const buchi = [undefined, cp('sola', 0), { uci: '', eval: { cp: 0, mate: null } }] as Candidata[];
    expect(sceltaUmana(buchi, profilo, seq(0.5, 0))).toBe('sola');
    expect(sceltaUmana([], profilo)).toBe(null);
  });

  it('considera i matti: subire matto è un errore grave, darlo è la mossa migliore', () => {
    const conMatto: Candidata[] = [{ uci: 'matta', eval: { cp: null, mate: 2 } }, cp('normale', 50), { uci: 'subisce', eval: { cp: null, mate: -1 } }];
    expect(sceltaUmana(conMatto, profilo, seq(0.5, 0))).toBe('matta');
    expect(sceltaUmana(conMatto, profilo, seq(0.05, 0))).toBe('normale');
  });

  it('senza generatore usa Math.random e restituisce sempre una candidata', () => {
    for (let i = 0; i < 30; i++) expect(mosse.map((m) => m.uci)).toContain(sceltaUmana(mosse, profilo));
  });
});
