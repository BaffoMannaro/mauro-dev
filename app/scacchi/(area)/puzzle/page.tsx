import { profiloAttivo } from '@/lib/scacchi/accesso';
import PuzzleScacchi from '@/components/scacchi/PuzzleScacchi';
import { puzzleDaFare, riepilogoPuzzle, sincronizzaPuzzle } from '@/lib/scacchi/puzzle';

export const metadata = { title: 'Puzzle · Scacchi' };
export const dynamic = 'force-dynamic';

export default async function PuzzlePage() {
  const { pid } = await profiloAttivo();
  await sincronizzaPuzzle(pid);
  const [puzzle, riepilogo] = await Promise.all([puzzleDaFare(pid, 20), riepilogoPuzzle(pid)]);
  return <PuzzleScacchi puzzle={puzzle} riepilogo={riepilogo} />;
}
