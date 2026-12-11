'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';
import { Chess } from 'chess.js';
import Scacchiera, { COLONNA_SCACCHIERA, type Freccia } from './Scacchiera';
import { suonoMossa } from './suoni';
import { leggiSegni, type ColoreSegno } from '@/lib/scacchi/repertorio';
import type { LezioneBase } from '@/lib/scacchi/lezioni-base';

const COLORE: Record<ColoreSegno, string> = { g: 'rgba(129,182,76,0.9)', r: 'rgba(250,65,45,0.85)', b: 'rgba(80,140,220,0.9)' };

function posizione(mosse: string[]) {
  const c = new Chess();
  let ultima: string | null = null;
  for (const m of mosse) {
    const x = c.move(m);
    ultima = x.from + x.to;
  }
  return { fen: c.fen(), ultima, turno: c.turn() };
}

export default function LezionePrincipi({ lezione, prossima }: { lezione: LezioneBase; prossima: { id: string; titolo: string } | null }) {
  const [fase, setFase] = useState(-1); // -1: spiegazione, poi indice della domanda, poi fine
  const [esito, setEsito] = useState<'gioca' | 'sbagliato' | 'giusto'>('gioca');
  const [dopo, setDopo] = useState<{ fen: string; ultima: string } | null>(null);
  const [premio, setPremio] = useState<{ guadagnati: number; medaglie: string[]; sfida: boolean; tappa?: string | null } | null>(null);
  const finita = fase >= lezione.domande.length;
  const d = fase >= 0 && !finita ? lezione.domande[fase] : null;

  const vista = useMemo(() => {
    if (!d) {
      const p = posizione(lezione.esempio.mosse);
      const segni = leggiSegni(lezione.esempio.segni);
      return {
        ...p,
        frecce: segni.flatMap((s) => ('da' in s ? [{ da: s.da, a: s.a, colore: COLORE[s.c] }] : [])) as Freccia[],
        evidenzia: Object.fromEntries(segni.flatMap((s) => ('casa' in s ? [[s.casa, COLORE[s.c]]] : []))) as Record<string, string>,
      };
    }
    return { ...posizione(d.mosse), frecce: [] as Freccia[], evidenzia: {} as Record<string, string> };
  }, [d, lezione]);

  async function concludi() {
    setFase(lezione.domande.length);
    const r = await fetch('/api/scacchi/palestra', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ azione: 'lezione', id: lezione.id }) });
    if (r.ok) setPremio(await r.json());
  }

  function onMossa(uci: string) {
    if (!d || esito === 'giusto') return false;
    const c = new Chess(vista.fen);
    let san: string;
    try {
      san = c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] ?? 'q' }).san;
    } catch {
      return false;
    }
    if (!d.giuste.includes(san)) {
      setEsito('sbagliato');
      return false;
    }
    suonoMossa(san);
    setDopo({ fen: c.fen(), ultima: uci.slice(0, 4) });
    setEsito('giusto');
    return true;
  }

  function avanti() {
    setEsito('gioca');
    setDopo(null);
    if (fase + 1 >= lezione.domande.length) void concludi();
    else setFase(fase + 1);
  }

  const fen = dopo?.fen ?? vista.fen;
  return (
    <div className="mx-auto grid max-w-6xl gap-2 p-2 md:gap-4 md:p-5 lg:grid-cols-[minmax(0,1fr)_380px]">
      <div className={COLONNA_SCACCHIERA}>
        <Scacchiera
          fen={fen}
          orientamento={d && vista.turno === 'b' ? 'black' : 'white'}
          ultima={dopo?.ultima ?? vista.ultima}
          frecce={vista.frecce}
          evidenzia={vista.evidenzia}
          onMossa={d && esito !== 'giusto' ? onMossa : undefined}
          muove={d && esito !== 'giusto' ? vista.turno : null}
          id="lezione-base"
        />
      </div>
      <aside className="flex flex-col gap-3 rounded-lg bg-[#262421] p-4 text-sm text-[#c3c2c1]">
        {/* Durante le domande, da telefono, la domanda sta subito sotto la scacchiera. */}
        <p className={`text-xs uppercase tracking-wide text-[#8b8987] ${fase >= 0 ? 'order-10 md:order-none' : ''}`}>Principi d&apos;apertura</p>
        <h1 className={`text-xl font-bold text-white ${fase >= 0 ? 'order-10 md:order-none' : ''}`}>{lezione.titolo}</h1>
        <p className={`rounded bg-[#3c3a37] p-3 font-semibold text-white ${fase >= 0 ? 'order-10 md:order-none' : ''}`}>{lezione.regola}</p>
        {fase === -1 && (
          <>
            {lezione.testo.map((t) => (
              <p key={t}>{t}</p>
            ))}
            <p className="text-xs text-[#8b8987]">Sulla scacchiera: verde le tue idee, rosso le minacce, blu il piano.</p>
            <button onClick={() => setFase(0)} className="rounded bg-[#81b64c] py-3 text-base font-bold text-white md:py-2">Mettiti alla prova ({lezione.domande.length} domande)</button>
          </>
        )}
        {d && (
          <>
            <p className="text-xs">Domanda {fase + 1} di {lezione.domande.length}</p>
            <div className={`rounded p-3 ${esito === 'giusto' ? 'bg-[#2f3a2a]' : esito === 'sbagliato' ? 'bg-[#3a2a28]' : 'bg-[#3c3a37]'}`}>
              <p className="font-bold text-white">{d.domanda}</p>
              {esito === 'sbagliato' && <p className="mt-1">Non proprio: ripensa alla regola qui sopra e riprova.</p>}
              {esito === 'giusto' && <p className="mt-1 text-[#a3d160]">Giusto. {d.spiega}</p>}
            </div>
            {esito === 'giusto' && <button onClick={avanti} className="rounded bg-[#81b64c] py-3 text-base font-bold text-white md:py-2">{fase + 1 >= lezione.domande.length ? 'Finisci la lezione' : 'Avanti'}</button>}
          </>
        )}
        {finita && (
          <div className="rounded border border-[#81b64c] bg-[#2f3a2a] p-3">
            <p className="font-bold text-[#a3d160]">Lezione completata{premio && premio.guadagnati > 0 ? `: +${premio.guadagnati} punti` : ''}</p>
            {premio?.sfida && <p className="text-white">Sfida di oggi completata!</p>}
            {premio?.tappa && <p className="text-white">Tappa completata: {premio.tappa}</p>}
            {premio?.medaglie.map((m) => (
              <p key={m} className="text-white">Medaglia: {m}</p>
            ))}
            {prossima && (
              <Link href={`/scacchi/palestra/lezione/${prossima.id}`} className="mt-2 block rounded bg-[#81b64c] py-2 text-center font-bold text-white">Prossima: {prossima.titolo}</Link>
            )}
          </div>
        )}
        <Link href="/scacchi/palestra" className="order-10 py-2 md:order-none text-center text-xs text-[#8b8987] hover:text-white">Torna alla Palestra</Link>
      </aside>
    </div>
  );
}
