import { redirect } from 'next/navigation';
import SottoMenu from '@/components/scacchi/SottoMenu';
import { TemaScacchi } from '@/components/scacchi/TemaScacchi';
import TopNav from '@/components/TopNav';
import IntestazioneGiocatore from '@/components/scacchi/IntestazioneGiocatore';
import SceltaProfilo from '@/components/scacchi/SceltaProfilo';
import { auth } from '@/lib/auth';
import { chiGioca } from '@/lib/scacchi/accesso';
import { listaProfili } from '@/lib/scacchi/db';

export const dynamic = 'force-dynamic';

// Area Scacchi: tema scuro dedicato. Mauro (admin) vede la barra del gestionale e sceglie il profilo;
// un giocatore vede solo la sua area, senza nessun collegamento al gestionale.
export default async function ScacchiLayout({ children }: { children: React.ReactNode }) {
  const { g } = await chiGioca();
  if (!g) redirect('/scacchi/accesso');
  const admin = g.ruolo === 'admin';
  const session = admin ? await auth() : null;
  const profili = admin ? await listaProfili() : [];
  return (
    <TemaScacchi pezzi={g.profilo.pezzi}>
      {admin && session ? <TopNav session={session} /> : <IntestazioneGiocatore nome={g.profilo.nome} />}
      <div className="min-h-[calc(100vh-3.5rem)] bg-[#312e2b] text-[#e8e6e3]">
        <div className="flex items-center border-b border-[#3c3a37] bg-[#262421]">
          <div className="min-w-0 flex-1"><SottoMenu principiante={g.profilo.principiante} /></div>
          {admin && <SceltaProfilo profili={profili.map((p) => ({ id: p.id, nome: p.nome }))} attivo={g.pid} />}
        </div>
        {children}
      </div>
    </TemaScacchi>
  );
}
