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

import { consumaLink, creaLinkAccesso, COOKIE_GIOCATORE } from './accesso';
import { creaProfilo, leggiProfilo } from './db';
import { puzzleDelLivello } from './palestra';
import { leggiPalestra, registraEsercizio, registraLezione } from './palestra-db';
import { registraRipasso } from './missioni';
import { REPERTORIO_MINI } from './repertorio';
import { GET, POST } from '@/app/api/scacchi/palestra/route';
import { POST as nuovaPartita } from '@/app/api/scacchi/partite/route';

let moglie: number;
let cookie: string;

const req = (url: string, body?: unknown) => {
  const r = new NextRequest(url, body === undefined ? undefined : { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
  r.cookies.set(COOKIE_GIOCATORE, cookie);
  return r;
};
const URL = 'https://app.esempio.test/api/scacchi/palestra';

beforeAll(async () => {
  moglie = await creaProfilo({ nome: 'Moglie', principiante: true });
  const { token } = await creaLinkAccesso(moglie);
  cookie = (await consumaLink(token))!.sessione;
});

describe('Palestra sul DB', () => {
  it('un principiante nasce col repertorio mini', async () => {
    expect((await leggiProfilo(moglie))?.repertorio).toEqual(REPERTORIO_MINI);
  });

  it('livelli chiusi rifiutati; 8 giuste aprono il secondo; profili separati', async () => {
    const forchetta = puzzleDelLivello('forchetta')[0].id;
    await expect(registraEsercizio(moglie, 'forchetta', forchetta, true)).rejects.toThrow('chiuso');
    await expect(registraEsercizio(moglie, 'matto1', 'inventato', true)).rejects.toThrow('sconosciuto');
    await expect(leggiPalestra(moglie, 'presa')).rejects.toThrow('chiuso');
    const ids = puzzleDelLivello('matto1').map((p) => p.id);
    let ultimo;
    for (let i = 0; i < 8; i++) ultimo = await registraEsercizio(moglie, 'matto1', ids[i], true);
    expect(ultimo!.sbloccato).toBe('Pezzi in presa');
    expect(ultimo!.guadagnati).toBeGreaterThanOrEqual(10);
    const { stato, esercizi } = await leggiPalestra(moglie, 'presa');
    expect(stato.livelli[1].sbloccato).toBe(true);
    expect(esercizi).toHaveLength(10);
    // Mauro (profilo 1) non vede niente di tutto questo.
    expect((await leggiPalestra(1)).stato.punti).toBe(0);
  });

  it('lezione, ripasso e partita col bot completano la sfida del giorno', async () => {
    const l = await registraLezione(moglie, 'centro');
    expect(l.medaglie).toContain('Studente');
    await expect(registraLezione(moglie, 'nessuna')).rejects.toThrow();
    await registraRipasso(moglie, 'n-d4-base', 0);
    const pgn = '[White "Moglie"]\n[Black "Bot 200"]\n[Result "1-0"]\n\n1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0';
    const r = await nuovaPartita(req('https://app.esempio.test/api/scacchi/partite', { pgn, fonte: 'bot', coloreMio: 'w' }));
    expect(r.status).toBe(200);
    const { stato } = await leggiPalestra(moglie);
    expect(stato.oggi).toMatchObject({ esercizi: 8, partita: 1, completa: true });
    expect(stato.serie.attuale).toBe(1);
    expect(stato.medaglie.filter((m) => m.presa).map((m) => m.id)).toEqual(expect.arrayContaining(['prima-sfida', 'vittoria', 'livello']));
  });

  it('API: sessione del giocatore, validazione', async () => {
    const g = await GET(req(URL));
    expect(g.status).toBe(200);
    expect((await g.json()).stato.grado.nome).toBeTruthy();
    expect((await GET(req(`${URL}?livello=matto2`))).status).toBe(400);
    expect((await GET(req(`${URL}?livello=../x`))).status).toBe(400);
    const id = puzzleDelLivello('presa')[0].id;
    expect((await POST(req(URL, { azione: 'esercizio', livello: 'presa', id, giusto: 'si' }))).status).toBe(400);
    expect((await POST(req(URL, { azione: 'altro' }))).status).toBe(400);
    const ok = await POST(req(URL, { azione: 'esercizio', livello: 'presa', id, giusto: true }));
    expect(ok.status).toBe(200);
    expect((await ok.json()).guadagnati).toBe(10);
    cookie = '';
    expect((await GET(req(URL))).status).toBe(401);
  });
});

describe('percorso sul DB', () => {
  it('vittorie col bot per Elo, separate per profilo; tappa e punti nella Palestra', async () => {
    const { salvaPartita } = await import('./db');
    const { vittorieBot } = await import('./palestra-db');
    const pgn = (n: number, ris: string) => `[White "Mina"]\n[Black "Bot 200"]\n[BlackElo "200"]\n[Result "${ris}"]\n[Event "p${n}"]\n\n1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# ${ris}`;
    const prima = await vittorieBot(moglie);
    for (let i = 0; i < 3; i++) await salvaPartita(moglie, { fonte: 'bot', pgn: pgn(i, '1-0'), coloreMio: 'w', cadenza: 'bot' });
    await salvaPartita(moglie, { fonte: 'bot', pgn: pgn(9, '0-1'), coloreMio: 'w', cadenza: 'bot' });
    const v = await vittorieBot(moglie);
    expect(v[200]).toBe((prima[200] ?? 0) + 3);
    expect((await vittorieBot(1))[200]).toBeUndefined();
    const { stato } = await leggiPalestra(moglie);
    expect(stato.percorso.tappe.find((t) => t.id === 'bot200')?.fatta).toBe(true);
    expect(stato.medaglie.find((m) => m.id === 'prima-tappa')?.presa).toBe(true);
  });
});
