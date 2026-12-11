import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/server';
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server';
import { Chess } from 'chess.js';
import { creaProfilo, leggiPartita, listaPartite, listaProfili, salvaCommenti, type PartitaCompleta } from '@/lib/scacchi/db';
import { creaLinkAccesso } from '@/lib/scacchi/accesso-token';
import { importaChesscom } from '@/lib/scacchi/chesscom';
import { analizzaPosizioni } from '@/lib/scacchi/motore-node';
import { leggiPgn } from '@/lib/scacchi/partita';
import { formattaValutazione } from '@/lib/scacchi/classifica';
import { htmlWidget, WIDGET_URI } from '@/lib/scacchi/widget';
import { baseApp } from './oauth';
import { REPERTORIO } from '@/lib/scacchi/repertorio';
import { leggiPalestra } from '@/lib/scacchi/palestra-db';
import { statistiche } from '@/lib/scacchi/statistiche';
import { bilancioMissione } from '@/lib/scacchi/bilancio';
import { riepilogoPuzzle, sincronizzaPuzzle } from '@/lib/scacchi/puzzle';
import { FINALI } from '@/lib/scacchi/finali';
import { progressiFinali } from '@/lib/scacchi/finali-db';
import { PROGRAMMA } from '@/lib/scacchi/coach';
import { attivaProssima, avanzamento, chiudiMissione, creaMissione, listaMissioni, missioneAttiva, salvaFeedback, statoDrill } from '@/lib/scacchi/missioni';

export const ISTRUZIONI_SCACCHI = `SCACCHI (passione di Mauro, non lavoro): Mauro gioca soprattutto su chess.com e vuole migliorare aperture, mediogioco e finali.
- Le partite arrivano da chess.com (scacchi_importa_chesscom), da PGN incollati o da partite contro il bot sul sito. La Game Review del motore (Stockfish nel browser) classifica ogni mossa: libro, brillante, ottima, migliore, eccellente, buona, imprecisione, errore, grave.
- Per analizzare insieme una partita: scacchi_leggi_partita, poi scacchi_mostra_partita per aprire la scacchiera interattiva in chat sulla mossa di cui parli. Spiega in italiano semplice il PERCHÉ (idea, minaccia, piano, struttura di pedoni), non solo la mossa del motore. Verifica le varianti che proponi con scacchi_analizza_posizione prima di affermarle: non inventare valutazioni.
- Salva le spiegazioni utili con scacchi_commenta (una per mossa, con la linea alternativa in SAN dalla posizione prima della mossa): compaiono sulla scacchiera del sito e del widget.
- Se la partita non è ancora analizzata (analizzata: false), chiedi a Mauro di aprirla sul sito per avviare la review, oppure lavora con scacchi_analizza_posizione sulle posizioni chiave.
- COACH: Mauro ti ha chiesto di fargli da coach. Repertorio: Bianco 1.e4 e Italiana (3.Bc4), Nero 1...e5 e Giuoco Piano (3...Bc5) più le linee contro Philidor, Scandinava, Caro-Kann, Scozzese, Spagnola, Apertura di Alfiere ed Evans (scacchi_repertorio). Il programma è a missioni: blocchi di partite rapid con regole (scacchi_coach_stato). Quando chiede come va: leggi lo stato, guarda le partite della missione (soprattutto deviazioni dal repertorio, perse per tempo, errori gravi), dagli un feedback concreto e salvalo con scacchi_feedback_missione. Se gli obiettivi sono raggiunti, chiudi la missione e attiva la successiva (dopo la sua conferma). Puoi creare missioni su misura con scacchi_crea_missione. Sii diretto: dì cosa sbaglia e cosa deve fare nelle prossime partite.
- STATISTICHE E PUZZLE: scacchi_statistiche riassume risultati, aperture forti e deboli, come perde, rating mensile, errori per fase (dalle partite analizzate) e lo stato dei puzzle nati dai suoi errori. Per il bilancio di una missione usa scacchi_bilancio_missione: errori per tipo e fase già calcolati, vittorie non convertite e missione proposta. Usale per decidere su cosa lavorare e per le missioni su misura; cita i numeri, non inventarli.
- PROFILI: l'area scacchi ha più profili (Mauro e la moglie, principiante). Ogni tool scacchi accetta «profilo» (id o nome; predefinito Mauro): usalo per fare da coach a ciascuno. scacchi_profili li elenca; scacchi_gestisci_profilo crea un profilo o un link di accesso (dopo conferma). Con un principiante sii semplice e incoraggiante: una cosa alla volta. Per lei conta la Palestra (in scacchi_coach_stato: percorso a tappe, livelli, sfida del giorno, serie, medaglie, lezioni sui principi): il prossimo passo è la tappa attuale del percorso.
- Il ply è il numero di semimossa: 1 = prima mossa del Bianco, 2 = risposta del Nero, ecc.`;

