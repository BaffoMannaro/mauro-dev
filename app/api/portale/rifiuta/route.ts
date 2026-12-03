import { NextRequest, NextResponse, after } from 'next/server';
import { rifiutaDalPortale } from '@/lib/decisioni-preventivo';
import { inviaAvvisoRifiuto } from '@/lib/email-accettazione';
import { clienteDallaRichiesta } from '@/lib/portale-session';

// Rifiuto dal portale (senza motivo: un campo «motivo» si ignora). Parte solo un avviso a Mauro.
export async function POST(req: NextRequest) {
  const cid = await clienteDallaRichiesta(req);
  if (!cid) return NextResponse.json({ error: 'Non autorizzato' }, { status: 401 });

  const { preventivo_id } = await req.json().catch(() => ({}));
  if (!preventivo_id) {
    return NextResponse.json({ error: 'preventivo_id mancante' }, { status: 400 });
  }

  const esito = await rifiutaDalPortale(preventivo_id, cid);
  if (!esito.ok) return NextResponse.json({ error: esito.error }, { status: esito.status });

  after(() => inviaAvvisoRifiuto(esito.id));
  return NextResponse.json({ ok: true });
}
