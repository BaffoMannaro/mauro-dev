// Collega alle schede (fatture.cliente_id) le fatture vecchie rimaste senza scheda.
//
// Una fattura si collega solo se:
//  - non ha una scheda (cliente_id NULL);
//  - non ha un intestatario già legato a una scheda (quella passa dall'intestatario);
//  - la sua P.IVA appartiene a UNA sola scheda.
// Le fatture con una P.IVA di più schede, di nessuna scheda, o senza P.IVA restano come sono:
// si elencano con id e conteggi, mai con nomi.
//
// Uso (lo lancia Mauro, con DATABASE_URL nell'ambiente):
//   node scripts/collega-fatture-piva.ts            → prova: dice cosa farebbe, non scrive
//   node scripts/collega-fatture-piva.ts --scrivi   → collega davvero
// `--prova` vince sempre su `--scrivi`.

import { pathToFileURL } from 'node:url';

/** Interfaccia minima del driver: template SQL con frammenti annidati, risultato = righe. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Sql = (strings: TemplateStringsArray, ...values: any[]) => PromiseLike<Record<string, any>[]>;

export interface Rapporto {
  prova: boolean;
  /** Fatture collegate (o da collegare, in prova): id della fattura → id della scheda. */
  collegate: { fattura: number; scheda: number }[];
  /** Fatture con una P.IVA che appartiene a più schede: quante schede ha ciascuna. */
  ambigue: { fattura: number; schede: number }[];
  /** Fatture con una P.IVA che non appartiene a nessuna scheda. */
  senzaScheda: number[];
  /** Fatture senza P.IVA leggibile. */
  senzaPiva: number[];
}

/**
 * Candidate con il numero di schede che hanno la stessa P.IVA. La P.IVA si confronta
 * normalizzata: maiuscole, solo lettere e cifre, senza il prefisso IT davanti alle 11 cifre.
 */
function candidate(sql: Sql) {
  return sql`
    WITH norm_clienti AS (
      SELECT id, regexp_replace(regexp_replace(upper(coalesce(piva, '')), '[^A-Z0-9]', '', 'g'), '^IT([0-9]{11})$', '\\1') AS piva
      FROM clienti
    ),
    fatture_libere AS (
      SELECT f.id,
             regexp_replace(regexp_replace(upper(coalesce(f.cliente_piva, i.piva, '')), '[^A-Z0-9]', '', 'g'), '^IT([0-9]{11})$', '\\1') AS piva
      FROM fatture f
      LEFT JOIN intestatari i ON i.id = f.intestatario_id
      WHERE f.cliente_id IS NULL AND i.cliente_id IS NULL
    )
    SELECT fl.id AS fattura, fl.piva <> '' AS ha_piva,
           count(nc.id)::int AS schede, min(nc.id) AS scheda
    FROM fatture_libere fl
    LEFT JOIN norm_clienti nc ON fl.piva <> '' AND nc.piva = fl.piva
    GROUP BY fl.id, fl.piva
    ORDER BY fl.id
  `;
}

export async function collegaFatturePiva(sql: Sql, { prova = true }: { prova?: boolean } = {}): Promise<Rapporto> {
  const righe = await candidate(sql);
  const r: Rapporto = { prova, collegate: [], ambigue: [], senzaScheda: [], senzaPiva: [] };
  for (const x of righe) {
    const fattura = Number(x.fattura);
    if (!x.ha_piva) r.senzaPiva.push(fattura);
    else if (x.schede === 0) r.senzaScheda.push(fattura);
    else if (x.schede > 1) r.ambigue.push({ fattura, schede: x.schede });
    else r.collegate.push({ fattura, scheda: Number(x.scheda) });
  }
  if (prova || !r.collegate.length) return r;

  // Scrittura: una sola istruzione; ricontrolla le condizioni, così una fattura cambiata
  // nel frattempo (collegata a mano, intestatario assegnato) non viene toccata.
  const fatture = r.collegate.map((c) => c.fattura);
  const schede = r.collegate.map((c) => c.scheda);
  const fatte = await sql`
    UPDATE fatture f SET cliente_id = m.scheda, updated_at = NOW()
    FROM unnest(${fatture}::int[], ${schede}::int[]) AS m(fattura, scheda)
    WHERE f.id = m.fattura AND f.cliente_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM intestatari i WHERE i.id = f.intestatario_id AND i.cliente_id IS NOT NULL)
    RETURNING f.id
  `;
  const scritte = new Set(fatte.map((f) => Number(f.id)));
  r.collegate = r.collegate.filter((c) => scritte.has(c.fattura));
  return r;
}

/** Testo del rapporto: solo id e conteggi. */
export function testoRapporto(r: Rapporto): string {
  const elenco = (ids: number[]) => (ids.length ? ids.join(', ') : '—');
  return [
    r.prova ? 'PROVA: nessuna scrittura. Per collegare davvero: --scrivi' : 'SCRITTURA: fatture collegate.',
    `${r.prova ? 'Da collegare' : 'Collegate'}: ${r.collegate.length}`,
    ...r.collegate.map((c) => `  fattura ${c.fattura} → scheda ${c.scheda}`),
    `P.IVA di più schede (non toccate): ${r.ambigue.length}`,
    ...r.ambigue.map((a) => `  fattura ${a.fattura}: ${a.schede} schede`),
    `P.IVA di nessuna scheda (non toccate): ${r.senzaScheda.length} · id: ${elenco(r.senzaScheda)}`,
    `Senza P.IVA (non toccate): ${r.senzaPiva.length} · id: ${elenco(r.senzaPiva)}`,
  ].join('\n');
}

async function main() {
  const argomenti = process.argv.slice(2);
  const prova = argomenti.includes('--prova') || !argomenti.includes('--scrivi');
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('DATABASE_URL mancante.');
    process.exit(1);
  }
  const { neon } = await import('@neondatabase/serverless');
  const sql = neon(url) as unknown as Sql;
  console.log(testoRapporto(await collegaFatturePiva(sql, { prova })));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