/** Profilo dei tool scacchi: id o nome (senza maiuscole); senza, il profilo 1 (Mauro). */
const PROFILO = z
  .union([z.number().int().positive(), z.string().min(1).max(40)])
  .optional()
  .describe('Profilo: id o nome (es. 1 o "Mauro", il nome della moglie). Predefinito: Mauro. Vedi scacchi_profili');

async function pidDi(profilo: number | string | undefined): Promise<number | null> {
  if (profilo === undefined) return 1;
  const tutti = await listaProfili();
  const p = typeof profilo === 'number' ? tutti.find((x) => x.id === profilo) : tutti.find((x) => x.nome.toLowerCase() === profilo.trim().toLowerCase());
  return p?.id ?? null;
}

const sola = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

const testo = (data: unknown) => ({
  content: [{ type: 'text' as const, text: typeof data === 'string' ? data : JSON.stringify(data, null, 2) }],
});
const errore = (msg: string) => ({ content: [{ type: 'text' as const, text: msg }], isError: true });

function linkPartita(id: number) {
  return `${baseApp()}/scacchi/partita/${id}`;
}

/** Vista compatta della partita per Claude: una riga per mossa con valutazione e classificazione. */
function vistaPartita(p: PartitaCompleta) {
  const letta = leggiPgn(p.pgn);
  const r = p.review;
  const mosse = letta.mosse.map((m, i) => {
    const x = r?.mosse[i];
    return {
      ply: m.ply,
      mossa: `${Math.ceil(m.ply / 2)}${m.colore === 'w' ? '.' : '...'} ${m.san}`,
      di: m.colore === p.colore_mio ? 'Mauro' : 'avversario',
      ...(x
        ? {
            classificazione: x.classificazione,
            valutazione_dopo: formattaValutazione(x.evalDopo),
            ...(x.migliore !== x.uci ? { migliore: x.migliorSan, linea_migliore: x.pvMigliore.slice(0, 6).join(' ') } : {}),
          }
        : {}),
      fen_prima: m.fenPrima,
    };
  });
  const erroriMiei = r
    ? r.mosse
        .filter((m) => m.colore === p.colore_mio && ['imprecisione', 'errore', 'grave', 'mancata'].includes(m.classificazione))
        .map((m) => ({ ply: m.ply, mossa: m.san, classificazione: m.classificazione, migliore: m.migliorSan, perdita_pct: Math.round(m.perdita * 100) }))
    : [];
  return {
    id: p.id,
    link: linkPartita(p.id),
    bianco: `${p.bianco ?? '?'}${p.elo_bianco ? ` (${p.elo_bianco})` : ''}`,
    nero: `${p.nero ?? '?'}${p.elo_nero ? ` (${p.elo_nero})` : ''}`,
    mauro_col: p.colore_mio === 'w' ? 'bianco' : p.colore_mio === 'b' ? 'nero' : 'sconosciuto',
    risultato: p.risultato,
    esito_mauro: p.esito_mio,
    cadenza: p.cadenza,
    apertura: p.apertura ? `${p.eco} ${p.apertura}` : p.eco,
    data: p.giocata_il,
    analizzata: !!r,
    accuratezza: r ? { bianco: r.accuratezza.w, nero: r.accuratezza.b } : null,
    errori_di_mauro: erroriMiei,
    commenti_salvati: p.commentiLista,
    mosse,
    pgn: p.pgn,
  };
}

