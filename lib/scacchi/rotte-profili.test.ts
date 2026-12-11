import { beforeAll, describe, expect, it, vi } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

// Rotte di gestione dei profili (solo Mauro), uscita del giocatore e link di accesso.

vi.hoisted(() => {
  process.env.AUTH_SECRET = 'segreto-finto-auth';
  process.env.ADMIN_EMAIL = 'admin@esempio.test';
  delete process.env.APP_URL;
  delete process.env.APP_HOST;
});
vi.mock('@/lib/db', async () => {
  const { creaSql } = await import('@/test/db-pglite');
  return { default: creaSql().sql };
});
const sessione = vi.hoisted(() => ({ valore: null as null | { user: { email: string } } }));
vi.mock('@/lib/auth', () => ({ auth: vi.fn(async () => sessione.valore), signIn: vi.fn(), signOut: vi.fn(), handlers: {} }));

import { consumaLink, creaLinkAccesso, profiloDaSessione, COOKIE_GIOCATORE, COOKIE_PROFILO, SESSIONE_GIORNI } from './accesso';
import { creaProfilo, leggiProfilo } from './db';
import { REPERTORIO } from './repertorio';
import { GET as elenco, POST as azione } from '@/app/api/scacchi/profili/route';
import { POST as esci } from '@/app/api/scacchi/esci/route';
import { GET as entra } from '@/app/scacchi/entra/route';

const BASE = 'https://app.esempio.test';
const ADMIN = { user: { email: 'admin@esempio.test' } };

function post(corpo: unknown, cookies: Record<string, string> = {}) {
  const r = new NextRequest(`${BASE}/api/scacchi/profili`, {
    method: 'POST',
    body: typeof corpo === 'string' ? corpo : JSON.stringify(corpo),
    headers: { 'content-type': 'application/json' },
  });
  for (const [k, v] of Object.entries(cookies)) r.cookies.set(k, v);
  return r;
}
const get = (cookies: Record<string, string> = {}) => {
  const r = new NextRequest(`${BASE}/api/scacchi/profili`);
  for (const [k, v] of Object.entries(cookies)) r.cookies.set(k, v);
  return r;
};
async function errore(res: Response) {
  return ((await res.json()) as { error: string }).error;
}

let mina: number;
let esperto: number;

beforeAll(async () => {
  mina = await creaProfilo({ nome: 'Mina', username: 'scientificanime', principiante: true });
  esperto = await creaProfilo({ nome: 'Esperto', principiante: false });
});

describe('/api/scacchi/profili: solo Mauro', () => {
  it('senza sessione 401, Google non admin 403, giocatore 403', async () => {
    sessione.valore = null;
    expect((await elenco(get())).status).toBe(401);
    expect((await azione(post({ azione: 'crea', nome: 'X' }))).status).toBe(401);
    sessione.valore = { user: { email: 'altro@esempio.test' } };
    expect((await elenco(get())).status).toBe(403);
    sessione.valore = null;
    const { token } = await creaLinkAccesso(mina);
    const { sessione: s } = (await consumaLink(token))!;
    const res = await elenco(get({ [COOKIE_GIOCATORE]: s }));
    expect(res.status).toBe(403);
    expect(await errore(res)).toBe('Accesso negato');
    expect((await azione(post({ azione: 'link', id: mina }, { [COOKIE_GIOCATORE]: s }))).status).toBe(403);
  });

  it('GET elenca i profili in ordine di id', async () => {
    sessione.valore = ADMIN;
    const res = await elenco(get());
    expect(res.status).toBe(200);
    const { profili } = (await res.json()) as { profili: { id: number; nome: string }[] };
    const ids = profili.map((p) => p.id);
    expect(ids).toEqual([...ids].sort((a, b) => a - b));
    expect(profili.find((p) => p.id === mina)?.nome).toBe('Mina');
  });
});

