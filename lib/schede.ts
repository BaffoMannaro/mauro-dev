import sql from './db';
import { ensureCanoneSchema } from './canone';
import { ensureVisiteSchema } from './visite';

// Unione e cancellazione delle schede cliente (solo admin). Ognuna è una sola istruzione SQL
// (CTE che modificano i dati): Postgres la esegue tutta o niente, anche sul driver HTTP di Neon.

export class ErroreScheda extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

async function schemaPronto() {
  await ensureCanoneSchema(); // clienti, preventivi, fatture, intestatari, pagamenti, canoni, interventi, lavori, richieste, sessioni
  await ensureVisiteSchema();
}

/**
 * Unisce la scheda `sorgente` (che sparisce) nella scheda `destinazione` (che resta):
 * passano tutti i preventivi, le fatture, gli intestatari, il canone, gli interventi, i lavori e
 * le richieste; i campi vuoti della destinazione prendono quelli della sorgente; le sessioni del
 * portale della sorgente si chiudono. Rifiutata se le schede coincidono, se una non esiste o se
 * entrambe hanno un canone.
 */
export async function unisciSchede(destinazione: number, sorgente: number) {
  if (!Number.isInteger(destinazione) || !Number.isInteger(sorgente) || destinazione <= 0 || sorgente <= 0) {
    throw new ErroreScheda('Cliente da unire non valido', 400);
  }
  if (destinazione === sorgente) throw new ErroreScheda('Non si può unire una scheda con sé stessa', 400);
  await schemaPronto();

  const [d] = await sql`SELECT id FROM clienti WHERE id = ${destinazione}`;
  const [s] = await sql`SELECT id FROM clienti WHERE id = ${sorgente}`;
  if (!d || !s) throw new ErroreScheda('Cliente non trovato', 404);
  const canoni = await sql`SELECT cliente_id FROM canoni WHERE cliente_id IN (${destinazione}, ${sorgente})`;
  if (canoni.length > 1) {
    throw new ErroreScheda('Entrambe le schede hanno un canone: togline uno prima di unirle.', 409);
  }

  const [r] = await sql`
    WITH src AS (SELECT * FROM clienti WHERE id = ${sorgente}),
    p AS (UPDATE preventivi SET cliente_id = ${destinazione}, updated_at = NOW() WHERE cliente_id = ${sorgente} RETURNING 1),
    f AS (UPDATE fatture SET cliente_id = ${destinazione}, updated_at = NOW() WHERE cliente_id = ${sorgente} RETURNING 1),
    i AS (UPDATE intestatari SET cliente_id = ${destinazione}, updated_at = NOW() WHERE cliente_id = ${sorgente} RETURNING 1),
    ca AS (UPDATE canoni SET cliente_id = ${destinazione}, updated_at = NOW() WHERE cliente_id = ${sorgente} RETURNING 1),
    it AS (UPDATE interventi SET cliente_id = ${destinazione} WHERE cliente_id = ${sorgente} RETURNING 1),
    l AS (UPDATE lavori SET cliente_id = ${destinazione}, updated_at = NOW() WHERE cliente_id = ${sorgente} RETURNING 1),
    ri AS (UPDATE richieste SET cliente_id = ${destinazione} WHERE cliente_id = ${sorgente} RETURNING 1),
    dst AS (
      UPDATE clienti c SET
        azienda        = COALESCE(NULLIF(c.azienda, ''), NULLIF(src.azienda, '')),
        email          = COALESCE(NULLIF(c.email, ''), NULLIF(src.email, '')),
        telefono       = COALESCE(NULLIF(c.telefono, ''), NULLIF(src.telefono, '')),
        piva           = COALESCE(NULLIF(c.piva, ''), NULLIF(src.piva, '')),
        codice_fiscale = COALESCE(NULLIF(c.codice_fiscale, ''), NULLIF(src.codice_fiscale, '')),
        indirizzo      = COALESCE(NULLIF(c.indirizzo, ''), NULLIF(src.indirizzo, '')),
        pec            = COALESCE(NULLIF(c.pec, ''), NULLIF(src.pec, '')),
        codice_sdi     = COALESCE(NULLIF(c.codice_sdi, ''), NULLIF(src.codice_sdi, '')),
        note           = COALESCE(NULLIF(c.note, ''), NULLIF(src.note, '')),
        data_inizio    = LEAST(c.data_inizio, src.data_inizio),
        updated_at     = NOW()
      FROM src WHERE c.id = ${destinazione}
      RETURNING c.id
    ),
    via AS (DELETE FROM clienti WHERE id = ${sorgente} RETURNING 1)
    SELECT (SELECT count(*) FROM dst)::int AS aggiornata, (SELECT count(*) FROM via)::int AS tolta,
           (SELECT count(*) FROM p) + (SELECT count(*) FROM f) + (SELECT count(*) FROM i) + (SELECT count(*) FROM ca)
           + (SELECT count(*) FROM it) + (SELECT count(*) FROM l) + (SELECT count(*) FROM ri) AS spostate
  `;
  if (!r || r.aggiornata !== 1) throw new ErroreScheda('Cliente non trovato', 404);
  const [cliente] = await sql`SELECT * FROM clienti WHERE id = ${destinazione}`;
  return cliente;
}

