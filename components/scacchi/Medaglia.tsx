// Medaglia disegnata in SVG: oro se presa, grigia se ancora da prendere. Simbolo: un pezzo degli scacchi.
const SIMBOLO: Record<string, string> = {
  'primo-passo': '♙', 'primo-matto': '♚', 'prima-lezione': '♗', 'tutte-lezioni': '♗', 'prima-sfida': '♘', settimana: '♖',
  cinquanta: '♕', livello: '♖', finale: '♔', vittoria: '♛', 'tutti-livelli': '♔', 'prima-tappa': '♙', 'meta-percorso': '♗', percorso: '♔',
};

export default function Medaglia({ id, presa, size = 56 }: { id: string; presa: boolean; size?: number }) {
  const [a, b, nastro] = presa ? ['#f6d36b', '#c8962e', '#81b64c'] : ['#5a5856', '#3c3a37', '#4a4846'];
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden>
      <defs>
        <linearGradient id={`m-${id}-${presa}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor={a} />
          <stop offset="1" stopColor={b} />
        </linearGradient>
      </defs>
      <path d="M20 2 L30 22 L24 26 L14 6 Z" fill={nastro} />
      <path d="M44 2 L34 22 L40 26 L50 6 Z" fill={nastro} opacity="0.8" />
      <circle cx="32" cy="40" r="20" fill={`url(#m-${id}-${presa})`} stroke={presa ? '#8a6a1f' : '#2b2927'} strokeWidth="2" />
      <circle cx="32" cy="40" r="15" fill="none" stroke={presa ? '#fff3c4' : '#6a6866'} strokeWidth="1" opacity="0.7" />
      <text x="32" y="48" textAnchor="middle" fontSize="22" fill={presa ? '#5a3f0a' : '#2b2927'}>{SIMBOLO[id] ?? '♙'}</text>
    </svg>
  );
}
