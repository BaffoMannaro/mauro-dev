import { NextRequest, NextResponse, after } from 'next/server';
import { inviaEmailAccettazione } from '@/lib/email-accettazione';
import { accettaDalPortale } from '@/lib/decisioni-preventivo';
import { clienteDallaRichiesta } from '@/lib/portale-session';

// Accettazione dal portale: solo un preventivo inviato, non scaduto e della scheda del cliente.
export async function POST(req: NextRequest) {
  const cid = await clienteDallaRichiesta(req);
  if (!cid) return NextResponse.json({ error: 'Non autorizzato' }, { status: 401 });

  const { preventivo_id } = await req.json().catch(() => ({}));
  if (!preventivo_id) {
    return NextResponse.json({ error: 'preventivo_id mancante' }, { status: 400 });
  }

  const ip = req.headers.get('x-forwarded-for') ?? 'unknown';
  const ua = req.headers.get('user-agent') ?? 'unknown';
  const esito = await accettaDalPortale(preventivo_id, cid, ip, ua);
  if (!esito.ok) return NextResponse.json({ error: esito.error }, { status: esito.status });

  after(() => inviaEmailAccettazione(esito.id));
  return NextResponse.json({ ok: true });
}
