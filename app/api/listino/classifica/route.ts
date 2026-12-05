import { NextRequest, NextResponse } from 'next/server';
import { richiediAdmin } from '@/lib/admin';
import { classificaVoci, ErroreListino } from '@/lib/listino-db';
import { corpoOggetto, interoPositivo, protetta, rifiuto } from '@/lib/rotte';

// Assegna voci (per descrizione) a un'azione; azione_id null le rimette da classificare.
export async function POST(req: NextRequest) {
  const negato = await richiediAdmin();
  if (negato) return negato;
  return protetta(async () => {
    const b = await corpoOggetto(req);
    if (!b) return rifiuto('Corpo non valido: serve un oggetto JSON');
    const { descrizioni, azione_id } = b;
    if (!Array.isArray(descrizioni) || descrizioni.length === 0 || !descrizioni.every((d) => typeof d === 'string')) {
      return rifiuto('descrizioni mancanti');
    }
    if (azione_id === undefined) return rifiuto('azione_id mancante (null per rimettere da classificare)');
    const azione = azione_id === null ? null : interoPositivo(azione_id);
    if (azione_id !== null && !azione) return rifiuto('azione_id non valido');
    try {
      const n = await classificaVoci(descrizioni as string[], azione);
      return NextResponse.json({ ok: true, voci: n });
    } catch (e) {
      if (e instanceof ErroreListino) return rifiuto(e.message, e.status);
      throw e;
    }
  });
}
