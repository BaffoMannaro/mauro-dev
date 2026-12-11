import { logAllenamenti, registraAllenamento } from './allenamento';
import sql from '@/lib/db';
import { ensureScacchiSchema } from './db';
import { conPercorso, prossimiEsercizi, statoPalestra, trovaPuzzle } from './palestra';
import { LEZIONI_BASE } from './lezioni-base';
import { statoPercorso } from './percorso';
import { progressiFinali } from './finali-db';
import { imparata, statoDrill } from './missioni';
import type { RigaAllenamento } from './allenamento';

// Lettura e scrittura della Palestra di un profilo (sopra il registro allenamenti).

/** Vittorie contro il computer per Elo del bot (l'Elo dell'avversario nella partita salvata). */
export async function vittorieBot(pid: number): Promise<Record<number, number>> {
  await ensureScacchiSchema();
  const righe = (await sql`
    SELECT CASE WHEN colore_mio = 'w' THEN elo_nero ELSE elo_bianco END AS elo, COUNT(*)::int AS n
    FROM scacchi_partite
    WHERE profilo_id = ${pid} AND fonte = 'bot' AND esito_mio = 'vinta'
    GROUP BY 1
  `) as { elo: number | null; n: number }[];
  return Object.fromEntries(righe.filter((r) => r.elo !== null).map((r) => [Number(r.elo), Number(r.n)]));
}

/** Stato della Palestra con il percorso (punti e medaglie delle tappe compresi). */
async function statoCompleto(pid: number, righe: RigaAllenamento[]) {
  const base = statoPalestra(righe);
  const [finali, drill, vittorie] = await Promise.all([progressiFinali(pid), statoDrill(pid), vittorieBot(pid)]);
  const percorso = statoPercorso({
    palestra: base,
    finali: Object.values(finali).filter((f) => f.completato).map((f) => f.finale_id),
    lineeImparate: Object.values(drill).filter((d) => imparata(d)).map((d) => d.linea_id),
    vittorieBot: vittorie,
  });
  return conPercorso(base, percorso);
}

export async function leggiPalestra(pid: number, livello?: string) {
  const righe = await logAllenamenti(pid);
  const stato = await statoCompleto(pid, righe);
  const l = livello ? stato.livelli.find((x) => x.id === livello) : undefined;
  if (livello && !l) throw new Error('Livello sconosciuto');
  if (l && !l.sbloccato) throw new Error('Livello ancora chiuso');
  return { stato, esercizi: l ? prossimiEsercizi(l.id, righe) : [] };
}

export async function registraEsercizio(pid: number, livello: string, id: string, giusto: boolean) {
  if (!trovaPuzzle(livello, id)) throw new Error('Esercizio sconosciuto');
  const prima = await statoCompleto(pid, await logAllenamenti(pid));
  if (!prima.livelli.find((l) => l.id === livello)?.sbloccato) throw new Error('Livello ancora chiuso');
  await registraAllenamento(pid, 'palestra', `${livello}:${id}`, giusto);
  return novita(prima, await statoCompleto(pid, await logAllenamenti(pid)));
}

export async function registraLezione(pid: number, id: string) {
  if (!LEZIONI_BASE.some((l) => l.id === id)) throw new Error('Lezione sconosciuta');
  const prima = await statoCompleto(pid, await logAllenamenti(pid));
  await registraAllenamento(pid, 'lezione', id, true);
  return novita(prima, await statoCompleto(pid, await logAllenamenti(pid)));
}

/** Cosa è cambiato: punti guadagnati, medaglie nuove, livello sbloccato, grado nuovo, sfida completata. */
type Completo = Awaited<ReturnType<typeof statoCompleto>>;

function novita(prima: Completo, dopo: Completo) {
  const prese = new Set(prima.medaglie.filter((m) => m.presa).map((m) => m.id));
  return {
    stato: dopo,
    guadagnati: dopo.punti - prima.punti,
    medaglie: dopo.medaglie.filter((m) => m.presa && !prese.has(m.id)).map((m) => m.nome),
    sbloccato: dopo.livelli.find((l, i) => l.sbloccato && !prima.livelli[i].sbloccato)?.nome ?? null,
    grado: dopo.grado.nome !== prima.grado.nome ? dopo.grado.nome : null,
    sfida: dopo.oggi.completa && !prima.oggi.completa,
    tappa: dopo.percorso.fatte > prima.percorso.fatte ? dopo.percorso.tappe.filter((t, i) => t.fatta && !prima.percorso.tappe[i].fatta).map((t) => t.titolo)[0] ?? null : null,
  };
}
