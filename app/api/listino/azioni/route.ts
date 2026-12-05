import { NextRequest, NextResponse } from 'next/server';
import { richiediAdmin } from '@/lib/admin';
import { creaAzione, ErroreListino } from '@/lib/listino-db';
import { corpoOggetto, protetta, rifiuto, testoONull } from '@/lib/rotte';

// Crea un'azione del listino (tipo di lavoro), es. "Landing page".
export async function POST(req: NextRequest) {
  const negato = await richiediAdmin();
  if (negato) return negato;
  return protetta(async () => {
    const b = await corpoOggetto(req);
    if (!b) return rifiuto('Corpo non valido: serve un oggetto JSON');
    if (typeof b.nome !== 'string' || !b.nome.trim()) return rifiuto('Il nome dell’azione è obbligatorio');
    if (!testoONull(b.categoria) || !testoONull(b.unita) || !testoONull(b.note)) return rifiuto('Campi non validi');
    try {
      return NextResponse.json(
        await creaAzione({
          nome: b.nome,
          categoria: b.categoria as string | null | undefined,
          unita: b.unita as string | null | undefined,
          note: b.note as string | null | undefined,
        })
      );
    } catch (e) {
      if (e instanceof ErroreListino) return rifiuto(e.message, e.status);
      throw e;
    }
  });
}
