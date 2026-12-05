import sql from './db';
import { unaVolta } from './una-volta';

// Schema del database, idempotente (IF NOT EXISTS). Ogni funzione gira una volta per istanza:
// il flag evita di ripetere la DDL a ogni richiesta (le rotte pubbliche non fanno DDL a schema pronto).
// La catena completa: ensureClientiSchema → ensurePortaleSchema → ensureFattureXmlSchema
// (poi lib/canone, lib/visite, lib/tardiva, lib/email-accettazione). /api/setup la lancia tutta.


/** Tabelle di base (prima in /api/setup): preventivi, abbonamenti, clienti, impostazioni, fatture. */
async function preparaSchemaBase() {
  await sql`
    CREATE TABLE IF NOT EXISTS preventivi (
      id SERIAL PRIMARY KEY,
      token TEXT UNIQUE NOT NULL,
      cliente_nome TEXT NOT NULL,
      cliente_azienda TEXT,
      cliente_email TEXT NOT NULL,
      oggetto TEXT NOT NULL,
      voci JSONB NOT NULL,
      note TEXT,
      scadenza DATE,
      totale DECIMAL(10,2) NOT NULL,
      iva BOOLEAN DEFAULT true,
      meta JSONB,
      stato TEXT DEFAULT 'inviato',
      accettato_at TIMESTAMPTZ,
      accettato_ip TEXT,
      accettato_ua TEXT,
      accettato_nome TEXT,
      accettato_cognome TEXT,
      accettato_email TEXT,
      vuole_email BOOLEAN DEFAULT false,
      tranches_stato JSONB,
      lavoro_inizio DATE,
      lavoro_fine DATE,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )
  `;
  await sql`ALTER TABLE preventivi ADD COLUMN IF NOT EXISTS meta JSONB`;
  await sql`ALTER TABLE preventivi ADD COLUMN IF NOT EXISTS accettato_nome TEXT`;
  await sql`ALTER TABLE preventivi ADD COLUMN IF NOT EXISTS accettato_cognome TEXT`;
  await sql`ALTER TABLE preventivi ADD COLUMN IF NOT EXISTS accettato_email TEXT`;
  await sql`ALTER TABLE preventivi ADD COLUMN IF NOT EXISTS vuole_email BOOLEAN DEFAULT false`;
  await sql`ALTER TABLE preventivi ADD COLUMN IF NOT EXISTS tranches_stato JSONB`;
  await sql`ALTER TABLE preventivi ADD COLUMN IF NOT EXISTS lavoro_inizio DATE`;
  await sql`ALTER TABLE preventivi ADD COLUMN IF NOT EXISTS lavoro_fine DATE`;
  await sql`ALTER TABLE preventivi ADD COLUMN IF NOT EXISTS cliente_id INTEGER`;
  await sql`ALTER TABLE preventivi ADD COLUMN IF NOT EXISTS rifiutato_at TIMESTAMPTZ`;

  await sql`
    CREATE TABLE IF NOT EXISTS abbonamenti (
      id SERIAL PRIMARY KEY,
      nome TEXT NOT NULL,
      cifra DECIMAL(10,2) NOT NULL,
      cadenza TEXT NOT NULL,
      data_inizio DATE NOT NULL,
      data_fine DATE,
      attivo BOOLEAN DEFAULT true,
      note TEXT,
      tag TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )
  `;
  await sql`ALTER TABLE abbonamenti ADD COLUMN IF NOT EXISTS tag TEXT`;

  await sql`
    CREATE TABLE IF NOT EXISTS clienti (
      id SERIAL PRIMARY KEY,
      nome TEXT NOT NULL,
      azienda TEXT,
      email TEXT,
      telefono TEXT,
      piva TEXT,
      codice_fiscale TEXT,
      indirizzo TEXT,
      pec TEXT,
      codice_sdi TEXT,
      note TEXT,
      data_inizio DATE DEFAULT CURRENT_DATE,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )
  `;
  // Fonte del cliente (diretto / agenzia): divisione interna, mai mostrata al cliente.
  await sql`ALTER TABLE clienti ADD COLUMN IF NOT EXISTS fonte TEXT`;
  await sql`
    CREATE TABLE IF NOT EXISTS impostazioni (
      chiave TEXT PRIMARY KEY,
      valore JSONB NOT NULL,
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS fatture (
      id SERIAL PRIMARY KEY,
      cliente_id INTEGER NOT NULL,
      preventivo_id INTEGER,
      numero TEXT,
      importo DECIMAL(10,2),
      data DATE,
      stato TEXT DEFAULT 'da_pagare',
      pdf_url TEXT,
      note TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )
  `;
}