describe('azione "crea"', () => {
  it('crea il profilo con username normalizzato e principiante', async () => {
    sessione.valore = ADMIN;
    const res = await azione(post({ azione: 'crea', nome: 'Nuovo', username: 'Gioca_Tore-1', principiante: true }));
    expect(res.status).toBe(200);
    const { id } = (await res.json()) as { id: number };
    const p = (await leggiProfilo(id))!;
    expect(p.nome).toBe('Nuovo');
    expect(p.username).toBe('gioca_tore-1');
    expect(p.principiante).toBe(true);
  });

  it('principiante vale solo se è proprio true; username null o assente va bene', async () => {
    sessione.valore = ADMIN;
    const a = (await (await azione(post({ azione: 'crea', nome: 'Senza', principiante: 'si' }))).json()) as { id: number };
    expect((await leggiProfilo(a.id))!.principiante).toBe(false);
    expect((await leggiProfilo(a.id))!.username).toBeNull();
    const b = await azione(post({ azione: 'crea', nome: 'Nullo', username: null }));
    expect(b.status).toBe(200);
  });

  it('rifiuta nome mancante o vuoto e username non validi', async () => {
    sessione.valore = ADMIN;
    for (const corpo of [{ azione: 'crea' }, { azione: 'crea', nome: '   ' }, { azione: 'crea', nome: 7 }]) {
      const r = await azione(post(corpo));
      expect(r.status).toBe(400);
      expect(await errore(r)).toBe('nome obbligatorio');
    }
    for (const username of ['ab', 'con spazio', 'x'.repeat(31), 12, 'acc€nto', 'ok;drop']) {
      const r = await azione(post({ azione: 'crea', nome: 'Y', username }));
      expect(r.status).toBe(400);
      expect(await errore(r)).toBe('username chess.com non valido');
    }
    // Limiti esatti: 3 e 30 caratteri vanno bene.
    expect((await azione(post({ azione: 'crea', nome: 'Tre', username: 'abc' }))).status).toBe(200);
    expect((await azione(post({ azione: 'crea', nome: 'Trenta', username: 'a'.repeat(30) }))).status).toBe(200);
  });

  it('corpo non JSON o non oggetto: 400', async () => {
    sessione.valore = ADMIN;
    const r = await azione(post('non json'));
    expect(r.status).toBe(400);
    expect(await errore(r)).toBe('Corpo non valido');
  });
});

