import { notFound } from 'next/navigation';
import { profiloAttivo } from '@/lib/scacchi/accesso';
import LezionePrincipi from '@/components/scacchi/LezionePrincipi';
import { LEZIONI_BASE } from '@/lib/scacchi/lezioni-base';

export const metadata = { title: 'Lezione · Palestra' };

export default async function LezioneBasePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const i = LEZIONI_BASE.findIndex((l) => l.id === id);
  if (i < 0) notFound();
  await profiloAttivo();
  const p = LEZIONI_BASE[i + 1];
  return <LezionePrincipi key={id} lezione={LEZIONI_BASE[i]} prossima={p ? { id: p.id, titolo: p.titolo } : null} />;
}
