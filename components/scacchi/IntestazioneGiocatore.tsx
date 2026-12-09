'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';

/** Intestazione per chi entra con il link personale: niente gestionale, solo scacchi e l'uscita. */
export default function IntestazioneGiocatore({ nome }: { nome: string }) {
  const router = useRouter();
  async function esci() {
    await fetch('/api/scacchi/esci', { method: 'POST' });
    router.push('/scacchi/accesso');
  }
  return (
    <header className="flex h-14 items-center gap-3 border-b border-[#3c3a37] bg-[#262421] px-4 text-[#e8e6e3]">
      <Link href="/scacchi" className="flex items-center gap-2 font-bold text-white">
        <span className="text-2xl">♞</span> Scacchi
      </Link>
      <span className="ml-auto text-sm text-[#c3c2c1]">Ciao, {nome}</span>
      <button onClick={esci} className="rounded px-2 py-1 text-xs text-[#8b8987] hover:bg-[#3c3a37] hover:text-white">Esci</button>
    </header>
  );
}
