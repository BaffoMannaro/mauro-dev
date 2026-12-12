import type { Metadata } from 'next';
import { Noto_Sans } from 'next/font/google';
import './globals.css';

const notoSans = Noto_Sans({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
});

export const metadata: Metadata = {
  title: {
    default: 'maurodev.it',
    template: '%s — maurodev.it',
  },
  description: 'Mauro Altamura — Sviluppatore Web',
  robots: 'noindex, nofollow',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    // suppressHydrationWarning: lo script del tema qui sotto imposta data-theme su <html> prima
    // dell'idratazione. Vale solo per gli attributi di <html>, non per i figli.
    <html lang="it" data-scroll-behavior="smooth" suppressHydrationWarning>
      <head>
        {/* Anti-flash: apply stored theme before first paint */}
        <script dangerouslySetInnerHTML={{ __html: `(function(){try{var q=new URLSearchParams(window.location.search).get('theme');if(q==='light'){document.documentElement.setAttribute('data-theme','light');return;}if(q==='dark'){return;}var t=localStorage.getItem('theme');if(t==='light'){document.documentElement.setAttribute('data-theme','light');}else if(!t){if(window.matchMedia&&window.matchMedia('(prefers-color-scheme: light)').matches){document.documentElement.setAttribute('data-theme','light');}}}catch(e){}})();` }} />
      </head>
      <body className={notoSans.className}>{children}</body>
    </html>
  );
}
