import { profiloAttivo } from '@/lib/scacchi/accesso';
import Palestra from '@/components/scacchi/Palestra';
import { leggiPalestra } from '@/lib/scacchi/palestra-db';

export const metadata = { title: 'Palestra · Scacchi' };
export const dynamic = 'force-dynamic';

export default async function PalestraPage() {
  const { pid, profilo } = await profiloAttivo();
  const { stato } = await leggiPalestra(pid);
  return <Palestra s={stato} nome={profilo.nome} />;
}
