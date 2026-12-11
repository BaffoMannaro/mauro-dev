import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/db', async () => {
  const { creaSql } = await import('@/test/db-pglite');
  return { default: creaSql().sql };
});

import sql from '@/lib/db';
import { creaProfilo, ensureScacchiSchema } from './db';
import { puzzleDelLivello } from './palestra';
import { leggiPalestra, registraEsercizio, registraLezione, vittorieBot } from './palestra-db';
import { registraFinale } from './finali-db';
import { registraRipasso } from './missioni';
import { registraAllenamento } from './allenamento';

// Cosa restituisce la Palestra dopo ogni azione (punti, medaglie, livelli, gradi, sfida, tappe)
// e come legge dal DB le vittorie coi bot, i finali e le linee imparate.

const nuovo = (nome: string) => creaProfilo({ nome, principiante: true });
const tappa = async (pid: number, id: string) => (await leggiPalestra(pid)).stato.percorso.tappe.find((t) => t.id === id)!.fatta;

async function partita(pid: number, p: { fonte: string; colore: 'w' | 'b'; eloBianco: number | null; eloNero: number | null; esito: string }) {
  await ensureScacchiSchema();
  await sql`
    INSERT INTO scacchi_partite (fonte, profilo_id, pgn, colore_mio, elo_bianco, elo_nero, esito_mio)
    VALUES (${p.fonte}, ${pid}, '1. e4 e5', ${p.colore}, ${p.eloBianco}, ${p.eloNero}, ${p.esito})
  `;
}

describe('vittorieBot', () => {
  it('conta solo le vittorie coi bot, per Elo del bot, e scarta gli Elo mancanti', async () => {
    const pid = await nuovo('Vittorie');
    expect(await vittorieBot(pid)).toEqual({});
    await partita(pid, { fonte: 'bot', colore: 'w', eloBianco: 900, eloNero: 200, esito: 'vinta' });
    await partita(pid, { fonte: 'bot', colore: 'w', eloBianco: 900, eloNero: 200, esito: 'vinta' });
    await partita(pid, { fonte: 'bot', colore: 'b', eloBianco: 400, eloNero: 900, esito: 'vinta' });
    await partita(pid, { fonte: 'bot', colore: 'w', eloBianco: 900, eloNero: null, esito: 'vinta' });
    await partita(pid, { fonte: 'bot', colore: 'w', eloBianco: 900, eloNero: 200, esito: 'persa' });
    await partita(pid, { fonte: 'chesscom', colore: 'w', eloBianco: 900, eloNero: 200, esito: 'vinta' });
    expect(await vittorieBot(pid)).toEqual({ 200: 2, 400: 1 });
    // Il profilo 1 non vede le vittorie degli altri.
    expect((await vittorieBot(1))[200]).toBeUndefined();
    expect(await tappa(pid, 'bot200')).toBe(false);
    await partita(pid, { fonte: 'bot', colore: 'b', eloBianco: 200, eloNero: 900, esito: 'vinta' });
    expect(await tappa(pid, 'bot200')).toBe(true);
  });
});

describe('Percorso letto dal DB', () => {
  it('un finale conta solo se completato', async () => {
    const pid = await nuovo('Finali');
    await registraFinale(pid, 'donna-re', false, 20);
    expect(await tappa(pid, 'matto-donna')).toBe(false);
    await registraFinale(pid, 'donna-re', true, 12);
    expect(await tappa(pid, 'matto-donna')).toBe(true);
  });

  it('una linea conta solo se imparata (ripasso senza errori)', async () => {
    const pid = await nuovo('Linee');
    await registraRipasso(pid, 'b-italiana-piano', 2);
    expect(await tappa(pid, 'apertura')).toBe(false);
    await registraRipasso(pid, 'b-italiana-piano', 0);
    expect(await tappa(pid, 'apertura')).toBe(true);
  });
});

describe('leggiPalestra', () => {
  it('livello sconosciuto, chiuso, aperto e nessun livello', async () => {
    const pid = await nuovo('Lettura');
    await expect(leggiPalestra(pid, 'inventato')).rejects.toThrow('Livello sconosciuto');
    await expect(leggiPalestra(pid, 'presa')).rejects.toThrow('Livello ancora chiuso');
    expect((await leggiPalestra(pid)).esercizi).toEqual([]);
    const { esercizi } = await leggiPalestra(pid, 'matto1');
    expect(esercizi.length).toBeGreaterThan(0);
    expect(esercizi.every((e) => puzzleDelLivello('matto1').some((p) => p.id === e.id))).toBe(true);
  });
});

