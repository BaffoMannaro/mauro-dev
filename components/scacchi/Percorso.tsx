'use client';

import Link from 'next/link';
import { useState } from 'react';
import type { StatoPercorso } from '@/lib/scacchi/percorso';

/** "Il tuo percorso": la tappa da fare adesso in evidenza, le altre in un elenco che si apre. */
export default function Percorso({ p }: { p: StatoPercorso }) {
  const [aperto, setAperto] = useState(false);
  const n = p.tappe.length;
  const t = p.attuale === null ? null : p.tappe[p.attuale];
  return (
    <section className="rounded-lg border border-[#81b64c] bg-[#262421] p-4">
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="text-lg font-bold text-white">Il tuo percorso</h2>
        <span className="text-xs">{p.fatte} / {n} tappe</span>
      </div>
      <div className="mt-2 flex gap-1" aria-hidden>
        {p.tappe.map((x, i) => (
          <span key={x.id} className={`h-1.5 flex-1 rounded ${x.fatta ? 'bg-[#81b64c]' : i === p.attuale ? 'bg-[#a3d160]/50' : 'bg-[#3c3a37]'}`} />
        ))}
      </div>
      {t ? (
        <div className="mt-3">
          <p className="text-xs uppercase tracking-wide text-[#8b8987]">Tappa {p.attuale! + 1}</p>
          <h3 className="text-xl font-bold text-white">{t.titolo}</h3>
          <p className="mt-1 text-white">{t.impari}</p>
          <p className="mt-1 text-xs">{t.perche}</p>
          <ul className="mt-3 flex flex-col gap-1">
            {t.passi.map((x) => (
              <li key={x.testo} className="flex items-center gap-2">
                <span className={`grid h-5 w-5 shrink-0 place-items-center rounded-full text-xs ${x.fatto ? 'bg-[#81b64c] text-white' : 'border border-[#8b8987]'}`}>{x.fatto ? '✓' : ''}</span>
                <span className={x.fatto ? 'line-through opacity-70' : ''}>{x.testo}</span>
              </li>
            ))}
          </ul>
          <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
            {t.azioni.map((a, i) => (
              <Link key={a.href} href={a.href} className={`rounded px-4 py-3 text-center font-bold sm:py-2 ${i === 0 ? 'bg-[#81b64c] text-white' : 'bg-[#3c3a37] text-white hover:bg-[#484644]'}`}>
                {a.testo}
              </Link>
            ))}
          </div>
        </div>
      ) : (
        <p className="mt-3 font-bold text-[#a3d160]">Percorso completato! Ora gioca partite rapid su chess.com e rivedile con la Game Review.</p>
      )}
      <button onClick={() => setAperto((x) => !x)} className="mt-3 w-full py-2 text-center text-xs text-[#8b8987] hover:text-white">
        {aperto ? 'Nascondi le tappe' : 'Vedi tutte le tappe'}
      </button>
      {aperto && (
        <ol className="flex flex-col gap-1">
          {p.tappe.map((x, i) => (
            <li key={x.id} className={`flex items-center gap-2 rounded px-2 py-1.5 ${i === p.attuale ? 'bg-[#3c3a37] text-white' : ''}`}>
              <span className={`grid h-5 w-5 shrink-0 place-items-center rounded-full text-xs ${x.fatta ? 'bg-[#81b64c] text-white' : 'border border-[#8b8987]'}`}>{x.fatta ? '✓' : i + 1}</span>
              <span className={x.fatta ? 'opacity-70' : ''}>{x.titolo}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
