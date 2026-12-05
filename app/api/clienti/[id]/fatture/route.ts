import { NextRequest, NextResponse } from 'next/server';
import { richiediAdmin } from '@/lib/admin';
import sql from '@/lib/db';
import { ErrorePagamento, impostaStatoFattura, preparaArchivio, sincronizzaPreventivo } from '@/lib/fattura/server';
import { dataFacoltativa, fatturaDellaScheda, preventivoFacoltativo, statoFattura } from '@/lib/fatture-rotte';
import { corpoOggetto, eNumero, idDaParams, interoPositivo, nonTrovato, protetta, rifiuto, testoONull } from '@/lib/rotte';

type Ctx = { params: Promise<{ id: string }> };

async function schedaEsiste(id: number) {
  const [c] = await sql`SELECT id FROM clienti WHERE id = ${id}`;
  return !!c;
}

// Gestione fatture di un cliente (lato admin): fatture aggiunte a mano, senza XML.
export async function POST(req: NextRequest, { params }: Ctx) {
  const negato = await richiediAdmin();
  if (negato) return negato;

  return protetta(async () => {
    const id = await idDaParams(params);
    if (!id) return rifiuto('Cliente non valido');
    const b = await corpoOggetto(req);
    if (!b) return rifiuto('Corpo non valido: serve un oggetto JSON');
    if (!testoONull(b.numero) || !testoONull(b.pdf_url) || !testoONull(b.note)) return rifiuto('Campi di testo non validi');
    if (!(b.importo === undefined || b.importo === null || (eNumero(b.importo) && b.importo >= 0))) {
      return rifiuto('Importo non valido');
    }
    const data = dataFacoltativa(b.data, 'data');
    const pagataIl = dataFacoltativa(b.pagata_il, 'pagata_il');
    const stato = statoFattura(b.stato);
    if (stato === 'pagata' && !(eNumero(b.importo) && b.importo > 0)) {
      return rifiuto('Per segnarla pagata serve un importo maggiore di zero');
    }

    await preparaArchivio();
    if (!(await schedaEsiste(id))) return nonTrovato('Cliente');
    const preventivoId = await preventivoFacoltativo(b.preventivo_id);

    const [nuova] = await sql`
      INSERT INTO fatture (cliente_id, preventivo_id, numero, importo, data, anno, stato, pdf_url, note, collegata_at)
      VALUES (
        ${id},
        ${preventivoId ?? null},
        ${(b.numero as string | null | undefined)?.trim() || null},
        ${eNumero(b.importo) ? b.importo : null},
        ${data ?? null}::date,
        ${data ? Number(data.slice(0, 4)) : null},
        'da_pagare',
        ${(b.pdf_url as string | null | undefined) || null},
        ${(b.note as string | null | undefined) || null},
        ${preventivoId ? new Date() : null}
      )
      RETURNING id
    `;
    // "Pagata" alla creazione = un pagamento pari al totale (stato e pagata_il derivano dai pagamenti).
    if (stato === 'pagata') {
      try {
        await impostaStatoFattura(nuova.id, 'pagata', pagataIl ?? data ?? null);
      } catch (e) {
        if (e instanceof ErrorePagamento) {
          await sql`DELETE FROM fatture WHERE id = ${nuova.id}`;
          return rifiuto(e.message);
        }
        throw e;
      }
    }
    return NextResponse.json({ ok: true });
  });
}

/** fattura_id del corpo, se è un intero positivo. */
const fatturaDelCorpo = (b: Record<string, unknown>) => interoPositivo(b.fattura_id);

export async function PATCH(req: NextRequest, { params }: Ctx) {
  const negato = await richiediAdmin();
  if (negato) return negato;

  return protetta(async () => {
    const id = await idDaParams(params);
    if (!id) return rifiuto('Cliente non valido');
    const b = await corpoOggetto(req);
    if (!b) return rifiuto('Corpo non valido: serve un oggetto JSON');
    const fid = fatturaDelCorpo(b);
    if (!fid) return rifiuto('fattura_id mancante');
    const stato = statoFattura(b.stato);
    if (!stato) return rifiuto('Stato mancante: pagata o da_pagare');
    const pagataIl = dataFacoltativa(b.pagata_il, 'pagata_il');

    await preparaArchivio();
    // Una fattura di un'altra scheda non si cambia da qui.
    if (!(await fatturaDellaScheda(fid, id))) return nonTrovato('Fattura');
    try {
      await impostaStatoFattura(fid, stato, pagataIl);
    } catch (e) {
      if (e instanceof ErrorePagamento) return rifiuto(e.message);
      throw e;
    }
    return NextResponse.json({ ok: true });
  });
}

export async function DELETE(req: NextRequest, { params }: Ctx) {
  const negato = await richiediAdmin();
  if (negato) return negato;

  return protetta(async () => {
    const id = await idDaParams(params);
    if (!id) return rifiuto('Cliente non valido');
    const b = await corpoOggetto(req);
    if (!b) return rifiuto('Corpo non valido: serve un oggetto JSON');
    const fid = fatturaDelCorpo(b);
    if (!fid) return rifiuto('fattura_id mancante');
    await preparaArchivio();
    // Una fattura di un'altra scheda non si toglie da qui.
    if (!(await fatturaDellaScheda(fid, id))) return nonTrovato('Fattura');
    const [tolta] = await sql`
      WITH pagamenti AS (DELETE FROM pagamenti_fattura WHERE fattura_id = ${fid} RETURNING id)
      DELETE FROM fatture WHERE id = ${fid} RETURNING preventivo_id
    `;
    // Il preventivo torna alla società della fattura collegata prima (S22, T11).
    if (tolta?.preventivo_id) await sincronizzaPreventivo(tolta.preventivo_id);
    return NextResponse.json({ ok: true });
  });
}
