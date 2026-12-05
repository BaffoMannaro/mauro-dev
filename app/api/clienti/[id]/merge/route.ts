import { NextRequest, NextResponse } from 'next/server';
import { richiediAdmin } from '@/lib/admin';
import { ErroreScheda, unisciSchede } from '@/lib/schede';
import { idDaParams, rifiuto } from '@/lib/rotte';

// Unisce `source_id` (che sparisce) nella scheda `id` (che resta): passa tutto, vedi lib/schede.ts.
// Tutto o niente; l'errore del database resta nel registro del server.
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const negato = await richiediAdmin();
  if (negato) return negato;

  const id = await idDaParams(params);
  if (id === null) return rifiuto('Id del cliente non valido');
  const body = await req.json().catch(() => null);
  const source = body?.source_id;
  if (typeof source !== 'number' || !Number.isInteger(source)) {
    return NextResponse.json({ error: 'Cliente da unire non valido: source_id deve essere un numero intero' }, { status: 400 });
  }

  try {
    return NextResponse.json(await unisciSchede(id, source));
  } catch (error) {
    if (error instanceof ErroreScheda) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error('merge clienti error:', error);
    return NextResponse.json({ error: "Errore durante l'unione: nessuna modifica salvata" }, { status: 500 });
  }
}
