import { describe, expect, it, vi } from 'vitest';

// Missioni del coach e drill: ripetizione spaziata, una missione attiva, programma, avanzamento e obiettivi.

vi.mock('@/lib/db', async () => {
  const { creaSql } = await import('@/test/db-pglite');
  return { default: creaSql().sql };
});

import sql from '@/lib/db';
import {
  attivaProssima, avanzamento, chiudiMissione, creaMissione, imparata, listaMissioni, missioneAttiva, registraRipasso, salvaFeedback, statoDrill, type StatoDrill,
} from './missioni';
import { PROGRAMMA } from './coach';
import { FINALI } from './finali';
import { registraAllenamento } from './allenamento';
import { creaProfilo, salvaPartita, salvaReview } from './db';
import type { Review } from './partita';

const LINEA = 'b-italiana-piano';
let k = 0;
const profilo = () => creaProfilo({ nome: `M${k++}` });

describe('drill', () => {
  it('zero errori fa salire di livello fino a 5; un errore lo fa scendere', async () => {
    const pid = await profilo();
    expect(await statoDrill(pid)).toEqual({});
    const attese = [[1, 1], [2, 3], [3, 7], [4, 14], [5, 30], [5, 30]];
    for (const [livello, giorni] of attese) expect(await registraRipasso(pid, LINEA, 0)).toEqual({ livello, prossimo_tra_giorni: giorni });
    expect(await registraRipasso(pid, LINEA, 2)).toEqual({ livello: 4, prossimo_tra_giorni: 0 });
    const s = (await statoDrill(pid))[LINEA];
    expect(s).toMatchObject({ linea_id: LINEA, livello: 4, ripassi: 7, errori: 2 });
    // Il prossimo ripasso, dopo un errore, è subito.
    expect(Math.abs(new Date(s.prossimo!).getTime() - Date.now())).toBeLessThan(60_000);
    expect(new Date(s.ultimo!).getTime()).toBeLessThanOrEqual(Date.now() + 1000);
  });

  it('dal livello 0 un errore resta a 0; i giorni crescono con il livello', async () => {
    const pid = await profilo();
    expect(await registraRipasso(pid, LINEA, 1)).toEqual({ livello: 0, prossimo_tra_giorni: 0 });
    await registraRipasso(pid, LINEA, 0);
    const s = (await statoDrill(pid))[LINEA];
    const giorni = (new Date(s.prossimo!).getTime() - new Date(s.ultimo!).getTime()) / 86_400_000;
    expect(Math.round(giorni)).toBe(1);
  });

  it('linea sconosciuta: errore; ogni ripasso finisce nel registro allenamenti', async () => {
    const pid = await profilo();
    await expect(registraRipasso(pid, 'linea-inventata', 0)).rejects.toThrow('Linea sconosciuta');
    await registraRipasso(pid, LINEA, 0);
    await registraRipasso(pid, LINEA, 1);
    const log = await sql`SELECT tipo, rif, esito FROM scacchi_allenamento_log WHERE profilo_id = ${pid} ORDER BY id`;
    expect(log).toEqual([{ tipo: 'drill', rif: LINEA, esito: true }, { tipo: 'drill', rif: LINEA, esito: false }]);
  });

  it('imparata: almeno livello 1', () => {
    const s = (livello: number) => ({ livello }) as StatoDrill;
    expect(imparata(undefined)).toBe(false);
    expect(imparata(s(0))).toBe(false);
    expect(imparata(s(1))).toBe(true);
    expect(imparata(s(3))).toBe(true);
  });
});

const regole = { linee: [LINEA], cadenze: ['rapid'], partite: 3 };

