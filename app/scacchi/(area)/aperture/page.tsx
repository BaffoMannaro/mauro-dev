import { profiloAttivo } from '@/lib/scacchi/accesso';
import Aperture from '@/components/scacchi/Aperture';
import { REPERTORIO } from '@/lib/scacchi/repertorio';
import { statoDrill } from '@/lib/scacchi/missioni';

export const metadata = { title: 'Repertorio · Scacchi' };
export const dynamic = 'force-dynamic';

export default async function AperturePage() {
  const { pid, profilo } = await profiloAttivo();
  const linee = profilo.repertorio ? REPERTORIO.filter((l) => profilo.repertorio!.includes(l.id)) : REPERTORIO;
  return <Aperture linee={linee} drill={await statoDrill(pid)} />;
}
