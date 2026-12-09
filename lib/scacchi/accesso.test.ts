import { beforeAll, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

vi.hoisted(() => {
  process.env.AUTH_SECRET = 'segreto-finto-auth';
  process.env.ADMIN_EMAIL = 'admin@esempio.test';
});
vi.mock('@/lib/db', async () => {
  const { creaSql } = await import('@/test/db-pglite');
  return { default: creaSql().sql };
});
const sessione = vi.hoisted(() => ({ valore: null as null | { user: { email: string } } }));
vi.mock('@/lib/auth', () => ({ auth: vi.fn(async () => sessione.valore), signIn: vi.fn(), signOut: vi.fn(), handlers: {} }));

import sql from '@/lib/db';
import { consumaLink, creaLinkAccesso, profiloDaSessione, richiediGiocatore, COOKIE_GIOCATORE, COOKIE_PROFILO } from './accesso';
import { creaProfilo, leggiPartita, listaPartite, revocaSessioni, salvaCommenti, salvaPartita } from './db';
import { chiudiMissione, creaMissione, listaMissioni, registraRipasso, statoDrill } from './missioni';
import { registraTentativo, ensurePuzzleSchema } from './puzzle';
import { GET as preventivi } from '@/app/api/preventivi/route';
import { GET as partiteApi } from '@/app/api/scacchi/partite/route';
import { GET as entra } from '@/app/scacchi/entra/route';

const PGN = (bianco: string, url: string) => `[White "${bianco}"]\n[Black "x"]\n[Result "1-0"]\n[Link "${url}"]\n\n1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0`;
const req = (cookies: Record<string, string>, url = 'https://app.esempio.test/api/scacchi/partite') => {
  const r = new NextRequest(url);
  for (const [k, v] of Object.entries(cookies)) r.cookies.set(k, v);
  return r;
};

let moglie: number;

beforeAll(async () => {
  moglie = await creaProfilo({ nome: 'Moglie', username: 'scientificanime', principiante: true });
});

describe('link di accesso e sessione del giocatore', () => {
  it('il link vale una volta sola e dà una sessione del suo profilo', async () => {
    const { token } = await creaLinkAccesso(moglie);
    const r = await consumaLink(token);
    expect(r?.pid).toBe(moglie);
    expect(await consumaLink(token)).toBeNull();
    expect((await profiloDaSessione(r!.sessione))?.id).toBe(moglie);
  });

  it('firma alterata, token di un altro tipo o scaduto: niente accesso', async () => {
    const { token } = await creaLinkAccesso(moglie);
    expect(await consumaLink(token.slice(0, -2) + 'xx')).toBeNull();
    // Un link non è una sessione, e viceversa.
    expect(await profiloDaSessione(token)).toBeNull();
    const { token: t2 } = await creaLinkAccesso(moglie);
    await sql`UPDATE scacchi_accessi SET scade = NOW() - interval '1 day'`;
    expect(await consumaLink(t2)).toBeNull();
  });

  it('"Disconnetti" revoca le sessioni già emesse', async () => {
    const { token } = await creaLinkAccesso(moglie);
    const r = (await consumaLink(token))!;
    expect(await profiloDaSessione(r.sessione)).not.toBeNull();
    await new Promise((x) => setTimeout(x, 10));
    await revocaSessioni(moglie);
    expect(await profiloDaSessione(r.sessione)).toBeNull();
  });

  it('la rotta /scacchi/entra imposta il cookie e toglie il token dall\'URL', async () => {
    const { token } = await creaLinkAccesso(moglie);
    const res = await entra(new NextRequest(`https://app.esempio.test/scacchi/entra?token=${token}`));
    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toBe('https://app.esempio.test/scacchi/palestra');
    const cookie = res.cookies.get(COOKIE_GIOCATORE);
    expect(cookie?.httpOnly).toBe(true);
    expect(cookie?.sameSite).toBe('lax');
    const di = await entra(new NextRequest(`https://app.esempio.test/scacchi/entra?token=${token}`));
    expect(di.headers.get('location')).toContain('/scacchi/accesso?errore=link');
  });
});

describe('la sessione del giocatore apre solo gli scacchi', () => {
  it('su /api/scacchi lavora sul suo profilo, sul gestionale è respinta', async () => {
    sessione.valore = null;
    const { token } = await creaLinkAccesso(moglie);
    const { sessione: s } = (await consumaLink(token))!;
    const g = await richiediGiocatore(req({ [COOKIE_GIOCATORE]: s, [COOKIE_PROFILO]: '1' }));
    // Il cookie del profilo vale solo per l'admin: il giocatore resta sul suo.
    expect(g.g?.pid).toBe(moglie);
    expect(g.g?.ruolo).toBe('giocatore');
    expect((await partiteApi(req({ [COOKIE_GIOCATORE]: s }))).status).toBe(200);
    // La rotta legge solo la sessione admin (auth): il cookie del giocatore non conta.
    const r = await preventivi();
    expect(r.status).toBe(401);
  });

  it('senza sessione 401, con una sessione Google non admin 403', async () => {
    sessione.valore = null;
    expect((await partiteApi(req({}))).status).toBe(401);
    sessione.valore = { user: { email: 'altro@esempio.test' } };
    expect((await partiteApi(req({}))).status).toBe(403);
    sessione.valore = null;
  });
});

describe('i dati di un profilo non si vedono né si toccano dall\'altro', () => {
  it('partite, commenti, missioni, drill e puzzle restano separati', async () => {
    const mia = (await salvaPartita(1, { fonte: 'chesscom', pgn: PGN('mauro', 'u-1'), coloreMio: 'w' }))!;
    const sua = (await salvaPartita(moglie, { fonte: 'chesscom', pgn: PGN('moglie', 'u-2'), coloreMio: 'w' }))!;
    // La stessa partita (stesso url) può stare in entrambi i profili.
    expect(await salvaPartita(moglie, { fonte: 'chesscom', pgn: PGN('mauro', 'u-1'), coloreMio: 'b' })).not.toBeNull();
    expect((await listaPartite(moglie)).map((p) => p.id)).not.toContain(mia);
    expect(await leggiPartita(moglie, mia)).toBeNull();
    expect(await leggiPartita(1, sua)).toBeNull();
    await expect(salvaCommenti(moglie, mia, [{ ply: 1, testo: 'x' }])).rejects.toThrow();

    const m1 = await creaMissione(1, { titolo: 'Di Mauro', descrizione: 'prova', regole: { linee: ['b-italiana-piano'], cadenze: [], partite: 1 } });
    await creaMissione(moglie, { titolo: 'Sua', descrizione: 'prova', regole: { linee: ['b-italiana-piano'], cadenze: [], partite: 1 } });
    // Creare la missione di lei non annulla quella di Mauro.
    expect((await listaMissioni(1)).find((m) => m.id === m1)?.stato).toBe('attiva');
    await expect(chiudiMissione(moglie, m1, 'completata')).rejects.toThrow();

    await registraRipasso(moglie, 'b-italiana-piano', 0);
    expect((await statoDrill(1))['b-italiana-piano']).toBeUndefined();
    expect((await statoDrill(moglie))['b-italiana-piano']?.livello).toBe(1);

    await ensurePuzzleSchema();
    const [pz] = await sql`
      INSERT INTO scacchi_puzzle (partita_id, ply, fen, colore, soluzione, soluzione_san, giocata_san, perdita, tema)
      VALUES (${mia}, 7, 'x', 'w', 'h5f7', 'Qxf7#', 'd3', 0.5, 'Matto') RETURNING id
    `;
    await expect(registraTentativo(moglie, pz.id, true)).rejects.toThrow();
  });
});
