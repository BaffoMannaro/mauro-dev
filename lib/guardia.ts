// Cruscotto della guardia: legge lo stato scritto dalle guardie sul ramo `rapporti` del repo privato
// della base di conoscenza, e vi lascia le richieste di Mauro (analisi o correzione di una voce).
// Stesso token della conoscenza. Scrive solo sotto richieste/. Formato: guardia/stato.md di officina.

const API = 'https://api.github.com';
const RAMO = 'rapporti';

export class ErroreGuardia extends Error {}

export interface Voce {
  id: string; repo: string; cosa: string; perche: string; spiegazione?: string; fonte?: string;
  gravita: string; rischio_reale?: string; dal?: string; stato: string; pr?: string | null;
  consegna?: string | null; decide?: string | null; tempo?: string | null;
}
interface Progetto { repo: string; nome?: string; a_che_punto?: string }
interface Stato { aggiornato?: string; da?: string; progetti?: Progetto[]; voci?: Voce[] }
type Voce_registro = { repo: string; livello?: string; locale?: boolean; siti?: string[]; [k: string]: unknown };
type Sito_registro = string | { sito: string; note?: string };
export type Fuori = string | { repo?: string; sito?: string; motivo?: string; nota?: string; dal?: string; era?: Voce_registro | Sito_registro };
interface Registro { progetti?: Voce_registro[]; wordpress?: Sito_registro[]; fuori?: Fuori[]; [k: string]: unknown }
export interface Richiesta { id: string; voce: string; tipo: string; nota?: string }

const GRAVITA = ['critica', 'alta', 'media', 'bassa', 'info'];
const ATTESA = ['serve Mauro', 'PR pronta'];

function config() {
  const token = process.env.CONOSCENZA_TOKEN;
  const repo = process.env.CONOSCENZA_REPO;
  if (!token || !repo) throw new ErroreGuardia('Guardia non collegata: mancano CONOSCENZA_TOKEN o CONOSCENZA_REPO su Vercel.');
  return { token, repo };
}

async function gh(percorso: string, init: { metodo?: string; corpo?: unknown } = {}): Promise<Response> {
  const { token, repo } = config();
  const r = await fetch(`${API}/repos/${repo}${percorso}`, {
    method: init.metodo ?? 'GET',
    headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' },
    body: init.corpo ? JSON.stringify(init.corpo) : undefined,
    cache: 'no-store',
    signal: AbortSignal.timeout(15000),
  });
  if (r.ok || r.status === 404) return r;
  // Mai riportare il corpo della risposta: basta il motivo.
  if (r.status === 401 || r.status === 403) throw new ErroreGuardia('GitHub rifiuta il token della guardia: scaduto o senza permessi su questo ramo.');
  if (r.status === 409 || r.status === 422) throw new ErroreGuardia('Il file è cambiato nel frattempo: riprova. Non ho salvato nulla.');
  throw new ErroreGuardia(`GitHub non risponde (${r.status}).`);
}

/** Un file del repo: testo e sha, o null se non c'è. */
async function file(percorso: string, ramo = RAMO): Promise<{ testo: string; sha: string } | null> {
  const r = await gh(`/contents/${percorso}?ref=${ramo}`);
  if (r.status === 404) return null;
  const j = (await r.json()) as { content?: string; sha: string };
  return { testo: Buffer.from(j.content ?? '', 'base64').toString('utf8'), sha: j.sha };
}

async function json<T>(percorso: string, ramo?: string): Promise<T | null> {
  const f = await file(percorso, ramo);
  if (!f) return null;
  try { return JSON.parse(f.testo) as T; } catch { throw new ErroreGuardia(`${percorso} non è JSON valido: la guardia va controllata.`); }
}

export const nomeRichieste = (repo: string) => `richieste/${repo.replace('/', '__')}.md`;