/** Schede cliente: oggi fanno parte dello schema di base. */
export async function ensureClientiSchema() {
  await ensureSchemaBase();
}

// Schema aggiuntivo per il portale cliente (Fase 1): fatture + flag portale.

async function preparaPortaleSchema() {
  await ensureClientiSchema();
  await sql`
    CREATE TABLE IF NOT EXISTS fatture (
      id SERIAL PRIMARY KEY,
      cliente_id INTEGER NOT NULL,
      preventivo_id INTEGER,
      numero TEXT,
      importo DECIMAL(10,2),
      data DATE,
      stato TEXT DEFAULT 'da_pagare',
      pdf_url TEXT,
      note TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )
  `;
  // Flag e tracciamento accessi lato cliente.
  await sql`ALTER TABLE clienti ADD COLUMN IF NOT EXISTS portale_attivo BOOLEAN DEFAULT false`;
  await sql`ALTER TABLE clienti ADD COLUMN IF NOT EXISTS ultimo_accesso_portale TIMESTAMPTZ`;
  // Consente al preventivo di segnare l'eventuale rifiuto dal portale.
  await sql`ALTER TABLE preventivi ADD COLUMN IF NOT EXISTS rifiutato_at TIMESTAMPTZ`;
  // Sessioni del portale (i cookie sono JWT firmati, si creano senza database):
  // - l'uscita mette il jti del cookie tra le sessioni chiuse;
  // - disattivare il portale (anche con SQL a mano) sposta in avanti `sessioni_valide_dal`:
  //   le sessioni aperte prima non tornano a valere nemmeno riattivandolo;
  // - cancellare la scheda le chiude tutte (la sessione vale solo se la scheda esiste).
  await sql`ALTER TABLE clienti ADD COLUMN IF NOT EXISTS sessioni_valide_dal TIMESTAMPTZ`;
  await sql`
    CREATE TABLE IF NOT EXISTS portale_sessioni_chiuse (
      jti TEXT PRIMARY KEY,
      cliente_id INTEGER NOT NULL,
      chiusa_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      scade_at TIMESTAMPTZ NOT NULL
    )
  `;
  // Link d'accesso già usati: ognuno apre una sessione una volta sola.
  await sql`
    CREATE TABLE IF NOT EXISTS portale_link_usati (
      jti TEXT PRIMARY KEY,
      cliente_id INTEGER NOT NULL,
      usato_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      scade_at TIMESTAMPTZ NOT NULL
    )
  `;
  await sql`
    CREATE OR REPLACE FUNCTION portale_chiudi_sessioni() RETURNS trigger AS $$
    BEGIN
      IF COALESCE(NEW.portale_attivo, false) = false AND COALESCE(OLD.portale_attivo, false) = true THEN
        NEW.sessioni_valide_dal := clock_timestamp();
      END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql
  `;
  await sql`DROP TRIGGER IF EXISTS clienti_portale_sessioni ON clienti`;
  await sql`
    CREATE TRIGGER clienti_portale_sessioni
    BEFORE UPDATE OF portale_attivo ON clienti
    FOR EACH ROW EXECUTE FUNCTION portale_chiudi_sessioni()
  `;
}

// Archivio fatture da XML FatturaPA (sezione Fatture): stessa tabella del
// portale, così una fattura salvata compare anche nella scheda del cliente.

