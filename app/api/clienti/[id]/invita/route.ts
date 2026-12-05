import { NextRequest, NextResponse } from 'next/server';
import { richiediAdmin } from '@/lib/admin';
import sql from '@/lib/db';
import { ensurePortaleSchema } from '@/lib/schema';
import { createMagicToken } from '@/lib/client-auth';
import { idDaParams, nonTrovato, protetta, rifiuto } from '@/lib/rotte';

const CLIENT_URL =
  process.env.CLIENT_URL || `https://${process.env.CLIENT_HOST || 'area.maurodev.it'}`;

// Genera un link di accesso (magic link) per il cliente e attiva il portale.
export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const negato = await richiediAdmin();
  if (negato) return negato;

  return protetta(async () => {
    const id = await idDaParams(params);
    if (id === null) return rifiuto('Id del cliente non valido');
    await ensurePortaleSchema();

    const [cliente] = await sql`SELECT id FROM clienti WHERE id = ${id}`;
    if (!cliente) return nonTrovato('Cliente');

    await sql`UPDATE clienti SET portale_attivo = true WHERE id = ${id}`;
    const token = await createMagicToken(id);

    return NextResponse.json({ url: `${CLIENT_URL}/entra?token=${token}` });
  });
}
