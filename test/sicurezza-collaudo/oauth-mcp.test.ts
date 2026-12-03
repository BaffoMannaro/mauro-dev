// Strato 3 · server OAuth del connettore MCP (lib/mcp/oauth.ts, app/api/oauth/*, app/api/mcp).
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/db', async () => {
  const { creaSql } = await import('@/test/db-pglite');
  return { default: creaSql().sql };
});
const sessione = vi.hoisted(() => ({ valore: null as null | { user: { email: string } } }));
vi.mock('@/lib/auth', () => ({ auth: vi.fn(async () => sessione.valore), signIn: vi.fn(), signOut: vi.fn(), handlers: {} }));

import { ADMIN_EMAIL, creaCodice, emettiToken, redirectAmmesso } from '@/lib/mcp/oauth';
import { POST as token } from '@/app/api/oauth/token/route';
import { POST as registra } from '@/app/api/oauth/register/route';
import { GET as autorizzaGet, POST as autorizzaPost } from '@/app/api/oauth/authorize/route';
import { GET as mcpGet, POST as mcpPost } from '@/app/api/mcp/route';
import { richiesta } from './aiuti';

const CB = 'https://claude.ai/api/mcp/auth_callback';
const CLIENT = 'mcp-client-finto';
const verifier = randomBytes(32).toString('base64url');
const challenge = createHash('sha256').update(verifier).digest('base64url');

const scambia = (campi: Record<string, string>) =>
  token(
    new Request('https://app.esempio.test/api/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(campi).toString(),
    })
  );

const nuovoCodice = () => creaCodice({ clientId: CLIENT, redirectUri: CB, codeChallenge: challenge }, ADMIN_EMAIL);

