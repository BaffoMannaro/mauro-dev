import { NextRequest, NextResponse } from 'next/server';
import { richiediAdmin } from '@/lib/admin';
import { parseFattura } from '@/lib/fattura/parse';
import { preparaArchivio, salvaFattura } from '@/lib/fattura/server';

// Salva (o aggiorna, se numero+anno esistono già) una fattura XML nell'archivio.
export async function POST(req: NextRequest) {
  const negato = await richiediAdmin();
  if (negato) return negato;

  await preparaArchivio();
  const { xml, con_logo, preventivo_id } = await req.json().catch(() => ({}));

  let f;
  try {
    f = parseFattura(String(xml ?? ''));
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }

  const salvata = await salvaFattura(
    f, String(xml), con_logo !== false,
    preventivo_id === undefined ? undefined : preventivo_id === null ? null : Number(preventivo_id)
  );
  return NextResponse.json(salvata);
}
