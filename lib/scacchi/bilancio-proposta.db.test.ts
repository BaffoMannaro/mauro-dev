import { describe, expect, it, vi } from 'vitest';

// Bilancio della missione: proposta della missione successiva (funzione pura) e conteggi su
// partite con review costruite a mano (niente motore: valori decisi dal test).

vi.mock('@/lib/db', async () => {
  const { creaSql } = await import('@/test/db-pglite');
  return { default: creaSql().sql };
});

import { accettaProposta, bilancioMissione, proponiMissione, ultimaMissione, type Bilancio } from './bilancio';
import { CONSIGLI_TIPO, NOMI_TIPO, type TipoErrore } from './tipi-errore';
import { REPERTORIO } from './repertorio';
import { FINALI } from './finali';
import { probPer } from './classifica';
import { finale as comeFinita } from './statistiche';
import { leggiPgn, type Review } from './partita';
import { chiudiMissione, creaMissione, listaMissioni, missioneAttiva } from './missioni';
import { creaProfilo, salvaPartita, salvaReview } from './db';

const TUTTE = REPERTORIO.map((l) => l.id);
const FINE = '10 partite rapid 10+0 con il tuo repertorio.';
const CONTROLLO = 'Prima di OGNI mossa tre domande: 1) cosa minaccia la sua ultima mossa? 2) dopo la mia mossa, quali miei pezzi restano senza difesa o difesi una volta sola? 3) ho io scacchi, catture o minacce?';
const CHIUDI = 'Quando sei in vantaggio di un pezzo o più: semplifica, cambia i pezzi, spingi i pedoni passati. Contro un Re solo conta sempre le sue case libere (mai stallo).';
const problema = (t: TipoErrore) => `Il problema principale della missione precedente: ${NOMI_TIPO[t].toLowerCase()}. ${CONSIGLI_TIPO[t]}`;
const titoli = (ids: string[]) => ids.map((f) => FINALI.find((x) => x.id === f)!.titolo).join(', ');

const vuoto: Omit<Bilancio, 'proposta'> = {
  missione_id: 1, partite: 0, analizzate: 0, errori: 0, perFase: { apertura: 0, mediogioco: 0, finale: 0 },
  perTipo: [], nonConvertite: [], stalli: 0, zeitnot: 0, deviazioni: [], problemaPrincipale: null,
};
const base = { linee: TUTTE, cadenze: ['rapid'], partite: 10, minInRegola: 7, maxPersePerTempo: 0 };
const nc = (n: number) => Array.from({ length: n }, (_, i) => ({ partita_id: i + 1, massimo: 0.9, esito: 'persa', fine: 'abbandono' }));

