// Strato 3 · /api/setup: DDL completo senza controllo d'accesso ed errore grezzo nella risposta.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Sql } from '@/test/db-pglite';

vi.mock('@/lib/db', async () => {
  const { creaSql } = await import('@/test/db-pglite');
  return { default: creaSql().sql };
});
const sessione = vi.hoisted(() => ({ valore: null as null | { user: { email: string } } }));
vi.mock('@/lib/auth', () => ({ auth: vi.fn(async () => sessione.valore), signIn: vi.fn(), signOut: vi.fn(), handlers: {} }));

import dbSql from '@/lib/db';
import { GET } from '@/app/api/setup/route';

const sql = dbSql as unknown as Sql;
const tabelle = async () =>
  (await sql`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1`).map((r) => r.table_name);

beforeEach(() => {
  sessione.valore = null;
});

describe('maurodev-setup · /api/setup', () => {
  it('senza sessione risponde 401 e non crea né modifica tabelle', async () => {
    const prima = await tabelle();
    const res = await GET();
    expect(res.status).toBe(401);
    expect(await tabelle()).toEqual(prima);
  });

  it("se il database fallisce, la risposta non contiene il messaggio d'errore del database", async () => {
    sessione.valore = { user: { email: 'admin@esempio.test' } };
    // Una vista al posto della tabella: CREATE ... IF NOT EXISTS passa, l'ALTER fallisce.
    await sql`DROP TABLE IF EXISTS abbonamenti`;
    await sql`CREATE VIEW abbonamenti AS SELECT 1 AS id`;
    const res = await GET();
    const testo = await res.text();
    expect(res.status).toBe(500);
    expect(testo).not.toMatch(/abbonamenti|is not a table|relation|error:/i);
    await sql`DROP VIEW abbonamenti`;
  });
});
