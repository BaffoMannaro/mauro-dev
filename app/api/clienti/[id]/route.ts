import { NextRequest, NextResponse } from 'next/server';
import { richiediAdmin } from '@/lib/admin';
import sql from '@/lib/db';
import { ensureClientiSchema } from '@/lib/schema';
import { campiScheda, CAMPI_TESTO } from '@/lib/clienti-scheda';
import { cancellaScheda, ErroreScheda } from '@/lib/schede';
import { corpoOggetto, erroreInterno, idDaParams, nonTrovato, protetta, rifiuto } from '@/lib/rotte';

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Ctx) {
  const negato = await richiediAdmin();
  if (negato) return negato;
  return protetta(async () => {
    const id = await idDaParams(params);
    if (!id) return rifiuto('Cliente non valido');
    await ensureClientiSchema();
    const [cliente] = await sql`SELECT * FROM clienti WHERE id = ${id}`;
    if (!cliente) return nonTrovato('Cliente');
    const preventivi = await sql`SELECT * FROM preventivi WHERE cliente_id = ${id} ORDER BY created_at DESC, id DESC`;
    return NextResponse.json({ cliente, preventivi });
  });
}

export async function PATCH(req: NextRequest, { params }: Ctx) {
  const negato = await richiediAdmin();
  if (negato) return negato;
  return protetta(async () => {
    const id = await idDaParams(params);
    if (!id) return rifiuto('Cliente non valido');
    const b = await corpoOggetto(req);
    if (!b) return rifiuto('Corpo non valido: serve un oggetto JSON');
    const c = campiScheda(b, false);
    await ensureClientiSchema();

    const [attuale] = await sql`SELECT * FROM clienti WHERE id = ${id}`;
    if (!attuale) return nonTrovato('Cliente');

    // Solo i campi mandati cambiano; gli altri restano com'erano.
    const v = { ...attuale } as Record<string, unknown>;
    if (c.nome !== undefined) v.nome = c.nome;
    for (const k of CAMPI_TESTO) if (k in c.testi) v[k] = c.testi[k];
    if (c.data_inizio !== undefined) v.data_inizio = c.data_inizio;
    if (c.fonte !== undefined) v.fonte = c.fonte;

    const [cliente] = await sql`
      UPDATE clienti SET
        nome = ${v.nome as string},
        azienda = ${(v.azienda as string | null) ?? null},
        email = ${(v.email as string | null) ?? null},
        telefono = ${(v.telefono as string | null) ?? null},
        piva = ${(v.piva as string | null) ?? null},
        codice_fiscale = ${(v.codice_fiscale as string | null) ?? null},
        indirizzo = ${(v.indirizzo as string | null) ?? null},
        pec = ${(v.pec as string | null) ?? null},
        codice_sdi = ${(v.codice_sdi as string | null) ?? null},
        note = ${(v.note as string | null) ?? null},
        data_inizio = CASE WHEN ${c.data_inizio !== undefined} THEN ${c.data_inizio ?? null}::date ELSE data_inizio END,
        fonte = ${(v.fonte as string | null) ?? null},
        updated_at = NOW()
      WHERE id = ${id}
      RETURNING *
    `;

    for (const pid of c.link_ids ?? []) {
      await sql`UPDATE preventivi SET cliente_id = ${id}, updated_at = NOW() WHERE id = ${pid}`;
    }
    // Solo i preventivi di questa scheda restano senza scheda; quelli di altre schede non cambiano.
    for (const pid of c.unlink_ids ?? []) {
      await sql`UPDATE preventivi SET cliente_id = NULL, updated_at = NOW() WHERE id = ${pid} AND cliente_id = ${id}`;
    }
    return NextResponse.json(cliente);
  });
}

export async function DELETE(_req: NextRequest, { params }: Ctx) {
  const negato = await richiediAdmin();
  if (negato) return negato;

  const id = await idDaParams(params);
  if (!id) return rifiuto('Cliente non valido');
  try {
    await cancellaScheda(id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof ErroreScheda) return NextResponse.json({ error: error.message }, { status: error.status });
    return erroreInterno(error);
  }
}
