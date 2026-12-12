import sql from '@/lib/db';
import AbbonamentiDashboard from '@/components/AbbonamentiDashboard';
import type { ComponentProps } from 'react';

type Props = ComponentProps<typeof AbbonamentiDashboard>;

export const metadata = { title: 'Abbonamenti' };

export default async function AbbonamentiPage() {
  const abbonamenti = await sql`SELECT * FROM abbonamenti ORDER BY created_at DESC`;
  return <AbbonamentiDashboard abbonamenti={abbonamenti as Props['abbonamenti']} />;
}
