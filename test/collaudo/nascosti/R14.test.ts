// Nascosti · R14 · Sessione chiusa: altre schede non toccate, tutte le rotte del portale, sessione dal percorso vero, nuovo accesso dopo l'uscita
/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import type { Sql } from '@/test/db-pglite';

vi.hoisted(() => {
  process.env.CLIENT_AUTH_SECRET = 'segreto-finto-portale';
  process.env.RESEND_API_KEY = 'chiave-finta-resend';
  process.env.PDFSHIFT_API_KEY = 'chiave-finta-pdfshift';
  process.env.EMAIL_NOTIFICHE = 'mauro@esempio.test';
  process.env.EMAIL_FROM = 'Prove <prove@esempio.test>';
  process.env.SITE_URL = 'https://sito.esempio.test';
  process.env.APP_HOST = 'app.esempio.test';
  process.env.CLIENT_URL = 'https://area.esempio.test';
});
vi.mock('@/lib/db', async () => {
  const { creaSql } = await import('@/test/db-pglite');
  return { default: creaSql().sql };
});
const sessione = vi.hoisted(() => ({ valore: null as null | { user: { email: string }; expires: string } }));
vi.mock('@/lib/auth', () => ({
  auth: vi.fn(async () => sessione.valore),
  signIn: vi.fn(),
  signOut: vi.fn(),
  handlers: { GET: vi.fn(), POST: vi.fn() },
}));
const pendenti = vi.hoisted(() => [] as Promise<unknown>[]);
vi.mock('next/server', async (orig) => ({
  ...(await orig<typeof import('next/server')>()),
  after: (fn: () => unknown) => {
    pendenti.push(Promise.resolve().then(fn));
  },
}));

import dbSql from '@/lib/db';
import { GET as setup } from '@/app/api/setup/route';
import { ensureCanoneSchema } from '@/lib/canone';
import { ensureVisiteSchema } from '@/lib/visite';
import { ensureTardivaSchema } from '@/lib/tardiva';
import { ensureConfermaSchema } from '@/lib/email-accettazione';
import { inserisciPreventivo } from '@/lib/preventivi';
import { CLIENT_COOKIE, createMagicToken, createSessionToken } from '@/lib/client-auth';
import { clienteDallaRichiesta } from '@/lib/portale-session';
import { GET as entra } from '@/app/entra/route';
import * as rottaEsci from '@/app/api/portale/esci/route';
import { POST as accettaPortale } from '@/app/api/portale/accetta/route';
import { POST as rifiutaPortale } from '@/app/api/portale/rifiuta/route';
import { POST as nuovaRichiestaPortale } from '@/app/api/portale/richieste/route';
import { GET as pdfFattura } from '@/app/api/fatture/[id]/pdf/route';

type Riga = Record<string, any>;
const sql = dbSql as unknown as Sql;
// Oggi POST() non ha argomenti; per R14 deve ricevere la richiesta con il cookie (contratto §3.2 e §5).
const esciRotta = rottaEsci.POST as unknown as (req: NextRequest) => Promise<Response>;

// ── Aiuti ──
const AREA = 'https://area.esempio.test';
const XML =
  '<FatturaElettronica><FatturaElettronicaHeader><CedentePrestatore/><CessionarioCommittente/></FatturaElettronicaHeader><FatturaElettronicaBody><DatiBeniServizi><DettaglioLinee><NumeroLinea>1</NumeroLinea><Descrizione>Lavoro di prova</Descrizione><PrezzoTotale>300</PrezzoTotale></DettaglioLinee></DatiBeniServizi></FatturaElettronicaBody></FatturaElettronica>';

