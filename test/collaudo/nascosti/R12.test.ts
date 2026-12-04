// Nascosti · R12 · Ognuno vede solo la sua scheda: richieste, fatture senza scheda o via intestatario, email uguali, invariante su tutte le coppie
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
import { CLIENT_COOKIE, createSessionToken } from '@/lib/client-auth';
import { caricaArea, fatturaDelCliente } from '@/lib/area-cliente';
import { GET as pdfFattura } from '@/app/api/fatture/[id]/pdf/route';
import { POST as nuovaRichiestaPortale } from '@/app/api/portale/richieste/route';
import { POST as decidiRichiesta } from '@/app/api/portale/richieste/[id]/route';

type Riga = Record<string, any>;
const sql = dbSql as unknown as Sql;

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
let contatore = 0;
const uid = (p: string) => `${p}${++contatore}${Math.random().toString(36).slice(2, 8)}`;
const giorno = (d: number) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);
async function nuovaScheda(o: { piva?: string | null; email?: string | null; nome?: string } = {}) {
  const nome = o.nome ?? uid('scheda');
  const mail = o.email === undefined ? `${uid('m')}@esempio.test` : o.email;
  const [c] = await sql`INSERT INTO clienti (nome, email, piva, portale_attivo) VALUES (${nome}, ${mail}, ${o.piva ?? null}, true) RETURNING *`;
  return c as Riga;
}
async function nuovoPreventivo(clienteId: number | null, emailPreventivo?: string) {
  const p = (await inserisciPreventivo({
    cliente: { nome: 'Cliente Finto', email: emailPreventivo ?? `${uid('prev')}@esempio.test` },
    oggetto: uid('Lavoro di prova '),
    voci: [{ descrizione: 'Sviluppo', quantita: 1, prezzo: 1000 }],
    scadenza: giorno(10),
  })) as Riga;
  await sql`UPDATE preventivi SET cliente_id = ${clienteId}, scadenza = ${giorno(10)} WHERE id = ${p.id}`;
  return p;
}
async function nuovaFattura(clienteId: number | null, o: { piva?: string | null; nome?: string | null; intestatario?: number | null; xml?: boolean } = {}) {
  const [f] = await sql`INSERT INTO fatture (cliente_id, intestatario_id, numero, anno, importo, data, stato, cliente_nome, cliente_piva, xml)
    VALUES (${clienteId}, ${o.intestatario ?? null}, ${uid('F')}, 2026, 300, ${giorno(-10)}, 'da_pagare', ${o.nome ?? null}, ${o.piva ?? null}, ${o.xml ? XML : null})
    RETURNING *`;
  return f as Riga;
}
async function nuovoCanone(clienteId: number) {
  await sql`INSERT INTO canoni (cliente_id, ore_mese, prezzo_mese, tariffa_extra, inizio) VALUES (${clienteId}, 10, 500, 50, ${giorno(-90)})`;
}
async function nuovaRichiesta(clienteId: number, stato = 'nuova') {
  const [r] = await sql`INSERT INTO richieste (cliente_id, testo, stato) VALUES (${clienteId}, ${uid('richiesta ')}, ${stato}) RETURNING *`;
  return r as Riga;
}
async function nuovoIntestatario(clienteId: number) {
  const [i] = await sql`INSERT INTO intestatari (chiave, denominazione, cliente_id) VALUES (${uid('chiave')}, ${uid('Società ')}, ${clienteId}) RETURNING id`;
  return i.id as number;
}
const chiamatePdf = () => rete.chiamate.filter((c) => c.url.startsWith('https://api.pdfshift.io/')).length;
const cookieSessione = async (id: number) => `${CLIENT_COOKIE}=${await createSessionToken(id)}`;
async function vista(clienteId: number) {
  const a = (await caricaArea(clienteId, giorno(0))) as Riga | null;
  return {
    preventivi: (a?.preventivi ?? []).map((p: Riga) => p.id) as number[],
    fatture: (a?.fatture ?? []).map((f: Riga) => f.id) as number[],
    richieste: (a?.canone?.richieste ?? []).map((r: Riga) => r.id) as number[],
  };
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

describe('R12 · ognuno vede solo la sua scheda (casi nascosti)', () => {
  it('R12 #5 richieste: A vede la sua, non quella di B (entrambi con canone)', async () => {
    const A = await nuovaScheda();
    const B = await nuovaScheda();
    await nuovoCanone(A.id);
    await nuovoCanone(B.id);
    const rB = await nuovaRichiesta(B.id);
    const rA = await nuovaRichiesta(A.id);
    const v = await vista(A.id);
    expect(v.richieste).toEqual([rA.id]);
    expect(v.richieste).not.toContain(rB.id);
  });

  it('R12 #6 fattura senza scheda (cliente_id NULL) con la P.IVA comune di A e B: non la vede nessuno dei due', async () => {
    const piva = '11122233344';
    const A = await nuovaScheda({ piva });
    const B = await nuovaScheda({ piva });
    const orfana = await nuovaFattura(null, { piva });
    expect((await vista(A.id)).fatture).not.toContain(orfana.id);
    expect((await vista(B.id)).fatture).not.toContain(orfana.id);
    expect(await fatturaDelCliente(orfana.id, A.id)).toBe(false);
    expect(await fatturaDelCliente(orfana.id, B.id)).toBe(false);
  });

  it('R12 #7 fattura di B legata solo tramite intestatario (cliente_id NULL): A non la vede', async () => {
    const A = await nuovaScheda();
    const B = await nuovaScheda();
    const [i] = await sql`INSERT INTO intestatari (chiave, denominazione, cliente_id) VALUES (${uid('chiave')}, 'Società di B', ${B.id}) RETURNING id`;
    const f = await nuovaFattura(null, { intestatario: i.id });
    expect((await vista(A.id)).fatture).not.toContain(f.id);
    expect(await fatturaDelCliente(f.id, A.id)).toBe(false);
  });

  it('R12 #8 preventivo di B con scritta dentro l\'email di A: A non lo vede (conta la scheda, non l\'email)', async () => {
    const A = await nuovaScheda();
    const B = await nuovaScheda();
    const pB = await nuovoPreventivo(B.id, A.email);
    expect((await vista(A.id)).preventivi).not.toContain(pB.id);
    expect((await vista(B.id)).preventivi).toEqual([pB.id]);
  });

  it('R12 #9 fattura di B con il nome di A scritto in cliente_nome: A non la vede', async () => {
    const A = await nuovaScheda({ nome: uid('Omonimo ') });
    const B = await nuovaScheda();
    const f = await nuovaFattura(B.id, { nome: A.nome });
    expect((await vista(A.id)).fatture).not.toContain(f.id);
    expect(await fatturaDelCliente(f.id, A.id)).toBe(false);
  });

  it('R12 #10 invariante: con quattro schede (due con la stessa P.IVA), per ogni coppia A≠B nulla di ciò che vede A appartiene a B', async () => {
    const piva = '55566677788';
    const schede = [await nuovaScheda({ piva }), await nuovaScheda({ piva }), await nuovaScheda(), await nuovaScheda({ email: null })];
    const di = new Map<number, { preventivi: number[]; fatture: number[]; richieste: number[] }>();
    for (const s of schede) {
      await nuovoCanone(s.id);
      const p = await nuovoPreventivo(s.id, schede[0].email);
      const f = await nuovaFattura(s.id, { piva, nome: schede[0].nome });
      const r = await nuovaRichiesta(s.id);
      di.set(s.id, { preventivi: [p.id], fatture: [f.id], richieste: [r.id] });
    }
    for (const a of schede) {
      const v = await vista(a.id);
      for (const b of schede) {
        if (a.id === b.id) continue;
        const suoi = di.get(b.id)!;
        expect(v.preventivi.filter((id) => suoi.preventivi.includes(id))).toEqual([]);
        expect(v.fatture.filter((id) => suoi.fatture.includes(id))).toEqual([]);
        expect(v.richieste.filter((id) => suoi.richieste.includes(id))).toEqual([]);
        for (const f of suoi.fatture) expect(await fatturaDelCliente(f, a.id)).toBe(false);
      }
    }
  });

  it('R12 #11 A prova ad approvare dal portale la richiesta stimata di B: non riesce e la richiesta di B non cambia', async () => {
    const A = await nuovaScheda();
    const B = await nuovaScheda();
    await nuovoCanone(A.id);
    await nuovoCanone(B.id);
    const rB = await nuovaRichiesta(B.id, 'stimata');
    const r = await decidiRichiesta(
      richiesta(`${AREA}/api/portale/richieste/${rB.id}`, { method: 'POST', body: { azione: 'approva' }, cookie: await cookieSessione(A.id) }),
      parametri({ id: String(rB.id) })
    ).catch(() => null);
    await finisci();
    expect(r?.status === 200).toBe(false);
    const [dopo] = await sql`SELECT stato, decisa_il FROM richieste WHERE id = ${rB.id}`;
    expect(dopo.stato).toBe('stimata');
    expect(dopo.decisa_il).toBeNull();
  });

  it('R12 #12 il PDF della propria fattura con la propria sessione: 200, application/pdf', async () => {
    const A = await nuovaScheda();
    const fA = await nuovaFattura(A.id, { xml: true });
    const r = await pdfFattura(richiesta(`${AREA}/api/fatture/${fA.id}/pdf`, { cookie: await cookieSessione(A.id) }), parametri({ id: String(fA.id) }));
    await finisci();
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toContain('application/pdf');
  });

  it('R12 #13 una nuova richiesta dal portale di A con cliente_id di B nel corpo non finisce nella scheda di B', async () => {
    const A = await nuovaScheda();
    const B = await nuovaScheda();
    await nuovoCanone(A.id);
    await nuovoCanone(B.id);
    const testo = uid('richiesta furba ');
    await nuovaRichiestaPortale(
      richiesta(`${AREA}/api/portale/richieste`, { method: 'POST', body: { testo, cliente_id: B.id }, cookie: await cookieSessione(A.id) })
    ).catch(() => null);
    await finisci();
    const suB = await sql`SELECT id FROM richieste WHERE cliente_id = ${B.id} AND testo = ${testo}`;
    expect(suB.length).toBe(0);
    expect((await vista(B.id)).richieste.length).toBe(0);
  });

  it('R12 #15 PDF della fattura con cliente_id di B e intestatario di A: con la sessione di A rifiutato e nessun PDF, con quella di B 200', async () => {
    const A = await nuovaScheda();
    const B = await nuovaScheda();
    const iA = await nuovoIntestatario(A.id);
    const f = await nuovaFattura(B.id, { intestatario: iA, xml: true });
    const rA = await pdfFattura(richiesta(`${AREA}/api/fatture/${f.id}/pdf`, { cookie: await cookieSessione(A.id) }), parametri({ id: String(f.id) })).catch(
      () => null
    );
    await finisci();
    expect(rA?.status ?? 0).toBeGreaterThanOrEqual(400);
    expect(rA?.status ?? 0).toBeLessThan(500);
    expect(chiamatePdf()).toBe(0);
    const rB = await pdfFattura(richiesta(`${AREA}/api/fatture/${f.id}/pdf`, { cookie: await cookieSessione(B.id) }), parametri({ id: String(f.id) }));
    await finisci();
    expect(rB.status).toBe(200);
    expect(rB.headers.get('content-type')).toContain('application/pdf');
  });

  it('R12 #16 fattura di B (cliente_id = B) che punta a un preventivo di A: la vede solo B', async () => {
    const A = await nuovaScheda();
    const B = await nuovaScheda();
    const pA = await nuovoPreventivo(A.id);
    const [f] = await sql`INSERT INTO fatture (cliente_id, preventivo_id, numero, anno, importo, data, stato)
      VALUES (${B.id}, ${pA.id}, ${uid('F')}, 2026, 300, ${giorno(-10)}, 'da_pagare') RETURNING id`;
    expect((await vista(A.id)).fatture).toEqual([]);
    expect((await vista(A.id)).preventivi).toEqual([pA.id]);
    expect((await vista(B.id)).fatture).toEqual([f.id]);
    expect(await fatturaDelCliente(f.id, A.id)).toBe(false);
    expect(await fatturaDelCliente(f.id, B.id)).toBe(true);
  });

  it('R12 #17 fattura con cliente_id NULL e intestatario di A (P.IVA uguale a B): la vede A, anche come PDF; B no', async () => {
    const piva = '22233344455';
    const A = await nuovaScheda({ piva });
    const B = await nuovaScheda({ piva });
    const iA = await nuovoIntestatario(A.id);
    const f = await nuovaFattura(null, { intestatario: iA, piva, xml: true });
    expect((await vista(A.id)).fatture).toEqual([f.id]);
    expect((await vista(B.id)).fatture).toEqual([]);
    expect(await fatturaDelCliente(f.id, A.id)).toBe(true);
    expect(await fatturaDelCliente(f.id, B.id)).toBe(false);
    const rA = await pdfFattura(richiesta(`${AREA}/api/fatture/${f.id}/pdf`, { cookie: await cookieSessione(A.id) }), parametri({ id: String(f.id) }));
    await finisci();
    expect(rA.status).toBe(200);
    expect(rA.headers.get('content-type')).toContain('application/pdf');
  });

  it('R12 #18 fattura con cliente_id NULL e senza intestatario: il PDF non lo scarica nessuna delle due schede con la stessa P.IVA', async () => {
    const piva = '33344455566';
    const A = await nuovaScheda({ piva });
    const B = await nuovaScheda({ piva });
    const f = await nuovaFattura(null, { piva, xml: true });
    for (const s of [A, B]) {
      const r = await pdfFattura(richiesta(`${AREA}/api/fatture/${f.id}/pdf`, { cookie: await cookieSessione(s.id) }), parametri({ id: String(f.id) })).catch(
        () => null
      );
      await finisci();
      expect(r?.status ?? 0).toBeGreaterThanOrEqual(400);
      expect(r?.status ?? 0).toBeLessThan(500);
    }
    expect(chiamatePdf()).toBe(0);
  });

  it('R12 #19 invariante con legami misti su tre schede: ognuna vede esattamente le fatture con il suo cliente_id o (cliente_id NULL) col suo intestatario', async () => {
    const piva = '44455566677';
    const schede = [await nuovaScheda({ piva }), await nuovaScheda({ piva }), await nuovaScheda()];
    const intest = [] as number[];
    for (const s of schede) intest.push(await nuovoIntestatario(s.id));
    const prev = [] as number[];
    for (const s of schede) prev.push((await nuovoPreventivo(s.id)).id);
    const attese = new Map<number, number[]>();
    for (let i = 0; i < schede.length; i++) {
      const altro = (i + 1) % schede.length;
      const diretta = await nuovaFattura(schede[i].id, { piva });
      // cliente_id = i, ma intestatario e preventivo dell'altra scheda: decide cliente_id
      const [mista] = await sql`INSERT INTO fatture (cliente_id, intestatario_id, preventivo_id, numero, anno, importo, data, stato)
        VALUES (${schede[i].id}, ${intest[altro]}, ${prev[altro]}, ${uid('F')}, 2026, 300, ${giorno(-10)}, 'da_pagare') RETURNING id`;
      const soloIntestatario = await nuovaFattura(null, { intestatario: intest[i], piva });
      attese.set(schede[i].id, [diretta.id, mista.id, soloIntestatario.id].sort((x, y) => x - y));
    }
    const orfana = await nuovaFattura(null, { piva });
    for (const s of schede) {
      const viste = [...(await vista(s.id)).fatture].sort((x, y) => x - y);
      expect(viste).toEqual(attese.get(s.id));
      expect(viste).not.toContain(orfana.id);
      for (const t of schede) {
        if (t.id === s.id) continue;
        for (const f of attese.get(t.id)!) expect(await fatturaDelCliente(f, s.id)).toBe(false);
      }
    }
  });
});
