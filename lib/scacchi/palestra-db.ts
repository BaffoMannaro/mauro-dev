import { logAllenamenti, registraAllenamento } from './allenamento';
import { prossimiEsercizi, statoPalestra, trovaPuzzle } from './palestra';
import { LEZIONI_BASE } from './lezioni-base';

// Lettura e scrittura della Palestra di un profilo (sopra il registro allenamenti).

export async function leggiPalestra(pid: number, livello?: string) {
  const righe = await logAllenamenti(pid);
  const stato = statoPalestra(righe);
  const l = livello ? stato.livelli.find((x) => x.id === livello) : undefined;
  if (livello && !l) throw new Error('Livello sconosciuto');
  if (l && !l.sbloccato) throw new Error('Livello ancora chiuso');
  return { stato, esercizi: l ? prossimiEsercizi(l.id, righe) : [] };
}

export async function registraEsercizio(pid: number, livello: string, id: string, giusto: boolean) {
  if (!trovaPuzzle(livello, id)) throw new Error('Esercizio sconosciuto');
  const prima = statoPalestra(await logAllenamenti(pid));
  if (!prima.livelli.find((l) => l.id === livello)?.sbloccato) throw new Error('Livello ancora chiuso');
  await registraAllenamento(pid, 'palestra', `${livello}:${id}`, giusto);
  return novita(prima, statoPalestra(await logAllenamenti(pid)));
}

export async function registraLezione(pid: number, id: string) {
  if (!LEZIONI_BASE.some((l) => l.id === id)) throw new Error('Lezione sconosciuta');
  const prima = statoPalestra(await logAllenamenti(pid));
  await registraAllenamento(pid, 'lezione', id, true);
  return novita(prima, statoPalestra(await logAllenamenti(pid)));
}

/** Cosa è cambiato: punti guadagnati, medaglie nuove, livello sbloccato, grado nuovo, sfida completata. */
function novita(prima: ReturnType<typeof statoPalestra>, dopo: ReturnType<typeof statoPalestra>) {
  const prese = new Set(prima.medaglie.filter((m) => m.presa).map((m) => m.id));
  return {
    stato: dopo,
    guadagnati: dopo.punti - prima.punti,
    medaglie: dopo.medaglie.filter((m) => m.presa && !prese.has(m.id)).map((m) => m.nome),
    sbloccato: dopo.livelli.find((l, i) => l.sbloccato && !prima.livelli[i].sbloccato)?.nome ?? null,
    grado: dopo.grado.nome !== prima.grado.nome ? dopo.grado.nome : null,
    sfida: dopo.oggi.completa && !prima.oggi.completa,
  };
}
