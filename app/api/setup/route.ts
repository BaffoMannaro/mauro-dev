import { NextResponse } from 'next/server';
import { richiediAdmin } from '@/lib/admin';
import { ensureCanoneSchema } from '@/lib/canone';
import { ensureVisiteSchema } from '@/lib/visite';
import { ensureTardivaSchema } from '@/lib/tardiva';
import { ensureConfermaSchema } from '@/lib/email-accettazione';

// Crea o aggiorna tutto lo schema del database. Solo admin; l'errore del database
// resta nel registro del server e non arriva nella risposta.
export async function GET() {
  const negato = await richiediAdmin();
  if (negato) return negato;
  try {
    await ensureCanoneSchema(); // base → portale → fatture XML → canone, interventi, lavori, richieste
    await ensureVisiteSchema();
    await ensureTardivaSchema();
    await ensureConfermaSchema();
    return NextResponse.json({ ok: true, message: 'Database inizializzato' });
  } catch (error) {
    console.error('[setup] errore dello schema:', error);
    return NextResponse.json({ ok: false, error: 'Errore durante la preparazione del database' }, { status: 500 });
  }
}
