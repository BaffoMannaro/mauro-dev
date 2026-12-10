'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef } from 'react';

const VOCI = [
  { href: '/scacchi/palestra', label: 'Palestra' },
  { href: '/scacchi', label: 'Partite' },
  { href: '/scacchi/gioca', label: 'Gioca' },
  { href: '/scacchi/aperture', label: 'Repertorio' },
  { href: '/scacchi/puzzle', label: 'Puzzle' },
  { href: '/scacchi/finali', label: 'Finali' },
  { href: '/scacchi/statistiche', label: 'Statistiche' },
  { href: '/scacchi/coach', label: 'Coach' },
];

const PRINCIPIANTE = ['/scacchi/palestra', '/scacchi/gioca', '/scacchi/aperture', '/scacchi/finali', '/scacchi', '/scacchi/puzzle', '/scacchi/statistiche', '/scacchi/coach'];

export default function SottoMenu({ principiante = false }: { principiante?: boolean }) {
  const p = (usePathname() ?? '').replace(/^\/preventivi/, '');
  // Per chi comincia la Palestra viene prima; per gli altri resta in fondo, dopo il Coach.
  const voci = principiante
    ? PRINCIPIANTE.map((h) => VOCI.find((v) => v.href === h)!)
    : [...VOCI.filter((v) => v.href !== '/scacchi/palestra'), VOCI[0]];
  const attiva = (h: string) => (h === '/scacchi' ? p === '/scacchi' || p.startsWith('/scacchi/partita') : p.startsWith(h));
  // Da telefono le ultime voci restano fuori schermo: si scorre il menu (solo lui) fino alla voce attiva.
  const nav = useRef<HTMLElement>(null);
  useEffect(() => {
    const box = nav.current;
    const el = box?.querySelector<HTMLElement>('[aria-current="page"]');
    if (box && el && (el.offsetLeft < box.scrollLeft || el.offsetLeft + el.offsetWidth > box.scrollLeft + box.clientWidth)) {
      box.scrollLeft = el.offsetLeft - 12;
    }
  }, [p]);
  return (
    <nav ref={nav} className="relative flex gap-1 overflow-x-auto px-3 md:px-5">
      {voci.map((v) => (
        <Link
          key={v.href}
          href={v.href}
          aria-current={attiva(v.href) ? 'page' : undefined}
          className={`whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-semibold ${attiva(v.href) ? 'border-[#81b64c] text-white' : 'border-transparent text-[#8b8987] hover:text-white'}`}
        >
          {v.label}
        </Link>
      ))}
    </nav>
  );
}