describe('azioni su un profilo esistente', () => {
  it('id mancante o non valido 400, profilo inesistente 404', async () => {
    sessione.valore = ADMIN;
    const a = await azione(post({ azione: 'usa' }));
    expect(a.status).toBe(400);
    expect(await errore(a)).toBe('id del profilo obbligatorio');
    expect((await azione(post({ azione: 'usa', id: -3 }))).status).toBe(400);
    const b = await azione(post({ azione: 'usa', id: 99999 }));
    expect(b.status).toBe(404);
    expect(await errore(b)).toBe('Profilo non trovato');
  });

  it('"usa" imposta il cookie del profilo per un anno', async () => {
    sessione.valore = ADMIN;
    const res = await azione(post({ azione: 'usa', id: mina }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    const c = (res as NextResponse).cookies.get(COOKIE_PROFILO)!;
    expect(c.value).toBe(String(mina));
    expect(c.httpOnly).toBe(true);
    expect(c.sameSite).toBe('lax');
    expect(c.path).toBe('/');
    expect(c.secure).toBe(false);
    expect(c.maxAge).toBe(365 * 86400);
  });

  it('"modifica" cambia solo i campi passati', async () => {
    sessione.valore = ADMIN;
    const id = (await (await azione(post({ azione: 'crea', nome: 'Da modificare', username: 'primo' }))).json()).id as number;
    const rep = [REPERTORIO[0].id];
    const r1 = await azione(post({ azione: 'modifica', id, nome: 'Rinominato', repertorio: rep, principiante: true }));
    expect(r1.status).toBe(200);
    let p = (await leggiProfilo(id))!;
    expect(p.nome).toBe('Rinominato');
    expect(p.username).toBe('primo');
    expect(p.repertorio).toEqual(rep);
    expect(p.principiante).toBe(true);
    expect(((await r1.json()) as { id: number }).id).toBe(id);

    // Valori del tipo sbagliato vengono ignorati, username null lo toglie.
    await azione(post({ azione: 'modifica', id, nome: 5, principiante: 'no', username: null }));
    p = (await leggiProfilo(id))!;
    expect(p.nome).toBe('Rinominato');
    expect(p.principiante).toBe(true);
    expect(p.username).toBeNull();

    await azione(post({ azione: 'modifica', id, username: 'Secondo', principiante: false, repertorio: null }));
    p = (await leggiProfilo(id))!;
    expect(p.username).toBe('secondo');
    expect(p.principiante).toBe(false);
    expect(p.repertorio).toBeNull();

    // Senza campi non cambia nulla.
    await azione(post({ azione: 'modifica', id }));
    expect((await leggiProfilo(id))!).toMatchObject({ nome: 'Rinominato', username: 'secondo', principiante: false });
  });

  it('"modifica" rifiuta username e repertori non validi', async () => {
    sessione.valore = ADMIN;
    const u = await azione(post({ azione: 'modifica', id: esperto, username: 'x' }));
    expect(u.status).toBe(400);
    expect(await errore(u)).toBe('username chess.com non valido');
    expect((await azione(post({ azione: 'modifica', id: esperto, username: 42 }))).status).toBe(400);
    for (const repertorio of ['b-italiana-piano', ['linea-inventata'], [REPERTORIO[0].id, 'x']]) {
      const r = await azione(post({ azione: 'modifica', id: esperto, repertorio }));
      expect(r.status).toBe(400);
      expect(await errore(r)).toBe('repertorio non valido');
    }
    expect((await azione(post({ azione: 'modifica', id: esperto, repertorio: [] }))).status).toBe(200);
  });

  it('"link" dà un link monouso sul dominio dell\'app', async () => {
    sessione.valore = ADMIN;
    const res = await azione(post({ azione: 'link', id: mina }));
    expect(res.status).toBe(200);
    const { link, scade } = (await res.json()) as { link: string; scade: string };
    expect(link.startsWith('https://app.maurodev.it/scacchi/entra?token=')).toBe(true);
    expect(new Date(scade).getTime()).toBeGreaterThan(Date.now());
    const token = decodeURIComponent(new URL(link).searchParams.get('token')!);
    expect((await consumaLink(token))?.pid).toBe(mina);

    process.env.APP_HOST = 'prova.esempio.test';
    const h = (await (await azione(post({ azione: 'link', id: mina }))).json()) as { link: string };
    expect(h.link.startsWith('https://prova.esempio.test/scacchi/entra?token=')).toBe(true);
    process.env.APP_URL = 'http://localhost:3000';
    const u = (await (await azione(post({ azione: 'link', id: mina }))).json()) as { link: string };
    expect(u.link.startsWith('http://localhost:3000/scacchi/entra?token=')).toBe(true);
    delete process.env.APP_URL;
    delete process.env.APP_HOST;
  });

  it('"disconnetti" invalida le sessioni del profilo', async () => {
    sessione.valore = ADMIN;
    const { token } = await creaLinkAccesso(esperto);
    const { sessione: s } = (await consumaLink(token))!;
    expect(await profiloDaSessione(s)).not.toBeNull();
    await new Promise((x) => setTimeout(x, 10));
    const res = await azione(post({ azione: 'disconnetti', id: esperto }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(await profiloDaSessione(s)).toBeNull();
  });

  it('azione sconosciuta: 400 con l\'elenco delle azioni', async () => {
    sessione.valore = ADMIN;
    const r = await azione(post({ azione: 'cancella', id: mina }));
    expect(r.status).toBe(400);
    expect(await errore(r)).toBe('Azione non valida: crea, usa, modifica, link, disconnetti');
  });
});

describe('/api/scacchi/esci', () => {
  it('cancella il cookie del giocatore', async () => {
    const res = await esci();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    const c = res.cookies.get(COOKIE_GIOCATORE)!;
    expect(c.value).toBe('');
    expect(c.maxAge).toBe(0);
    expect(c.path).toBe('/');
    expect(c.httpOnly).toBe(true);
    expect(c.sameSite).toBe('lax');
    expect(c.secure).toBe(false);
  });
});

describe('/scacchi/entra', () => {
  it('un profilo non principiante va alla home degli scacchi, con cookie di sessione', async () => {
    const { token } = await creaLinkAccesso(esperto);
    const res = await entra(new NextRequest(`${BASE}/scacchi/entra?token=${encodeURIComponent(token)}`));
    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toBe(`${BASE}/scacchi`);
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(res.headers.get('cache-control')).toBe('no-store');
    const c = res.cookies.get(COOKIE_GIOCATORE)!;
    expect(c.maxAge).toBe(SESSIONE_GIORNI * 86400);
    expect(c.path).toBe('/');
    expect((await profiloDaSessione(c.value))?.id).toBe(esperto);
  });

  it('senza token o con token falso: pagina di accesso, nessun cookie, stesse intestazioni', async () => {
    for (const url of [`${BASE}/scacchi/entra`, `${BASE}/scacchi/entra?token=falso`]) {
      const res = await entra(new NextRequest(url));
      expect(res.headers.get('location')).toBe(`${BASE}/scacchi/accesso?errore=link`);
      expect(res.headers.get('referrer-policy')).toBe('no-referrer');
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(res.cookies.get(COOKIE_GIOCATORE)).toBeUndefined();
    }
  });
});