describe('missioni', () => {
  it('linee o finali sconosciuti: errore con l\'elenco', async () => {
    const pid = await profilo();
    await expect(creaMissione(pid, { titolo: 't', descrizione: 'd', regole: { ...regole, linee: [LINEA, 'x', 'y'] } })).rejects.toThrow('Linee sconosciute: x, y');
    await expect(creaMissione(pid, { titolo: 't', descrizione: 'd', regole: { ...regole, finali: ['donna-re', 'z'] } })).rejects.toThrow('Finali sconosciuti: z');
    expect(await listaMissioni(pid)).toEqual([]);
    expect(await missioneAttiva(pid)).toBeNull();
  });

  it('una sola attiva: la nuova annulla la precedente; elenco dalla più recente', async () => {
    const pid = await profilo();
    const a = await creaMissione(pid, { codice: 'c1', titolo: 'A', descrizione: 'd', regole });
    await new Promise((r) => setTimeout(r, 10));
    const b = await creaMissione(pid, { titolo: 'B', descrizione: 'd', regole });
    const l = await listaMissioni(pid);
    expect(l.map((m) => [m.id, m.stato])).toEqual([[b, 'attiva'], [a, 'annullata']]);
    expect(l[1].fine).not.toBeNull();
    expect(l[1].codice).toBe('c1');
    expect(l[0].codice).toBeNull();
    expect(l[0].regole).toEqual(regole);
    expect((await missioneAttiva(pid))!.id).toBe(b);
    // Le missioni di un profilo non toccano quelle di un altro.
    const altro = await profilo();
    await creaMissione(altro, { titolo: 'C', descrizione: 'd', regole });
    expect((await missioneAttiva(pid))!.id).toBe(b);
  });

  it('chiudi e feedback: missione inesistente o di un altro profilo è un errore', async () => {
    const pid = await profilo();
    const id = await creaMissione(pid, { titolo: 'A', descrizione: 'd', regole });
    await salvaFeedback(pid, id, 'Primo');
    await chiudiMissione(pid, id, 'completata');
    // Senza feedback nuovo resta quello salvato.
    expect((await listaMissioni(pid))[0]).toMatchObject({ stato: 'completata', feedback: 'Primo' });
    await chiudiMissione(pid, id, 'annullata', 'Secondo');
    expect((await listaMissioni(pid))[0]).toMatchObject({ stato: 'annullata', feedback: 'Secondo' });
    const altro = await profilo();
    await expect(chiudiMissione(altro, id, 'completata')).rejects.toThrow('Missione non trovata');
    await expect(salvaFeedback(altro, id, 'x')).rejects.toThrow('Missione non trovata');
    await expect(salvaFeedback(pid, 99999, 'x')).rejects.toThrow('Missione non trovata');
  });

  it('programma: attiva la prima non completata, poi la successiva, poi errore', async () => {
    const pid = await profilo();
    for (const p of PROGRAMMA) {
      const id = await attivaProssima(pid);
      const m = (await missioneAttiva(pid))!;
      expect(m).toMatchObject({ id, codice: p.codice, titolo: p.titolo });
      await chiudiMissione(pid, id, 'completata');
    }
    await expect(attivaProssima(pid)).rejects.toThrow('Programma completato: chiedi a Claude una missione nuova');
  });

  it('programma: una missione annullata non conta come fatta', async () => {
    const pid = await profilo();
    const id = await attivaProssima(pid);
    await chiudiMissione(pid, id, 'annullata');
    await attivaProssima(pid);
    expect((await missioneAttiva(pid))!.codice).toBe(PROGRAMMA[0].codice);
  });
});

// ── avanzamento ──

const IN_REGOLA = (r: string, t = 'mauro won by resignation') => `[White "mauro"]\n[Black "x"]\n[Result "${r}"]\n[Termination "${t}"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 ${r}`;
const DEVIA = (m: string, r = '1-0') => `[White "mauro"]\n[Black "x"]\n[Result "${r}"]\n\n1. ${m} d5 ${r}`;
const NERO = '[White "x"]\n[Black "mauro"]\n[Result "1-0"]\n[Termination "x won on time"]\n\n1. d4 d5 1-0';

function review(gravi: number, acc: number): Review {
  const c = { grave: gravi } as Record<string, number>;
  return { versione: 2, mosse: [], accuratezza: { w: acc, b: acc }, conteggi: { w: c, b: c } as Review['conteggi'] };
}

async function gioca(pid: number, pgn: string, o: { cadenza?: string; colore?: 'w' | 'b' | null; quando?: number; review?: Review } = {}) {
  const id = (await salvaPartita(pid, {
    fonte: 'chesscom', url: `a-${pid}-${k++}`, pgn, cadenza: o.cadenza ?? 'rapid', coloreMio: o.colore === undefined ? 'w' : o.colore,
    giocataIl: new Date(Date.now() + (o.quando ?? k) * 1000).toISOString(),
  }))!;
  if (o.review) await salvaReview(pid, id, o.review);
  return id;
}

