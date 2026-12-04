import { NextRequest, NextResponse, after } from 'next/server';
import { inviaEmailAccettazione } from '@/lib/email-accettazione';
import { accettaDalLink, leggiFirmatario } from '@/lib/decisioni-preventivo';
import { preventivoDelLink } from '@/lib/stato-preventivo';

// Accettazione dal link pubblico: chiunque abbia il link, lasciando nome, cognome ed email.
// Il link di un preventivo chiuso da più di 30 giorni risponde come un token inesistente.
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ token: string }> }
) {
  const { token } = await params;
  const ip = req.headers.get('x-forwarded-for') ?? 'unknown';
  const ua = req.headers.get('user-agent') ?? 'unknown';
  const firmatario = leggiFirmatario(await req.json().catch(() => ({})));
  if (!firmatario) {
    return NextResponse.json({ error: 'Nome, cognome ed email validi sono obbligatori' }, { status: 400 });
  }

  const preventivo = await preventivoDelLink(token);
  if (!preventivo) {
    return NextResponse.json({ error: 'Preventivo non trovato' }, { status: 404 });
  }

  const esito = await accettaDalLink(preventivo, firmatario, ip, ua);
  if (!esito.ok) return NextResponse.json({ error: esito.error }, { status: esito.status });

  // Conferma alla scheda cliente + notifica a Mauro, dopo aver risposto alla pagina.
  after(() => inviaEmailAccettazione(esito.id));
  return NextResponse.json({ ok: true });
}
