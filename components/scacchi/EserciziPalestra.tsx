'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { Chess } from 'chess.js';
import Scacchiera, { COLONNA_SCACCHIERA, type Freccia } from './Scacchiera';
import { suonoMossa } from './suoni';
import { mossaGiusta, type PuzzlePalestra } from '@/lib/scacchi/palestra';

type Premio = { guadagnati: number; medaglie: string[]; sbloccato: string | null; grado: string | null; sfida: boolean; tappa?: string | null };

function gioca(fen: string, uci: string) {
  const c = new Chess(fen);
  const m = c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
  return { fen: c.fen(), san: m.san, matto: c.isCheckmate() };
}

export default function EserciziPalestra({ livello, nome, spiega, esercizi }: { livello: string; nome: string; spiega: string; esercizi: PuzzlePalestra[] }) {
  const [i, setI] = useState(0);
  const p = esercizi[i];
  const [fen, setFen] = useState(p?.fen ?? '');
  const [indice, setIndice] = useState(0); // prossima mossa della soluzione da giocare
  const [ultima, setUltima] = useState<string | null>(null);
  const [stato, setStato] = useState<'attesa' | 'gioca' | 'sbagliato' | 'risolto' | 'svelato'>('attesa');
  const [errori, setErrori] = useState(0);
  const [aiuto, setAiuto] = useState(false);
  const [premio, setPremio] = useState<Premio | null>(null);
  const [fatti, setFatti] = useState({ ok: 0, ko: 0 });

  const chi = useMemo(() => (p ? (new Chess(p.fen).turn() === 'w' ? 'b' : 'w') : 'w'), [p]);

  // All'inizio di ogni esercizio l'avversario gioca la sua mossa.
  useEffect(() => {
    if (!p) return;
    const t = setTimeout(() => {
      const r = gioca(p.fen, p.mosse[0]);
      setFen(r.fen);
      setUltima(p.mosse[0]);
      setIndice(1);
      setStato('gioca');
      suonoMossa(r.san);
    }, 700);
    return () => clearTimeout(t);
  }, [p]);

  if (!p) {
    return (
      <div className="mx-auto max-w-3xl p-5 text-sm text-[#c3c2c1]">
        <div className="rounded-lg bg-[#262421] p-6 text-center">
          <h1 className="text-xl font-bold text-white">Serie finita</h1>
          <p className="mt-2">Oggi: {fatti.ok} giuste, {fatti.ko} da rivedere.</p>
          <div className="mt-4 flex justify-center gap-2">
            <button onClick={() => window.location.reload()} className="rounded bg-[#81b64c] px-4 py-2 font-bold text-white">Altri esercizi</button>
            <Link href="/scacchi/palestra" className="rounded bg-[#3c3a37] px-4 py-2">Torna alla Palestra</Link>
          </div>
        </div>
      </div>
    );
  }

  const finito = stato === 'risolto' || stato === 'svelato';

  async function registra(giusto: boolean) {
    setFatti((f) => (giusto ? { ...f, ok: f.ok + 1 } : { ...f, ko: f.ko + 1 }));
    const r = await fetch('/api/scacchi/palestra', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ azione: 'esercizio', livello, id: p.id, giusto }),
    });
    if (r.ok) setPremio(await r.json());
  }

  function onMossa(uci: string) {
    if (stato !== 'gioca' && stato !== 'sbagliato') return false;
    let r;
    try {
      r = gioca(fen, uci);
    } catch {
      return false;
    }
    if (!mossaGiusta(p, indice, uci, r.matto)) {
      setErrori((e) => e + 1);
      setStato('sbagliato');
      return false;
    }
    suonoMossa(r.san);
    setFen(r.fen);
    setUltima(uci);
    setAiuto(false);
    const dopo = indice + 1;
    if (dopo >= p.mosse.length || r.matto) {
      setStato('risolto');
      void registra(errori === 0 && !aiuto);
      return true;
    }
    // Risposta dell'avversario, poi tocca di nuovo a te.
    setStato('attesa');
    setTimeout(() => {
      const a = gioca(r.fen, p.mosse[dopo]);
      suonoMossa(a.san);
      setFen(a.fen);
      setUltima(p.mosse[dopo]);
      setIndice(dopo + 1);
      setStato('gioca');
    }, 500);
    return true;
  }

  function svela() {
    setStato('svelato');
    void registra(false);
  }

  function prossimo() {
    setPremio(null);
    setErrori(0);
    setAiuto(false);
    setStato('attesa');
    setUltima(null);
    setIndice(0);
    const q = esercizi[i + 1];
    if (q) setFen(q.fen);
    setI((x) => x + 1);
  }

  const atteso = p.mosse[indice];
  const frecce: Freccia[] = stato === 'svelato' && atteso ? [{ da: atteso.slice(0, 2), a: atteso.slice(2, 4), colore: 'rgba(129,182,76,0.9)' }] : [];
  const evidenzia: Record<string, string> = aiuto && atteso && !finito ? { [atteso.slice(0, 2)]: 'rgba(80,140,220,0.9)' } : {};

  return (
    <div className="mx-auto grid max-w-6xl gap-2 p-2 md:gap-4 md:p-5 lg:grid-cols-[minmax(0,1fr)_360px]">
      <div className={COLONNA_SCACCHIERA}>
        <Scacchiera fen={fen} orientamento={chi === 'w' ? 'white' : 'black'} ultima={ultima} frecce={frecce} evidenzia={evidenzia} onMossa={finito ? undefined : onMossa} muove={stato === 'gioca' || stato === 'sbagliato' ? chi : null} id="palestra" />
      </div>
      <aside className="flex flex-col gap-3 rounded-lg bg-[#262421] p-3 text-sm text-[#c3c2c1]">
        {/* Da telefono messaggio e pulsanti stanno subito sotto la scacchiera; titolo e spiegazione scendono in fondo. */}
        <div className="order-10 flex items-center justify-between md:order-none">
          <h1 className="text-lg font-bold text-white">{nome}</h1>
          <span className="text-xs">{i + 1} / {esercizi.length}</span>
        </div>
        <p className="order-10 text-xs md:order-none">{spiega}</p>
        <div className={`rounded p-3 ${stato === 'risolto' ? 'bg-[#2f3a2a]' : stato === 'sbagliato' ? 'bg-[#3a2a28]' : 'bg-[#3c3a37]'}`}>
          {stato === 'attesa' && <p className="font-bold text-white">Guarda la mossa dell&apos;avversario...</p>}
          {stato === 'gioca' && <p className="text-base font-bold text-white">Tocca a te col {chi === 'w' ? 'Bianco' : 'Nero'}.</p>}
          {stato === 'sbagliato' && <p className="font-bold text-white">Non è questa. Riprova{errori >= 2 ? ', oppure chiedi aiuto' : ''}.</p>}
          {stato === 'risolto' && <p className="text-base font-bold text-[#a3d160]">{errori === 0 && !aiuto ? 'Esatto, al primo colpo!' : 'Ce l\'hai fatta.'}</p>}
          {stato === 'svelato' && <p className="font-bold text-white">Ecco la mossa giusta (freccia verde). Ci riproverai più avanti.</p>}
        </div>
        {premio && (premio.guadagnati > 0 || premio.medaglie.length > 0) && (
          <div className="rounded border border-[#81b64c] bg-[#2f3a2a] p-3">
            <p className="font-bold text-[#a3d160]">+{premio.guadagnati} punti</p>
            {premio.sfida && <p className="text-white">Sfida di oggi completata!</p>}
            {premio.tappa && <p className="text-white">Tappa completata: {premio.tappa}</p>}
            {premio.sbloccato && <p className="text-white">Nuovo livello aperto: {premio.sbloccato}</p>}
            {premio.grado && <p className="text-white">Nuovo grado: {premio.grado}</p>}
            {premio.medaglie.map((m) => (
              <p key={m} className="text-white">Medaglia: {m}</p>
            ))}
          </div>
        )}
        {!finito && (
          <div className="flex gap-2">
            <button onClick={() => setAiuto(true)} disabled={aiuto || stato === 'attesa'} className="flex-1 rounded bg-[#3c3a37] py-3 hover:bg-[#484644] disabled:opacity-50 md:py-2">
              {aiuto ? 'Muovi il pezzo in blu' : 'Aiuto'}
            </button>
            <button onClick={svela} disabled={stato === 'attesa'} className="flex-1 rounded bg-[#3c3a37] py-3 hover:bg-[#484644] disabled:opacity-50 md:py-2">Soluzione</button>
          </div>
        )}
        {finito && <button onClick={prossimo} className="rounded bg-[#81b64c] py-3 text-base font-bold text-white md:py-2">Prossimo</button>}
        <Link href="/scacchi/palestra" className="order-10 py-2 text-center text-xs text-[#8b8987] hover:text-white md:order-none">Torna alla Palestra</Link>
        <p className="order-10 md:order-none text-xs text-[#8b8987]">Esercizi dal database pubblico di Lichess. Valutazione circa {p.rating}.</p>
      </aside>
    </div>
  );
}