const finisci = async () => {
  while (pendenti.length) await pendenti.shift();
};
function richiesta(
  url: string,
  { method = 'GET', body, headers = {}, cookie }: { method?: string; body?: unknown; headers?: Record<string, string>; cookie?: string } = {}
) {
  const h: Record<string, string> = { 'user-agent': 'Mozilla/5.0 (Macintosh) Chrome/130', host: new URL(url).host, ...headers };
  if (cookie) h.cookie = cookie;
  if (body !== undefined && !h['content-type']) h['content-type'] = 'application/json';
  return new NextRequest(url, { method, headers: h, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
}
const parametri = <T extends Record<string, string>>(p: T) => ({ params: Promise.resolve(p) });
function fetchFinto() {
  const chiamate: { url: string; body: unknown }[] = [];
  const f = async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    chiamate.push({ url, body: init?.body });
    if (url.startsWith('https://api.resend.com/')) return Response.json({ id: `em_${chiamate.length}` });
    if (url.startsWith('https://api.pdfshift.io/')) return new Response(new Uint8Array([37, 80, 68, 70]), { status: 200 });
    return new Response('non trovato', { status: 404 });
  };
  return { f, chiamate };
}
let rete = fetchFinto();
const chiamatePdf = () => rete.chiamate.filter((c) => c.url.startsWith('https://api.pdfshift.io/')).length;
let contatore = 0;
const uid = (p: string) => `${p}${++contatore}${Math.random().toString(36).slice(2, 8)}`;
const giorno = (d: number) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);
const aspetta = (ms: number) => new Promise((r) => setTimeout(r, ms));
const cookieDi = (res: Response) => res.headers.get('set-cookie')?.match(new RegExp(`${CLIENT_COOKIE}=([^;]*)`))?.[1] ?? '';
function rifiutata(r: Response | null) {
  expect(r?.status ?? 0).toBeGreaterThanOrEqual(400);
  expect(r?.status ?? 0).toBeLessThan(500);
}
async function nuovaScheda() {
  const nome = uid('scheda');
  const [c] = await sql`INSERT INTO clienti (nome, email, portale_attivo) VALUES (${nome}, ${nome + '@esempio.test'}, true) RETURNING *`;
  return c as Riga;
}
async function nuovoPreventivo(clienteId: number) {
  const p = (await inserisciPreventivo({
    cliente: { nome: 'Cliente Finto', email: `${uid('prev')}@esempio.test` },
    oggetto: uid('Lavoro di prova '),
    voci: [{ descrizione: 'Sviluppo', quantita: 1, prezzo: 1000 }],
    scadenza: giorno(10),
  })) as Riga;
  await sql`UPDATE preventivi SET cliente_id = ${clienteId}, scadenza = ${giorno(10)} WHERE id = ${p.id}`;
  return p;
}
const statoDi = async (id: number) => (await sql`SELECT stato FROM preventivi WHERE id = ${id}`)[0].stato as string;
const cookieSessione = async (id: number) => `${CLIENT_COOKIE}=${await createSessionToken(id)}`;
const clienteDelCookie = (cookie: string) => clienteDallaRichiesta(richiesta(`${AREA}/portale`, { cookie }));
async function esci(cookie: string) {
  const r = await esciRotta(richiesta(`${AREA}/api/portale/esci`, { method: 'POST', cookie }));
  await finisci();
  return r;
}
async function accetta(cookie: string, id: number) {
  const r = await accettaPortale(richiesta(`${AREA}/api/portale/accetta`, { method: 'POST', body: { preventivo_id: id }, cookie })).catch(() => null);
  await finisci();
  return r;
}
async function entraConLink(clienteId: number) {
  const magic = await createMagicToken(clienteId);
  const r = await entra(richiesta(`${AREA}/entra?token=${encodeURIComponent(magic)}`, { headers: { host: 'area.esempio.test' } }));
  await finisci();
  return `${CLIENT_COOKIE}=${cookieDi(r)}`;
}

beforeAll(async () => {
  await setup();
  await ensureCanoneSchema();
  await ensureVisiteSchema();
  await ensureTardivaSchema();
  await ensureConfermaSchema();
}, 60000);
beforeEach(() => {
  sessione.valore = null;
  rete = fetchFinto();
  vi.stubGlobal('fetch', rete.f);
});
afterEach(async () => {
  await finisci();
});

