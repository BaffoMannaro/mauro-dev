import { NextResponse } from 'next/server';

// La richiesta di accettazione tardiva non esiste più (decisione di Mauro, 02/12/2026):
// la rotta resta solo per rispondere ai vecchi link e non cambia nulla, né manda email.
export async function POST() {
  return NextResponse.json({ error: 'La richiesta di accettazione tardiva non è più disponibile.' }, { status: 410 });
}
