import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/server';
import { cambiaControllo, ErroreGuardia, MOTIVI, richiedi, statoGuardia } from '@/lib/guardia';

export const ISTRUZIONI_GUARDIA = `GUARDIA DEI PROGETTI (sicurezza e aggiornamenti dei progetti di Mauro):
- guardia_stato legge cosa c'è da fare, progetto per progetto, con perché, fonte, gravità e rischio reale. Usalo quando Mauro chiede della guardia, degli avvisi o di un progetto.
- guardia_richiedi lascia una richiesta di analisi o correzione all'attività locale del progetto. Solo se Mauro lo chiede per quella voce: non vale come ok a unire o pubblicare.
- guardia_controllo toglie un progetto o un sito dai controlli (non più in uso, non è responsabilità di Mauro) o lo riprende. Solo su richiesta esplicita di Mauro.`;

async function esito(f: () => Promise<unknown>) {
  try {
    return { content: [{ type: 'text' as const, text: JSON.stringify(await f(), null, 2) }] };
  } catch (e) {
    const text = e instanceof ErroreGuardia ? e.message : 'La guardia non risponde. Non ho salvato nulla.';
    if (!(e instanceof ErroreGuardia)) console.error('guardia:', e instanceof Error ? e.message : e);
    return { content: [{ type: 'text' as const, text }], isError: true };
  }
}

export function registraGuardia(server: McpServer) {
  server.registerTool('guardia_stato', {
    title: 'Stato della guardia',
    description: 'vista "voci": una riga per cosa da fare (id, progetto, cosa, perché, spiegazione, fonte, gravità, rischio reale, stato, PR, cosa decide Mauro, richiesta in coda), dalla più urgente. vista "progetti": una riga per progetto con a che punto è, livello, voci aperte e quante aspettano Mauro.',
    inputSchema: z.object({ vista: z.enum(['voci', 'progetti']).default('voci') }),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async ({ vista }) => esito(() => statoGuardia(vista)));

  server.registerTool('guardia_richiedi', {
    title: 'Chiedi analisi o correzione',
    description: 'Mette in coda per l\'attività locale del progetto una richiesta su una voce della guardia (id da guardia_stato). "analisi": spiega se e quanto serve, senza PR. "correzione": prepara la PR secondo il livello del progetto, mai unita. Solo su richiesta esplicita di Mauro.',
    inputSchema: z.object({
      voce: z.string().regex(/^[a-z0-9][a-z0-9-]{1,80}$/),
      tipo: z.enum(['analisi', 'correzione']),
      nota: z.string().max(500).optional(),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async (x) => esito(() => richiedi(x)));

  server.registerTool('guardia_controllo', {
    title: 'Controlla o no un progetto',
    description: 'controlla false: il progetto (owner/repo) o il sito (dominio) esce dai controlli della guardia, con il motivo; le sue voci spariscono dal cruscotto. controlla true: torna sotto controllo com\'era prima. Cambia solo progetti.json di officina. Solo su richiesta esplicita di Mauro.',
    inputSchema: z.object({
      progetto: z.string().min(3).max(120).regex(/^[\w.:/-]+$/),
      controlla: z.boolean(),
      motivo: z.enum(MOTIVI).optional(),
      nota: z.string().max(300).optional(),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async (x) => esito(() => cambiaControllo(x)));
}
