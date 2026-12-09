import { notFound, redirect } from 'next/navigation';
import { profiloAttivo } from '@/lib/scacchi/accesso';
import EserciziPalestra from '@/components/scacchi/EserciziPalestra';
import { LIVELLI } from '@/lib/scacchi/palestra';
import { leggiPalestra } from '@/lib/scacchi/palestra-db';

export const metadata = { title: 'Esercizi · Palestra' };
export const dynamic = 'force-dynamic';

export default async function LivelloPage({ params }: { params: Promise<{ livello: string }> }) {
  const { livello } = await params;
  const l = LIVELLI.find((x) => x.id === livello);
  if (!l) notFound();
  const { pid } = await profiloAttivo();
  const { stato } = await leggiPalestra(pid);
  if (!stato.livelli.find((x) => x.id === l.id)?.sbloccato) redirect('/scacchi/palestra');
  const { esercizi } = await leggiPalestra(pid, l.id);
  return <EserciziPalestra key={esercizi.map((e) => e.id).join()} livello={l.id} nome={l.nome} spiega={l.spiega} esercizi={esercizi} />;
}
