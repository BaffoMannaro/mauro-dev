import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

// proxy.ts: instradamento dei tre host, con l'area scacchi. Completa test/sicurezza-collaudo/proxy.test.ts.

vi.hoisted(() => {
  process.env.CLIENT_AUTH_SECRET = 'segreto-portale-finto-per-i-test';
  delete process.env.APP_HOST;
  delete process.env.PUBLIC_HOST;
  delete process.env.CLIENT_HOST;
});
const sessione = vi.hoisted(() => ({ valore: null as null | { user: { email: string } } }));
vi.mock('@/lib/auth', () => ({
  auth: (arg: unknown) =>
    typeof arg === 'function'
      ? (req: object) => (arg as (r: object) => unknown)(Object.assign(req, { auth: sessione.valore }))
      : Promise.resolve(sessione.valore),
}));

import proxy, { config } from '@/proxy';
import { CLIENT_COOKIE, createMagicToken, createSessionToken } from '@/lib/client-auth';

async function vai(url: string, { host, cookie }: { host?: string; cookie?: string } = {}) {
  const u = new URL(url);
  const headers: Record<string, string> = { host: host ?? u.host };
  if (cookie) headers.cookie = cookie;
  const res = (await (proxy as unknown as (r: unknown) => Promise<Response>)(new NextRequest(url, { headers }))) as Response;
  return {
    status: res.status,
    location: res.headers.get('location'),
    rewrite: res.headers.get('x-middleware-rewrite'),
    next: res.headers.get('x-middleware-next') === '1',
  };
}

beforeEach(() => {
  sessione.valore = null;
});

describe('portale cliente (area.maurodev.it)', () => {
  it('accesso, magic link e API passano senza sessione', async () => {
    for (const p of ['/entra', '/accedi', '/api/portale', '/api/x/y']) expect((await vai(`https://area.maurodev.it${p}`)).next).toBe(true);
  });

  it('senza sessione valida: ad /accedi sullo stesso host, senza query', async () => {
    const r = await vai('https://area.maurodev.it/portale?x=1');
    expect(r.status).toBe(307);
    expect(r.location).toBe('https://area.maurodev.it/accedi');
    const falso = await vai('https://area.maurodev.it/portale', { cookie: `${CLIENT_COOKIE}=non-valido` });
    expect(falso.location).toBe('https://area.maurodev.it/accedi');
    const magic = await createMagicToken(1);
    expect((await vai('https://area.maurodev.it/canone', { cookie: `${CLIENT_COOKIE}=${magic}` })).location).toBe('https://area.maurodev.it/accedi');
    // Host con le maiuscole: è lo stesso host.
    expect((await vai('https://area.maurodev.it/portale', { host: 'AREA.maurodev.it' })).location).toBe('https://area.maurodev.it/accedi');
  });

  it('con la sessione: /portale e /canone si servono, il resto va a /portale', async () => {
    const c = `${CLIENT_COOKIE}=${await createSessionToken(1)}`;
    expect((await vai('https://area.maurodev.it/portale', { cookie: c })).next).toBe(true);
    expect((await vai('https://area.maurodev.it/canone', { cookie: c })).next).toBe(true);
    for (const p of ['/', '/scacchi', '/preventivi/clienti', '/portale/altro']) {
      expect((await vai(`https://area.maurodev.it${p}?a=b`, { cookie: c })).location).toBe('https://area.maurodev.it/portale');
    }
  });
});

describe('dominio pubblico (maurodev.it)', () => {
  it('scacchi: sull\'host dell\'app, conservando percorso e query (token del link)', async () => {
    expect((await vai('http://maurodev.it:8080/scacchi/entra?token=abc', { host: 'maurodev.it' })).location).toBe('https://app.maurodev.it/scacchi/entra?token=abc');
    expect((await vai('https://www.maurodev.it/scacchi')).location).toBe('https://app.maurodev.it/scacchi');
    // /scacchiera non è l'area scacchi.
    expect((await vai('https://maurodev.it/scacchiera')).next).toBe(true);
  });

  it('pagine del gestionale: sull\'host dell\'app senza il prefisso /preventivi', async () => {
    expect((await vai('http://maurodev.it:8080/preventivi/clienti?q=1', { host: 'maurodev.it' })).location).toBe('https://app.maurodev.it/clienti?q=1');
    expect((await vai('https://maurodev.it/preventivi')).location).toBe('https://app.maurodev.it/');
    expect((await vai('https://maurodev.it/preventivix')).next).toBe(true);
  });

  it('il resto del sito pubblico passa', async () => {
    for (const p of ['/', '/p/abc', '/servizi']) expect((await vai(`https://maurodev.it${p}`)).next).toBe(true);
  });
});

describe('gestionale (app.maurodev.it e altri host)', () => {
  it('i percorsi del portale vanno sull\'host del portale', async () => {
    for (const p of ['/portale', '/canone', '/entra', '/accedi']) {
      expect((await vai(`http://localhost:3000${p}?t=1`)).location).toBe(`https://area.maurodev.it${p}?t=1`);
    }
    expect((await vai('https://app.maurodev.it/portale2')).location).toBe('https://app.maurodev.it/login');
  });

  it('API, login e pagine /p/ passano senza login', async () => {
    for (const p of ['/api/qualsiasi', '/apix', '/login', '/p/abc']) expect((await vai(`https://app.maurodev.it${p}`)).next).toBe(true);
    expect((await vai('https://app.maurodev.it/p')).location).toBe('https://app.maurodev.it/login');
  });

  it('area scacchi: passa anche senza la sessione admin (la controlla il layout)', async () => {
    for (const p of ['/scacchi', '/scacchi/palestra', '/scacchi/entra?token=x']) expect((await vai(`https://app.maurodev.it${p}`)).next).toBe(true);
    expect((await vai('https://app.maurodev.it/scacchiera')).location).toBe('https://app.maurodev.it/login');
  });

  it('/preventivi/... si toglie il prefisso sullo stesso host', async () => {
    expect((await vai('https://app.maurodev.it/preventivi/clienti')).location).toBe('https://app.maurodev.it/clienti');
    expect((await vai('https://app.maurodev.it/preventivi')).location).toBe('https://app.maurodev.it/');
  });

  it('con la sessione: riscrittura sotto /preventivi', async () => {
    sessione.valore = { user: { email: 'admin@esempio.test' } };
    expect((await vai('https://app.maurodev.it/')).rewrite).toBe('https://app.maurodev.it/preventivi');
    expect((await vai('https://app.maurodev.it/clienti?x=1')).rewrite).toBe('https://app.maurodev.it/preventivi/clienti?x=1');
  });

  it('il matcher esclude statici, immagini, favicon e file con estensione', () => {
    const re = new RegExp(`^${config.matcher[0]}$`);
    expect(re.test('/clienti')).toBe(true);
    expect(re.test('/_next/static/x.js')).toBe(false);
    expect(re.test('/_next/image')).toBe(false);
    expect(re.test('/favicon.ico')).toBe(false);
    expect(re.test('/logo.png')).toBe(false);
  });
});
