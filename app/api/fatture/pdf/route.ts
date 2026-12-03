import { NextRequest, NextResponse } from 'next/server';
import { richiediAdmin } from '@/lib/admin';
import { parseFattura } from '@/lib/fattura/parse';
import { rispostaPdf } from '@/lib/fattura/server';

// Anteprima non salvata: riceve l'XML FatturaPA (testo) e restituisce il PDF brandizzato.
export async function POST(req: NextRequest) {
  const negato = await richiediAdmin();
  if (negato) return negato;

  let fattura;
  try {
    fattura = parseFattura(await req.text());
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }

  return rispostaPdf(fattura, req.nextUrl.searchParams.get('logo') !== '0');
}
