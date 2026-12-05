import { NextRequest, NextResponse } from 'next/server';
import { richiediAdmin } from '@/lib/admin';
import sql from '@/lib/db';
import { collegaPreventivo, ErrorePagamento, impostaStatoFattura, preparaArchivio, sincronizzaPreventivo } from '@/lib/fattura/server';
import { booleanoFacoltativo, dataFacoltativa, preventivoFacoltativo, statoFattura } from '@/lib/fatture-rotte';
import { corpoOggetto, idDaParams, nonTrovato, protetta, rifiuto } from '@/lib/rotte';

type Ctx = { params: Promise<{ id: string }> };

// Aggiorna stato pagamento (con il giorno dell'incasso), preferenza logo e/o preventivo collegato di una fattura in archivio.
// Stato: "pagata" registra un pagamento pari al residuo, "da_pagare" elimina i pagamenti (vedi impostaStatoFattura).
// Tutti i campi si controllano prima di scrivere: un campo non valido non cambia nulla.
export async function PATCH(req: NextRequest, { params }: Ctx) {
  const negato = await richiediAdmin();
  if (negato) return negato;

  return protetta(async () => {
    const id = await idDaParams(params);
    if (!id) return rifiuto('Fattura non valida');
    const b = await corpoOggetto(req);
    if (!b) return rifiuto('Corpo non valido: serve un oggetto JSON');
    const stato = statoFattura(b.stato);
    const pagataIl = dataFacoltativa(b.pagata_il, 'pagata_il');
    const conLogo = booleanoFacoltativo(b.con_logo, 'con_logo');

    await preparaArchivio();
    const [f] = await sql`SELECT id FROM fatture WHERE id = ${id}`;
    if (!f) return nonTrovato('Fattura');
    const preventivoId = await preventivoFacoltativo(b.preventivo_id);

    if (stato !== undefined) {
      try {
        await impostaStatoFattura(id, stato, pagataIl);
      } catch (e) {
        if (e instanceof ErrorePagamento) return rifiuto(e.message);
        throw e;
      }
    }
    if (conLogo !== undefined) {
      await sql`UPDATE fatture SET con_logo = ${conLogo}, updated_at = NOW() WHERE id = ${id}`;
    }
    if (preventivoId !== undefined) await collegaPreventivo(id, preventivoId);
    return NextResponse.json({ ok: true });
  });
}

// Toglie la fattura e i suoi pagamenti (ON DELETE CASCADE).
export async function DELETE(_req: NextRequest, { params }: Ctx) {
  const negato = await richiediAdmin();
  if (negato) return negato;

  return protetta(async () => {
    const id = await idDaParams(params);
    if (!id) return rifiuto('Fattura non valida');
    await preparaArchivio();
    const [eliminata] = await sql`
      WITH pagamenti AS (DELETE FROM pagamenti_fattura WHERE fattura_id = ${id} RETURNING id)
      DELETE FROM fatture WHERE id = ${id} RETURNING preventivo_id
    `;
    if (!eliminata) return nonTrovato('Fattura');
    if (eliminata.preventivo_id) await sincronizzaPreventivo(eliminata.preventivo_id);
    return NextResponse.json({ ok: true });
  });
}
