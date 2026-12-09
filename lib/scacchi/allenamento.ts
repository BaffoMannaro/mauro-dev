import sql from '@/lib/db';
import { ensureScacchiSchema } from './db';

// Registro degli allenamenti (puzzle, finali) con data: serve a contare i compiti fatti durante una missione.

let ensured = false;

async function ensure() {
  await ensureScacchiSchema();
  if (ensured) return;
  await sql`
    CREATE TABLE IF NOT EXISTS scacchi_allenamento_log (
      id SERIAL PRIMARY KEY,
      tipo TEXT NOT NULL,
      rif TEXT NOT NULL,
      esito BOOLEAN NOT NULL,
      quando TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`ALTER TABLE scacchi_allenamento_log ADD COLUMN IF NOT EXISTS profilo_id INTEGER NOT NULL DEFAULT 1`;
  ensured = true;
}

export type TipoAllenamento = 'puzzle' | 'finale' | 'palestra' | 'drill' | 'bot' | 'lezione';
export type RigaAllenamento = { tipo: TipoAllenamento; rif: string; esito: boolean; quando: Date };

export async function registraAllenamento(pid: number, tipo: TipoAllenamento, rif: string, esito: boolean) {
  await ensure();
  await sql`INSERT INTO scacchi_allenamento_log (profilo_id, tipo, rif, esito) VALUES (${pid}, ${tipo}, ${rif}, ${esito})`;
}

/** Puzzle risolti e finali completati da una certa data. */
/** `pid` in fondo e predefinito 1 (Mauro): firma compatibile con il collaudo. */
export async function allenamentiDal(inizio: string, fine: string | null, pid: number = 1) {
  await ensure();
  const righe = (await sql`
    SELECT tipo, rif, esito FROM scacchi_allenamento_log
    WHERE profilo_id = ${pid} AND quando >= ${inizio} AND (${fine}::timestamptz IS NULL OR quando <= ${fine})
  `) as { tipo: string; rif: string; esito: boolean }[];
  return {
    puzzleRisolti: righe.filter((r) => r.tipo === 'puzzle' && r.esito).length,
    finaliCompletati: [...new Set(righe.filter((r) => r.tipo === 'finale' && r.esito).map((r) => r.rif))],
  };
}

/** Tutto il registro di un profilo, dal più vecchio (per la Palestra: punti, serie, medaglie). */
export async function logAllenamenti(pid: number): Promise<RigaAllenamento[]> {
  await ensure();
  const righe = (await sql`
    SELECT tipo, rif, esito, quando FROM scacchi_allenamento_log WHERE profilo_id = ${pid} ORDER BY quando, id
  `) as { tipo: TipoAllenamento; rif: string; esito: boolean; quando: Date | string }[];
  return righe.map((r) => ({ ...r, quando: new Date(r.quando) }));
}
