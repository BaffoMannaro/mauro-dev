'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { calcFinanza } from '@/lib/preventivo-finance';
import { FONTI } from '@/lib/fonti';
import { euro, euroCent } from '@/lib/formato';
import PagamentiFattura from './PagamentiFattura';
import CanoneAdmin, { type DatiCanoneAdmin } from './CanoneAdmin';

interface Cliente {
  id: number;
  nome: string;
  azienda: string | null;
  email: string | null;
  telefono: string | null;
  piva: string | null;
  codice_fiscale: string | null;
  indirizzo: string | null;
  pec: string | null;
  codice_sdi: string | null;
  fonte: string | null;
  note: string | null;
  data_inizio: string | null;
  created_at: string;
  portale_attivo?: boolean;
  ultimo_accesso_portale?: string | null;
}

interface Fattura {
  id: number;
  numero: string | null;
  importo: number | string | null;
  data: string | null;
  /** Derivato dai pagamenti: da_pagare, parziale, pagata. */
  stato: string;
  pagata_il?: string | null;
  pagamenti?: { importo_cent: number }[];
  pdf_url: string | null;
  note: string | null;
  created_at: string;
}

const residuoFattura = (f: Fattura) =>
  Math.max(0, (Number(f.importo) || 0) - (f.pagamenti ?? []).reduce((s, p) => s + p.importo_cent, 0) / 100);

interface Prev {
  id: number;
  token: string;
  oggetto: string;
  totale: number | string;
  stato: string;
  tranches_stato: { percentuale: number; pagato: boolean }[] | null;
  lavoro_inizio: string | null;
  lavoro_fine: string | null;
  accettato_at: string | null;
  created_at: string;
}

interface PrevLibero {
  id: number;
  oggetto: string;
  cliente_nome: string;
  cliente_email: string | null;
  totale: number | string;
  stato: string;
  created_at: string;
}

interface Societa {
  id: number;
  denominazione: string;
  piva: string | null;
  codice_fiscale: string | null;
  indirizzo: string | null;
  localita: string | null;
  codice_destinatario: string | null;
  pec: string | null;
  dati_al: string | null;
  fatture: number;
  fatturato: number;
}

interface AltroCliente {
  id: number;
  nome: string;
  azienda: string | null;
  email: string | null;
}

const fmt = euroCent;
const fmtData = (d: string | null) => (d ? new Date(d).toLocaleDateString('it-IT') : '—');

const STATO: Record<string, { label: string; cls: string }> = {
  inviato:     { label: 'Inviato',     cls: 'text-blue-400 border-blue-800/60 bg-blue-950/30' },
  accettato:   { label: 'Accettato',   cls: 'text-green-400 border-green-800/60 bg-green-950/30' },
  rifiutato:   { label: 'Rifiutato',   cls: 'text-red-400 border-red-950/50 bg-red-950/30' },
  archiviato:  { label: 'Archiviato',  cls: 'text-muted border-edge bg-surface2' },
};

const inputCls =
  'w-full bg-bg border border-edge rounded-lg px-3 py-2 text-sm text-text placeholder-dim focus:outline-none focus:border-slate';

/** Una voce dell'anagrafica; niente se il dato manca. */
function Anagrafica({ label, value }: { label: string; value: string | null }) {
  return value ? (
    <div>
      <p className="text-dim text-xs">{label}</p>
      <p className="text-text text-sm">{value}</p>
    </div>
  ) : null;
}

