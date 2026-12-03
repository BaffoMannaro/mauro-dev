// Strato 3 · proxy.ts: instradamento dei tre host. Prove degli scartati (oggi regge).
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.CLIENT_AUTH_SECRET = 'segreto-portale-finto-per-i-test';
});
const sessione = vi.hoisted(() => ({ valore: null as null | { user: { email: string } } }));
vi.mock('@/lib/auth', () => ({
  auth: (arg: unknown) =>
    typeof arg === 'function'
      ? (req: object) => (arg as (r: object) => unknown)(Object.assign(req, { auth: sessione.valore }))
      : Promise.resolve(sessione.valore),
}));

import proxy from '@/proxy';
import { CLIENT_COOKIE, createMagicToken, createSessionToken } from '@/lib/client-auth';
import { richiesta } from './aiuti';

const vai = async (host: string, path: string, cookie?: string) => {
  const res = (await (proxy as unknown as (r: unknown) => Promise<Response>)(
    richiesta(`https://${host}${path}`, { headers: { host }, cookie })
  )) as Response;
  return { status: res.status, location: res.headers.get('location'), rewrite: res.headers.get('x-middleware-rewrite') };
};

beforeEach(() => {
  sessione.valore = null;
});

describe('scartati · proxy dei tre host', () => {
  it('sul dominio pubblico le pagine admin non si servono: redirect al gestionale', async () => {
    const r = await vai('maurodev.it', '/preventivi/clienti');
    expect(r.status).toBeGreaterThanOrEqual(300);
    expect(new URL(r.location!).host).toBe('app.maurodev.it');
  });

  it('sul gestionale senza login si va al login (nessun rewrite verso /preventivi)', async () => {
    const r = await vai('app.maurodev.it', '/clienti');
    expect(new URL(r.location!).pathname).toBe('/login');
    expect(r.rewrite).toBeNull();
  });

  it('sul portale: senza cookie, o con un magic link al posto della sessione, si va ad /accedi', async () => {
    expect(new URL((await vai('area.maurodev.it', '/portale')).location!).pathname).toBe('/accedi');
    const magic = await createMagicToken(1);
    expect(new URL((await vai('area.maurodev.it', '/portale', `${CLIENT_COOKIE}=${magic}`)).location!).pathname).toBe('/accedi');
  });

  it('sul portale con una sessione cliente le pagine admin non sono raggiungibili', async () => {
    const s = await createSessionToken(1);
    const r = await vai('area.maurodev.it', '/preventivi/clienti', `${CLIENT_COOKIE}=${s}`);
    expect(new URL(r.location!).pathname).toBe('/portale');
  });
});
