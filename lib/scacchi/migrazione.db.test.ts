import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/db', async () => {
  const { creaSql } = await import('@/test/db-pglite');
  return { default: creaSql().sql };
});

import sql from '@/lib/db';
import { ensureScacchiSchema, leggiProfilo, listaPartite, salvaPartita } from './db';
import { ensureMissioniSchema, listaMissioni, registraRipasso, statoDrill } from './missioni';
import { progressiFinali, registraFinale } from './finali-db';

// Schema e dati come in produzione prima dei profili: tutto deve finire nel profilo 1 (Mauro), senza perdite.
describe('migrazione ai profili', () => {
  it('dati esistenti nel profilo 1, vincoli aggiornati, idempotente', async () => {
    await sql`CREATE TABLE impostazioni (chiave TEXT PRIMARY KEY, valore JSONB NOT NULL, updated_at TIMESTAMPTZ DEFAULT NOW())`;
    await sql`INSERT INTO impostazioni (chiave, valore) VALUES ('scacchi', '{"username":"baffomannaro","ultimoArchivio":"https://api.chess.com/pub/player/baffomannaro/games/2026/11","pezzi":"gioco"}')`;
    await sql`CREATE TABLE scacchi_partite (id SERIAL PRIMARY KEY, fonte TEXT NOT NULL, url TEXT UNIQUE, pgn TEXT NOT NULL, bianco TEXT, nero TEXT, colore_mio TEXT, elo_bianco INTEGER, elo_nero INTEGER, risultato TEXT, esito_mio TEXT, cadenza TEXT, time_control TEXT, eco TEXT, apertura TEXT, mosse INTEGER NOT NULL DEFAULT 0, giocata_il TIMESTAMPTZ, review JSONB, accuratezza_mia NUMERIC(5,1), accuratezza_avv NUMERIC(5,1), analizzata_il TIMESTAMPTZ, created_at TIMESTAMPTZ DEFAULT NOW())`;
    await sql`INSERT INTO scacchi_partite (fonte, url, pgn, mosse) VALUES ('chesscom', 'u-vecchia', '1. e4 e5 *', 2)`;
    await sql`CREATE TABLE scacchi_drill (linea_id TEXT PRIMARY KEY, livello INTEGER NOT NULL DEFAULT 0, ripassi INTEGER NOT NULL DEFAULT 0, errori INTEGER NOT NULL DEFAULT 0, ultimo TIMESTAMPTZ, prossimo TIMESTAMPTZ)`;
    await sql`INSERT INTO scacchi_drill (linea_id, livello, ripassi) VALUES ('n-spagnola', 3, 5)`;
    await sql`CREATE TABLE scacchi_missioni (id SERIAL PRIMARY KEY, codice TEXT, titolo TEXT NOT NULL, descrizione TEXT NOT NULL, regole JSONB NOT NULL, stato TEXT NOT NULL DEFAULT 'attiva', inizio TIMESTAMPTZ NOT NULL DEFAULT NOW(), fine TIMESTAMPTZ, feedback TEXT, created_at TIMESTAMPTZ DEFAULT NOW())`;
    await sql`INSERT INTO scacchi_missioni (titolo, descrizione, regole) VALUES ('Missione 2', 'x', '{"linee":[],"cadenze":[],"partite":10}')`;
    await sql`CREATE TABLE scacchi_finali (finale_id TEXT PRIMARY KEY, completato BOOLEAN NOT NULL DEFAULT false, migliori INTEGER, tentativi INTEGER NOT NULL DEFAULT 0, ultimo TIMESTAMPTZ)`;
    await sql`INSERT INTO scacchi_finali (finale_id, completato, migliori, tentativi) VALUES ('donna-re', true, 9, 3)`;

    await ensureScacchiSchema();
    await ensureMissioniSchema();
    await ensureScacchiSchema(); // seconda volta: nessun errore

    const p = (await leggiProfilo(1))!;
    expect(p).toMatchObject({ nome: 'Mauro', username: 'baffomannaro', pezzi: 'gioco' });
    expect(p.ultimoArchivio).toContain('2026/11');
    expect((await listaPartite(1)).map((x) => x.url)).toEqual(['u-vecchia']);
    expect((await statoDrill(1))['n-spagnola']).toMatchObject({ livello: 3, ripassi: 5 });
    expect((await listaMissioni(1)).map((m) => m.titolo)).toEqual(['Missione 2']);
    expect((await progressiFinali(1))['donna-re']).toMatchObject({ completato: true, migliori: 9 });

    // Dopo la migrazione un secondo profilo può avere la stessa partita, linea e finale.
    const [{ id: moglie }] = await sql`INSERT INTO scacchi_profili (nome) VALUES ('Moglie') RETURNING id`;
    expect(moglie).toBe(2);
    expect(await salvaPartita(moglie, { fonte: 'chesscom', url: 'u-vecchia', pgn: '1. e4 e5 *', coloreMio: 'b' })).not.toBeNull();
    await registraRipasso(moglie, 'n-spagnola', 0);
    await registraFinale(moglie, 'donna-re', false, 0);
    expect((await statoDrill(1))['n-spagnola'].livello).toBe(3);
    expect((await progressiFinali(1))['donna-re'].tentativi).toBe(3);
  });
});
