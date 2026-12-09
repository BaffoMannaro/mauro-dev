import Gioca from '@/components/scacchi/Gioca';
import { profiloAttivo } from '@/lib/scacchi/accesso';

export const metadata = { title: 'Gioca · Scacchi' };

export default async function GiocaPage() {
  const { profilo } = await profiloAttivo();
  // Chi comincia parte dal bot più debole.
  return <Gioca nome={profilo.nome} eloIniziale={profilo.principiante ? 200 : 1200} />;
}
