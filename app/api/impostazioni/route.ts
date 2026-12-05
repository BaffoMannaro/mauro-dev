import { NextRequest, NextResponse } from 'next/server';
import { richiediAdmin } from '@/lib/admin';
import sql from '@/lib/db';
import { ensureClientiSchema } from '@/lib/schema';
import { corpoOggetto, protetta, rifiuto } from '@/lib/rotte';

// Key-value store per le preferenze (es. ordinamento clienti).
// Globale: l'app è a utente singolo, quindi la preferenza vale su ogni dispositivo.
const chiaveValida = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '' && v.length <= 200;

export async function GET(req: NextRequest) {
  const negato = await richiediAdmin();
  if (negato) return negato;
  return protetta(async () => {
    const chiave = req.nextUrl.searchParams.get('chiave');
    if (!chiaveValida(chiave)) return rifiuto('chiave mancante');
    await ensureClientiSchema();
    const [row] = await sql`SELECT valore FROM impostazioni WHERE chiave = ${chiave}`;
    return NextResponse.json({ valore: row?.valore ?? null });
  });
}

export async function POST(req: NextRequest) {
  const negato = await richiediAdmin();
  if (negato) return negato;
  return protetta(async () => {
    const b = await corpoOggetto(req);
    if (!b) return rifiuto('Corpo non valido: serve un oggetto JSON');
    if (!chiaveValida(b.chiave)) return rifiuto('chiave mancante');
    // Un valore assente o null non si salva: «mai salvata» e «salvata vuota» restano distinguibili.
    if (b.valore === undefined || b.valore === null) return rifiuto('valore mancante');
    await ensureClientiSchema();
    await sql`
      INSERT INTO impostazioni (chiave, valore, updated_at)
      VALUES (${b.chiave}, ${JSON.stringify(b.valore)}::jsonb, NOW())
      ON CONFLICT (chiave) DO UPDATE SET valore = EXCLUDED.valore, updated_at = NOW()
    `;
    return NextResponse.json({ ok: true });
  });
}
