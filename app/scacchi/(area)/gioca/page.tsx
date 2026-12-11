import Gioca from '@/components/scacchi/Gioca';
import { profiloAttivo } from '@/lib/scacchi/accesso';
import { BOT } from '@/lib/scacchi/livelli-bot';

export const metadata = { title: 'Gioca · Scacchi' };

export default async function GiocaPage({ searchParams }: { searchParams: Promise<{ elo?: string }> }) {
  const { profilo } = await profiloAttivo();
  // Dal percorso arriva ?elo=200: si preseleziona quel bot. Altrimenti chi comincia parte dal più debole.
  const richiesto = Number((await searchParams).elo);
  const elo = BOT.some((b) => b.elo === richiesto) ? richiesto : profilo.principiante ? 200 : 1200;
  return <Gioca nome={profilo.nome} eloIniziale={elo} principiante={profilo.principiante} />;
}