/**
 * Cancella una scheda insieme a tutto ciò che è suo (preventivi e le loro visite, canone,
 * interventi, lavori, richieste, intestatari, sessioni del portale). Rifiutata se la scheda ha
 * fatture (o pagamenti di sue fatture), anche quelle di altre schede che puntano a un suo preventivo.
 */
export async function cancellaScheda(id: number) {
  if (!Number.isInteger(id) || id <= 0) throw new ErroreScheda('Cliente non trovato', 404);
  await schemaPronto();
  const [c] = await sql`SELECT id FROM clienti WHERE id = ${id}`;
  if (!c) throw new ErroreScheda('Cliente non trovato', 404);

  const [conFatture] = await sql`
    SELECT count(*)::int AS n FROM fatture f
    WHERE f.cliente_id = ${id}
       OR f.intestatario_id IN (SELECT i.id FROM intestatari i WHERE i.cliente_id = ${id})
       OR f.preventivo_id IN (SELECT p.id FROM preventivi p WHERE p.cliente_id = ${id})
  `;
  if (conFatture.n > 0) {
    throw new ErroreScheda(
      `La scheda non si può cancellare: ha fatture collegate (${conFatture.n}). Le fatture e i loro pagamenti restano in archivio.`,
      409
    );
  }

  await sql`
    WITH prev AS (SELECT id FROM preventivi WHERE cliente_id = ${id}),
    v AS (DELETE FROM preventivi_visite WHERE preventivo_id IN (SELECT id FROM prev) RETURNING 1),
    p AS (DELETE FROM preventivi WHERE cliente_id = ${id} RETURNING 1),
    ca AS (DELETE FROM canoni WHERE cliente_id = ${id} RETURNING 1),
    it AS (DELETE FROM interventi WHERE cliente_id = ${id} RETURNING 1),
    l AS (DELETE FROM lavori WHERE cliente_id = ${id} RETURNING 1),
    ri AS (DELETE FROM richieste WHERE cliente_id = ${id} RETURNING 1),
    i AS (DELETE FROM intestatari WHERE cliente_id = ${id} RETURNING 1),
    via AS (DELETE FROM clienti WHERE id = ${id} RETURNING 1)
    SELECT (SELECT count(*) FROM via)::int AS tolta,
           (SELECT count(*) FROM v) + (SELECT count(*) FROM p) + (SELECT count(*) FROM ca) + (SELECT count(*) FROM it)
           + (SELECT count(*) FROM l) + (SELECT count(*) FROM ri) + (SELECT count(*) FROM i) AS cancellate
  `;
}