async function preparaFattureXmlSchema() {
  await ensurePortaleSchema();
  // Una fattura importata può non avere (ancora) un cliente in anagrafica.
  await sql`ALTER TABLE fatture ALTER COLUMN cliente_id DROP NOT NULL`;
  await sql`ALTER TABLE fatture ADD COLUMN IF NOT EXISTS xml TEXT`;
  await sql`ALTER TABLE fatture ADD COLUMN IF NOT EXISTS anno INTEGER`;
  await sql`ALTER TABLE fatture ADD COLUMN IF NOT EXISTS cliente_nome TEXT`;
  await sql`ALTER TABLE fatture ADD COLUMN IF NOT EXISTS cliente_piva TEXT`;
  await sql`ALTER TABLE fatture ADD COLUMN IF NOT EXISTS imponibile DECIMAL(10,2)`;
  await sql`ALTER TABLE fatture ADD COLUMN IF NOT EXISTS contributo DECIMAL(10,2)`;
  await sql`ALTER TABLE fatture ADD COLUMN IF NOT EXISTS con_logo BOOLEAN DEFAULT true`;
  // Numero fattura univoco per anno: ricaricare lo stesso XML aggiorna, non duplica.
  await sql`
    CREATE UNIQUE INDEX IF NOT EXISTS fatture_xml_numero_anno
    ON fatture (numero, anno) WHERE xml IS NOT NULL
  `;
  // Società / dati fiscali degli intestatari delle fatture (fonte di verità: l'ultima fattura).
  // Separati dal "cliente" (persona/rapporto): un cliente può fatturare con più società.
  await sql`
    CREATE TABLE IF NOT EXISTS intestatari (
      id SERIAL PRIMARY KEY,
      chiave TEXT UNIQUE NOT NULL,
      denominazione TEXT NOT NULL,
      piva TEXT,
      codice_fiscale TEXT,
      indirizzo TEXT,
      localita TEXT,
      codice_destinatario TEXT,
      pec TEXT,
      cliente_id INTEGER,
      dati_al DATE,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )
  `;
  await sql`ALTER TABLE fatture ADD COLUMN IF NOT EXISTS intestatario_id INTEGER`;
  // Giorno in cui la fattura è stata segnata pagata: fa fede per l'incasso (principio di cassa).
  await sql`ALTER TABLE fatture ADD COLUMN IF NOT EXISTS pagata_il DATE`;
  // Quando la fattura è stata collegata al suo preventivo: con più fatture vale l'ultima collegata (O32).
  await sql`ALTER TABLE fatture ADD COLUMN IF NOT EXISTS collegata_at TIMESTAMPTZ`;
  await migraPagamentiFattura();
}

/**
 * Pagamenti (anche parziali) delle fatture. Idempotente: si può rilanciare senza duplicare.
 * - importo in centesimi interi; il riferimento è il totale documento della fattura (fatture.importo).
 * - Fatture già "pagata" senza pagamenti: un unico pagamento pari al totale, alla data
 *   pagata_il (o la data fattura per quelle segnate prima di ottobre 2026). Le "da_pagare" restano vuote.
 * - Da qui in poi stato e pagata_il di fatture derivano dai pagamenti (ricalcolaStatoFattura).
 */
export async function migraPagamentiFattura() {
  await sql`
    CREATE TABLE IF NOT EXISTS pagamenti_fattura (
      id SERIAL PRIMARY KEY,
      fattura_id INTEGER NOT NULL REFERENCES fatture(id) ON DELETE CASCADE,
      data DATE NOT NULL,
      importo INTEGER NOT NULL CHECK (importo > 0),
      metodo TEXT,
      nota TEXT,
      creato_il TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS pagamenti_fattura_fattura ON pagamenti_fattura (fattura_id, data)`;
  await sql`CREATE INDEX IF NOT EXISTS pagamenti_fattura_data ON pagamenti_fattura (data)`;
  await sql`
    INSERT INTO pagamenti_fattura (fattura_id, data, importo, nota)
    SELECT f.id, COALESCE(f.pagata_il, f.data, f.created_at::date), round(f.importo * 100)::int,
           'Saldo registrato prima dei pagamenti parziali'
    FROM fatture f
    WHERE f.stato = 'pagata' AND f.importo > 0
      AND NOT EXISTS (SELECT 1 FROM pagamenti_fattura p WHERE p.fattura_id = f.id)
  `;
  // pagata_il coerente col pagamento appena creato (le fatture segnate senza giorno).
  await sql`
    UPDATE fatture f SET pagata_il = p.data
    FROM (SELECT fattura_id, max(data) AS data FROM pagamenti_fattura GROUP BY fattura_id) p
    WHERE p.fattura_id = f.id AND f.stato = 'pagata' AND f.pagata_il IS NULL
  `;
}

export const ensureSchemaBase = unaVolta(preparaSchemaBase);

export const ensurePortaleSchema = unaVolta(preparaPortaleSchema);

export const ensureFattureXmlSchema = unaVolta(preparaFattureXmlSchema);