describe('proponiMissione', () => {
  it('senza problemi: consolida', () => {
    expect(proponiMissione(vuoto, [])).toEqual({ codice: 'adattiva', titolo: 'Missione · Consolida', descrizione: FINE, regole: base });
    expect(proponiMissione(vuoto, [], ['b-italiana-piano']).regole.linee).toEqual(['b-italiana-piano']);
  });

  it('pezzi regalati o Re in pericolo: controlla prima di muovere, gravi al massimo 1, 15 puzzle', () => {
    for (const t of ['regalo', 're'] as const) {
      expect(proponiMissione({ ...vuoto, problemaPrincipale: t }, [])).toEqual({
        codice: 'adattiva',
        titolo: 'Missione · Controlla prima di muovere',
        descrizione: [problema(t), CONTROLLO, 'Durante la missione risolvi 15 puzzle dai tuoi errori.', FINE].join(' '),
        regole: { ...base, maxGraviMedi: 1, puzzle: 15 },
      });
    }
  });

  it('occasioni mancate: 20 puzzle', () => {
    expect(proponiMissione({ ...vuoto, problemaPrincipale: 'occasione' }, [])).toEqual({
      codice: 'adattiva',
      titolo: 'Missione · Cerca la mossa forte',
      descrizione: [problema('occasione'), 'Dopo ogni mossa avversaria cerca per prima cosa scacchi, catture e minacce tue: spesso ha appena lasciato qualcosa.', 'Durante la missione risolvi 20 puzzle dai tuoi errori.', FINE].join(' '),
      regole: { ...base, puzzle: 20 },
    });
  });

  it('zeitnot: gestisci il tempo, senza puzzle', () => {
    expect(proponiMissione({ ...vuoto, problemaPrincipale: 'zeitnot' }, [])).toEqual({
      codice: 'adattiva',
      titolo: 'Missione · Gestisci il tempo',
      descrizione: [problema('zeitnot'), 'Gioca veloce le mosse di repertorio e le riprese obbligate; tieni sempre almeno 3 minuti per il finale.', FINE].join(' '),
      regole: base,
    });
  });

  it('errori posizionali: consolida, senza il paragrafo del problema', () => {
    expect(proponiMissione({ ...vuoto, problemaPrincipale: 'posizionale' }, [])).toEqual({ codice: 'adattiva', titolo: 'Missione · Consolida', descrizione: FINE, regole: base });
  });

  it('errori di finale: chiudi le partite vinte con al massimo 3 finali non ancora fatti', () => {
    const p = proponiMissione({ ...vuoto, problemaPrincipale: 'finale' }, ['torre-re']);
    const finali = ['donna-re', 'pedone-opposizione', 'quadrato'];
    expect(p).toEqual({
      codice: 'adattiva',
      titolo: 'Missione · Chiudi le partite vinte',
      descrizione: [problema('finale'), CHIUDI, `Completa i finali: ${titoli(finali)}.`, FINE].join(' '),
      regole: { ...base, finali },
    });
    expect(proponiMissione({ ...vuoto, problemaPrincipale: 'finale' }, []).regole.finali).toEqual(['donna-re', 'torre-re', 'pedone-opposizione']);
    // Tutti fatti: si ripassano Donna e Re e l'opposizione.
    expect(proponiMissione({ ...vuoto, problemaPrincipale: 'finale' }, ['donna-re', 'torre-re', 'pedone-opposizione', 'quadrato']).regole.finali).toEqual(['donna-re', 'pedone-opposizione']);
  });

  it('due vittorie non convertite o uno stallo bastano per chiudere; una sola no', () => {
    expect(proponiMissione({ ...vuoto, nonConvertite: nc(1) }, []).titolo).toBe('Missione · Consolida');
    expect(proponiMissione({ ...vuoto, nonConvertite: nc(1) }, []).regole.finali).toBeUndefined();
    const due = proponiMissione({ ...vuoto, nonConvertite: nc(2) }, []);
    expect(due.titolo).toBe('Missione · Chiudi le partite vinte');
    expect(due.descrizione).toBe([CHIUDI, `Completa i finali: ${titoli(['donna-re', 'torre-re', 'pedone-opposizione'])}.`, FINE].join(' '));
    expect(proponiMissione({ ...vuoto, stalli: 1 }, []).titolo).toBe('Missione · Chiudi le partite vinte');
    // Con un altro problema il titolo resta quello del problema, ma i finali si aggiungono.
    const r = proponiMissione({ ...vuoto, problemaPrincipale: 'regalo', stalli: 1 }, []);
    expect(r.titolo).toBe('Missione · Controlla prima di muovere');
    expect(r.regole.finali).toHaveLength(3);
    expect(r.descrizione).toBe([problema('regalo'), CONTROLLO, CHIUDI, 'Durante la missione risolvi 15 puzzle dai tuoi errori.', `Completa i finali: ${titoli(['donna-re', 'torre-re', 'pedone-opposizione'])}.`, FINE].join(' '));
  });

  it('deviazioni: drill delle linee, senza doppioni, con i titoli', () => {
    const [a, b] = REPERTORIO;
    const p = proponiMissione({ ...vuoto, deviazioni: [
      { partita_id: 1, mossa: 'd4', attesa: 'e4', linee: [a.id, b.id] },
      { partita_id: 2, mossa: 'd4', attesa: 'e4', linee: [a.id, 'linea-sparita'] },
      { partita_id: 3, mossa: 'd4', attesa: 'e4', linee: [] },
    ] }, []);
    expect(p.regole.drill).toEqual([a.id, b.id, 'linea-sparita']);
    expect(p.descrizione).toBe(`Prima di iniziare fai i drill delle linee da cui sei uscito: ${a.titolo}, ${b.titolo}, linea-sparita. ${FINE}`);
    expect(proponiMissione({ ...vuoto, deviazioni: [{ partita_id: 3, mossa: 'd4', attesa: 'e4', linee: [] }] }, []).regole.drill).toBeUndefined();
  });
});

// ── bilancioMissione su partite salvate ──

