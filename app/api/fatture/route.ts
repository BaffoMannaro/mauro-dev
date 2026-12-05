import { NextRequest, NextResponse } from 'next/server';
import { richiediAdmin } from '@/lib/admin';
import { parseFattura, type Fattura } from '@/lib/fattura/parse';
import { ErroreFattura, preparaArchivio, salvaFattura } from '@/lib/fattura/server';
import { booleanoFacoltativo, preventivoFacoltativo } from '@/lib/fatture-rotte';
import { corpoOggetto, protetta, rifiuto } from '@/lib/rotte';

// Salva (o aggiorna, se numero+anno esistono già) una fattura XML nell'archivio.
export async function POST(req: NextRequest) {
  const negato = await richiediAdmin();
  if (negato) return negato;

  return protetta(async () => {
    const b = await corpoOggetto(req);
    if (!b) return rifiuto('Corpo non valido: serve un oggetto JSON');
    if (typeof b.xml !== 'string' || !b.xml.trim()) return rifiuto('xml mancante');
    const conLogo = booleanoFacoltativo(b.con_logo, 'con_logo');

    let f: Fattura;
    try {
      f = parseFattura(b.xml);
    } catch {
      return rifiuto('Il testo non è una fattura elettronica FatturaPA leggibile');
    }

    await preparaArchivio();
    const preventivoId = await preventivoFacoltativo(b.preventivo_id);
    try {
      return NextResponse.json(await salvaFattura(f, b.xml, conLogo !== false, preventivoId));
    } catch (e) {
      if (e instanceof ErroreFattura) return rifiuto(e.message);
      throw e;
    }
  });
}