/** Dati per il widget: posizione dopo ogni mossa, classificazione e mosse migliori. */
function datiWidget(p: PartitaCompleta, ply: number) {
  const letta = leggiPgn(p.pgn);
  const r = p.review;
  return {
    id: p.id,
    link: linkPartita(p.id),
    bianco: `${p.bianco ?? 'Bianco'}${p.elo_bianco ? ` (${p.elo_bianco})` : ''}`,
    nero: `${p.nero ?? 'Nero'}${p.elo_nero ? ` (${p.elo_nero})` : ''}`,
    colore_mio: p.colore_mio,
    apertura: p.apertura ? `${p.eco} ${p.apertura}` : null,
    accuratezza: r?.accuratezza ?? null,
    fenIniziale: letta.fenIniziale,
    ply,
    mosse: letta.mosse.map((m, i) => {
      const x = r?.mosse[i];
      return {
        ply: m.ply,
        san: m.san,
        uci: m.uci,
        fen: m.fenDopo,
        fenPrima: m.fenPrima,
        cls: x?.classificazione ?? null,
        eval: x?.evalDopo ?? null,
        evalPrima: x?.evalPrima ?? null,
        best: x?.migliore ?? null,
        bestSan: x?.migliorSan ?? null,
        pv: x?.pvMigliore ?? [],
      };
    }),
    commenti: p.commentiLista.map((c) => ({ ply: c.ply, testo: c.testo, linea: c.linea })),
  };
}