/** Review costruita a mano: classificazioni e valutazioni per ply; il resto "migliore" a 0. */
function review(pgn: string, per: Record<number, { cls?: string; cp?: number }>, gravi = 0): Review {
  const mosse = leggiPgn(pgn).mosse.map((m) => ({
    ...m,
    clk: undefined,
    evalPrima: { cp: 0, mate: null },
    evalDopo: { cp: per[m.ply]?.cp ?? 0, mate: null },
    migliore: m.uci,
    migliorSan: m.san,
    pvMigliore: [],
    classificazione: (per[m.ply]?.cls ?? 'migliore') as Review['mosse'][number]['classificazione'],
    perdita: 0,
    accuratezza: 80,
  }));
  const conteggi = { grave: gravi } as Record<string, number>;
  return { versione: 2, mosse, accuratezza: { w: 70, b: 70 }, conteggi: { w: conteggi, b: conteggi } as Review['conteggi'] };
}

// Mauro col Bianco; la prima mossa è giocata con 30 secondi su 600 (zeitnot).
const PERSA = '[White "mauro"]\n[Black "x"]\n[Result "0-1"]\n[Termination "x won by resignation"]\n[TimeControl "600"]\n\n1. e4 {[%clk 0:00:30]} e5 2. Nf3 {[%clk 0:09:00]} Nc6 3. Bc4 Nf6 4. d3 Be7 0-1';
// Stallo in 10 mosse (Loyd): Mauro col Bianco, avanti di tanto materiale.
const STALLO = '[White "mauro"]\n[Black "x"]\n[Result "1/2-1/2"]\n[Termination "Game drawn by stalemate"]\n\n1. e3 a5 2. Qh5 Ra6 3. Qxa5 h5 4. h4 Rah6 5. Qxc7 f6 6. Qxd7+ Kf7 7. Qxb7 Qd3 8. Qxb8 Qh7 9. Qxc8 Kg6 10. Qe6 1/2-1/2';
const DEVIATA = '[White "mauro"]\n[Black "x"]\n[Result "1-0"]\n\n1. d4 d5 2. c4 1-0';

async function missione(pid: number) {
  await creaMissione(pid, { titolo: 'Prova', descrizione: 'Missione di prova', regole: { linee: TUTTE, cadenze: ['rapid'], partite: 10 } });
  await new Promise((r) => setTimeout(r, 20));
  return (await missioneAttiva(pid))!;
}
let n = 0;
async function partita(pid: number, pgn: string, r?: Review) {
  const id = (await salvaPartita(pid, { fonte: 'chesscom', url: `u-${pid}-${n++}`, cadenza: 'rapid', coloreMio: 'w', giocataIl: new Date(Date.now() + n * 1000).toISOString(), pgn }))!;
  if (r) await salvaReview(pid, id, r);
  return id;
}

