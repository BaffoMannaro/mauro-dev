import { NextRequest, NextResponse } from 'next/server';
import { richiediAdmin } from '@/lib/admin';
import { eliminaPagamento, preparaArchivio } from '@/lib/fattura/server';
import { idDaParams, nonTrovato, protetta, rifiuto } from '@/lib/rotte';

// Elimina un pagamento della fattura e restituisce lo stato aggiornato.
// Un pagamento di un'altra fattura non si tocca (404).
export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string; pagamentoId: string }> }
) {
  const negato = await richiediAdmin();
  if (negato) return negato;
  return protetta(async () => {
    const id = await idDaParams(params);
    const pagamentoId = await idDaParams(params, 'pagamentoId');
    if (!id || !pagamentoId) return rifiuto('Fattura o pagamento non validi');
    await preparaArchivio();
    const s = await eliminaPagamento(pagamentoId, id);
    return s ? NextResponse.json(s) : nonTrovato('Pagamento');
  });
}
