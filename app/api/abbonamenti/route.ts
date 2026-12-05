import { NextRequest, NextResponse } from 'next/server';
import { richiediAdmin } from '@/lib/admin';
import sql from '@/lib/db';
import { campiAbbonamento } from '@/lib/abbonamenti';
import { corpoOggetto, protetta, rifiuto } from '@/lib/rotte';

export async function GET() {
  const negato = await richiediAdmin();
  if (negato) return negato;
  return protetta(async () => {
    const abbonamenti = await sql`SELECT * FROM abbonamenti ORDER BY created_at DESC, id DESC`;
    return NextResponse.json(abbonamenti);
  });
}

export async function POST(req: NextRequest) {
  const negato = await richiediAdmin();
  if (negato) return negato;
  return protetta(async () => {
    const b = await corpoOggetto(req);
    if (!b) return rifiuto('Corpo non valido: serve un oggetto JSON');
    const c = campiAbbonamento(b, true);
    const [ab] = await sql`
      INSERT INTO abbonamenti (nome, cifra, cadenza, data_inizio, data_fine, attivo, note, tag)
      VALUES (${c.nome!}, ${c.cifra!}, ${c.cadenza!}, ${c.data_inizio!}::date, ${c.data_fine ?? null}::date,
              ${c.attivo ?? true}, ${c.note ?? null}, ${c.tag ?? null})
      RETURNING *
    `;
    return NextResponse.json(ab);
  });
}