let chiamateFetch: string[] = [];
beforeAll(() => {
  process.env.MCP_AUTH_SECRET = 'segreto-finto-per-i-test-oauth';
});
beforeEach(() => {
  sessione.valore = null;
  chiamateFetch = [];
  vi.stubGlobal('fetch', async (u: string | URL) => {
    chiamateFetch.push(String(u));
    return Response.json({ client_id: String(u), redirect_uris: [CB] });
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('maurodev-oauth-codice · il codice di autorizzazione vale una volta sola', () => {
  it('il secondo scambio dello stesso codice viene rifiutato (invalid_grant)', async () => {
    const code = await nuovoCodice();
    const campi = { grant_type: 'authorization_code', code, redirect_uri: CB, client_id: CLIENT, code_verifier: verifier };
    expect((await scambia(campi)).status).toBe(200);
    const seconda = await scambia(campi);
    expect(seconda.status).toBe(400);
  });

  it('lo scambio senza client_id viene rifiutato (OAuth 2.1: obbligatorio per i client pubblici)', async () => {
    const code = await nuovoCodice();
    const res = await scambia({ grant_type: 'authorization_code', code, redirect_uri: CB, code_verifier: verifier });
    expect(res.status).toBe(400);
  });
});

describe('maurodev-oauth-refresh · refresh token legato al client e ruotato', () => {
  it('un refresh presentato con un client_id diverso viene rifiutato', async () => {
    const { refresh_token } = await emettiToken(CLIENT, ADMIN_EMAIL);
    const res = await scambia({ grant_type: 'refresh_token', refresh_token, client_id: 'mcp-altro-client' });
    expect(res.status).toBe(400);
  });

  it('dopo un refresh, il vecchio refresh token non vale più (rotazione)', async () => {
    const { refresh_token } = await emettiToken(CLIENT, ADMIN_EMAIL);
    const primo = await scambia({ grant_type: 'refresh_token', refresh_token, client_id: CLIENT });
    expect(primo.status).toBe(200);
    const riuso = await scambia({ grant_type: 'refresh_token', refresh_token, client_id: CLIENT });
    expect(riuso.status).toBe(400);
  });
});

describe("maurodev-oauth-ssrf · nessuna richiesta verso l'esterno prima del login", () => {
  it('GET /api/oauth/authorize senza sessione e con client_id URL non scarica nulla', async () => {
    const q = new URLSearchParams({
      client_id: 'https://interno.esempio.test/documento',
      redirect_uri: CB,
      response_type: 'code',
      code_challenge: challenge,
      code_challenge_method: 'S256',
    });
    const res = await autorizzaGet(richiesta(`https://app.esempio.test/api/oauth/authorize?${q}`));
    expect(chiamateFetch).toEqual([]);
    expect([302, 303, 307, 400]).toContain(res.status);
  });
});

// ─── Controlli che oggi reggono: prove degli scartati ───

describe('scartati · redirect, CSRF, bearer del connettore', () => {
  it('redirect ammessi solo verso la callback di claude.ai/claude.com e il loopback', () => {
    for (const u of [
      'https://claude.ai.attaccante.test/api/mcp/auth_callback',
      'https://attaccante.test/api/mcp/auth_callback',
      'https://claude.ai/altro',
      'http://claude.ai/api/mcp/auth_callback',
      'http://localhost.attaccante.test/cb',
      'javascript:alert(1)',
      'https://claude.ai@attaccante.test/api/mcp/auth_callback',
    ])
      expect(redirectAmmesso(u), u).toBe(false);
    expect(redirectAmmesso(CB)).toBe(true);
    expect(redirectAmmesso('http://localhost:6274/oauth/callback')).toBe(true);
  });

  it('la registrazione dinamica rifiuta redirect estranei', async () => {
    const res = await registra(
      new Request('https://app.esempio.test/api/oauth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ redirect_uris: ['https://attaccante.test/cb'] }),
      })
    );
    expect(res.status).toBe(400);
  });

  it('il consenso (POST) da un’altra origine viene rifiutato anche con la sessione admin', async () => {
    sessione.valore = { user: { email: ADMIN_EMAIL } };
    const form = new URLSearchParams({
      client_id: CLIENT, redirect_uri: CB, response_type: 'code', code_challenge: challenge,
      code_challenge_method: 'S256', decisione: 'si',
    });
    const res = await autorizzaPost(
      richiesta('https://app.esempio.test/api/oauth/authorize', {
        method: 'POST',
        body: form.toString(),
        headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'https://attaccante.test' },
      })
    );
    expect(res.status).toBe(400);
    expect(res.headers.get('location')).toBeNull();
  });

  it('il consenso con una sessione Google diversa da quella admin non emette codici', async () => {
    sessione.valore = { user: { email: 'estraneo@esempio.test' } };
    const q = new URLSearchParams({
      client_id: CLIENT, redirect_uri: CB, response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256',
    });
    const res = await autorizzaGet(richiesta(`https://app.esempio.test/api/oauth/authorize?${q}`));
    expect(res.status).toBe(400);
  });

  it('la pagina di consenso non riflette HTML dai parametri e non si può incorniciare', async () => {
    sessione.valore = { user: { email: ADMIN_EMAIL } };
    const q = new URLSearchParams({
      client_id: CLIENT, redirect_uri: CB, response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256',
      state: '"><script>alert(1)</script>',
    });
    const res = await autorizzaGet(richiesta(`https://app.esempio.test/api/oauth/authorize?${q}`));
    expect(res.status).toBe(200);
    expect(await res.text()).not.toContain('<script>alert(1)');
    expect(res.headers.get('x-frame-options')).toBe('DENY');
  });

  it('PKCE obbligatorio: verifier sbagliato rifiutato', async () => {
    const code = await nuovoCodice();
    const res = await scambia({ grant_type: 'authorization_code', code, redirect_uri: CB, client_id: CLIENT, code_verifier: 'x'.repeat(43) });
    expect(res.status).toBe(400);
  });

  it('/api/mcp rifiuta richieste senza bearer, con un refresh token o con un token di un altro utente', async () => {
    const corpo = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    const conBearer = (b?: string) =>
      new Request('https://app.esempio.test/api/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(b ? { authorization: `Bearer ${b}` } : {}) },
        body: corpo,
      });
    expect((await mcpPost(conBearer())).status).toBe(401);
    const { refresh_token } = await emettiToken(CLIENT, ADMIN_EMAIL);
    expect((await mcpPost(conBearer(refresh_token))).status).toBe(401);
    const altro = await emettiToken(CLIENT, 'estraneo@esempio.test');
    expect((await mcpPost(conBearer(altro.access_token))).status).toBe(401);
    expect((await mcpGet(new Request('https://app.esempio.test/api/mcp'))).status).toBe(401);
  });

  it('niente passaggio del token: nessun file del connettore legge il bearer per inoltrarlo', () => {
    const dir = path.resolve(__dirname, '../../lib/mcp');
    for (const f of readdirSync(dir).filter((n) => n.endsWith('.ts') && !n.includes('.test.'))) {
      const s = readFileSync(path.join(dir, f), 'utf8');
      expect(s, f).not.toMatch(/authInfo|extra\.\s*token|req\.headers\.get\(['"]authorization/i);
    }
  });
});
