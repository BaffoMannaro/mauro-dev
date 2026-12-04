import sql from './db';
import { unaVolta } from './una-volta';

// La richiesta di accettazione tardiva non esiste più (decisione di Mauro, 02/12/2026).
// La colonna preventivi.richiesta_tardiva resta nel database con le richieste già salvate,
// ma l'app non la legge né la scrive più (non arriva alla pagina pubblica né a Claude).

async function preparaTardivaSchema() {
  await sql`ALTER TABLE preventivi ADD COLUMN IF NOT EXISTS richiesta_tardiva JSONB`;
}

export const ensureTardivaSchema = unaVolta(preparaTardivaSchema);
