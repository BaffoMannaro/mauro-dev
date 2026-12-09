// Strato 3 · test "contratto": ogni rotta di app/**/route.ts è classificata, e ogni rotta admin
// rifiuta chi non ha la sessione admin. Le rotte si scoprono con una scansione del disco,
// quindi il test copre anche quelle aggiunte in futuro.
import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/db', async () => {
  const { creaSql } = await import('@/test/db-pglite');
  return { default: creaSql().sql };
});
const sessione = vi.hoisted(() => ({ valore: null as null | { user: { email: string } } }));
vi.mock('@/lib/auth', () => ({
  auth: vi.fn(async () => sessione.valore),
  signIn: vi.fn(),
  signOut: vi.fn(),
  handlers: { GET: vi.fn(), POST: vi.fn() },
}));
vi.mock('next/server', async (orig) => ({ ...(await orig<typeof import('next/server')>()), after: () => {} }));

import { fetchFinto, parametri, richiesta } from './aiuti';

const RADICE = path.resolve(__dirname, '../..');
const METODI = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;

function trova(dir: string, out: string[] = []) {
  for (const n of readdirSync(dir)) {
    const p = path.join(dir, n);
    if (statSync(p).isDirectory()) trova(p, out);
    else if (n === 'route.ts') out.push(path.relative(RADICE, p));
  }
  return out;
}

// Rotte che NON usano la sessione admin, ognuna con il suo controllo (provato in altri file).
const NON_ADMIN: Record<string, string> = {
  'app/api/auth/[...nextauth]/route.ts': 'next-auth',
  'app/api/oauth/authorize/route.ts': 'OAuth (sessione + email, vedi oauth-mcp.test.ts)',
  'app/api/oauth/register/route.ts': 'OAuth DCR pubblica',
  'app/api/oauth/token/route.ts': 'OAuth token',
  'app/api/mcp/route.ts': 'bearer OAuth',
  'app/.well-known/oauth-authorization-server/route.ts': 'metadati pubblici',
  'app/.well-known/oauth-protected-resource/[[...path]]/route.ts': 'metadati pubblici',
  'app/api/p/[token]/accetta/route.ts': 'token del preventivo',
  'app/api/p/[token]/pdf/route.ts': 'token del preventivo',
  'app/api/p/[token]/richiesta-tardiva/route.ts': 'token del preventivo',
  'app/api/p/[token]/visita/route.ts': 'token del preventivo',
  'app/api/portale/accetta/route.ts': 'sessione cliente',
  'app/api/portale/rifiuta/route.ts': 'sessione cliente',
  'app/api/portale/richieste/route.ts': 'sessione cliente',
  'app/api/portale/richieste/[id]/route.ts': 'sessione cliente',
  'app/api/portale/esci/route.ts': 'cancella solo il cookie',
  'app/api/fatture/[id]/pdf/route.ts': 'admin, cliente o link firmato',
  'app/entra/route.ts': 'magic link',
  'app/scacchi/entra/route.ts': 'link monouso del giocatore scacchi (vedi lib/scacchi/accesso.test.ts)',
  'app/api/scacchi/esci/route.ts': 'cancella solo il cookie del giocatore scacchi',
};

const tutte = trova(path.join(RADICE, 'app')).sort();
const admin = tutte.filter((f) => !(f in NON_ADMIN));
const PARAMS = { id: '1', token: 'tokfinto', pagamentoId: '1', path: [] as unknown as string };

type Handler = (req: unknown, ctx: unknown) => Promise<Response>;
const moduli: Record<string, Record<string, unknown>> = {};

beforeAll(async () => {
  process.env.MCP_AUTH_SECRET = 'segreto-finto-per-i-test';
  vi.stubGlobal('fetch', fetchFinto().f);
  for (const f of tutte) moduli[f] = await import(/* @vite-ignore */ path.join(RADICE, f));
}, 120000);

beforeEach(() => {
  sessione.valore = null;
});

async function chiama(file: string, metodo: string) {
  const h = moduli[file][metodo] as Handler;
  const req = richiesta('https://app.esempio.test/api/x', { method: metodo, body: metodo === 'GET' ? undefined : {} });
  try {
    return await h(req, parametri(PARAMS));
  } catch (e) {
    return { status: -1, errore: String(e) } as unknown as Response;
  }
}

describe('maurodev-rotte · contratto di accesso su app/**/route.ts', () => {
  it('la scansione trova le rotte e ogni rotta non-admin dichiarata esiste ancora', () => {
    expect(tutte.length).toBeGreaterThan(40);
    for (const f of Object.keys(NON_ADMIN)) expect(tutte).toContain(f);
  });

  it('ogni handler admin, senza sessione, risponde 401 prima di fare qualsiasi cosa', async () => {
    const aperti: string[] = [];
    for (const f of admin) {
      for (const m of METODI) {
        if (typeof moduli[f][m] !== 'function') continue;
        const res = await chiama(f, m);
        if (res.status !== 401) aperti.push(`${m} ${f} → ${res.status}`);
      }
    }
    expect(aperti).toEqual([]);
  }, 120000);

  it("ogni handler admin rifiuta una sessione che non è dell'admin (401/403)", async () => {
    // Difesa in profondità: oggi l'email si controlla solo al login (lib/auth.ts:13).
    sessione.valore = { user: { email: 'estraneo@esempio.test' } };
    const aperti: string[] = [];
    for (const f of admin) {
      for (const m of METODI) {
        if (typeof moduli[f][m] !== 'function') continue;
        const res = await chiama(f, m);
        if (res.status !== 401 && res.status !== 403) aperti.push(`${m} ${f} → ${res.status}`);
      }
    }
    expect(aperti).toEqual([]);
  }, 120000);

  it('le rotte del portale (tranne esci), senza cookie cliente, rispondono 401 anche con la sessione admin', async () => {
    sessione.valore = { user: { email: 'admin@esempio.test' } };
    const portale = tutte.filter((f) => f.startsWith('app/api/portale/') && !f.includes('/esci/'));
    expect(portale.length).toBe(4);
    const aperti: string[] = [];
    for (const f of portale) {
      for (const m of METODI) {
        if (typeof moduli[f][m] !== 'function') continue;
        const res = await chiama(f, m);
        if (res.status !== 401) aperti.push(`${m} ${f} → ${res.status}`);
      }
    }
    expect(aperti).toEqual([]);
  });
});
