import { NextRequest, NextResponse } from 'next/server';
import { richiediAdmin } from '@/lib/admin';
import { ErrorePagamento, preparaArchivio, registraPagamento, statoPagamenti } from '@/lib/fattura/server';
import { dataFacoltativa } from '@/lib/fatture-rotte';
import { corpoOggetto, eNumero, idDaParams, nonTrovato, protetta, rifiuto, testoONull } from '@/lib/rotte';

type Ctx = { params: Promise<{ id: string }> };

// Pagamenti (anche parziali) di una fattura: elenco con incassato/residuo/stato, e nuovo pagamento.
export async function GET(_req: NextRequest, { params }: Ctx) {
  const negato = await richiediAdmin();
  if (negato) return negato;
  return protetta(async () => {
    const id = await idDaParams(params);
    if (!id) return rifiuto('Fattura non valida');
    await preparaArchivio();
    const s = await statoPagamenti(id);
    return s ? NextResponse.json(s) : nonTrovato('Fattura');
  });
}

export async function POST(req: NextRequest, { params }: Ctx) {
  const negato = await richiediAdmin();
  if (negato) return negato;
  return protetta(async () => {
    const id = await idDaParams(params);
    if (!id) return rifiuto('Fattura non valida');
    const b = await corpoOggetto(req);
    if (!b) return rifiuto('Corpo non valido: serve un oggetto JSON');
    if (!eNumero(b.importo) || b.importo <= 0) return rifiuto('Importo non valido: un numero in euro maggiore di zero');
    const data = dataFacoltativa(b.data, 'data');
    if (!testoONull(b.metodo) || !testoONull(b.nota)) return rifiuto('metodo e nota devono essere testi');
    await preparaArchivio();
    if (!(await statoPagamenti(id))) return nonTrovato('Fattura');
    try {
      const s = await registraPagamento(id, {
        importo: b.importo,
        data,
        metodo: (b.metodo as string | null | undefined) ?? null,
        nota: (b.nota as string | null | undefined) ?? null,
      });
      return NextResponse.json(s);
    } catch (e) {
      if (e instanceof ErrorePagamento) return rifiuto(e.message);
      throw e;
    }
  });
}
