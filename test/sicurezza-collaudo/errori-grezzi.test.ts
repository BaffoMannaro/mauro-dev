// Strato 3 · errori del database restituiti al chiamante (ASVS 5.0, gestione degli errori).
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { Sql } from '@/test/db-pglite';

vi.mock('@/lib/db', async () => {
  const { creaSql } = await import('@/test/db-pglite');
  return { default: creaSql().sql };
});
vi.mock('@/lib/auth', () => ({ auth: vi.fn(async () => ({ user: { email: 'admin@esempio.test' } })), signIn: vi.fn(), signOut: vi.fn(), handlers: {} }));

import dbSql from '@/lib/db';
import { POST as unisci } from '@/app/api/clienti/[id]/merge/route';
import { ensureClientiSchema } from '@/lib/schema';
import { creaSchemaCompleto, parametri, richiesta } from './aiuti';

const sql = dbSql as unknown as Sql;

beforeAll(async () => {
  await creaSchemaCompleto(sql);
  await ensureClientiSchema();
}, 60000);

describe('maurodev-errore-grezzo · unione clienti', () => {
  it("se il database fallisce, la risposta non contiene il messaggio d'errore del database", async () => {
    const [a] = await sql`INSERT INTO clienti (nome) VALUES ('Destinazione Finta') RETURNING id`;
    const [b] = await sql`INSERT INTO clienti (nome) VALUES ('Sorgente Finta') RETURNING id`;
    await sql`ALTER TABLE clienti RENAME COLUMN telefono TO telefono_rotto`;
    const res = await unisci(
      richiesta(`https://app.esempio.test/api/clienti/${a.id}/merge`, { method: 'POST', body: { source_id: b.id } }),
      parametri({ id: String(a.id) })
    );
    expect(res.status).toBe(500);
    expect(await res.text()).not.toMatch(/telefono|column|does not exist|error:/i);
  });
});