export function registraScacchi(server: McpServer) {
  server.registerTool(
    'scacchi_profili',
    {
      title: 'Profili scacchi',
      description:
        'Elenco dei profili scacchi (Mauro e chi ha un\'area sua, come la moglie): id, nome, username chess.com, principiante, repertorio. Ogni altro tool scacchi accetta `profilo` (id o nome) per lavorare su quel profilo.',
      inputSchema: z.object({}),
      annotations: sola,
    },
    async () => testo((await listaProfili()).map((p) => ({ id: p.id, nome: p.nome, username: p.username, principiante: p.principiante, repertorio: p.repertorio ?? 'completo' })))
  );

  server.registerTool(
    'scacchi_gestisci_profilo',
    {
      title: 'Crea un profilo o un link di accesso',
      description:
        'azione "crea": nuovo profilo (nome, username chess.com, principiante). azione "link": link di accesso monouso (7 giorni) per il profilo indicato, da mandare alla persona: le dà accesso SOLO alla sua area scacchi. Chiedi conferma a Mauro prima.',
      inputSchema: z.object({
        azione: z.enum(['crea', 'link']),
        nome: z.string().min(1).max(40).optional(),
        username: z.string().regex(/^[A-Za-z0-9_-]{3,30}$/).optional(),
        principiante: z.boolean().optional(),
        profilo: PROFILO,
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ azione, nome, username, principiante, profilo }) => {
      if (azione === 'crea') {
        if (!nome) return errore('nome obbligatorio');
        const id = await creaProfilo({ nome, username: username ?? null, principiante: principiante ?? false });
        return testo({ id, pagina: `${baseApp()}/scacchi/profili` });
      }
      const pid = await pidDi(profilo);
      if (pid === null || pid === 1) return errore('Indica il profilo della persona (non quello di Mauro)');
      const { token, scade } = await creaLinkAccesso(pid);
      return testo({ link: `${baseApp()}/scacchi/entra?token=${encodeURIComponent(token)}`, scade, nota: 'Vale una volta sola. Dopo il primo accesso la sessione dura 6 mesi su quel dispositivo.' });
    }
  );

  server.registerTool(
    'scacchi_lista_partite',
    {
      title: 'Partite di scacchi',
      description:
        'Elenco delle partite di Mauro (più recenti prima) con esito, apertura, accuratezza e se sono già state analizzate. Filtri facoltativi.',
      inputSchema: z.object({
        profilo: PROFILO,
        esito: z.enum(['vinta', 'persa', 'patta']).optional(),
        apertura: z.string().optional().describe('Parte del nome apertura o codice ECO'),
        colore: z.enum(['w', 'b']).optional().describe('Colore giocato da Mauro'),
        cadenza: z.string().optional().describe('bullet, blitz, rapid, daily, bot'),
        analizzate: z.boolean().optional(),
        limite: z.number().int().min(1).max(200).optional(),
      }),
      annotations: sola,
    },
    async ({ profilo, ...f }) => {
      const pid = await pidDi(profilo);
      if (pid === null) return errore('Profilo non trovato: vedi scacchi_profili');
      const righe = await listaPartite(pid, f);
      return testo(
        righe.map((p) => ({
          id: p.id,
          data: p.giocata_il,
          bianco: `${p.bianco} ${p.elo_bianco ?? ''}`.trim(),
          nero: `${p.nero} ${p.elo_nero ?? ''}`.trim(),
          mauro_col: p.colore_mio,
          esito: p.esito_mio,
          cadenza: p.cadenza,
          apertura: p.apertura ? `${p.eco} ${p.apertura}` : p.eco,
          mosse: p.mosse,
          accuratezza_mauro: p.accuratezza_mia,
          analizzata: p.analizzata,
          commenti: p.commenti,
        }))
      );
    }
  );

  server.registerTool(
    'scacchi_leggi_partita',
    {
      title: 'Leggi una partita con la Game Review',
      description:
        'Partita completa: giocatori, apertura, mosse con ply, valutazione del motore, classificazione e mossa migliore, errori di Mauro e commenti già salvati.',
      inputSchema: z.object({ profilo: PROFILO, id: z.number().int() }),
      annotations: sola,
    },
    async ({ id, profilo }) => {
      const pid = await pidDi(profilo);
      if (pid === null) return errore('Profilo non trovato: vedi scacchi_profili');
      const p = await leggiPartita(pid, id);
      return p ? testo(vistaPartita(p)) : errore('Partita non trovata');
    }
  );

  server.registerTool(
    'scacchi_analizza_posizione',
    {
      title: 'Valuta una posizione con Stockfish',
      description:
        'Analizza una posizione (FEN) con Stockfish 19 e restituisce valutazione (dal punto di vista del Bianco) e migliori linee in SAN. ' +
        'Facoltativo: mosse (SAN o UCI) da giocare prima di analizzare, per verificare una variante.',
      inputSchema: z.object({
        fen: z.string(),
        mosse: z.array(z.string()).optional(),
        profondita: z.number().int().min(6).max(20).optional(),
        linee: z.number().int().min(1).max(4).optional(),
      }),
      outputSchema: z.object({
        fen: z.string(),
        eval: z.object({ cp: z.number().nullable(), mate: z.number().nullable() }),
        valutazione: z.string(),
        migliore: z.string().nullable(),
        bestSan: z.string().nullable(),
        linea: z.array(z.string()),
      }),
      annotations: sola,
    },
    async ({ fen, mosse, profondita, linee }) => {
      let g: Chess;
      try {
        g = new Chess(fen);
        for (const m of mosse ?? []) {
          if (/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(m)) g.move({ from: m.slice(0, 2), to: m.slice(2, 4), promotion: m[4] });
          else g.move(m);
        }
      } catch (e) {
        return errore(`Mossa o FEN non valida: ${(e as Error).message}`);
      }
      const finale = g.fen();
      const [a] = await analizzaPosizioni([finale], profondita ?? 16, linee ?? 2);
      const san = (uci: string[]) => {
        const c = new Chess(finale);
        const out: string[] = [];
        for (const u of uci.slice(0, 10)) {
          try {
            out.push(c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }).san);
          } catch {
            break;
          }
        }
        return out;
      };
      const linea = san(a.pv);
      const out = {
        fen: finale,
        eval: { cp: a.eval.cp, mate: a.eval.mate },
        valutazione: formattaValutazione(a.eval),
        migliore: a.migliore,
        bestSan: linea[0] ?? null,
        linea,
      };
      return {
        ...testo({ ...out, seconda_linea: a.seconda ? formattaValutazione(a.seconda) : null, tratto: g.turn() === 'w' ? 'bianco' : 'nero' }),
        structuredContent: out,
      };
    }
  );

  server.registerTool(
    'scacchi_commenta',
    {
      title: 'Salva commenti su una partita',
      description:
        'Salva la spiegazione di una o più mosse (sostituisce un commento già presente sullo stesso ply). ' +
        'linea: mosse in SAN giocabili dalla posizione PRIMA della mossa commentata (cosa andava giocato al posto). ' +
        'ply 0 = commento generale sulla partita. I commenti compaiono sulla scacchiera del sito e nel widget.',
      inputSchema: z.object({
        profilo: PROFILO,
        partita_id: z.number().int(),
        commenti: z
          .array(z.object({ ply: z.number().int().min(0), testo: z.string().min(1), linea: z.array(z.string()).optional() }))
          .min(1),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ partita_id, commenti, profilo }) => {
      const pid = await pidDi(profilo);
      if (pid === null) return errore('Profilo non trovato: vedi scacchi_profili');
      const p = await leggiPartita(pid, partita_id);
      if (!p) return errore('Partita non trovata');
      const letta = leggiPgn(p.pgn);
      // La linea deve essere giocabile dalla posizione prima della mossa.
      for (const c of commenti) {
        if (!c.linea?.length || c.ply === 0) continue;
        const prima = letta.mosse[c.ply - 1]?.fenPrima;
        if (!prima) return errore(`Ply ${c.ply} fuori dalla partita (1-${letta.mosse.length})`);
        const g = new Chess(prima);
        try {
          for (const m of c.linea) g.move(m);
        } catch {
          return errore(`La linea del ply ${c.ply} (${c.linea.join(' ')}) non è legale dalla posizione prima della mossa`);
        }
      }
      try {
        const n = await salvaCommenti(pid, partita_id, commenti);
        return testo({ salvati: n, link: linkPartita(partita_id) });
      } catch (e) {
        return errore((e as Error).message);
      }
    }
  );

  server.registerTool(
    'scacchi_importa_chesscom',
    {
      title: 'Importa partite da chess.com',
      description: 'Scarica le nuove partite pubbliche di Mauro da chess.com (API pubblica). Al primo import gli ultimi 6 mesi.',
      inputSchema: z.object({ profilo: PROFILO, username: z.string().optional().describe('Solo se diverso da quello salvato') }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ username, profilo }) => {
      const pid = await pidDi(profilo);
      if (pid === null) return errore('Profilo non trovato: vedi scacchi_profili');
      try {
        return testo(await importaChesscom(pid, { username }));
      } catch (e) {
        return errore((e as Error).message);
      }
    }
  );

  // ── Coach: repertorio, drill e missioni ──

  server.registerTool(
    'scacchi_repertorio',
    {
      title: 'Repertorio di aperture',
      description: 'Le linee del repertorio di Mauro con mosse, spiegazioni e piani, più lo stato dei drill (livello, prossimo ripasso).',
      inputSchema: z.object({ profilo: PROFILO, id: z.string().optional().describe('Una sola linea; senza id restituisce l’elenco') }),
      annotations: sola,
    },
    async ({ id, profilo }) => {
      const pid = await pidDi(profilo);
      if (pid === null) return errore('Profilo non trovato: vedi scacchi_profili');
      const drill = await statoDrill(pid);
      if (id) {
        const l = REPERTORIO.find((x) => x.id === id);
        return l ? testo({ ...l, drill: drill[id] ?? null, link: `${baseApp()}/scacchi/aperture/${id}` }) : errore('Linea non trovata');
      }
      return testo(
        REPERTORIO.map((l) => ({
          id: l.id,
          titolo: l.titolo,
          colore_mauro: l.colore === 'w' ? 'bianco' : 'nero',
          gruppo: l.gruppo,
          mosse: l.mosse.map(([m]) => m).join(' '),
          drill: drill[l.id] ? { livello: drill[l.id].livello, ripassi: drill[l.id].ripassi, errori: drill[l.id].errori, prossimo: drill[l.id].prossimo } : 'mai fatto',
        }))
      );
    }
  );

  server.registerTool(
    'scacchi_coach_stato',
    {
      title: 'Stato del coach: missione e progressi',
      description:
        'Missione attiva con regole, obiettivi e avanzamento: partite giocate, quante nel repertorio, deviazioni (mossa giocata vs attesa), perse per tempo, accuratezza ed errori gravi. Più il programma e lo storico delle missioni.',
      inputSchema: z.object({ profilo: PROFILO }),
      annotations: sola,
    },
    async ({ profilo }) => {
      const pid = await pidDi(profilo);
      if (pid === null) return errore('Profilo non trovato: vedi scacchi_profili');
      const m = await missioneAttiva(pid);
      const av = m ? await avanzamento(m) : null;
      const storico = await listaMissioni(pid);
      const { stato: pal } = await leggiPalestra(pid);
      return testo({
        palestra: {
          punti: pal.punti,
          grado: pal.grado.nome,
          serie: pal.serie,
          sfida_oggi: pal.oggi,
          livelli: pal.livelli.map((l) => ({ livello: l.nome, aperto: l.sbloccato, superato: l.superato, risolti: `${l.risolti}/${l.totali}`, ultime: l.ultime })),
          lezioni_fatte: pal.lezioni.filter((l) => l.fatta).map((l) => l.titolo),
          medaglie: pal.medaglie.filter((m) => m.presa).map((m) => m.nome),
          percorso: {
            tappe_fatte: `${pal.percorso.fatte}/${pal.percorso.tappe.length}`,
            tappa_attuale: pal.percorso.attuale === null ? null : { numero: pal.percorso.attuale + 1, ...pal.percorso.tappe[pal.percorso.attuale] },
            fatte: pal.percorso.tappe.filter((t) => t.fatta).map((t) => t.titolo),
          },
        },
        missione_attiva: av
          ? {
              id: av.missione.id,
              titolo: av.missione.titolo,
              descrizione: av.missione.descrizione,
              regole: av.missione.regole,
              inizio: av.missione.inizio,
              feedback_salvato: av.missione.feedback,
              giocate: av.giocate,
              nel_repertorio: av.inRegola,
              vinte: av.vinte,
              perse: av.perse,
              patte: av.patte,
              perse_per_tempo: av.persePerTempo,
              analizzate: av.analizzate,
              accuratezza_media: av.accuratezzaMedia,
              errori_gravi_medi: av.graviMedi,
              deviazioni: av.deviazioni,
              obiettivi: av.obiettivi,
              completa: av.completa,
              partite: av.partite.map((p) => ({
                id: p.id,
                colore: p.colore_mio,
                esito: p.esito_mio,
                apertura: p.apertura,
                nel_repertorio: p.aderenza.inRegola,
                deviazione: p.aderenza.deviazione,
                persa_per_tempo: p.persaPerTempo,
                accuratezza: p.accuratezza_mia,
                errori_gravi: p.gravi,
              })),
            }
          : null,
        programma: PROGRAMMA.map((p) => ({ codice: p.codice, titolo: p.titolo, completata: storico.some((s) => s.codice === p.codice && s.stato === 'completata') })),
        storico: storico.map((s) => ({ id: s.id, titolo: s.titolo, stato: s.stato, inizio: s.inizio, fine: s.fine, feedback: s.feedback })),
        pagina: `${baseApp()}/scacchi/coach`,
      });
    }
  );

  server.registerTool(
    'scacchi_bilancio_missione',
    {
      title: 'Bilancio di una missione',
      description:
        'Analisi automatica delle partite di una missione (default: quella attiva o l\'ultima chiusa): errori per fase e per tipo (pezzo in presa, Re in pericolo, occasione mancata, finale, zeitnot) con esempi (partita e ply), vittorie non convertite, stalli, deviazioni dal repertorio e la missione successiva proposta. Usalo prima di scrivere il feedback.',
      inputSchema: z.object({ profilo: PROFILO, id: z.number().int().optional() }),
      annotations: sola,
    },
    async ({ id, profilo }) => {
      const pid = await pidDi(profilo);
      if (pid === null) return errore('Profilo non trovato: vedi scacchi_profili');
      const tutte = await listaMissioni(pid);
      const m = id ? tutte.find((x) => x.id === id) : tutte.find((x) => x.stato === 'attiva') ?? tutte[0];
      if (!m) return errore('Nessuna missione');
      const fatti = Object.values(await progressiFinali(pid)).filter((p) => p.completato).map((p) => p.finale_id);
      const prof = (await listaProfili()).find((x) => x.id === pid);
      return testo({ missione: { id: m.id, titolo: m.titolo, stato: m.stato }, ...(await bilancioMissione(m, fatti, prof?.repertorio ?? undefined)) });
    }
  );

  server.registerTool(
    'scacchi_feedback_missione',
    {
      title: 'Feedback del coach sulla missione',
      description:
        'Salva il feedback del coach sulla missione (lo vede nella pagina Coach). Con chiudi: "completata" o "annullata" chiude la missione; con attiva_prossima avvia la successiva del programma. Chiudi solo dopo la conferma di Mauro.',
      inputSchema: z.object({
        profilo: PROFILO,
        id: z.number().int(),
        feedback: z.string().min(1),
        chiudi: z.enum(['completata', 'annullata']).optional(),
        attiva_prossima: z.boolean().optional(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ id, feedback, chiudi, attiva_prossima, profilo }) => {
      const pid = await pidDi(profilo);
      if (pid === null) return errore('Profilo non trovato: vedi scacchi_profili');
      try {
        await salvaFeedback(pid, id, feedback);
        if (chiudi) await chiudiMissione(pid, id, chiudi);
        const nuova = attiva_prossima ? await attivaProssima(pid) : null;
        return testo({ ok: true, nuova_missione: nuova, pagina: `${baseApp()}/scacchi/coach` });
      } catch (e) {
        return errore((e as Error).message);
      }
    }
  );

  server.registerTool(
    'scacchi_crea_missione',
    {
      title: 'Crea una missione su misura',
      description:
        'Crea e attiva una missione del coach (annulla quella attiva). linee: id del repertorio da rispettare (vedi scacchi_repertorio); cadenze: time_class chess.com (rapid, blitz, bullet, daily); obiettivi facoltativi. Chiedi conferma a Mauro prima.',
      inputSchema: z.object({
        profilo: PROFILO,
        titolo: z.string().min(3),
        descrizione: z.string().min(10).describe('Istruzioni chiare: quante partite, a che cadenza, cosa giocare, su cosa concentrarsi'),
        linee: z.array(z.string()).min(1),
        cadenze: z.array(z.string()).default(['rapid']),
        partite: z.number().int().min(1).max(50),
        min_in_regola: z.number().int().min(0).optional(),
        max_perse_per_tempo: z.number().int().min(0).optional(),
        max_gravi_medi: z.number().min(0).optional(),
        drill: z.array(z.string()).optional(),
        puzzle: z.number().int().min(1).max(100).optional().describe('Puzzle da risolvere durante la missione'),
        finali: z.array(z.string()).optional().describe('Id dei finali da completare (donna-re, torre-re, due-torri, pedone-opposizione, quadrato, lucena, philidor, pedone-difesa)'),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ profilo, ...a }) => {
      const pid = await pidDi(profilo);
      if (pid === null) return errore('Profilo non trovato: vedi scacchi_profili');
      try {
        const id = await creaMissione(pid, {
          titolo: a.titolo,
          descrizione: a.descrizione,
          regole: {
            linee: a.linee,
            cadenze: a.cadenze,
            partite: a.partite,
            minInRegola: a.min_in_regola,
            maxPersePerTempo: a.max_perse_per_tempo,
            maxGraviMedi: a.max_gravi_medi,
            drill: a.drill,
            puzzle: a.puzzle,
            finali: a.finali,
          },
        });
        return testo({ id, pagina: `${baseApp()}/scacchi/coach` });
      } catch (e) {
        return errore((e as Error).message);
      }
    }
  );

  server.registerTool(
    'scacchi_statistiche',
    {
      title: 'Statistiche del gioco di Mauro',
      description:
        'Riepilogo: risultati totali, per colore, cadenza e fascia oraria; aperture per colore con % vittorie; come perde; rating medio per mese; errori per fase ogni 100 mosse, confronto con gli avversari del suo Elo (stesse metriche, differenza di Elo ≤ 150), matti mancati e vantaggi buttati (dalle partite analizzate); stato dei puzzle e dei finali.',
      inputSchema: z.object({ profilo: PROFILO }),
      annotations: sola,
    },
    async ({ profilo }) => {
      const pid = await pidDi(profilo);
      if (pid === null) return errore('Profilo non trovato: vedi scacchi_profili');
      const s = await statistiche(pid);
      await sincronizzaPuzzle(pid);
      const pz = await riepilogoPuzzle(pid);
      const p = (x: number, n: number) => (n ? Math.round((x / n) * 100) : null);
      return testo({
        partite: s.totale.n,
        analizzate: s.analizzate,
        vittorie_pct: p(s.totale.v, s.totale.n),
        per_colore: { bianco: s.perColore.w, nero: s.perColore.b },
        per_cadenza: s.perCadenza,
        per_fascia_oraria: s.perFascia,
        aperture: s.aperture.filter((a) => a.esiti.n >= 5).map((a) => ({ colore: a.colore === 'w' ? 'bianco' : 'nero', famiglia: a.famiglia, partite: a.esiti.n, vittorie_pct: p(a.esiti.v, a.esiti.n), sconfitte_pct: p(a.esiti.p, a.esiti.n) })),
        come_perde: s.comePerdo,
        confronto_con_avversari_del_suo_elo: s.confronto,
        rating_ultimi_12_mesi: s.ratingMensile.slice(-24),
        errori: s.errori,
        puzzle: pz,
        finali: await progressiFinali(pid).then((pr) => FINALI.map((f) => ({ id: f.id, titolo: f.titolo, completato: !!pr[f.id]?.completato, record_mosse: pr[f.id]?.migliori ?? null, tentativi: pr[f.id]?.tentativi ?? 0 }))),
        pagina: `${baseApp()}/scacchi/statistiche`,
      });
    }
  );

  // ── Widget: scacchiera interattiva in chat ──

  registerAppResource(
    server,
    'Scacchiera partita',
    WIDGET_URI,
    { description: 'Scacchiera interattiva della Game Review', mimeType: RESOURCE_MIME_TYPE },
    async () => ({
      contents: [
        {
          uri: WIDGET_URI,
          mimeType: RESOURCE_MIME_TYPE,
          text: await htmlWidget(baseApp()),
          _meta: { ui: { prefersBorder: false } },
        },
      ],
    })
  );

  registerAppTool(
    server,
    'scacchi_mostra_partita',
    {
      title: 'Mostra la partita sulla scacchiera',
      description:
        'Apre in chat la scacchiera interattiva della partita, posizionata sul ply indicato: mosse classificate, freccia della mossa migliore, commenti salvati. ' +
        'Mauro può navigare, chiedere "Perché?" su una mossa e provare mosse alternative (valutate dal motore). Usalo quando spieghi una mossa.',
      inputSchema: z.object({ profilo: PROFILO, id: z.number().int(), ply: z.number().int().min(0).optional() }),
      annotations: sola,
      _meta: { ui: { resourceUri: WIDGET_URI } },
    },
    async ({ id, ply, profilo }: { id: number; ply?: number; profilo?: number | string }) => {
      const pid = await pidDi(profilo);
      if (pid === null) return errore('Profilo non trovato: vedi scacchi_profili');
      const p = await leggiPartita(pid, id);
      if (!p) return errore('Partita non trovata');
      const dati = datiWidget(p, ply ?? 0);
      const m = ply ? dati.mosse[ply - 1] : null;
      return {
        content: [
          {
            type: 'text' as const,
            text:
              `Scacchiera aperta: ${dati.bianco} - ${dati.nero}${dati.apertura ? `, ${dati.apertura}` : ''}` +
              (m ? `, alla mossa ${Math.ceil(m.ply / 2)}${m.ply % 2 ? '.' : '...'} ${m.san}${m.cls ? ` (${m.cls})` : ''}.` : '.') +
              (p.review ? '' : ' La partita non è ancora analizzata dal motore.'),
          },
        ],
        structuredContent: dati,
      };
    }
  );
}
