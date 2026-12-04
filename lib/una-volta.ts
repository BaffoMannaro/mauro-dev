/**
 * Rende idempotente una preparazione dello schema: gira una volta sola anche se più richieste
 * arrivano insieme (aspettano tutte la stessa promessa). Se fallisce, la chiamata dopo riprova.
 */
export function unaVolta(fn: () => Promise<void>): () => Promise<void> {
  let corsa: Promise<void> | null = null;
  return () =>
    (corsa ??= fn().catch((e) => {
      corsa = null;
      throw e;
    }));
}