describe('bilancioMissione', () => {
  it('senza partite: tutto a zero e proposta di consolidamento', async () => {
    const pid = await creaProfilo({ nome: 'B0' });
    const m = await missione(pid);
    const b = await bilancioMissione(m);
    expect(b).toEqual({ ...vuoto, missione_id: m.id, proposta: proponiMissione({ ...vuoto, missione_id: m.id }, []) });
  });

  it('conta errori per fase e tipo, zeitnot dai tempi del PGN, non convertite e stalli', async () => {
    const pid = await creaProfilo({ nome: 'B1' });
    const m = await missione(pid);
    // Mauro: ply 1 errore in zeitnot; ply 3 grave e ply 5 errore e ply 7 mancata (posizionali);
    // il Nero sbaglia al ply 2 ma non conta. Arriva a +9 e perde.
    const persa = await partita(pid, PERSA, review(PERSA, { 1: { cls: 'errore' }, 2: { cls: 'grave' }, 3: { cls: 'grave', cp: 900 }, 5: { cls: 'errore' }, 7: { cls: 'mancata' } }));
    const stallo = await partita(pid, STALLO, review(STALLO, { 19: { cp: 2000 } }));
    // Una partita vinta con grande vantaggio non è "non convertita"; una senza review non conta negli errori.
    const vinta = PERSA.replace('[Result "0-1"]', '[Result "1-0"]').replace(/0-1$/, '1-0');
    await partita(pid, vinta, review(vinta, { 3: { cp: 900 } }));
    await partita(pid, PERSA.replace('Be7', 'Bd6'));

    const b = await bilancioMissione((await missioneAttiva(pid))!, ['donna-re'], ['b-italiana-piano']);
    expect(b.partite).toBe(4);
    expect(b.analizzate).toBe(3);
    expect(b.errori).toBe(4);
    expect(b.perFase).toEqual({ apertura: 4, mediogioco: 0, finale: 0 });
    expect(b.zeitnot).toBe(1);
    // La mancata è un'occasione; a parità di numero resta l'ordine in cui compaiono.
    expect(b.perTipo.map((t) => [t.tipo, t.n])).toEqual([['posizionale', 2], ['zeitnot', 1], ['occasione', 1]]);
    expect(b.perTipo[0].nome).toBe(NOMI_TIPO.posizionale);
    // Esempi: prima i gravi e le mancate, poi gli "errore".
    expect(b.perTipo[0].esempi.map((e) => [e.ply, e.classificazione, e.partita_id])).toEqual([[3, 'grave', persa], [5, 'errore', persa]]);
    expect(b.perTipo[2].esempi.map((e) => e.ply)).toEqual([7]);
    expect(b.perTipo[1].esempi[0]).toMatchObject({ ply: 1, san: 'e4', clk: 30, fase: 'apertura', partita_id: persa });
    // Il problema principale salta "posizionale" se ce n'è un altro.
    expect(b.problemaPrincipale).toBe('zeitnot');
    const max = (cp: number) => Math.round(probPer('w', { cp, mate: null }) * 100) / 100;
    // La query non ordina le partite: confronto senza ordine.
    expect(b.nonConvertite).toHaveLength(2);
    expect(b.nonConvertite).toEqual(expect.arrayContaining([
      { partita_id: persa, massimo: max(900), esito: 'persa', fine: comeFinita(PERSA) },
      { partita_id: stallo, massimo: max(2000), esito: 'patta', fine: 'stallo' },
    ]));
    expect(comeFinita(PERSA)).toBe('abbandono');
    expect(b.stalli).toBe(1);
    expect(b.proposta.regole.linee).toEqual(['b-italiana-piano']);
    expect(b.proposta.regole.finali).toEqual(['torre-re', 'pedone-opposizione', 'quadrato']);
    expect(b.proposta.titolo).toBe('Missione · Gestisci il tempo');
  });

  it('solo errori posizionali: il problema principale è "posizionale"; deviazioni con le linee', async () => {
    const pid = await creaProfilo({ nome: 'B2' });
    const m = await missione(pid);
    const dev = await partita(pid, DEVIATA, review(DEVIATA, { 3: { cls: 'errore' } }));
    const b = await bilancioMissione(m);
    expect(b.problemaPrincipale).toBe('posizionale');
    expect(b.nonConvertite).toEqual([]);
    expect(b.stalli).toBe(0);
    const bianche = REPERTORIO.filter((l) => l.colore === 'w' && l.mosse.length >= 1).map((l) => l.id);
    expect(b.deviazioni).toEqual([{ partita_id: dev, mossa: 'd4', attesa: expect.any(String), linee: bianche }]);
    expect(b.proposta.regole.drill).toEqual(bianche);
  });
});

describe('ultimaMissione e accettaProposta', () => {
  it('ultima: la attiva, poi l\'ultima completata, poi qualsiasi; senza missioni null', async () => {
    const pid = await creaProfilo({ nome: 'B3' });
    expect(await ultimaMissione(pid)).toBeNull();
    await expect(accettaProposta(pid)).rejects.toThrow('Nessuna missione conclusa da cui partire');
    const a = await missione(pid);
    expect((await ultimaMissione(pid))!.id).toBe(a.id);
    // Con solo la missione attiva non c'è nulla di concluso.
    await expect(accettaProposta(pid)).rejects.toThrow('Nessuna missione conclusa da cui partire');
    await chiudiMissione(pid, a.id, 'annullata');
    expect((await ultimaMissione(pid))!.id).toBe(a.id);
    const nuova = await accettaProposta(pid);
    expect((await ultimaMissione(pid))!.id).toBe(nuova);
    await chiudiMissione(pid, nuova, 'completata');
    const c = await missione(pid);
    await chiudiMissione(pid, c.id, 'annullata');
    // Nessuna attiva: vince la completata, anche se più vecchia dell'annullata.
    expect((await ultimaMissione(pid))!.id).toBe(nuova);
    const terza = await accettaProposta(pid);
    expect((await listaMissioni(pid)).find((x) => x.id === terza)?.stato).toBe('attiva');
  });
});