describe('avanzamento', () => {
  it('conta solo le partite del profilo, dopo l\'inizio, con colore noto, della cadenza giusta, fino al numero previsto', async () => {
    const pid = await profilo();
    const prima = await gioca(pid, IN_REGOLA('1-0'), { quando: -3600 });
    await creaMissione(pid, { titolo: 'A', descrizione: 'd', regole: { ...regole, partite: 2 } });
    const m = (await missioneAttiva(pid))!;
    await gioca(pid, IN_REGOLA('1-0'), { cadenza: 'blitz' });
    await gioca(pid, IN_REGOLA('1-0'), { colore: null });
    const altro = await profilo();
    await gioca(altro, IN_REGOLA('1-0'));
    const a = await gioca(pid, IN_REGOLA('1-0'), { quando: 100 });
    const b = await gioca(pid, DEVIA('d4', '0-1'), { quando: 200 });
    await gioca(pid, IN_REGOLA('1-0'), { quando: 300 });
    const av = await avanzamento(m);
    expect(av.partite.map((p) => p.id)).toEqual([a, b]);
    expect(av.partite.map((p) => p.id)).not.toContain(prima);
    expect(av.giocate).toBe(2);
    // Senza cadenze nelle regole valgono tutte.
    const p2 = await profilo();
    await creaMissione(p2, { titolo: 'B', descrizione: 'd', regole: { linee: [LINEA], cadenze: [], partite: 10 } });
    await gioca(p2, IN_REGOLA('1-0'), { cadenza: 'blitz' });
    await gioca(p2, IN_REGOLA('1-0'), { cadenza: 'bullet' });
    expect((await avanzamento((await missioneAttiva(p2))!)).giocate).toBe(2);
  });

  it('esiti, aderenza, deviazioni, perse per tempo, accuratezza e gravi', async () => {
    const pid = await profilo();
    await creaMissione(pid, { titolo: 'A', descrizione: 'd', regole: { ...regole, partite: 10 } });
    const m = (await missioneAttiva(pid))!;
    await gioca(pid, IN_REGOLA('1-0'), { review: review(1, 80) });
    await gioca(pid, IN_REGOLA('0-1', 'x won on time'), { review: review(2, 71) });
    await gioca(pid, IN_REGOLA('1/2-1/2', 'Game drawn by agreement'));
    await gioca(pid, DEVIA('d4'));
    await gioca(pid, DEVIA('d4'), { review: review(0, 60) });
    await gioca(pid, DEVIA('c4'));
    await gioca(pid, NERO, { colore: 'b' });
    const av = await avanzamento(m);
    expect(av).toMatchObject({ giocate: 7, inRegola: 4, vinte: 4, perse: 2, patte: 1, persePerTempo: 2, analizzate: 3 });
    // (80 + 71 + 60) / 3 = 70.33 → 70.3; gravi (1 + 2 + 0) / 3 = 1.
    expect(av.accuratezzaMedia).toBe(70.3);
    expect(av.graviMedi).toBe(1);
    expect(av.deviazioni).toEqual([{ mossa: 'd4', attesa: 'e4', volte: 2 }, { mossa: 'c4', attesa: 'e4', volte: 1 }]);
    const p = av.partite[0];
    expect(p).toMatchObject({ colore_mio: 'w', esito_mio: 'vinta', persaPerTempo: false, gravi: 1, analizzata: true, aggiornata: true, cadenza: 'rapid' });
    expect(p.aderenza.inRegola).toBe(true);
    expect(av.partite[2]).toMatchObject({ gravi: null, analizzata: false, aggiornata: false });
    expect(av.partite[3].aderenza.deviazione).toMatchObject({ giocata: 'd4', attesa: 'e4', ply: 1 });
    expect(av.partite[6].persaPerTempo).toBe(true);
    expect(av.missione.id).toBe(m.id);
  });

  it('senza partite: medie nulle, obiettivi in attesa, non completa', async () => {
    const pid = await profilo();
    await creaMissione(pid, { titolo: 'A', descrizione: 'd', regole: { ...regole, minInRegola: 2, maxPersePerTempo: 0, maxGraviMedi: 1 } });
    const av = await avanzamento((await missioneAttiva(pid))!);
    expect(av).toMatchObject({ giocate: 0, accuratezzaMedia: null, graviMedi: null, deviazioni: [], completa: false });
    expect(av.obiettivi).toEqual([
      { testo: '3 partite giocate', ok: null },
      { testo: 'Almeno 2 partite nel repertorio', ok: null },
      { testo: 'Nessuna partita persa per tempo', ok: null },
      { testo: 'Al massimo 1 errore grave per partita (media)', ok: null },
    ]);
  });

  it('obiettivi a missione finita: repertorio, tempo, gravi, puzzle e finali', async () => {
    const pid = await profilo();
    await creaMissione(pid, {
      titolo: 'A', descrizione: 'd',
      regole: { ...regole, partite: 2, minInRegola: 2, maxPersePerTempo: 1, maxGraviMedi: 1, puzzle: 2, finali: ['donna-re', 'torre-re'] },
    });
    const m = (await missioneAttiva(pid))!;
    await gioca(pid, IN_REGOLA('1-0'), { review: review(1, 80) });
    await gioca(pid, IN_REGOLA('0-1', 'x won on time'), { review: review(1, 70) });
    let av = await avanzamento(m);
    const donna = FINALI.find((f) => f.id === 'donna-re')!.titolo;
    const torre = FINALI.find((f) => f.id === 'torre-re')!.titolo;
    expect(av.obiettivi).toEqual([
      { testo: '2 partite giocate', ok: true },
      { testo: 'Almeno 2 partite nel repertorio', ok: true },
      { testo: 'Al massimo 1 perse per tempo', ok: true },
      { testo: 'Risolvi 2 puzzle (fatti: 0)', ok: null },
      { testo: `Completa il finale: ${donna}`, ok: null },
      { testo: `Completa il finale: ${torre}`, ok: null },
      { testo: 'Al massimo 1 errore grave per partita (media)', ok: true },
    ]);
    expect(av.completa).toBe(false);

    // Puzzle: contano solo quelli risolti; il testo non supera il richiesto.
    await registraAllenamento(pid, 'puzzle', '1', false);
    await registraAllenamento(pid, 'puzzle', '1', true);
    av = await avanzamento(m);
    expect(av.obiettivi[3]).toEqual({ testo: 'Risolvi 2 puzzle (fatti: 1)', ok: null });
    await registraAllenamento(pid, 'puzzle', '2', true);
    await registraAllenamento(pid, 'puzzle', '3', true);
    await registraAllenamento(pid, 'finale', 'donna-re', true);
    await registraAllenamento(pid, 'finale', 'torre-re', false);
    av = await avanzamento(m);
    expect(av.obiettivi[3]).toEqual({ testo: 'Risolvi 2 puzzle (fatti: 2)', ok: true });
    expect(av.obiettivi[4].ok).toBe(true);
    expect(av.obiettivi[5].ok).toBeNull();
    expect(av.completa).toBe(false);
    await registraAllenamento(pid, 'finale', 'torre-re', true);
    av = await avanzamento(m);
    expect(av.completa).toBe(true);
  });

  it('obiettivi falliti: troppe perse per tempo (anche prima della fine), pochi in repertorio, troppi gravi', async () => {
    const pid = await profilo();
    await creaMissione(pid, { titolo: 'A', descrizione: 'd', regole: { ...regole, partite: 3, minInRegola: 3, maxPersePerTempo: 0, maxGraviMedi: 1 } });
    const m = (await missioneAttiva(pid))!;
    await gioca(pid, IN_REGOLA('0-1', 'x won on time'), { review: review(3, 50) });
    let av = await avanzamento(m);
    expect(av.obiettivi[2]).toEqual({ testo: 'Nessuna partita persa per tempo', ok: false });
    await gioca(pid, DEVIA('d4'), { review: review(2, 50) });
    await gioca(pid, IN_REGOLA('1-0'));
    av = await avanzamento(m);
    expect(av.obiettivi[1]).toEqual({ testo: 'Almeno 3 partite nel repertorio', ok: false });
    // Una partita non analizzata: la media dei gravi non è ancora giudicabile.
    expect(av.obiettivi[3]).toEqual({ testo: 'Al massimo 1 errore grave per partita (media)', ok: null });
    expect(av.graviMedi).toBe(2.5);
    expect(av.completa).toBe(false);
  });

  it('missione chiusa: contano solo le partite fino alla fine', async () => {
    const pid = await profilo();
    const id = await creaMissione(pid, { titolo: 'A', descrizione: 'd', regole: { ...regole, partite: 10 } });
    await new Promise((r) => setTimeout(r, 20));
    const dentro = await gioca(pid, IN_REGOLA('1-0'), { quando: 0 });
    await new Promise((r) => setTimeout(r, 20));
    await chiudiMissione(pid, id, 'completata');
    await gioca(pid, IN_REGOLA('1-0'), { quando: 3600 });
    const m = (await listaMissioni(pid))[0];
    expect((await avanzamento(m)).partite.map((p) => p.id)).toEqual([dentro]);
  });
});
