import { NextRequest, NextResponse } from 'next/server';
import { richiediAdmin } from '@/lib/admin';
import sql from '@/lib/db';
import { ensureClientiSchema } from '@/lib/schema';
import { campiScheda } from '@/lib/clienti-scheda';
import { corpoOggetto, protetta, rifiuto } from '@/lib/rotte';
import { oggiRoma } from '@/lib/scadenza';

export async function GET() {
  const negato = await richiediAdmin();
  if (negato) return negato;
  return protetta(async () => {
    await ensureClientiSchema();
    const clienti = await sql`SELECT * FROM clienti ORDER BY created_at DESC, id DESC`;
    return NextResponse.json(clienti);
  });
}

export async function POST(req: NextRequest) {
  const negato = await richiediAdmin();
  if (negato) return negato;
  return protetta(async () => {
    const b = await corpoOggetto(req);
    if (!b) return rifiuto('Corpo non valido: serve un oggetto JSON');
    const c = campiScheda(b, true);
    await ensureClientiSchema();
    const t = c.testi;

    const [cliente] = await sql`
      INSERT INTO clienti (
        nome, azienda, email, telefono, piva, codice_fiscale,
        indirizzo, pec, codice_sdi, note, data_inizio, fonte
      ) VALUES (
        ${c.nome!},
        ${t.azienda ?? null},
        ${t.email ?? null},
        ${t.telefono ?? null},
        ${t.piva ?? null},
        ${t.codice_fiscale ?? null},
        ${t.indirizzo ?? null},
        ${t.pec ?? null},
        ${t.codice_sdi ?? null},
        ${t.note ?? null},
        ${c.data_inizio ?? oggiRoma()}::date,
        ${c.fonte ?? null}
      )
      RETURNING *
    `;

    // Preventivi indicati (gli id che non esistono si ignorano).
    for (const pid of c.link_ids ?? []) {
      await sql`UPDATE preventivi SET cliente_id = ${cliente.id}, updated_at = NOW() WHERE id = ${pid}`;
    }
    // Preventivi ancora senza scheda con quell'email, senza distinguere maiuscole e spazi.
    if (c.link_email) {
      await sql`
        UPDATE preventivi SET cliente_id = ${cliente.id}, updated_at = NOW()
        WHERE cliente_id IS NULL AND lower(trim(cliente_email)) = lower(${c.link_email})
      `;
    }
    return NextResponse.json(cliente);
  });
}