/** Le richieste in un file: `## R-… · <id voce>` seguito da `- tipo:` e `- nota:`. */
export function leggiRichieste(testo: string): Richiesta[] {
  const out: Richiesta[] = [];
  for (const blocco of testo.split(/^## /m).slice(1)) {
    const [testa, ...righe] = blocco.split('\n');
    const m = testa.match(/^(R-[\d-]+)\s*·\s*(\S+)/);
    if (!m) continue;
    const campo = (k: string) => righe.find((r) => r.startsWith(`- ${k}:`))?.slice(k.length + 3).trim();
    out.push({ id: m[1], voce: m[2], tipo: campo('tipo') ?? 'analisi', nota: campo('nota') || undefined });
  }
  return out;
}

const repoReale = (r: string) => /^[\w.-]+\/[\w.-]+$/.test(r);
export const MOTIVI = ['non più in uso', 'non è mia responsabilità', 'non online'] as const;

/** La chiave di un progetto: owner/repo, o il dominio di un sito senza www. */
export function chiave(x: string): string {
  if (!/^https?:\/\//.test(x) && /^[\w-]+\/[\w.-]+$/.test(x)) return x; // owner/repo
  try { return new URL(/^https?:\/\//.test(x) ? x : `https://${x}`).host.replace(/^www\./, ''); } catch { return x; }
}
const chiaveFuori = (f: Fuori) => chiave(typeof f === 'string' ? f : f.repo ?? f.sito ?? '');
const chiaveSito = (s: Sito_registro) => chiave(typeof s === 'string' ? s : s.sito);

async function tutto() {
  const [cloud, mac, registro] = await Promise.all([
    json<Stato>('rapporti/stato.json'), json<Stato>('rapporti/stato-mac.json'), json<Registro>('progetti.json', 'main'),
  ]);
  if (!cloud && !mac) throw new ErroreGuardia('Nessuno stato della guardia sul ramo rapporti: la guardia giornaliera non ha ancora scritto stato.json.');
  const reg = new Map((registro?.progetti ?? []).map((p) => [p.repo, p]));
  const fuori = registro?.fuori ?? [];
  const esclusi = new Set(fuori.map(chiaveFuori));
  const fonti = [{ s: cloud, da: 'cloud' }, { s: mac, da: 'Mac' }].filter((x): x is { s: Stato; da: string } => !!x.s);
  const voci = fonti.flatMap(({ s, da }) => (s.voci ?? []).map((v) => ({ ...v, guardia: da, aggiornato: s.aggiornato ?? null })))
    .filter((v) => !esclusi.has(chiave(v.repo)));
  const progetti = new Map<string, Progetto & { guardia: string }>();
  for (const { s, da } of fonti) for (const p of s.progetti ?? []) if (!esclusi.has(chiave(p.repo))) progetti.set(p.repo, { ...p, guardia: da });
  // Le richieste in coda, solo per i repo veri che hanno voci.
  const richieste = new Map<string, Richiesta[]>();
  await Promise.all([...new Set(voci.map((v) => v.repo))].filter(repoReale).map(async (repo) => {
    const f = await file(nomeRichieste(repo));
    if (f) richieste.set(repo, leggiRichieste(f.testo));
  }));
  return { voci, progetti, reg, fuori, richieste, aggiornato: { cloud: cloud?.aggiornato ?? null, mac: mac?.aggiornato ?? null } };
}

const ordine = (v: { stato: string; gravita: string }) =>
  (v.stato === 'chiusa' ? 100 : ATTESA.includes(v.stato) ? 0 : v.stato === 'in attesa' ? 50 : 10) + Math.max(0, GRAVITA.indexOf(v.gravita));

export async function statoGuardia(vista: 'voci' | 'progetti' = 'voci') {
  return vista === 'progetti' ? progettiGuardia() : vociGuardia();
}

export async function progettiGuardia() {
  const t = await tutto();
  const repos = new Set([...t.progetti.keys(), ...t.voci.map((v) => v.repo)]);
  const rows = [...repos].map((repo) => {
    const p = t.progetti.get(repo); const r = t.reg.get(repo); const mie = t.voci.filter((v) => v.repo === repo && v.stato !== 'chiusa');
    return {
      repo, nome: p?.nome ?? repo.split('/').pop(), a_che_punto: p?.a_che_punto ?? null,
      livello: r?.livello ?? (repoReale(repo) ? null : 'sito WordPress'), guardia_locale: r?.locale === true,
      voci_aperte: mie.length, serve_mauro: mie.filter((v) => ATTESA.includes(v.stato)).length,
      piu_grave: GRAVITA.find((g) => mie.some((v) => v.gravita === g)) ?? null,
      richieste_in_coda: t.richieste.get(repo)?.length ?? 0,
      link: repoReale(repo) ? `https://github.com/${repo}` : `https://${repo}`,
      controllato: true, motivo: null as string | null, nota: null as string | null, dal: null as string | null, riprendibile: false,
    };
  }).sort((a, b) => b.serve_mauro - a.serve_mauro || GRAVITA.indexOf(a.piu_grave ?? 'info') - GRAVITA.indexOf(b.piu_grave ?? 'info'));
  // In fondo quelli che la guardia non controlla, con il motivo.
  for (const f of t.fuori) {
    const k = chiaveFuori(f); if (!k) continue;
    const o = typeof f === 'string' ? {} : f;
    rows.push({
      repo: k, nome: k.split('/').pop(), a_che_punto: null, livello: null, guardia_locale: false,
      voci_aperte: 0, serve_mauro: 0, piu_grave: null, richieste_in_coda: 0,
      link: repoReale(k) ? `https://github.com/${k}` : `https://${k}`,
      controllato: false, motivo: o.motivo ?? 'escluso nel registro', nota: o.nota ?? null, dal: o.dal ?? null, riprendibile: !!o.era,
    });
  }
  return { rows, aggiornato: t.aggiornato };
}

export async function vociGuardia() {
  const t = await tutto();
  const rows = t.voci.map((v) => {
    const r = t.reg.get(v.repo); const coda = t.richieste.get(v.repo)?.filter((q) => q.voce === v.id) ?? [];
    return {
      id: v.id, repo: v.repo, progetto: t.progetti.get(v.repo)?.nome ?? v.repo.split('/').pop(),
      cosa: v.cosa, perche: v.perche, spiegazione: v.spiegazione ?? null, fonte: v.fonte ?? null,
      gravita: v.gravita, rischio_reale: v.rischio_reale ?? null, dal: v.dal ?? null, stato: v.stato,
      pr: v.pr ?? null, consegna: v.consegna ?? null, decide: v.decide ?? null, tempo: v.tempo ?? null,
      livello: r?.livello ?? null, guardia_locale: r?.locale === true, guardia: v.guardia, aggiornato: v.aggiornato,
      richiesta: coda.length ? coda.map((q) => q.tipo).join(', ') : null,
      si_puo_chiedere: repoReale(v.repo) && v.stato !== 'chiusa',
    };
  }).sort((a, b) => ordine(a) - ordine(b) || (a.dal ?? '').localeCompare(b.dal ?? ''));
  return { rows, aggiornato: t.aggiornato };
}

const unaRiga = (s: string) => s.replace(/[\r\n#]+/g, ' ').replace(/\s+/g, ' ').trim();
const adesso = () => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date()).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}-${p.hour}${p.minute}`;
};

/** Lascia una richiesta all'attività locale del progetto. Il repo viene dalla voce, mai da chi chiama. */
export async function richiedi({ voce, tipo, nota }: { voce: string; tipo: 'analisi' | 'correzione'; nota?: string }) {
  const { voci } = await tutto();
  const v = voci.find((x) => x.id === voce);
  if (!v) throw new ErroreGuardia(`La voce «${voce}» non c'è nello stato della guardia.`);
  if (!repoReale(v.repo)) throw new ErroreGuardia(`${v.repo} è un sito WordPress: non ha un'attività locale, si aggiorna dal pannello del sito.`);
  if (v.stato === 'chiusa') throw new ErroreGuardia('La voce è già chiusa.');
  const percorso = nomeRichieste(v.repo);
  const prima = await file(percorso);
  const gia = prima ? leggiRichieste(prima.testo) : [];
  if (gia.some((q) => q.voce === voce && q.tipo === tipo)) return { fatto: false, messaggio: `C'è già una richiesta di ${tipo} per questa voce in coda.`, repo: v.repo };
  const id = `R-${adesso()}`;
  const testa = prima?.testo.trim() || `# Richieste dal cruscotto per ${v.repo}`;
  const blocco = `## ${id} · ${voce}\n- tipo: ${tipo}\n${nota ? `- nota: ${unaRiga(nota).slice(0, 500)}\n` : ''}`;
  await gh(`/contents/${percorso}`, {
    metodo: 'PUT',
    corpo: {
      message: `Cruscotto: ${tipo} per ${voce}`, branch: RAMO, ...(prima ? { sha: prima.sha } : {}),
      content: Buffer.from(`${testa}\n\n${blocco}`).toString('base64'),
    },
  });
  return { fatto: true, id, repo: v.repo, messaggio: `Richiesta ${id} in coda per ${v.repo}. La esegue l'attività locale del progetto al prossimo giro, o subito con «Esegui ora».` };
}

const oggi = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Rome' }).format(new Date());

/**
 * Mette un progetto o un sito fuori dai controlli della guardia (con il motivo), o lo riprende.
 * Cambia solo progetti.json su main: la voce passa da `progetti` o `wordpress` a `fuori`, con `era` per tornare indietro.
 */
export async function cambiaControllo({ progetto, controlla, motivo, nota }: { progetto: string; controlla: boolean; motivo?: (typeof MOTIVI)[number]; nota?: string }) {
  const k = chiave(progetto);
  const f = await file('progetti.json', 'main');
  if (!f) throw new ErroreGuardia('progetti.json non si legge.');
  let reg: Registro;
  try { reg = JSON.parse(f.testo); } catch { throw new ErroreGuardia('progetti.json non è JSON valido: non lo tocco.'); }
  reg.progetti ??= []; reg.fuori ??= [];
  const iFuori = reg.fuori.findIndex((x) => chiaveFuori(x) === k);
  let messaggio: string;
  if (!controlla) {
    if (!motivo) throw new ErroreGuardia('Serve il motivo.');
    const voce = { [repoReale(k) ? 'repo' : 'sito']: repoReale(k) ? k : `https://${k}`, motivo, ...(nota ? { nota: unaRiga(nota).slice(0, 300) } : {}), dal: oggi() } as Exclude<Fuori, string>;
    if (iFuori >= 0) {
      const prima = reg.fuori[iFuori];
      reg.fuori[iFuori] = { ...voce, ...(typeof prima !== 'string' && prima.era ? { era: prima.era } : {}) };
      messaggio = `${k} era già fuori dai controlli: motivo aggiornato («${motivo}»).`;
    } else {
      const iP = reg.progetti.findIndex((p) => p.repo === k);
      const iW = (reg.wordpress ?? []).findIndex((s) => chiaveSito(s) === k);
      if (iP >= 0) voce.era = reg.progetti.splice(iP, 1)[0];
      else if (iW >= 0) voce.era = reg.wordpress!.splice(iW, 1)[0];
      reg.fuori.push(voce);
      messaggio = `${k} non verrà più controllato dalla guardia («${motivo}»). Si riprende dal cruscotto.`;
    }
  } else {
    if (iFuori < 0) return { fatto: false, messaggio: `${k} è già sotto controllo.` };
    const prima = reg.fuori[iFuori];
    const era = typeof prima === 'string' ? undefined : prima.era;
    if (!era) throw new ErroreGuardia(`${k} non ha la voce di prima nel registro: si riprende con la skill guardia-progetti, che sceglie il livello.`);
    reg.fuori.splice(iFuori, 1);
    if (typeof era === 'object' && 'repo' in era) reg.progetti.push(era as Voce_registro);
    else (reg.wordpress ??= []).push(era as Sito_registro);
    messaggio = `${k} torna sotto controllo dal prossimo giro della guardia.`;
  }
  await gh('/contents/progetti.json', {
    metodo: 'PUT',
    corpo: {
      message: controlla ? `Cruscotto: ${k} torna sotto controllo` : `Cruscotto: ${k} fuori dai controlli (${motivo})`,
      branch: 'main', sha: f.sha, content: Buffer.from(JSON.stringify(reg, null, 1) + '\n').toString('base64'),
    },
  });
  return { fatto: true, progetto: k, messaggio };
}
