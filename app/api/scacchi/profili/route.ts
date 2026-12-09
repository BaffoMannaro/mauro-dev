import { NextRequest, NextResponse } from 'next/server';
import { COOKIE_PROFILO, creaLinkAccesso, richiediAdminScacchi } from '@/lib/scacchi/accesso';
import { aggiornaProfilo, creaProfilo, leggiProfilo, listaProfili, revocaSessioni } from '@/lib/scacchi/db';
import { corpoOggetto, interoPositivo, protetta, rifiuto, nonTrovato } from '@/lib/rotte';
import { REPERTORIO } from '@/lib/scacchi/repertorio';

// Gestione profili (solo Mauro): elenco, nuovo profilo, modifica, scelta del profilo attivo,
// link di accesso monouso, disconnessione di tutte le sessioni di un profilo.
export async function GET(req: NextRequest) {
  const { negato } = await richiediAdminScacchi(req);
  if (negato) return negato;
  return protetta(async () => NextResponse.json({ profili: await listaProfili() }));
}

const USERNAME = /^[A-Za-z0-9_-]{3,30}$/;

export async function POST(req: NextRequest) {
  const { negato } = await richiediAdminScacchi(req);
  if (negato) return negato;
  const body = await corpoOggetto(req);
  if (!body) return rifiuto('Corpo non valido');
  return protetta(async () => {
    const azione = body.azione;
    if (azione === 'crea') {
      if (typeof body.nome !== 'string' || !body.nome.trim()) return rifiuto('nome obbligatorio');
      if (body.username !== undefined && body.username !== null && (typeof body.username !== 'string' || !USERNAME.test(body.username))) return rifiuto('username chess.com non valido');
      const id = await creaProfilo({ nome: body.nome, username: (body.username as string) ?? null, principiante: body.principiante === true });
      return NextResponse.json({ id });
    }
    const id = interoPositivo(body.id);
    if (!id) return rifiuto('id del profilo obbligatorio');
    if (!(await leggiProfilo(id))) return nonTrovato('Profilo');
    if (azione === 'usa') {
      const res = NextResponse.json({ ok: true });
      res.cookies.set(COOKIE_PROFILO, String(id), { httpOnly: true, sameSite: 'lax', path: '/', secure: process.env.NODE_ENV === 'production', maxAge: 365 * 86400 });
      return res;
    }
    if (azione === 'modifica') {
      if (body.username !== undefined && body.username !== null && (typeof body.username !== 'string' || !USERNAME.test(body.username))) return rifiuto('username chess.com non valido');
      if (body.repertorio !== undefined && body.repertorio !== null && (!Array.isArray(body.repertorio) || body.repertorio.some((x) => !REPERTORIO.some((l) => l.id === x)))) return rifiuto('repertorio non valido');
      const p = await aggiornaProfilo(id, {
        ...(typeof body.nome === 'string' ? { nome: body.nome } : {}),
        ...(body.username !== undefined ? { username: (body.username as string | null) ?? null } : {}),
        ...(body.repertorio !== undefined ? { repertorio: body.repertorio as string[] | null } : {}),
        ...(typeof body.principiante === 'boolean' ? { principiante: body.principiante } : {}),
      });
      return NextResponse.json(p);
    }
    if (azione === 'link') {
      const { token, scade } = await creaLinkAccesso(id);
      const base = process.env.APP_URL || `https://${process.env.APP_HOST || 'app.maurodev.it'}`;
      return NextResponse.json({ link: `${base}/scacchi/entra?token=${encodeURIComponent(token)}`, scade });
    }
    if (azione === 'disconnetti') {
      await revocaSessioni(id);
      return NextResponse.json({ ok: true });
    }
    return rifiuto('Azione non valida: crea, usa, modifica, link, disconnetti');
  });
}
