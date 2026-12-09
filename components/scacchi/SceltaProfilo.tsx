'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';

/** Solo per Mauro: cambia il profilo su cui lavora tutta l'area Scacchi. */
export default function SceltaProfilo({ profili, attivo }: { profili: { id: number; nome: string }[]; attivo: number }) {
  const router = useRouter();
  async function usa(id: number) {
    await fetch('/api/scacchi/profili', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ azione: 'usa', id }) });
    router.refresh();
  }
  return (
    <div className="flex shrink-0 items-center gap-2 px-3 text-xs text-[#8b8987]">
      <span className="hidden sm:inline">Profilo</span>
      <select value={attivo} onChange={(e) => usa(Number(e.target.value))} className="rounded bg-[#3c3a37] px-2 py-1 text-[#e8e6e3]">
        {profili.map((p) => <option key={p.id} value={p.id}>{p.nome}</option>)}
      </select>
      <Link href="/scacchi/profili" className="rounded px-2 py-1 hover:bg-[#3c3a37] hover:text-white">Gestisci</Link>
    </div>
  );
}
