import { redirect } from 'next/navigation';
import ProfiliScacchi from '@/components/scacchi/ProfiliScacchi';
import { profiloAttivo } from '@/lib/scacchi/accesso';
import { listaProfili } from '@/lib/scacchi/db';

export const metadata = { title: 'Profili · Scacchi' };
export const dynamic = 'force-dynamic';

export default async function ProfiliPage() {
  const g = await profiloAttivo();
  if (g.ruolo !== 'admin') redirect('/scacchi');
  return <ProfiliScacchi profili={await listaProfili()} attivo={g.pid} />;
}
