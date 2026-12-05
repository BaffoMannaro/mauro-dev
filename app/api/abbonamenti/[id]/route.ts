import { NextRequest, NextResponse } from 'next/server';
import { richiediAdmin } from '@/lib/admin';
import sql from '@/lib/db';
import { campiAbbonamento } from '@/lib/abbonamenti';
import { corpoOggetto, idDaParams, nonTrovato, protetta, rifiuto } from '@/lib/rotte';

type Ctx = { params: Promise<{ id: string }> };

// I campi mandati sostituiscono quelli salvati; quelli non mandati restano com'erano (null svuota).
export async function PATCH(req: NextRequest, { params }: Ctx) {
  const negato = await richiediAdmin();
  if (negato) return negato;
  return protetta(async () => {
    const id = await idDaParams(params);
    if (!id) return rifiuto('Abbonamento non valido');
    const b = await corpoOggetto(req);
    if (!b) return rifiuto('Corpo non valido: serve un oggetto JSON');
    const c = campiAbbonamento(b, false);
    const [attuale] = await sql`SELECT id FROM abbonamenti WHERE id = ${id}`;
    if (!attuale) return nonTrovato('Abbonamento');
    const ha = (k: keyof typeof c) => k in c;

    const [ab] = await sql`
      UPDATE abbonamenti SET
        nome = CASE WHEN ${ha('nome')} THEN ${c.nome ?? null} ELSE nome END,
        cifra = CASE WHEN ${ha('cifra')} THEN ${c.cifra ?? null}::numeric ELSE cifra END,
        cadenza = CASE WHEN ${ha('cadenza')} THEN ${c.cadenza ?? null} ELSE cadenza END,
        data_inizio = CASE WHEN ${ha('data_inizio')} THEN ${c.data_inizio ?? null}::date ELSE data_inizio END,
        data_fine = CASE WHEN ${ha('data_fine')} THEN ${c.data_fine ?? null}::date ELSE data_fine END,
        attivo = CASE WHEN ${ha('attivo')} THEN ${c.attivo ?? null}::boolean ELSE attivo END,
        note = CASE WHEN ${ha('note')} THEN ${c.note ?? null} ELSE note END,
        tag = CASE WHEN ${ha('tag')} THEN ${c.tag ?? null} ELSE tag END
      WHERE id = ${id}
      RETURNING *
    `;
    return NextResponse.json(ab);
  });
}

export async function DELETE(_req: NextRequest, { params }: Ctx) {
  const negato = await richiediAdmin();
  if (negato) return negato;
  return protetta(async () => {
    const id = await idDaParams(params);
    if (!id) return rifiuto('Abbonamento non valido');
    const tolti = await sql`DELETE FROM abbonamenti WHERE id = ${id} RETURNING id`;
    if (!tolti.length) return nonTrovato('Abbonamento');
    return NextResponse.json({ ok: true });
  });
}
