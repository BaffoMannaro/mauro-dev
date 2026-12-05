import { NextRequest, NextResponse } from 'next/server';
import { richiediAdmin } from '@/lib/admin';
import {
  eliminaIntervento,
  eliminaLavoro,
  ErroreCanone,
  impostaCanone,
  impostaStatoRichiesta,
  registraIntervento,
  salvaLavoro,
  STATI_LAVORO,
  STATI_RICHIESTA,
  stimaRichiesta,
  verificaCliente,
  type StatoLavoro,
  type StatoRichiesta,
} from '@/lib/canone';
import { parseOre } from '@/lib/canone-calcolo';
import { notificaStima } from '@/lib/canone-email';
import { corpoOggetto, ErroreRichiesta, idDaParams, interoPositivo, nonTrovato, protetta, rifiuto } from '@/lib/rotte';

// Canone ore di un cliente (lato admin): un'unica rotta con { azione, ... } (R43).
// Ogni azione lavora solo su interventi, lavori e richieste del cliente dell'URL (R19).

type Corpo = Record<string, unknown>;

const no = (msg: string) => {
  throw new ErroreRichiesta(msg);
};

/** Id obbligatorio (intero positivo). */
function idCampo(b: Corpo, campo = 'id') {
  const id = interoPositivo(b[campo]);
  if (id === null) no(`${campo}: serve un numero intero positivo`);
  return id as number;
}

/** Id facoltativo: assente, null o '' → undefined/null; altrimenti intero positivo. */
function idFacoltativo(b: Corpo, campo: string): number | null | undefined {
  const v = b[campo];
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  const id = interoPositivo(v);
  if (id === null) no(`${campo}: serve un numero intero positivo`);
  return id as number;
}

/** Testo facoltativo: assente → undefined; null o '' → null; altro tipo → 400. */
function testoFacoltativo(b: Corpo, campo: string): string | null | undefined {
  const v = b[campo];
  if (v === undefined) return undefined;
  if (v === null) return null;
  if (typeof v !== 'string') no(`${campo}: serve un testo`);
  return (v as string).trim() || null;
}

function booleanoFacoltativo(b: Corpo, campo: string): boolean | undefined {
  const v = b[campo];
  if (v === undefined) return undefined;
  if (typeof v !== 'boolean') no(`${campo}: serve true o false`);
  return v as boolean;
}

function numero(b: Corpo, campo: string): number {
  const v = b[campo];
  if (typeof v !== 'number' || !Number.isFinite(v)) no(`${campo}: serve un numero`);
  return v as number;
}

/** Ore decimali da numero o testo ('1,5', '2', '1:30'); null se assente o vuoto. */
function oreDecimali(v: unknown, campo: string): number | null | undefined {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  if (typeof v !== 'number' && typeof v !== 'string') no(`${campo}: serve un numero di ore`);
  const minuti = parseOre(v as number | string);
  if (minuti === null) no(`${campo}: numero di ore non valido`);
  return Math.round(((minuti as number) / 60) * 100) / 100;
}

