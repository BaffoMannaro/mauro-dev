import sql from '@/lib/db';
import { ensureScacchiSchema } from './db';
import { FINALI } from './finali';
import { registraAllenamento } from './allenamento';

// Progressi sui finali: completato, minimo di mosse, tentativi.

let ensured = false;

async function ensure() {
  await ensureScacchiSchema();
  if (ensured) return;
  await sql`
    CREATE TABLE IF NOT EXISTS scacchi_finali (
      finale_id TEXT PRIMARY KEY,
      completato BOOLEAN NOT NULL DEFAULT false,
      migliori INTEGER,
      tentativi INTEGER NOT NULL DEFAULT 0,
      ultimo TIMESTAMPTZ
    )
  `;
  // Profili: chiave (profilo, finale). 1 = Mauro, dati esistenti.
  await sql`ALTER TABLE scacchi_finali ADD COLUMN IF NOT EXISTS profilo_id INTEGER NOT NULL DEFAULT 1`;
  const [pk] = await sql`
    SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
    WHERE conrelid = 'scacchi_finali'::regclass AND contype = 'p'
  `;
  if (pk && !String(pk.def).includes('profilo_id')) {
    await sql`ALTER TABLE scacchi_finali DROP CONSTRAINT scacchi_finali_pkey`;
    await sql`ALTER TABLE scacchi_finali ADD PRIMARY KEY (profilo_id, finale_id)`;
  }
  ensured = true;
}

export type ProgressoFinale = { finale_id: string; completato: boolean; migliori: number | null; tentativi: number; ultimo: string | null };

/** `pid` predefinito 1 (Mauro): firma compatibile con il collaudo, che la chiama senza profilo. */
export async function progressiFinali(pid: number = 1): Promise<Record<string, ProgressoFinale>> {
  await ensure();
  const rows = (await sql`SELECT * FROM scacchi_finali WHERE profilo_id = ${pid}`) as ProgressoFinale[];
  return Object.fromEntries(rows.map((r) => [r.finale_id, r]));
}

export async function registraFinale(pid: number, id: string, riuscito: boolean, mosse: number) {
  if (!FINALI.some((f) => f.id === id)) throw new Error('Finale sconosciuto');
  await ensure();
  const migliori = riuscito ? mosse : null;
  await sql`
    INSERT INTO scacchi_finali (profilo_id, finale_id, completato, migliori, tentativi, ultimo)
    VALUES (${pid}, ${id}, ${riuscito}, ${migliori}, 1, NOW())
    ON CONFLICT (profilo_id, finale_id) DO UPDATE SET
      completato = scacchi_finali.completato OR EXCLUDED.completato,
      migliori = CASE WHEN EXCLUDED.migliori IS NULL THEN scacchi_finali.migliori
                      ELSE LEAST(COALESCE(scacchi_finali.migliori, EXCLUDED.migliori), EXCLUDED.migliori) END,
      tentativi = scacchi_finali.tentativi + 1, ultimo = NOW()
  `;
  await registraAllenamento(pid, 'finale', id, riuscito);
}
