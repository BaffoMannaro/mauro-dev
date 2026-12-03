import { NextResponse } from 'next/server';
import { richiediAdmin } from '@/lib/admin';

// La richiesta di accettazione tardiva non esiste più (decisione di Mauro, 02/12/2026):
// la rotta admin non approva né rifiuta nulla. Per riaprire un preventivo chiuso c'è il reset.
export async function POST() {
  const negato = await richiediAdmin();
  if (negato) return negato;
  return NextResponse.json({ error: 'La richiesta di accettazione tardiva non è più disponibile.' }, { status: 410 });
}