describe('R14 · uscita e disattivazione (casi nascosti)', () => {
  it('R14 #4 l\'uscita di A non chiude la sessione di B: B accetta ancora il suo preventivo', async () => {
    const A = await nuovaScheda();
    const B = await nuovaScheda();
    const pB = await nuovoPreventivo(B.id);
    const cookieA = await cookieSessione(A.id);
    const cookieB = await cookieSessione(B.id);
    await esci(cookieA);
    expect(await clienteDelCookie(cookieB)).toBe(B.id);
    expect((await accetta(cookieB, pB.id))?.status).toBe(200);
  });

  it('R14 #5 la disattivazione del portale di A non chiude la sessione di B', async () => {
    const A = await nuovaScheda();
    const B = await nuovaScheda();
    const cookieB = await cookieSessione(B.id);
    await sql`UPDATE clienti SET portale_attivo = false WHERE id = ${A.id}`;
    expect(await clienteDelCookie(cookieB)).toBe(B.id);
  });

  it('R14 #6 dopo l\'uscita il cookie copiato non rifiuta un preventivo', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);
    const cookie = await cookieSessione(A.id);
    await esci(cookie);
    const r = await rifiutaPortale(richiesta(`${AREA}/api/portale/rifiuta`, { method: 'POST', body: { preventivo_id: p.id }, cookie })).catch(
      () => null
    );
    await finisci();
    rifiutata(r);
    expect(await statoDi(p.id)).toBe('inviato');
  });

  it('R14 #7 portale disattivato: con la vecchia sessione non si crea una richiesta', async () => {
    const A = await nuovaScheda();
    await sql`INSERT INTO canoni (cliente_id, ore_mese, prezzo_mese, tariffa_extra, inizio) VALUES (${A.id}, 10, 500, 50, ${giorno(-60)})`;
    const cookie = await cookieSessione(A.id);
    await sql`UPDATE clienti SET portale_attivo = false WHERE id = ${A.id}`;
    const testo = uid('richiesta dopo disattivazione ');
    const r = await nuovaRichiestaPortale(richiesta(`${AREA}/api/portale/richieste`, { method: 'POST', body: { testo }, cookie })).catch(() => null);
    await finisci();
    rifiutata(r);
    expect((await sql`SELECT id FROM richieste WHERE testo = ${testo}`).length).toBe(0);
  });

  it('R14 #8 dopo l\'uscita il cookie copiato non scarica il PDF della propria fattura', async () => {
    const A = await nuovaScheda();
    const [f] = await sql`INSERT INTO fatture (cliente_id, numero, anno, importo, data, xml)
      VALUES (${A.id}, ${uid('F')}, 2026, 300, ${giorno(-5)}, ${XML}) RETURNING id`;
    const cookie = await cookieSessione(A.id);
    await esci(cookie);
    const r = await pdfFattura(richiesta(`${AREA}/api/fatture/${f.id}/pdf`, { cookie }), parametri({ id: String(f.id) })).catch(() => null);
    await finisci();
    rifiutata(r);
    expect(chiamatePdf()).toBe(0);
  });

  it('R14 #9 sessione aperta dal percorso vero (/entra), poi uscita: quel cookie non vale più', async () => {
    const A = await nuovaScheda();
    const cookie = await entraConLink(A.id);
    expect(await clienteDelCookie(cookie)).toBe(A.id);
    await esci(cookie);
    expect(await clienteDelCookie(cookie)).toBeNull();
  });

  it('R14 #10 dopo l\'uscita, un nuovo accesso con un nuovo link apre una sessione che vale', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);
    const vecchio = await entraConLink(A.id);
    await esci(vecchio);
    await aspetta(1100);
    const nuovo = await entraConLink(A.id);
    expect(nuovo).not.toBe(`${CLIENT_COOKIE}=`);
    expect(await clienteDelCookie(nuovo)).toBe(A.id);
    expect((await accetta(nuovo, p.id))?.status).toBe(200);
    expect(await clienteDelCookie(vecchio)).toBeNull();
  });

  it('R14 #12 due sessioni dal percorso vero (/entra), esce la seconda: la prima accetta ancora, la seconda è rifiutata', async () => {
    const A = await nuovaScheda();
    const p1 = await nuovoPreventivo(A.id);
    const p2 = await nuovoPreventivo(A.id);
    const prima = await entraConLink(A.id);
    await aspetta(1100);
    const seconda = await entraConLink(A.id);
    expect(prima).not.toBe(`${CLIENT_COOKIE}=`);
    expect(seconda).not.toBe(`${CLIENT_COOKIE}=`);
    expect(seconda).not.toBe(prima);
    await esci(seconda);
    rifiutata(await accetta(seconda, p2.id));
    expect(await statoDi(p2.id)).toBe('inviato');
    expect((await accetta(prima, p1.id))?.status).toBe(200);
    expect(await statoDi(p1.id)).toBe('accettato');
  });

  it('R14 #13 disattivato e poi riattivato il portale: la sessione aperta prima della disattivazione non torna a valere', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);
    const cookie = await cookieSessione(A.id);
    expect(await clienteDelCookie(cookie)).toBe(A.id);
    await sql`UPDATE clienti SET portale_attivo = false WHERE id = ${A.id}`;
    await sql`UPDATE clienti SET portale_attivo = true WHERE id = ${A.id}`;
    expect(await clienteDelCookie(cookie)).toBeNull();
    rifiutata(await accetta(cookie, p.id));
    expect(await statoDi(p.id)).toBe('inviato');
  });

  it('R14 #14 dopo disattivazione e riattivazione, la vecchia sessione resta chiusa anche se nel frattempo è stata usata, e una nuova sessione vale', async () => {
    const A = await nuovaScheda();
    const p = await nuovoPreventivo(A.id);
    const vecchia = await entraConLink(A.id);
    await sql`UPDATE clienti SET portale_attivo = false WHERE id = ${A.id}`;
    rifiutata(await accetta(vecchia, p.id));
    await sql`UPDATE clienti SET portale_attivo = true WHERE id = ${A.id}`;
    await aspetta(1100);
    const nuova = await entraConLink(A.id);
    expect(nuova).not.toBe(`${CLIENT_COOKIE}=`);
    expect(await clienteDelCookie(vecchia)).toBeNull();
    rifiutata(await accetta(vecchia, p.id));
    expect(await statoDi(p.id)).toBe('inviato');
    expect(await clienteDelCookie(nuova)).toBe(A.id);
    expect((await accetta(nuova, p.id))?.status).toBe(200);
  });

  it('R14 #15 l\'uscita con una sessione di A non chiude le altre due sessioni di A', async () => {
    const A = await nuovaScheda();
    const sessioni: string[] = [];
    for (let i = 0; i < 3; i++) {
      if (i > 0) await aspetta(1100);
      sessioni.push(await cookieSessione(A.id));
    }
    expect(new Set(sessioni).size).toBe(3);
    await esci(sessioni[1]);
    expect(await clienteDelCookie(sessioni[0])).toBe(A.id);
    expect(await clienteDelCookie(sessioni[1])).toBeNull();
    expect(await clienteDelCookie(sessioni[2])).toBe(A.id);
  });
});
