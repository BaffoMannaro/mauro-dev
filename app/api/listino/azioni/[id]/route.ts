import { NextRequest, NextResponse } from 'next/server';
import { richiediAdmin } from '@/lib/admin';
import { eliminaAzione, ErroreListino, modificaAzione } from '@/lib/listino-db';
import { corpoOggetto, idDaParams, interoPositivo, protetta, rifiuto, testoONull } from '@/lib/rotte';

type Ctx = { params: Promise<{ id: string }> };

// Rinomina / ricategorizza un'azione, oppure la unisce in un'altra (unisci_in).
export async function PATCH(req: NextRequest, { params }: Ctx) {
  const negato = await richiediAdmin();
  if (negato) return negato;
  return protetta(async () => {
    const id = await idDaParams(params);
    if (!id) return rifiuto('Azione non valida');
    const b = await corpoOggetto(req);
    if (!b) return rifiuto('Corpo non valido: serve un oggetto JSON');
    if (!(b.nome === undefined || typeof b.nome === 'string')) return rifiuto('Nome non valido');
    if (!testoONull(b.categoria) || !testoONull(b.unita) || !testoONull(b.note)) return rifiuto('Campi non validi');
    let unisci: number | undefined;
    if (b.unisci_in !== undefined && b.unisci_in !== null) {
      const u = interoPositivo(b.unisci_in);
      if (!u) return rifiuto('unisci_in non valido');
      unisci = u;
    }
    try {
      return NextResponse.json(
        await modificaAzione(id, {
          nome: b.nome as string | undefined,
          categoria: b.categoria as string | null | undefined,
          unita: b.unita as string | null | undefined,
          note: b.note as string | null | undefined,
          unisci_in: unisci,
        })
      );
    } catch (e) {
      if (e instanceof ErroreListino) return rifiuto(e.message, e.status);
      throw e;
    }
  });
}

// Elimina l'azione: le sue voci tornano da classificare.
export async function DELETE(_req: NextRequest, { params }: Ctx) {
  const negato = await richiediAdmin();
  if (negato) return negato;
  return protetta(async () => {
    const id = await idDaParams(params);
    if (!id) return rifiuto('Azione non valida');
    try {
      await eliminaAzione(id);
    } catch (e) {
      if (e instanceof ErroreListino) return rifiuto(e.message, e.status);
      throw e;
    }
    return NextResponse.json({ ok: true });
  });
}
