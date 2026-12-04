import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import type { ComponentProps } from 'react';
import PreventivoCliente from '@/components/PreventivoCliente';
import { isScaduto, scadenzaEffettiva } from '@/lib/scadenza';
import { preventivoDelLink } from '@/lib/stato-preventivo';

type PropsPreventivo = ComponentProps<typeof PreventivoCliente>['preventivo'];

export async function generateMetadata({
  params,
}: {
  params: Promise<{ token: string }>;
}): Promise<Metadata> {
  const { token } = await params;
  const p = await preventivoDelLink(token);
  return {
    title: p ? `${p.oggetto} · ${p.cliente_nome}` : 'Preventivo',
    robots: 'noindex, nofollow',
  };
}

const isoOggi = (v: unknown) => (v instanceof Date ? v.toISOString() : v == null ? '' : String(v));

export default async function PreventivoPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ theme?: string; pdf?: string }>;
}) {
  const { token } = await params;
  const q = await searchParams;
  // Token inesistente, oppure preventivo chiuso da più di 30 giorni: la pagina non c'è.
  const p = await preventivoDelLink(token);
  if (!p) notFound();

  // Al browser arrivano solo i campi che la pagina mostra: niente firmatario, IP, browser,
  // esito delle email, scheda cliente o vecchie richieste.
  const preventivo: PropsPreventivo = {
    id: p.id,
    token: p.token,
    cliente_nome: p.cliente_nome,
    cliente_azienda: p.cliente_azienda ?? null,
    cliente_email: p.cliente_email,
    oggetto: p.oggetto,
    voci: p.voci ?? [],
    note: p.note ?? null,
    scadenza: scadenzaEffettiva(p),
    totale: Number(p.totale),
    iva: p.iva !== false,
    stato: p.stato,
    created_at: isoOggi(p.created_at),
    meta: p.meta ?? undefined,
  };

  return (
    <PreventivoCliente
      preventivo={preventivo}
      scadutoAlServer={p.stato === 'inviato' && isScaduto(p)}
      // Il PDF (e ?theme=light) si genera sempre con il tema chiaro, deciso dal server:
      // non dipende dallo script del tema nel browser.
      temaChiaro={q.theme === 'light' || q.pdf !== undefined}
      pdf={q.pdf !== undefined}
    />
  );
}
