import { profiloAttivo } from '@/lib/scacchi/accesso';
import FinaliLista from '@/components/scacchi/FinaliLista';
import { FINALI } from '@/lib/scacchi/finali';
import { progressiFinali } from '@/lib/scacchi/finali-db';

export const metadata = { title: 'Finali · Scacchi' };
export const dynamic = 'force-dynamic';

export default async function FinaliPage() {
  const { pid } = await profiloAttivo();
  return <FinaliLista finali={FINALI} progressi={await progressiFinali(pid)} />;
}