export default function ClienteDettaglio({
  cliente,
  preventivi,
  nonAssociati,
  altriClienti,
  fatture,
  societa = [],
  canone,
}: {
  canone?: DatiCanoneAdmin;
  cliente: Cliente;
  preventivi: Prev[];
  nonAssociati: PrevLibero[];
  altriClienti: AltroCliente[];
  fatture: Fattura[];
  societa?: Societa[];
}) {
  const router = useRouter();
  const [showEdit, setShowEdit] = useState(false);
  const [showAssoc, setShowAssoc] = useState(false);
  const [showMerge, setShowMerge] = useState(false);
  const [mergeErr, setMergeErr] = useState('');
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);

  // Portale cliente
  const [magicLink, setMagicLink] = useState('');
  const [invLoading, setInvLoading] = useState(false);
  const [copied, setCopied] = useState(false);

  // Fatture
  const [showFattura, setShowFattura] = useState(false);
  const [fattForm, setFattForm] = useState({
    numero: '', importo: '', data: '', stato: 'da_pagare', pagata_il: '', pdf_url: '', note: '',
  });
  const [fattLoading, setFattLoading] = useState(false);
  const setFatt = <K extends keyof typeof fattForm>(k: K, v: (typeof fattForm)[K]) => setFattForm((f) => ({ ...f, [k]: v }));

  const invita = async () => {
    setInvLoading(true);
    setCopied(false);
    try {
      const res = await fetch(`/api/clienti/${cliente.id}/invita`, { method: 'POST' });
      const j = await res.json().catch(() => ({}));
      if (res.ok && j.url) setMagicLink(j.url);
    } finally {
      setInvLoading(false);
    }
  };

  const copiaLink = async () => {
    try {
      await navigator.clipboard.writeText(magicLink);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {}
  };

  const aggiungiFattura = async () => {
    setFattLoading(true);
    const res = await fetch(`/api/clienti/${cliente.id}/fatture`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // L'importo del modulo è un testo: alla rotta va un numero (o niente se vuoto).
      body: JSON.stringify({ ...fattForm, importo: fattForm.importo === '' ? null : Number(String(fattForm.importo).replace(',', '.')) }),
    });
    setFattLoading(false);
    if (res.ok) {
      setShowFattura(false);
      setFattForm({ numero: '', importo: '', data: '', stato: 'da_pagare', pagata_il: '', pdf_url: '', note: '' });
      router.refresh();
    }
  };

  // Fattura di cui gestire i pagamenti (anche parziali) nella finestra.
  const [daConfermare, setDaConfermare] = useState<Fattura | null>(null);

  const eliminaFattura = async (fatturaId: number) => {
    if (!confirm('Eliminare questa fattura?')) return;
    setBusyId(fatturaId);
    const res = await fetch(`/api/clienti/${cliente.id}/fatture`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fattura_id: fatturaId }),
    });
    setBusyId(null);
    if (res.ok) router.refresh();
  };
  const [form, setForm] = useState({
    nome: cliente.nome ?? '',
    azienda: cliente.azienda ?? '',
    email: cliente.email ?? '',
    telefono: cliente.telefono ?? '',
    piva: cliente.piva ?? '',
    codice_fiscale: cliente.codice_fiscale ?? '',
    indirizzo: cliente.indirizzo ?? '',
    pec: cliente.pec ?? '',
    codice_sdi: cliente.codice_sdi ?? '',
    note: cliente.note ?? '',
    data_inizio: cliente.data_inizio ? new Date(cliente.data_inizio).toISOString().slice(0, 10) : '',
  });
  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => setForm((f) => ({ ...f, [k]: v }));

  const finanza = calcFinanza(preventivi);
  const accettati = preventivi.filter((p) => p.stato === 'accettato' || p.stato === 'archiviato');
  const inCorso = accettati.filter((p) => !p.lavoro_fine);
  const completati = accettati.filter((p) => p.lavoro_fine);

  const salvaAnagrafica = async () => {
    setLoading(true);
    const res = await fetch(`/api/clienti/${cliente.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(form),
    });
    setLoading(false);
    if (res.ok) {
      setShowEdit(false);
      router.refresh();
    }
  };

  const collega = async (pid: number) => {
    setBusyId(pid);
    const res = await fetch(`/api/clienti/${cliente.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ link_ids: [pid] }),
    });
    setBusyId(null);
    if (res.ok) router.refresh();
  };

  const scollega = async (pid: number) => {
    if (!confirm('Scollegare questo preventivo dal cliente?')) return;
    setBusyId(pid);
    const res = await fetch(`/api/clienti/${cliente.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ unlink_ids: [pid] }),
    });
    setBusyId(null);
    if (res.ok) router.refresh();
  };

  const cambiaFonte = async (fonte: string) => {
    const res = await fetch(`/api/clienti/${cliente.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fonte }),
    });
    if (res.ok) router.refresh();
  };

  const elimina = async () => {
    if (!confirm('Eliminare questo cliente? I preventivi collegati verranno scollegati ma non eliminati.')) return;
    const res = await fetch(`/api/clienti/${cliente.id}`, { method: 'DELETE' });
    if (res.ok) router.push('/clienti');
  };

  const unisci = async (sourceId: number) => {
    setBusyId(sourceId);
    setMergeErr('');
    try {
      const res = await fetch(`/api/clienti/${cliente.id}/merge`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source_id: sourceId }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.error || 'Errore durante l\'unione');
      }
      setShowMerge(false);
      router.refresh();
    } catch (e) {
      setMergeErr((e as Error).message || 'Errore durante l\'unione');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="min-h-screen text-text">
      {/* Header */}
      <header className="border-b border-edge px-4 py-4 sm:px-6 sm:py-5">
        <Link href="/clienti" className="text-dim hover:text-text text-sm transition-colors">← Clienti</Link>
        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 mt-2">
          <div className="min-w-0">
            <h1 className="titolo-pagina">{cliente.nome}</h1>
            {cliente.azienda && cliente.azienda !== cliente.nome && (
              <p className="text-muted text-sm">{cliente.azienda}</p>
            )}
            <p className="text-dim text-xs mt-1">Cliente dal {fmtData(cliente.data_inizio)}</p>
          </div>
          <div className="flex flex-wrap gap-2 shrink-0 items-center">
            <select
              value={cliente.fonte ?? ''}
              onChange={(e) => cambiaFonte(e.target.value)}
              title="Fonte del cliente (interna, non visibile nei preventivi)"
              aria-label="Fonte del cliente"
              className={`max-sm:w-full text-xs px-2 py-1.5 bg-surface2 border rounded-lg focus:outline-none cursor-pointer ${cliente.fonte ? 'border-edge text-muted' : 'border-amber-400/50 text-amber-400'}`}
            >
              <option value="">Fonte: da assegnare</option>
              {FONTI.map((f) => <option key={f.id} value={f.id}>Fonte: {f.label}</option>)}
            </select>
            <button onClick={() => setShowEdit(true)} className="max-sm:flex-1 text-xs px-3 py-1.5 bg-surface2 hover:bg-slate text-muted hover:text-text rounded-lg transition-colors">Modifica</button>
            <button onClick={() => { setMergeErr(''); setShowMerge(true); }} className="max-sm:flex-1 text-xs px-3 py-1.5 bg-surface2 hover:bg-slate text-muted hover:text-text rounded-lg transition-colors">Unisci</button>
            <button onClick={elimina} className="max-sm:flex-1 text-xs px-3 py-1.5 bg-surface2 hover:bg-red-950/50 text-red-400 rounded-lg transition-colors">Elimina</button>
          </div>
        </div>
      </header>

      <div className="corpo max-w-5xl">
        {/* Recap importi */}
        <div className="kpi-griglia sm:grid-cols-3">
          {[
            { label: 'TOTALE', value: euro(finanza.totale), color: 'text-text' },
            { label: 'RICEVUTI', value: euro(finanza.ricevuto), color: 'text-green-400' },
            { label: 'DA RICEVERE', value: euro(finanza.daDare), color: 'text-amber-400' },
          ].map((k) => (
            <div key={k.label} className="kpi">
              <p className="kpi-etichetta">{k.label}</p>
              <p className={`kpi-valore ${k.color}`}>{k.value}</p>
            </div>
          ))}
        </div>

        {/* Anagrafica */}
        <section className="scheda">
          <h2 className="text-text font-semibold text-sm mb-4">Anagrafica</h2>
          <div className="grid grid-cols-1 min-[420px]:grid-cols-2 md:grid-cols-3 gap-3 sm:gap-4 [&_p]:break-words">
            <Anagrafica label="Email" value={cliente.email} />
            <Anagrafica label="Telefono" value={cliente.telefono} />
            <Anagrafica label="P. IVA" value={cliente.piva} />
            <Anagrafica label="Codice fiscale" value={cliente.codice_fiscale} />
            <Anagrafica label="Indirizzo" value={cliente.indirizzo} />
            <Anagrafica label="PEC" value={cliente.pec} />
            <Anagrafica label="Codice SDI" value={cliente.codice_sdi} />
            <Anagrafica label="Note" value={cliente.note} />
          </div>
          {!cliente.email && !cliente.piva && !cliente.telefono && !cliente.indirizzo && (
            <p className="text-dim text-sm">Nessun dato anagrafico. Clicca &quot;Modifica&quot; per aggiungerne.</p>
          )}
        </section>

        {/* Società / dati fiscali (dalle fatture: fonte di verità) */}
        {societa.length > 0 && (
          <section className="scheda">
            <h2 className="text-text font-semibold text-sm mb-1">Società / dati fiscali <span className="text-dim font-normal">({societa.length})</span></h2>
            <p className="text-dim text-xs mb-4">Aggiornati automaticamente dall’ultima fattura di ciascuna società.</p>
            <div className="flex flex-col gap-2">
              {societa.map((s) => (
                <div key={s.id} className="bg-surface2 rounded-lg px-4 py-3 flex items-start justify-between gap-4">
                  <div className="min-w-0">
                    <p className="text-text text-sm font-medium">{s.denominazione}</p>
                    <p className="text-muted text-xs mt-0.5">
                      {[s.piva && `P.IVA ${s.piva}`, s.codice_fiscale && s.codice_fiscale !== s.piva?.slice(2) && `C.F. ${s.codice_fiscale}`].filter(Boolean).join(' · ')}
                    </p>
                    {(s.indirizzo || s.localita) && <p className="text-dim text-xs">{[s.indirizzo, s.localita].filter(Boolean).join(', ')}</p>}
                    {(s.codice_destinatario || s.pec) && (
                      <p className="text-dim text-xs">{[s.codice_destinatario && `SDI ${s.codice_destinatario}`, s.pec && `PEC ${s.pec}`].filter(Boolean).join(' · ')}</p>
                    )}
                  </div>
                  <div className="text-right shrink-0">
                    <p className="text-text text-sm font-semibold tabular-nums">{euro(s.fatturato)}</p>
                    <p className="text-dim text-xs">{s.fatture} {s.fatture === 1 ? 'fattura' : 'fatture'}</p>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Preventivi */}
        <section className="scheda">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-text font-semibold text-sm">Preventivi <span className="text-dim font-normal">({preventivi.length})</span></h2>
            <button onClick={() => setShowAssoc(true)} className="text-xs px-3 py-1.5 bg-surface2 hover:bg-slate text-muted hover:text-text rounded-lg transition-colors">+ Collega preventivo</button>
          </div>
          {preventivi.length === 0 ? (
            <p className="text-dim text-sm">Nessun preventivo collegato.</p>
          ) : (
            <div className="flex flex-col gap-2">
              {preventivi.map((p) => {
                const st = STATO[p.stato] ?? { label: p.stato, cls: 'text-muted border-edge bg-surface2' };
                return (
                  <div key={p.id} className="flex items-center justify-between gap-3 bg-surface2 rounded-xl px-4 py-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className={`text-xs px-2 py-0.5 rounded-full border ${st.cls}`}>{st.label}</span>
                        <p className="text-text text-sm font-medium truncate">{p.oggetto}</p>
                      </div>
                      <p className="text-dim text-xs mt-1">{fmt(Number(p.totale))} · {fmtData(p.accettato_at || p.created_at)}</p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <a href={`/p/${p.token}`} target="_blank" rel="noreferrer" className="text-xs px-3 py-1.5 bg-surface hover:bg-slate text-muted hover:text-text rounded-lg transition-colors border border-edge">Apri</a>
                      <button onClick={() => scollega(p.id)} disabled={busyId === p.id} className="text-xs px-2 py-1.5 text-dim hover:text-red-400 transition-colors disabled:opacity-30" title="Scollega">✕</button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Lavori */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <section className="scheda">
            <h2 className="text-text font-semibold text-sm mb-3">In corso <span className="text-dim font-normal">({inCorso.length})</span></h2>
            {inCorso.length === 0 ? (
              <p className="text-dim text-sm">Nessun lavoro in corso.</p>
            ) : (
              <div className="flex flex-col gap-2">
                {inCorso.map((p) => (
                  <div key={p.id} className="bg-surface2 rounded-lg px-3 py-2">
                    <p className="text-text text-sm truncate">{p.oggetto}</p>
                    <p className="text-dim text-xs mt-0.5">{p.lavoro_inizio ? `Iniziato il ${fmtData(p.lavoro_inizio)}` : 'Non ancora iniziato'}</p>
                  </div>
                ))}
              </div>
            )}
          </section>
          <section className="scheda">
            <h2 className="text-text font-semibold text-sm mb-3">Completati <span className="text-dim font-normal">({completati.length})</span></h2>
            {completati.length === 0 ? (
              <p className="text-dim text-sm">Nessun lavoro completato.</p>
            ) : (
              <div className="flex flex-col gap-2">
                {completati.map((p) => (
                  <div key={p.id} className="bg-surface2 rounded-lg px-3 py-2">
                    <p className="text-text text-sm truncate">{p.oggetto}</p>
                    <p className="text-dim text-xs mt-0.5">Completato il {fmtData(p.lavoro_fine)}</p>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        {/* Canone ore */}
        {canone && <CanoneAdmin clienteId={cliente.id} dati={canone} />}

        {/* Portale cliente */}
        <section className="scheda">
          <div className="flex items-center justify-between gap-3 mb-2">
            <h2 className="text-text font-semibold text-sm">Portale cliente</h2>
            {cliente.portale_attivo && (
              <span className="text-xs px-2 py-0.5 rounded-full border text-green-400 border-green-800/60 bg-green-950/30">Attivo</span>
            )}
          </div>
          <p className="text-dim text-xs mb-4">
            Genera un link di accesso personale da inviare al cliente (via email, WhatsApp…).
            Con quel link entra nella sua area riservata su <span className="text-muted">area.maurodev.it</span>, senza password.
            {cliente.ultimo_accesso_portale && (
              <> Ultimo accesso: {fmtData(cliente.ultimo_accesso_portale)}.</>
            )}
          </p>
          {magicLink ? (
            <div className="flex flex-col gap-2">
              <div className="flex items-center gap-2">
                <input
                  readOnly
                  value={magicLink}
                  onFocus={(e) => e.target.select()}
                  className="flex-1 bg-bg border border-edge rounded-lg px-3 py-2 text-xs text-muted font-mono"
                />
                <button onClick={copiaLink} className="shrink-0 text-xs px-3 py-2 bg-accent text-on-accent font-semibold rounded-lg hover:bg-accent/90 transition-colors">
                  {copied ? 'Copiato ✓' : 'Copia'}
                </button>
              </div>
              <p className="text-dim text-xs">Il link resta valido 7 giorni. Puoi rigenerarne uno nuovo quando vuoi.</p>
              <button onClick={invita} disabled={invLoading} className="self-start text-xs text-dim hover:text-text transition-colors disabled:opacity-40">
                {invLoading ? 'Genero…' : '↻ Genera nuovo link'}
              </button>
            </div>
          ) : (
            <button onClick={invita} disabled={invLoading} className="text-xs px-3 py-1.5 bg-surface2 hover:bg-slate text-muted hover:text-text rounded-lg transition-colors disabled:opacity-40">
              {invLoading ? 'Genero…' : cliente.portale_attivo ? 'Genera nuovo link di accesso' : 'Invita al portale'}
            </button>
          )}
        </section>

        {/* Fatture */}
        <section className="scheda">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-text font-semibold text-sm">Fatture <span className="text-dim font-normal">({fatture.length})</span></h2>
            <button onClick={() => setShowFattura((v) => !v)} className="text-xs px-3 py-1.5 bg-surface2 hover:bg-slate text-muted hover:text-text rounded-lg transition-colors">
              {showFattura ? 'Annulla' : '+ Aggiungi fattura'}
            </button>
          </div>

          {showFattura && (
            <div className="bg-surface2 rounded-xl p-4 mb-4 flex flex-col gap-3">
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                <div>
                  <label className="text-dim text-xs font-medium block mb-1">NUMERO</label>
                  <input type="text" value={fattForm.numero} onChange={(e) => setFatt('numero', e.target.value)} className={inputCls} />
                </div>
                <div>
                  <label className="text-dim text-xs font-medium block mb-1">IMPORTO €</label>
                  <input type="number" step="0.01" value={fattForm.importo} onChange={(e) => setFatt('importo', e.target.value)} className={inputCls} />
                </div>
                <div>
                  <label className="text-dim text-xs font-medium block mb-1">DATA</label>
                  <input type="date" value={fattForm.data} onChange={(e) => setFatt('data', e.target.value)} className={inputCls} />
                </div>
                <div>
                  <label className="text-dim text-xs font-medium block mb-1">STATO</label>
                  <select value={fattForm.stato} onChange={(e) => setFatt('stato', e.target.value)} className={inputCls}>
                    <option value="da_pagare">Da pagare</option>
                    <option value="pagata">Pagata</option>
                  </select>
                </div>
              </div>
              {fattForm.stato === 'pagata' && (
                <div>
                  <label className="text-dim text-xs font-medium block mb-1">INCASSATA IL</label>
                  <input type="date" value={fattForm.pagata_il} onChange={(e) => setFatt('pagata_il', e.target.value)} className={inputCls} />
                  <p className="text-dim text-xs mt-1">Fa fede per incassi e tasse. Vuoto = data della fattura.</p>
                </div>
              )}
              <div>
                <label className="text-dim text-xs font-medium block mb-1">LINK AL PDF (opzionale)</label>
                <input type="url" placeholder="https://…" value={fattForm.pdf_url} onChange={(e) => setFatt('pdf_url', e.target.value)} className={inputCls} />
              </div>
              <button onClick={aggiungiFattura} disabled={fattLoading} className="self-start text-xs px-4 py-2 bg-accent text-on-accent font-semibold rounded-lg hover:bg-accent/90 transition-colors disabled:opacity-40">
                {fattLoading ? 'Salvataggio…' : 'Salva fattura'}
              </button>
            </div>
          )}

          {fatture.length === 0 ? (
            <p className="text-dim text-sm">Nessuna fattura. Aggiungine una per mostrarla al cliente nel portale.</p>
          ) : (
            <div className="flex flex-col gap-2">
              {fatture.map((f) => (
                <div key={f.id} className="flex flex-wrap items-center justify-between gap-3 bg-surface2 rounded-xl px-4 py-3">
                  <div className="min-w-0">
                    <p className="text-text text-sm font-medium">
                      {f.numero ? `Fattura n. ${f.numero}` : 'Fattura'}
                      <span className="text-dim font-normal"> · {fmtData(f.data)}</span>
                    </p>
                    <p className="text-dim text-xs mt-0.5">{f.importo != null ? fmt(Number(f.importo)) : '—'}</p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {f.pdf_url && (
                      <a href={f.pdf_url} target="_blank" rel="noreferrer" className="text-xs px-3 py-1.5 bg-surface hover:bg-slate text-muted hover:text-text rounded-lg transition-colors border border-edge">PDF</a>
                    )}
                    <button
                      onClick={() => setDaConfermare(f)}
                      disabled={busyId === f.id}
                      className={`text-xs px-3 py-1.5 rounded-full border transition-colors disabled:opacity-40 ${
                        f.stato === 'pagata'
                          ? 'text-green-400 border-green-800/60 bg-green-950/30'
                          : f.stato === 'parziale'
                            ? 'text-sky-400 border-sky-800/60 bg-sky-950/30'
                            : 'text-amber-400 border-amber-800/60 bg-amber-950/30'
                      }`}
                      title={f.stato === 'pagata' && f.pagata_il ? `Saldata il ${fmtData(f.pagata_il)} · pagamenti` : 'Pagamenti della fattura'}
                    >
                      {f.stato === 'pagata'
                        ? (f.pagata_il ? `Pagata ${f.pagata_il.slice(8, 10)}/${f.pagata_il.slice(5, 7)}` : 'Pagata')
                        : f.stato === 'parziale' ? `Parziale · restano ${fmt(residuoFattura(f))}` : 'Da pagare'}
                    </button>
                    <button onClick={() => eliminaFattura(f.id)} disabled={busyId === f.id} className="text-xs px-2 py-1.5 text-dim hover:text-red-400 transition-colors disabled:opacity-30" title="Elimina">✕</button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Modal modifica anagrafica */}
      {showEdit && (
        <div className="fixed inset-0 bg-black/70 z-50 flex items-start justify-center overflow-y-auto py-4 sm:py-8 px-4">
          <div className="bg-surface border border-edge rounded-2xl w-full max-w-lg p-5 sm:p-6">
            <div className="flex items-center justify-between mb-5">
              <h2 className="text-text font-semibold">Modifica cliente</h2>
              <button onClick={() => setShowEdit(false)} className="text-dim hover:text-text transition-colors">✕</button>
            </div>
            <div className="flex flex-col gap-3">
              <div>
                <label className="text-dim text-xs font-medium block mb-1">NOME *</label>
                <input type="text" value={form.nome} onChange={(e) => set('nome', e.target.value)} className={inputCls} />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="text-dim text-xs font-medium block mb-1">AZIENDA</label>
                  <input type="text" value={form.azienda} onChange={(e) => set('azienda', e.target.value)} className={inputCls} />
                </div>
                <div>
                  <label className="text-dim text-xs font-medium block mb-1">INIZIO RAPPORTO</label>
                  <input type="date" value={form.data_inizio} onChange={(e) => set('data_inizio', e.target.value)} className={inputCls} />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="text-dim text-xs font-medium block mb-1">EMAIL</label>
                  <input type="email" value={form.email} onChange={(e) => set('email', e.target.value)} className={inputCls} />
                </div>
                <div>
                  <label className="text-dim text-xs font-medium block mb-1">TELEFONO</label>
                  <input type="text" value={form.telefono} onChange={(e) => set('telefono', e.target.value)} className={inputCls} />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="text-dim text-xs font-medium block mb-1">P. IVA</label>
                  <input type="text" value={form.piva} onChange={(e) => set('piva', e.target.value)} className={inputCls} />
                </div>
                <div>
                  <label className="text-dim text-xs font-medium block mb-1">CODICE FISCALE</label>
                  <input type="text" value={form.codice_fiscale} onChange={(e) => set('codice_fiscale', e.target.value)} className={inputCls} />
                </div>
              </div>
              <div>
                <label className="text-dim text-xs font-medium block mb-1">INDIRIZZO</label>
                <input type="text" value={form.indirizzo} onChange={(e) => set('indirizzo', e.target.value)} className={inputCls} />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="text-dim text-xs font-medium block mb-1">PEC</label>
                  <input type="email" value={form.pec} onChange={(e) => set('pec', e.target.value)} className={inputCls} />
                </div>
                <div>
                  <label className="text-dim text-xs font-medium block mb-1">CODICE SDI</label>
                  <input type="text" value={form.codice_sdi} onChange={(e) => set('codice_sdi', e.target.value)} className={inputCls} />
                </div>
              </div>
              <div>
                <label className="text-dim text-xs font-medium block mb-1">NOTE</label>
                <input type="text" value={form.note} onChange={(e) => set('note', e.target.value)} className={inputCls} />
              </div>
              <div className="flex gap-2 mt-1">
                <button onClick={() => setShowEdit(false)} className="flex-1 py-2.5 text-sm bg-surface2 hover:bg-slate text-muted hover:text-text rounded-xl transition-colors">Annulla</button>
                <button onClick={salvaAnagrafica} disabled={loading || !form.nome.trim()} className="flex-1 py-2.5 text-sm bg-accent text-on-accent font-semibold rounded-xl hover:bg-accent/90 transition-colors disabled:opacity-30">
                  {loading ? 'Salvataggio...' : 'Salva'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal associa preventivo */}
      {showAssoc && (
        <div className="fixed inset-0 bg-black/70 z-50 flex items-start justify-center overflow-y-auto py-4 sm:py-8 px-4">
          <div className="bg-surface border border-edge rounded-2xl w-full max-w-lg p-5 sm:p-6">
            <div className="flex items-center justify-between mb-1">
              <h2 className="text-text font-semibold">Collega un preventivo</h2>
              <button onClick={() => setShowAssoc(false)} className="text-dim hover:text-text transition-colors">✕</button>
            </div>
            <p className="text-dim text-xs mb-5">Preventivi non ancora associati ad alcun cliente.</p>
            {nonAssociati.length === 0 ? (
              <div className="text-center py-12 text-dim text-sm">Nessun preventivo disponibile.</div>
            ) : (
              <div className="flex flex-col gap-2 max-h-[60vh] overflow-y-auto pr-1">
                {nonAssociati.map((p) => {
                  const st = STATO[p.stato] ?? { label: p.stato, cls: 'text-muted border-edge bg-surface2' };
                  return (
                    <div key={p.id} className="flex items-center justify-between gap-3 bg-surface2 rounded-xl px-4 py-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className={`text-xs px-2 py-0.5 rounded-full border ${st.cls}`}>{st.label}</span>
                          <p className="text-text text-sm font-medium truncate">{p.oggetto}</p>
                        </div>
                        <p className="text-dim text-xs mt-1 truncate">{p.cliente_nome} · {fmt(Number(p.totale))}</p>
                      </div>
                      <button onClick={() => collega(p.id)} disabled={busyId === p.id} className="shrink-0 text-xs px-3 py-1.5 bg-accent text-on-accent font-semibold rounded-lg hover:bg-accent/90 transition-colors disabled:opacity-30">
                        {busyId === p.id ? '...' : 'Collega'}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
            <button onClick={() => setShowAssoc(false)} className="w-full mt-5 py-2.5 text-sm bg-surface2 hover:bg-slate text-muted hover:text-text rounded-xl transition-colors">Chiudi</button>
          </div>
        </div>
      )}

      {/* Modal unisci cliente */}
      {showMerge && (
        <div className="fixed inset-0 bg-black/70 z-50 flex items-start justify-center overflow-y-auto py-4 sm:py-8 px-4">
          <div className="bg-surface border border-edge rounded-2xl w-full max-w-lg p-5 sm:p-6">
            <div className="flex items-center justify-between mb-1">
              <h2 className="text-text font-semibold">Unisci un cliente in questo</h2>
              <button onClick={() => setShowMerge(false)} className="text-dim hover:text-text transition-colors">✕</button>
            </div>
            <p className="text-dim text-xs mb-5">
              Il cliente scelto verrà assorbito in <span className="text-text font-medium">{cliente.nome}</span>: i suoi preventivi passeranno qui, i dati anagrafici mancanti verranno ereditati e il cliente scelto sarà eliminato.
            </p>
            {altriClienti.length === 0 ? (
              <div className="text-center py-12 text-dim text-sm">Nessun altro cliente disponibile.</div>
            ) : (
              <div className="flex flex-col gap-2 max-h-[60vh] overflow-y-auto pr-1">
                {altriClienti.map((c) => (
                  <div key={c.id} className="flex items-center justify-between gap-3 bg-surface2 rounded-xl px-4 py-3">
                    <div className="min-w-0">
                      <p className="text-text text-sm font-medium truncate">{c.nome}</p>
                      <p className="text-dim text-xs truncate">{c.azienda || c.email || 'nessun dato'}</p>
                    </div>
                    <button
                      onClick={() => unisci(c.id)}
                      disabled={busyId === c.id}
                      className="shrink-0 text-xs px-3 py-1.5 bg-accent text-on-accent font-semibold rounded-lg hover:bg-accent/90 transition-colors disabled:opacity-30"
                    >
                      {busyId === c.id ? '...' : 'Unisci qui'}
                    </button>
                  </div>
                ))}
              </div>
            )}
            {mergeErr && <p className="text-red-400 text-xs font-mono mt-4">⚠ {mergeErr}</p>}
            <button onClick={() => setShowMerge(false)} className="w-full mt-5 py-2.5 text-sm bg-surface2 hover:bg-slate text-muted hover:text-text rounded-xl transition-colors">Chiudi</button>
          </div>
        </div>
      )}

      {daConfermare && (
        <div className="fixed inset-0 bg-black/70 z-[60] flex items-end sm:items-center justify-center px-4 pb-4 sm:pb-0" onClick={() => setDaConfermare(null)}>
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Pagamenti della fattura"
            className="w-full max-w-md anima-comparsa"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-3 mb-2 text-sm">
              <p className="text-text font-semibold truncate">
                Fattura{daConfermare.numero ? ` n. ${daConfermare.numero}` : ''}
                {daConfermare.importo != null ? ` · ${fmt(Number(daConfermare.importo))}` : ''}
              </p>
              <button onClick={() => setDaConfermare(null)} aria-label="Chiudi" className="text-muted hover:text-text cursor-pointer">✕</button>
            </div>
            <PagamentiFattura fatturaId={daConfermare.id} onCambio={() => router.refresh()} />
          </div>
        </div>
      )}
    </div>
  );
}
