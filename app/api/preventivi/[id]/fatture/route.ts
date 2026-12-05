import { NextRequest, NextResponse } from 'next/server';
import { richiediAdmin } from '@/lib/admin';
import sql from '@/lib/db';
import { fattureDelPreventivo, preparaArchivio } from '@/lib/fattura/server';
import { idDaParams, nonTrovato, protetta, rifiuto } from '@/lib/rotte';

// Fatture collegate a un preventivo, con riepilogo fatturato / incassato / da fatturare.
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const negato = await richiediAdmin();
  if (negato) return negato;

  return protetta(async () => {
    const id = await idDaParams(params);
    if (!id) return rifiuto('Preventivo non valido');
    await preparaArchivio();
    const [p] = await sql`SELECT id FROM preventivi WHERE id = ${id}`;
    if (!p) return nonTrovato('Preventivo');
    return NextResponse.json(await fattureDelPreventivo(id));
  });
}
