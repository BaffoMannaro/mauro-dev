'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { Profilo } from '@/lib/scacchi/db';

const post = (body: object) =>
  fetch('/api/scacchi/profili', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(async (r) => ({ ok: r.ok, j: await r.json() }));

/** Solo Mauro: profili, link di accesso monouso e chiusura delle sessioni. */
export default function ProfiliScacchi({ profili, attivo }: { profili: Profilo[]; attivo: number }) {
  const router = useRouter();
  const [link, setLink] = useState<{ id: number; url: string; scade: string } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [nuovo, setNuovo] = useState({ nome: '', username: '', principiante: true });

  async function azione(body: object, ok: string) {
    const r = await post(body);
    setMsg(r.ok ? ok : r.j.error ?? 'Errore');
    router.refresh();
    return r;
  }

  return (
    <div className="mx-auto max-w-4xl space-y-4 p-3 text-sm text-[#c3c2c1] md:p-5">
      <div className="rounded-lg bg-[#262421] p-4">
        <h1 className="text-xl font-bold text-white">Profili</h1>
        <p className="mt-1">Ogni profilo ha le sue partite, statistiche, repertorio, puzzle, finali e missioni. Tu li vedi tutti; chi entra con il link vede solo il suo, mai il gestionale.</p>
      </div>
      {msg && <p className="rounded bg-[#3c3a37] px-3 py-2 text-white">{msg}</p>}

      {profili.map((p) => (
        <div key={p.id} className="rounded-lg bg-[#262421] p-4">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-bold text-white">{p.nome}</h2>
            {p.id === attivo && <span className="rounded bg-[#81b64c] px-2 py-0.5 text-xs font-bold text-white">in uso</span>}
            {p.principiante && <span className="rounded bg-[#3c3a37] px-2 py-0.5 text-xs">principiante</span>}
            <span className="ml-auto text-xs">chess.com: <b className="text-white">{p.username ?? '–'}</b></span>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            {p.id !== attivo && <button onClick={() => azione({ azione: 'usa', id: p.id }, `Ora lavori sul profilo ${p.nome}.`)} className="rounded bg-[#3c3a37] px-3 py-2 font-semibold text-white hover:bg-[#484644]">Usa questo profilo</button>}
            <button onClick={() => azione({ azione: 'modifica', id: p.id, principiante: !p.principiante }, p.principiante ? 'Modalità principiante tolta.' : 'Modalità principiante attivata.')} className="rounded bg-[#3c3a37] px-3 py-2 hover:bg-[#484644]">
              {p.principiante ? 'Togli modalità principiante' : 'Modalità principiante'}
            </button>
            {p.id !== 1 && (
              <>
                <button
                  onClick={async () => {
                    const r = await post({ azione: 'link', id: p.id });
                    if (r.ok) setLink({ id: p.id, url: r.j.link, scade: r.j.scade });
                    else setMsg(r.j.error ?? 'Errore');
                  }}
                  className="rounded bg-[#81b64c] px-3 py-2 font-bold text-white hover:bg-[#a3d160]"
                >
                  Crea link di accesso
                </button>
                <button onClick={() => confirm('Chiudere tutte le sessioni di questo profilo? Servirà un link nuovo per rientrare.') && azione({ azione: 'disconnetti', id: p.id }, `Sessioni di ${p.nome} chiuse.`)} className="rounded px-3 py-2 text-xs text-[#ffa459] hover:bg-[#3a2a28]">
                  Disconnetti i suoi dispositivi
                </button>
              </>
            )}
          </div>
          {link?.id === p.id && (
            <div className="mt-3 rounded border-l-4 border-[#81b64c] bg-[#2f3a2a] p-3">
              <p className="font-semibold text-white">Link personale per {p.nome}</p>
              <p className="mt-1 break-all font-mono text-xs text-[#e8e6e3]">{link.url}</p>
              <p className="mt-1 text-xs">Vale una volta sola, fino al {new Date(link.scade).toLocaleDateString('it-IT')}. Mandaglielo in privato; dopo il primo accesso resta collegata per 6 mesi su quel dispositivo.</p>
              <button onClick={() => navigator.clipboard?.writeText(link.url).then(() => setMsg('Link copiato.'), () => setMsg('Copia il link a mano.'))} className="mt-2 rounded bg-[#3c3a37] px-3 py-1.5 text-white">Copia</button>
            </div>
          )}
          <form
            className="mt-3 flex flex-wrap items-center gap-2"
            onSubmit={async (e) => {
              e.preventDefault();
              const u = String(new FormData(e.currentTarget).get('username') ?? '').trim();
              await azione({ azione: 'modifica', id: p.id, username: u || null }, 'Username aggiornato.');
            }}
          >
            <label className="text-xs" htmlFor={`u-${p.id}`}>Username chess.com</label>
            <input id={`u-${p.id}`} name="username" defaultValue={p.username ?? ''} className="rounded bg-[#3c3a37] px-2 py-1.5 text-white outline-none focus:ring-2 focus:ring-[#81b64c]" />
            <button className="rounded bg-[#3c3a37] px-3 py-1.5 text-white hover:bg-[#484644]">Salva</button>
          </form>
        </div>
      ))}

      <form
        className="rounded-lg bg-[#262421] p-4"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!nuovo.nome.trim()) return;
          const r = await azione({ azione: 'crea', nome: nuovo.nome, username: nuovo.username.trim() || null, principiante: nuovo.principiante }, `Profilo ${nuovo.nome} creato.`);
          if (r.ok) setNuovo({ nome: '', username: '', principiante: true });
        }}
      >
        <h2 className="mb-2 font-bold text-white">Nuovo profilo</h2>
        <div className="flex flex-wrap items-center gap-2">
          <input aria-label="Nome" placeholder="Nome" value={nuovo.nome} onChange={(e) => setNuovo({ ...nuovo, nome: e.target.value })} className="rounded bg-[#3c3a37] px-2 py-1.5 text-white outline-none focus:ring-2 focus:ring-[#81b64c]" />
          <input aria-label="Username chess.com" placeholder="Username chess.com" value={nuovo.username} onChange={(e) => setNuovo({ ...nuovo, username: e.target.value })} className="rounded bg-[#3c3a37] px-2 py-1.5 text-white outline-none focus:ring-2 focus:ring-[#81b64c]" />
          <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={nuovo.principiante} onChange={(e) => setNuovo({ ...nuovo, principiante: e.target.checked })} /> Principiante</label>
          <button className="rounded bg-[#81b64c] px-3 py-1.5 font-bold text-white">Crea</button>
        </div>
      </form>
    </div>
  );
}
