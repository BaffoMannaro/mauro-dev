// Nascosti · R9 · Stato valido: maiuscole, spazi, parole dei requisiti che non sono stati, tipi sbagliati, modifiche miste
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
import { PATCH as modificaPreventivo } from '@/app/api/preventivi/[id]/route';
import { POST as accettaPubblico } from '@/app/api/p/[token]/accetta/route';

type Riga = Record<string, any>;
const sql = dbSql as unknown as Sql;

// ── Aiuti ──
const APP = 'https://app.esempio.test';
const ADMIN = { user: { email: 'admin@esempio.test' }, expires: '2099-01-01T00:00:00.000Z' };
const AMMESSI = ['inviato', 'accettato', 'rifiutato', 'archiviato'];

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
const quanteEmail = () => rete.chiamate.filter((c) => c.url.startsWith('https://api.resend.com/')).length;
const recente = (v: unknown) => v instanceof Date && Math.abs(v.getTime() - Date.now()) < 10 * 60 * 1000;
let contatore = 0;
const uid = (p: string) => `${p}${++contatore}${Math.random().toString(36).slice(2, 8)}`;
const giorno = (d: number) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);
function rifiutata(r: Response | null) {
  expect(r?.status ?? 0).toBeGreaterThanOrEqual(400);
  expect(r?.status ?? 0).toBeLessThan(500);
}
async function leggi(id: number) {
  const [r] = await sql`SELECT * FROM preventivi WHERE id = ${id}`;
  return r as Riga;
}
async function nuovoPreventivo() {
  const p = (await inserisciPreventivo({
    cliente: { nome: 'Cliente Finto', email: `${uid('prev')}@esempio.test` },
    oggetto: uid('Lavoro di prova '),
    voci: [{ descrizione: 'Sviluppo', quantita: 1, prezzo: 1000 }],
    scadenza: giorno(10),
  })) as Riga;
  return leggi(p.id);
}
async function modifica(id: number, body: unknown) {
  sessione.valore = ADMIN;
  try {
    const r = await modificaPreventivo(richiesta(`${APP}/api/preventivi/${id}`, { method: 'PATCH', body }), parametri({ id: String(id) })).catch(
      () => null
    );
    await finisci();
    return r;
  } finally {
    sessione.valore = null;
  }
}
/** Oggi sul calendario di Roma, 'AAAA-MM-GG'. */
const oggiRoma = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
/** Data 'AAAA-MM-GG' spostata di n giorni di calendario. */
const piuGiorni = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
async function scadenzaTesto(id: number) {
  const [r] = await sql`SELECT scadenza::text AS s FROM preventivi WHERE id = ${id}`;
  return (r as Riga).s as string | null;
}
/** Creato n giorni fa a mezzogiorno UTC (stesso giorno anche a Roma). */
const creatoFa = (n: number) => `${giorno(-n)}T12:00:00Z`;
async function accettaLink(token: string) {
  const r = await accettaPubblico(
    richiesta(`https://sito.esempio.test/api/p/${token}/accetta`, {
      method: 'POST',
      body: { nome: 'Nuovo', cognome: 'Firmatario', email: 'nuovo.firmatario@esempio.test' },
    }),
    parametri({ token })
  ).catch(() => null);
  await finisci();
  return r;
}
async function rifiutataSenzaCambi(body: unknown) {
  const p = await nuovoPreventivo();
  const prima = await leggi(p.id);
  rifiutata(await modifica(p.id, body));
  expect(await leggi(p.id)).toEqual(prima);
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

describe('R9 · stato valido (casi nascosti)', () => {
  it('R9 #4 «Accettato» con la maiuscola non è ammesso', async () => {
    await rifiutataSenzaCambi({ stato: 'Accettato' });
  });

  it('R9 #5 «inviato » con uno spazio in fondo non è ammesso', async () => {
    await rifiutataSenzaCambi({ stato: 'inviato ' });
  });

  it('R9 #6 «scaduto» (parola dei requisiti, ma non uno stato) non è ammesso', async () => {
    await rifiutataSenzaCambi({ stato: 'scaduto' });
  });

  it('R9 #7 «chiuso» (parola dei requisiti, ma non uno stato) non è ammesso', async () => {
    await rifiutataSenzaCambi({ stato: 'chiuso' });
  });

  it('R9 #8 stato numerico (1) non è ammesso', async () => {
    await rifiutataSenzaCambi({ stato: 1 });
  });

  it('R9 #9 stato non ammesso insieme a tranches valide: rifiutata tutta, nemmeno le tranches cambiano', async () => {
    const p = await nuovoPreventivo();
    const prima = await leggi(p.id);
    rifiutata(await modifica(p.id, { stato: 'pagato', tranches_stato: [{ percentuale: 50, pagato: true }, { percentuale: 50, pagato: false }] }));
    const dopo = await leggi(p.id);
    expect(dopo).toEqual(prima);
    expect(dopo.tranches_stato).toEqual(prima.tranches_stato);
  });

  it('R9 #10 testo con apici e commento SQL non è ammesso e non cambia nulla', async () => {
    await rifiutataSenzaCambi({ stato: "accettato'; --" });
  });

  it('R9 #11 i quattro stati ammessi, in ordine non banale, sono tutti accettati e salvati così', async () => {
    const p = await nuovoPreventivo();
    for (const s of ['archiviato', 'rifiutato', 'inviato', 'accettato']) {
      const r = await modifica(p.id, { stato: s });
      expect(r?.status).toBe(200);
      expect((await leggi(p.id)).stato).toBe(s);
    }
  });

  it('R9 #12 dopo una serie mista di modifiche valide e non valide lo stato è sempre uno degli ammessi e uguale all\'ultimo valido', async () => {
    const p = await nuovoPreventivo();
    const serie: [unknown, string][] = [
      ['rifiutato', 'rifiutato'],
      ['RIFIUTATO', 'rifiutato'],
      ['', 'rifiutato'],
      ['archiviato', 'archiviato'],
      ['annullato', 'archiviato'],
      [null, 'archiviato'],
    ];
    for (const [valore, atteso] of serie) {
      if (valore === null) await modifica(p.id, { tranches_stato: [] });
      else await modifica(p.id, { stato: valore });
      const stato = (await leggi(p.id)).stato;
      expect(AMMESSI).toContain(stato);
      expect(stato).toBe(atteso);
    }
  });

  it('R9 #15 modifica admin senza il campo stato (solo date del lavoro): un preventivo accettato resta accettato', async () => {
    const p = await nuovoPreventivo();
    expect((await modifica(p.id, { stato: 'accettato' }))?.status).toBe(200);
    await modifica(p.id, { lavoro_inizio: '2026-03-02', lavoro_fine: '2026-03-20' });
    expect((await leggi(p.id)).stato).toBe('accettato');
  });

  it('R9 #16 corpo vuoto {}: lo stato non cambia (rifiutato resta rifiutato)', async () => {
    const p = await nuovoPreventivo();
    expect((await modifica(p.id, { stato: 'rifiutato' }))?.status).toBe(200);
    await modifica(p.id, {});
    expect((await leggi(p.id)).stato).toBe('rifiutato');
  });

  it('R9 #17 stato null insieme a tranches: lo stato di un preventivo inviato resta inviato', async () => {
    const p = await nuovoPreventivo();
    await modifica(p.id, { stato: null, tranches_stato: [{ percentuale: 100, pagato: false }] });
    const dopo = await leggi(p.id);
    expect(dopo.stato).toBe('inviato');
    expect(AMMESSI).toContain(dopo.stato);
    expect(dopo.tranches_stato).toEqual([{ percentuale: 100, pagato: false }]);
  });

  it('R9 #18 Mauro mette a mano lo stato «rifiutato»: si scrive rifiutato_at, accettato_at resta vuoto, nessuna email', async () => {
    const p = await nuovoPreventivo();
    expect((await modifica(p.id, { stato: 'rifiutato' }))?.status).toBe(200);
    const dopo = await leggi(p.id);
    expect(dopo.stato).toBe('rifiutato');
    expect(recente(dopo.rifiutato_at)).toBe(true);
    expect(dopo.accettato_at).toBeNull();
    expect(quanteEmail()).toBe(0);
  });

  it('R9 #19 Mauro mette «accettato» su un preventivo legato a una scheda con email: nessuna email, né alla scheda né a Mauro', async () => {
    const nome = uid('scheda');
    const [c] = await sql`INSERT INTO clienti (nome, email, portale_attivo) VALUES (${nome}, ${nome + '@esempio.test'}, true) RETURNING id`;
    const p = await nuovoPreventivo();
    await sql`UPDATE preventivi SET cliente_id = ${c.id} WHERE id = ${p.id}`;
    expect((await modifica(p.id, { stato: 'accettato' }))?.status).toBe(200);
    const dopo = await leggi(p.id);
    expect(dopo.stato).toBe('accettato');
    expect(recente(dopo.accettato_at)).toBe(true);
    expect(quanteEmail()).toBe(0);
  });

  it('R9 #20 uno stato non ammesso non scrive nessuna data di chiusura', async () => {
    const p = await nuovoPreventivo();
    rifiutata(await modifica(p.id, { stato: 'accettata' }));
    const dopo = await leggi(p.id);
    expect(dopo.accettato_at).toBeNull();
    expect(dopo.rifiutato_at).toBeNull();
    expect(dopo.stato).toBe('inviato');
    expect(quanteEmail()).toBe(0);
  });

  it('R9 #23 da «rifiutato» rimesso a mano a «inviato»: rifiutato_at e i dati del firmatario rimasti tornano vuoti', async () => {
    const p = await nuovoPreventivo();
    await sql`UPDATE preventivi SET stato = 'rifiutato', rifiutato_at = NOW() - interval '6 days',
      accettato_nome = 'Resto', accettato_cognome = 'Vecchio', accettato_email = 'resto@esempio.test' WHERE id = ${p.id}`;
    expect((await modifica(p.id, { stato: 'inviato' }))?.status).toBe(200);
    const dopo = await leggi(p.id);
    expect(dopo.stato).toBe('inviato');
    expect(dopo.rifiutato_at).toBeNull();
    expect(dopo.accettato_at).toBeNull();
    expect(dopo.accettato_nome).toBeNull();
    expect(dopo.accettato_cognome).toBeNull();
    expect(dopo.accettato_email).toBeNull();
  });

  it('R9 #24 mettere a mano «archiviato» aggiorna updated_at (vecchio di 40 giorni) a adesso', async () => {
    const p = await nuovoPreventivo();
    await sql`UPDATE preventivi SET stato = 'accettato', accettato_at = NOW() - interval '40 days', updated_at = NOW() - interval '40 days'
      WHERE id = ${p.id}`;
    const prima = await leggi(p.id);
    expect(recente(prima.updated_at)).toBe(false);
    expect((await modifica(p.id, { stato: 'archiviato' }))?.status).toBe(200);
    const dopo = await leggi(p.id);
    expect(dopo.stato).toBe('archiviato');
    expect(recente(dopo.updated_at)).toBe(true);
    expect(quanteEmail()).toBe(0);
  });

  it('R9 #25 stato null insieme alle date del lavoro: lo stato resta rifiutato e le date si salvano', async () => {
    const p = await nuovoPreventivo();
    expect((await modifica(p.id, { stato: 'rifiutato' }))?.status).toBe(200);
    await modifica(p.id, { stato: null, lavoro_inizio: '2026-04-06', lavoro_fine: '2026-05-15' });
    const [r] = await sql`SELECT stato, lavoro_inizio::text AS i, lavoro_fine::text AS f FROM preventivi WHERE id = ${p.id}`;
    expect(r.stato).toBe('rifiutato');
    expect(r.i).toBe('2026-04-06');
    expect(r.f).toBe('2026-05-15');
  });

  it('R9 #26 stato null su tranches già presenti: le tranches nuove sostituiscono le vecchie, lo stato non cambia', async () => {
    const p = await nuovoPreventivo();
    expect((await modifica(p.id, { tranches_stato: [{ percentuale: 50, pagato: false }, { percentuale: 50, pagato: false }] }))?.status).toBe(200);
    await modifica(p.id, { stato: null, tranches_stato: [{ percentuale: 50, pagato: true }, { percentuale: 50, pagato: false }] });
    const dopo = await leggi(p.id);
    expect(dopo.stato).toBe('inviato');
    expect(dopo.tranches_stato).toEqual([
      { percentuale: 50, pagato: true },
      { percentuale: 50, pagato: false },
    ]);
  });

  it('R9 #27 da «archiviato» con firmatario rimesso a mano a «inviato»: date e firmatario tornano vuoti, nessuna email', async () => {
    const p = await nuovoPreventivo();
    await sql`UPDATE preventivi SET stato = 'archiviato', accettato_at = NOW() - interval '9 days',
      accettato_nome = 'Arch', accettato_email = 'arch@esempio.test', updated_at = NOW() - interval '2 days' WHERE id = ${p.id}`;
    expect((await modifica(p.id, { stato: 'inviato' }))?.status).toBe(200);
    const dopo = await leggi(p.id);
    expect(dopo.stato).toBe('inviato');
    expect(dopo.accettato_at).toBeNull();
    expect(dopo.accettato_nome).toBeNull();
    expect(dopo.accettato_email).toBeNull();
    expect(quanteEmail()).toBe(0);
  });

  // Quarto giro (risposte G3 e G4): «inviato» a mano sposta la scadenza come il reset e svuota anche IP, browser e conferma.
  it('R9 #29 «inviato» a mano su un rifiutato scaduto da 30 giorni (durata 30): scadenza a oggi + 15 (durata tagliata, P1) e il cliente può accettare dal link', async () => {
    const p = await nuovoPreventivo();
    await sql`UPDATE preventivi SET created_at = ${creatoFa(60)}::timestamptz, scadenza = ${giorno(-30)},
      stato = 'rifiutato', rifiutato_at = NOW() - interval '35 days' WHERE id = ${p.id}`;
    const attesa = piuGiorni(oggiRoma(), 15);
    expect((await modifica(p.id, { stato: 'inviato' }))?.status).toBe(200);
    expect(await scadenzaTesto(p.id)).toBe(attesa);
    const r = await accettaLink(p.token);
    expect(r?.status).toBe(200);
    const dopo = await leggi(p.id);
    expect(dopo.stato).toBe('accettato');
    expect(dopo.accettato_nome).toBe('Nuovo');
  });

  it('R9 #30 «inviato» a mano con la scadenza ancora futura: si sposta lo stesso a oggi + durata originale (7), non resta com\'era', async () => {
    const p = await nuovoPreventivo();
    // creato 3 giorni fa, scade fra 4: durata 7
    await sql`UPDATE preventivi SET created_at = ${creatoFa(3)}::timestamptz, scadenza = ${giorno(4)},
      stato = 'accettato', accettato_at = NOW() - interval '1 day' WHERE id = ${p.id}`;
    expect((await modifica(p.id, { stato: 'inviato' }))?.status).toBe(200);
    expect(await scadenzaTesto(p.id)).toBe(piuGiorni(oggiRoma(), 7));
  });

  it('R9 #31 «inviato» a mano su un archiviato senza scadenza: resta senza scadenza (NULL)', async () => {
    const p = await nuovoPreventivo();
    await sql`UPDATE preventivi SET created_at = ${creatoFa(50)}::timestamptz, scadenza = NULL,
      stato = 'archiviato', updated_at = NOW() - interval '3 days' WHERE id = ${p.id}`;
    expect((await modifica(p.id, { stato: 'inviato' }))?.status).toBe(200);
    expect(await scadenzaTesto(p.id)).toBeNull();
    expect((await leggi(p.id)).stato).toBe('inviato');
  });

  it('R9 #32 «inviato» a mano su un rifiutato con IP, browser e conferma: tutte e quattro le colonne tornano NULL', async () => {
    const p = await nuovoPreventivo();
    await sql`UPDATE preventivi SET stato = 'rifiutato', rifiutato_at = NOW() - interval '2 days',
      accettato_ip = '198.51.100.4', accettato_ua = 'Vecchio browser',
      conferma_email_at = NOW() - interval '9 days', conferma_email_errore = 'resend 500' WHERE id = ${p.id}`;
    expect((await modifica(p.id, { stato: 'inviato' }))?.status).toBe(200);
    const dopo = await leggi(p.id);
    expect(dopo.rifiutato_at).toBeNull();
    expect(dopo.accettato_ip).toBeNull();
    expect(dopo.accettato_ua).toBeNull();
    expect(dopo.conferma_email_at).toBeNull();
    expect(dopo.conferma_email_errore).toBeNull();
  });
});