describe('registraEsercizio: le novità', () => {
  it('esercizio sconosciuto prima del livello chiuso; niente viene registrato', async () => {
    const pid = await nuovo('Errori');
    await expect(registraEsercizio(pid, 'presa', 'inventato', true)).rejects.toThrow('Esercizio sconosciuto');
    await expect(registraEsercizio(pid, 'presa', puzzleDelLivello('presa')[0].id, true)).rejects.toThrow('Livello ancora chiuso');
    expect((await leggiPalestra(pid)).stato.punti).toBe(0);
  });

  it('sbagliato vale 2 e niente altro; giusto vale 10 e la prima medaglia', async () => {
    const pid = await nuovo('Novità');
    const ids = puzzleDelLivello('matto1').map((p) => p.id);
    const sbagliato = await registraEsercizio(pid, 'matto1', ids[0], false);
    expect(sbagliato).toMatchObject({ guadagnati: 2, medaglie: [], sbloccato: null, grado: null, sfida: false, tappa: null });
    expect(sbagliato.stato.punti).toBe(2);
    const giusto = await registraEsercizio(pid, 'matto1', ids[0], true);
    expect(giusto.guadagnati).toBe(10);
    expect(giusto.medaglie).toEqual(['Primo passo', 'Primo matto']);
    // La medaglia già presa non torna fra le novità.
    const ancora = await registraEsercizio(pid, 'matto1', ids[1], true);
    expect(ancora.medaglie).toEqual([]);
    expect(ancora.sfida).toBe(false);
  });

  it('livello sbloccato, tappa e grado compaiono solo quando cambiano', async () => {
    const pid = await nuovo('Livelli');
    const ids = puzzleDelLivello('matto1').map((p) => p.id);
    const esiti = [];
    for (let i = 0; i < 9; i++) esiti.push(await registraEsercizio(pid, 'matto1', ids[i], true));
    expect(esiti.slice(0, 7).every((e) => e.sbloccato === null && e.tappa === null)).toBe(true);
    expect(esiti[7].sbloccato).toBe('Pezzi in presa');
    expect(esiti[7].tappa).toBe('Matto in una');
    // Il nono: il livello era già aperto e la tappa già fatta.
    expect(esiti[8].sbloccato).toBeNull();
    expect(esiti[8].tappa).toBeNull();
    // Il grado passa a Cavallo a 300 punti, una volta sola.
    const gradi = esiti.map((e) => e.grado).filter((g) => g !== null);
    const punti = esiti.at(-1)!.stato.punti;
    if (punti >= 300) expect(gradi).toEqual(['Cavallo']);
    else expect(gradi).toEqual([]);
  });

  it('la sfida del giorno compare una sola volta, quando si completa', async () => {
    const pid = await nuovo('Sfida');
    await registraAllenamento(pid, 'bot', 'partita', false);
    await registraAllenamento(pid, 'drill', 'b-italiana-piano', true);
    const ids = puzzleDelLivello('matto1').map((p) => p.id);
    const esiti = [];
    for (let i = 0; i < 6; i++) esiti.push(await registraEsercizio(pid, 'matto1', ids[i], true));
    expect(esiti.map((e) => e.sfida)).toEqual([false, false, false, false, true, false]);
  });
});

describe('registraLezione', () => {
  it('lezione sconosciuta, poi 50 punti e la tappa al secondo passo', async () => {
    const pid = await nuovo('Lezioni');
    await expect(registraLezione(pid, 'nessuna')).rejects.toThrow('Lezione sconosciuta');
    const prima = await registraLezione(pid, 'centro');
    expect(prima.guadagnati).toBe(50);
    expect(prima.tappa).toBeNull();
    const seconda = await registraLezione(pid, 'sviluppo');
    expect(seconda.tappa).toBe('Centro e pezzi fuori');
    expect(seconda.guadagnati).toBe(50 + 150);
    // La stessa lezione rifatta non vale altri punti né la tappa.
    const ripetuta = await registraLezione(pid, 'sviluppo');
    expect(ripetuta).toMatchObject({ guadagnati: 0, tappa: null, medaglie: [] });
  });
});
