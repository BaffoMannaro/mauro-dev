import Link from 'next/link';
import Medaglia from './Medaglia';
import Percorso from './Percorso';
import type { StatoPercorso } from '@/lib/scacchi/percorso';
import type { StatoPalestra } from '@/lib/scacchi/palestra';
import { SFIDA } from '@/lib/scacchi/palestra';

function Compito({ titolo, fatto, su, href, azione }: { titolo: string; fatto: number; su: number; href: string; azione: string }) {
  const ok = fatto >= su;
  return (
    <Link href={href} className={`flex items-center gap-3 rounded p-3 ${ok ? 'bg-[#2f3a2a]' : 'bg-[#3c3a37] hover:bg-[#484644]'}`}>
      <span className={`grid h-7 w-7 shrink-0 place-items-center rounded-full text-sm font-bold ${ok ? 'bg-[#81b64c] text-white' : 'border-2 border-[#8b8987]'}`}>{ok ? '✓' : ''}</span>
      <span className="flex-1">
        <span className="block font-semibold text-white">{titolo}</span>
        <span className="text-xs">{ok ? 'Fatto' : `${Math.min(fatto, su)} / ${su} · ${azione}`}</span>
      </span>
    </Link>
  );
}

export default function Palestra({ s, nome }: { s: StatoPalestra & { percorso: StatoPercorso }; nome: string }) {
  const { grado } = s;
  const perc = grado.prossimo ? Math.round(((s.punti - grado.da) / (grado.prossimo.da - grado.da)) * 100) : 100;
  const primoAperto = s.livelli.findLast((l) => l.sbloccato) ?? s.livelli[0];
  const lezioneDaFare = s.lezioni.find((l) => !l.fatta);
  return (
    <div className="mx-auto grid max-w-6xl gap-3 p-2 text-sm md:gap-4 md:p-5 lg:p-5  text-[#c3c2c1] lg:grid-cols-[minmax(0,1fr)_340px]">
      <div className="flex flex-col gap-4">
        <section className="rounded-lg bg-[#262421] p-4">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div>
              <p className="text-xs uppercase tracking-wide text-[#8b8987]">Palestra di {nome}</p>
              <h1 className="text-2xl font-bold text-white">Grado: {grado.nome}</h1>
            </div>
            <div className="text-right">
              <p className="text-2xl font-bold text-[#a3d160]">{s.punti} punti</p>
              <p className="text-xs">{grado.prossimo ? `${grado.prossimo.da - s.punti} al grado ${grado.prossimo.nome}` : 'Grado massimo'}</p>
            </div>
          </div>
          <div className="mt-3 h-2 overflow-hidden rounded bg-[#3c3a37]">
            <div className="h-full bg-[#81b64c]" style={{ width: `${perc}%` }} />
          </div>
        </section>

        <Percorso p={s.percorso} />

        <section className="rounded-lg bg-[#262421] p-4">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-lg font-bold text-white">Sfida di oggi</h2>
            <span className={`rounded px-2 py-0.5 text-xs font-bold ${s.oggi.completa ? 'bg-[#81b64c] text-white' : 'bg-[#3c3a37]'}`}>
              {s.oggi.completa ? 'Completata: +100 punti' : '+100 punti a fine sfida'}
            </span>
          </div>
          <div className="grid gap-2 md:grid-cols-3">
            <Compito titolo={`${SFIDA.esercizi} esercizi giusti`} fatto={s.oggi.esercizi} su={SFIDA.esercizi} href={`/scacchi/palestra/${primoAperto.id}`} azione={primoAperto.nome} />
            <Compito
              titolo="Una lezione, un finale o un ripasso"
              fatto={s.oggi.allenamento}
              su={SFIDA.allenamento}
              href={lezioneDaFare ? `/scacchi/palestra/lezione/${lezioneDaFare.id}` : '/scacchi/finali'}
              azione={lezioneDaFare ? lezioneDaFare.titolo : 'Finali'}
            />
            <Compito titolo="Una partita col computer" fatto={s.oggi.partita} su={SFIDA.partita} href="/scacchi/gioca" azione="Gioca" />
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2">
            <div className="flex gap-1">
              {s.giorni.map((g) => (
                <span key={g.giorno} title={g.giorno} className={`h-4 w-4 rounded-sm ${g.completa ? 'bg-[#81b64c]' : 'bg-[#3c3a37]'}`} />
              ))}
            </div>
            <p className="text-xs">
              Serie: <b className="text-white">{s.serie.attuale}</b> {s.serie.attuale === 1 ? 'giorno' : 'giorni'} · record {s.serie.record}
            </p>
          </div>
        </section>

        <section className="rounded-lg bg-[#262421] p-4">
          <h2 className="mb-1 text-lg font-bold text-white">Esercizi a livelli</h2>
          <p className="mb-3 text-xs">Il livello dopo si apre con 8 risposte giuste sulle ultime 10 (anche le prime 8 di fila).</p>
          <div className="grid gap-2 sm:grid-cols-2">
            {s.livelli.map((l, i) =>
              l.sbloccato ? (
                <Link key={l.id} href={`/scacchi/palestra/${l.id}`} className="rounded bg-[#3c3a37] p-3 hover:bg-[#484644]">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-white">{i + 1}. {l.nome}</span>
                    {l.superato && <span className="rounded bg-[#81b64c] px-1.5 text-xs font-bold text-white">Superato</span>}
                  </div>
                  <p className="mt-1 text-xs">{l.spiega}</p>
                  <p className="mt-2 text-xs text-[#8b8987]">
                    {l.risolti} / {l.totali} risolti{l.ultime.su > 0 && ` · ultime ${l.ultime.su}: ${l.ultime.giuste} giuste`}
                  </p>
                </Link>
              ) : (
                <div key={l.id} className="rounded border border-dashed border-[#3c3a37] p-3 opacity-60">
                  <span className="font-semibold">{i + 1}. {l.nome}</span>
                  <p className="mt-1 text-xs">Chiuso: supera prima il livello {i}.</p>
                </div>
              ),
            )}
          </div>
        </section>
      </div>

      <aside className="flex flex-col gap-4">
        <section className="rounded-lg bg-[#262421] p-4">
          <h2 className="mb-2 text-lg font-bold text-white">Principi d&apos;apertura</h2>
          <ol className="flex flex-col gap-1">
            {s.lezioni.map((l, i) => (
              <li key={l.id}>
                <Link href={`/scacchi/palestra/lezione/${l.id}`} className="flex items-center gap-2 rounded px-2 py-1.5 hover:bg-[#3c3a37]">
                  <span className={`grid h-5 w-5 place-items-center rounded-full text-xs ${l.fatta ? 'bg-[#81b64c] text-white' : 'border border-[#8b8987]'}`}>{l.fatta ? '✓' : i + 1}</span>
                  <span className={l.fatta ? '' : 'text-white'}>{l.titolo}</span>
                </Link>
              </li>
            ))}
          </ol>
          <Link href="/scacchi/aperture" className="mt-2 block text-xs text-[#81b64c] hover:underline">Poi passa al tuo repertorio</Link>
        </section>
        <section className="rounded-lg bg-[#262421] p-4">
          <h2 className="mb-2 text-lg font-bold text-white">Medaglie</h2>
          <div className="grid grid-cols-3 gap-2">
            {s.medaglie.map((m) => (
              <div key={m.id} title={m.spiega} className={`flex flex-col items-center text-center ${m.presa ? '' : 'opacity-60'}`}>
                <Medaglia id={m.id} presa={m.presa} />
                <span className={`text-xs ${m.presa ? 'font-semibold text-white' : ''}`}>{m.nome}</span>
              </div>
            ))}
          </div>
        </section>
      </aside>
    </div>
  );
}