async function esegui(cid: number, b: Corpo) {
  switch (b.azione) {
    case 'canone': {
      const siti = b.siti;
      if (siti !== undefined && !(Array.isArray(siti) && siti.every((s) => typeof s === 'string')))
        no('siti: serve un elenco di testi');
      if (b.riporto_mesi !== undefined && !Number.isInteger(b.riporto_mesi)) no('riporto_mesi: serve un intero da 0 a 12');
      if (typeof b.inizio !== 'string') no('inizio: serve una data AAAA-MM-GG');
      await impostaCanone(cid, {
        ore_mese: numero(b, 'ore_mese'),
        prezzo_mese: numero(b, 'prezzo_mese'),
        tariffa_extra: numero(b, 'tariffa_extra'),
        inizio: b.inizio as string,
        fine: testoFacoltativo(b, 'fine'),
        riporto_mesi: b.riporto_mesi as number | undefined,
        siti: siti as string[] | undefined,
        note: testoFacoltativo(b, 'note'),
      });
      return;
    }
    case 'intervento': {
      if (typeof b.ore !== 'string' && typeof b.ore !== 'number') no('ore: serve una durata, es. 1:30');
      const minuti = parseOre(b.ore as string | number);
      if (!minuti) no('Durata non valida: usa ore:minuti (1:30) oppure 1,5');
      if (typeof b.data !== 'string') no('data: serve una data AAAA-MM-GG');
      if (typeof b.descrizione !== 'string') no('descrizione: serve un testo');
      await registraIntervento(cid, {
        data: b.data as string,
        minuti: minuti as number,
        descrizione: b.descrizione as string,
        sito: testoFacoltativo(b, 'sito'),
        richiesto_da: testoFacoltativo(b, 'richiesto_da'),
        fuori_canone: booleanoFacoltativo(b, 'fuori_canone') ?? false,
        richiesta_id: idFacoltativo(b, 'richiesta_id'),
        lavoro_id: idFacoltativo(b, 'lavoro_id'),
        completa_richiesta: booleanoFacoltativo(b, 'completa_richiesta') ?? false,
      });
      return;
    }
    case 'elimina_intervento':
      await eliminaIntervento(cid, idCampo(b));
      return;
    case 'stima': {
      const id = idCampo(b);
      const ore = oreDecimali(b.ore_stimate, 'ore_stimate');
      if (ore == null) no('ore_stimate: serve la stima in ore');
      const r = await stimaRichiesta(cid, id, {
        ore_stimate: ore as number,
        risposta: testoFacoltativo(b, 'risposta'),
        consegna_prevista: testoFacoltativo(b, 'consegna_prevista'),
      });
      // Non lancia: senza email valida o con Resend giù la richiesta resta stimata (O61, O62).
      await notificaStima(cid, r);
      return;
    }
    case 'stato_richiesta': {
      const id = idCampo(b);
      if (typeof b.stato !== 'string' || !(STATI_RICHIESTA as readonly string[]).includes(b.stato))
        no(`stato: uno di ${STATI_RICHIESTA.join(', ')}`);
      await impostaStatoRichiesta(cid, id, b.stato as StatoRichiesta);
      return;
    }
    case 'lavoro': {
      const id = b.id === undefined || b.id === null ? undefined : idCampo(b);
      if (b.titolo !== undefined && typeof b.titolo !== 'string') no('titolo: serve un testo');
      if (b.stato !== undefined && !(STATI_LAVORO as readonly string[]).includes(b.stato as string))
        no(`stato: uno di ${STATI_LAVORO.join(', ')}`);
      await salvaLavoro(cid, {
        id,
        titolo: b.titolo as string | undefined,
        sito: testoFacoltativo(b, 'sito'),
        stato: b.stato as StatoLavoro | undefined,
        inizio: testoFacoltativo(b, 'inizio'),
        consegna_prevista: testoFacoltativo(b, 'consegna_prevista'),
        completato_il: testoFacoltativo(b, 'completato_il'),
        ore_stimate: oreDecimali(b.ore_stimate, 'ore_stimate'),
        attesa_cliente: testoFacoltativo(b, 'attesa_cliente'),
        note: testoFacoltativo(b, 'note'),
        preventivo_id: idFacoltativo(b, 'preventivo_id'),
      });
      return;
    }
    case 'elimina_lavoro':
      await eliminaLavoro(cid, idCampo(b));
      return;
    default:
      no('Azione non valida');
  }
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const negato = await richiediAdmin();
  if (negato) return negato;

  return protetta(async () => {
    const cid = await idDaParams(params);
    if (cid === null) return rifiuto('Id del cliente non valido');
    const b = await corpoOggetto(req);
    if (!b) return rifiuto('Corpo JSON non valido');
    try {
      await verificaCliente(cid);
    } catch {
      return nonTrovato('Cliente');
    }
    try {
      await esegui(cid, b);
    } catch (e) {
      if (e instanceof ErroreCanone) return rifiuto(e.message, e.status);
      throw e;
    }
    return NextResponse.json({ ok: true });
  });
}
