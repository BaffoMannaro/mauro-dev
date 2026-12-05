// Nascosti · R26 · Modifica: inviato su inviato, archiviato a mano, stato null o assente, sezioni che non toccano il totale, voci non valide, scadenza spostata ai bordi
/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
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
  process.env.ADMIN_EMAIL = 'admin@esempio.test';
  process.env.MCP_AUTH_SECRET = 'segreto-finto-mcp';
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
import { ensureListinoSchema } from '@/lib/listino-db';
import { ensureScacchiSchema } from '@/lib/scacchi/db';
import { ensureMissioniSchema } from '@/lib/scacchi/missioni';
import { ensurePuzzleSchema } from '@/lib/scacchi/puzzle';
import { progressiFinali } from '@/lib/scacchi/finali-db';
import { allenamentiDal } from '@/lib/scacchi/allenamento';
import { inserisciPreventivo, modificaPreventivo } from '@/lib/preventivi';
import type { ModificaPreventivo } from '@/lib/preventivi';
import { McpServer, InMemoryTransport } from '@modelcontextprotocol/server';
import { Client } from '@modelcontextprotocol/client';
import { registraStrumenti } from '@/lib/mcp/tools';

type Riga = Record<string, any>;
const sql = dbSql as unknown as Sql;

const finisci = async () => {
  while (pendenti.length) await pendenti.shift();
};
let contatore = 0;
const uid = (p: string) => `${p}${++contatore}${Math.random().toString(36).slice(2, 7)}`;
const traGiorni = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const oggiRoma = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const piu = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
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
const email = () => rete.chiamate.filter((c) => c.url === 'https://api.resend.com/emails');

let client: Client;
type Esito = { isError: boolean; testo: string; json: any };
async function strumento(name: string, args: Record<string, unknown> = {}): Promise<Esito> {
  const r = (await client.callTool({ name, arguments: args })) as { content: { type: string; text: string }[]; isError?: boolean };
  await finisci();
  const testo = r.content?.[0]?.text ?? '';
  let json: any;
  try {
    json = JSON.parse(testo);
  } catch {
    json = undefined;
  }
  return { isError: r.isError === true, testo, json };
}
async function nonRiesce(name: string, args: Record<string, unknown>) {
  try {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean };
    await finisci();
    return r.isError === true;
  } catch {
    await finisci();
    return true;
  }
}
async function fotografia() {
  return {
    clienti: await sql`SELECT * FROM clienti ORDER BY id`,
    preventivi: await sql`SELECT * FROM preventivi ORDER BY id`,
    fatture: await sql`SELECT * FROM fatture ORDER BY id`,
    intestatari: await sql`SELECT * FROM intestatari ORDER BY id`,
    pagamenti_fattura: await sql`SELECT * FROM pagamenti_fattura ORDER BY id`,
    canoni: await sql`SELECT * FROM canoni ORDER BY id`,
    interventi: await sql`SELECT * FROM interventi ORDER BY id`,
    lavori: await sql`SELECT * FROM lavori ORDER BY id`,
    richieste: await sql`SELECT * FROM richieste ORDER BY id`,
    preventivi_visite: await sql`SELECT * FROM preventivi_visite ORDER BY id`,
    impostazioni: await sql`SELECT * FROM impostazioni ORDER BY chiave`,
    abbonamenti: await sql`SELECT * FROM abbonamenti ORDER BY id`,
    azioni: await sql`SELECT * FROM azioni ORDER BY id`,
    voci_azioni: await sql`SELECT * FROM voci_azioni ORDER BY chiave`,
  };
}

async function nuovoCliente() {
  const nome = uid('cliente');
  const [c] = await sql`INSERT INTO clienti (nome, email, portale_attivo) VALUES (${nome}, ${nome + '@esempio.test'}, true) RETURNING *`;
  return c as Riga;
}
async function leggi(id: number) {
  const [r] = await sql`SELECT *, to_char(scadenza, 'YYYY-MM-DD') AS scad FROM preventivi WHERE id = ${id}`;
  return r as Riga;
}
async function preventivoConMeta(items: { descrizione: string; quantita: number; prezzo: number }[] = [{ descrizione: 'Landing page', quantita: 1, prezzo: 1000 }]) {
  const cli = await nuovoCliente();
  const dati = {
    cliente: { nome: 'Dario Finto', email: `${uid('dario')}@esempio.test`, azienda: 'Prove Snc' },
    preventivo: { oggetto: uid('Landing page '), iva: false },
    sezioni: {
      intro: 'Grazie per la call di ieri: ecco la proposta per la landing page.',
      descrizione: 'Obiettivo: raccogliere contatti dalla campagna di primavera con una landing e un modulo.',
      voci: { items },
      tranches: [
        { descrizione: 'Alla firma', percentuale: 50 },
        { descrizione: 'Alla consegna', percentuale: 50 },
      ],
      tempi: 'Due settimane dalla firma',
      esclusioni: ['Testi', 'Foto'],
      manutenzione: { descrizione: 'Manutenzione annuale', prezzo: 200 },
    },
  };
  const p = (await inserisciPreventivo({
    cliente: { nome: dati.cliente.nome, email: dati.cliente.email, azienda: dati.cliente.azienda },
    oggetto: dati.preventivo.oggetto,
    voci: items,
    scadenza: traGiorni(10),
    iva: false,
    meta: dati,
  })) as Riga;
  await sql`UPDATE preventivi SET cliente_id = ${cli.id} WHERE id = ${p.id}`;
  return leggi(p.id);
}
const CREATO = '2026-01-10T12:00:00Z'; // giorno di creazione a Roma: 2026-01-10
async function chiudi(id: number, stato: 'accettato' | 'rifiutato' | 'archiviato', scadenza: string | null) {
  const acc = stato !== 'rifiutato';
  await sql`UPDATE preventivi SET stato = ${stato}, created_at = ${CREATO}, scadenza = ${scadenza},
    accettato_at = ${acc ? '2026-01-15T10:00:00Z' : null}, rifiutato_at = ${acc ? null : '2026-01-15T10:00:00Z'},
    accettato_nome = ${acc ? 'Ada' : null}, accettato_cognome = ${acc ? 'Finta' : null}, accettato_email = ${acc ? 'ada.firma@esempio.test' : null},
    accettato_ip = ${acc ? '203.0.113.7' : null}, accettato_ua = ${acc ? 'Mozilla/5.0 prova' : null},
    conferma_email_at = ${acc ? '2026-01-15T10:01:00Z' : null}, conferma_email_errore = ${acc ? 'errore finto' : null},
    updated_at = NOW() - interval '10 days'
    WHERE id = ${id}`;
}
const AZZERATE = [
  'accettato_at', 'rifiutato_at', 'accettato_nome', 'accettato_email',
  'accettato_ip', 'accettato_ua', 'conferma_email_at', 'conferma_email_errore',
];
const senza = (r: Riga, ...chiavi: string[]) => {
  const c = { ...r };
  for (const k of chiavi) delete c[k];
  return c;
};

beforeAll(async () => {
  await setup();
  await ensureCanoneSchema();
  await ensureVisiteSchema();
  await ensureTardivaSchema();
  await ensureConfermaSchema();
  await ensureListinoSchema();
  await ensureScacchiSchema();
  await ensureMissioniSchema();
  await ensurePuzzleSchema();
  await progressiFinali();
  await allenamentiDal(new Date().toISOString().slice(0, 10), null);
}, 60000);
// Un server MCP nuovo per ogni test (contratto §6): in produzione il server nasce a ogni richiesta.
beforeEach(async () => {
  const server = new McpServer({ name: 'collaudo', version: '1.0.0' });
  registraStrumenti(server);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  client = new Client({ name: 'collaudo-client', version: '1.0.0' });
  await client.connect(b);
});
beforeEach(() => {
  sessione.valore = null;
  rete = fetchFinto();
  vi.stubGlobal('fetch', rete.f);
});
afterEach(async () => {
  await finisci();
});

describe('R26 · modifica (casi nascosti)', () => {
  it('R26 #8 «inviato» su un preventivo già inviato (risposta H2): la riga resta identica, scadenza compresa', async () => {
    const p = await preventivoConMeta();
    await sql`UPDATE preventivi SET created_at = ${CREATO}, scadenza = ${traGiorni(3)}, updated_at = NOW() - interval '10 days' WHERE id = ${p.id}`;
    const prima = await leggi(p.id);
    const r = await strumento('modifica_preventivo', { id: p.id, stato: 'inviato' });
    expect(r.isError).toBe(false);
    expect(await leggi(p.id)).toEqual(prima);
    expect(email()).toHaveLength(0);
  });

  it('R26 #9 «archiviato» su un accettato (risposta H3): cambia solo lo stato e updated_at; scadenza, firmatario, accettato_at e conferma restano', async () => {
    const p = await preventivoConMeta();
    await chiudi(p.id, 'accettato', '2026-01-20');
    const prima = await leggi(p.id);
    const r = await strumento('modifica_preventivo', { id: p.id, stato: 'archiviato' });
    expect(r.isError).toBe(false);
    const dopo = await leggi(p.id);
    expect(dopo.stato).toBe('archiviato');
    expect(senza(dopo, 'stato', 'updated_at')).toEqual(senza(prima, 'stato', 'updated_at'));
    const [t] = await sql`SELECT updated_at > NOW() - interval '5 minutes' AS recente FROM preventivi WHERE id = ${p.id}`;
    expect(t.recente).toBe(true);
    expect(email()).toHaveLength(0);
  });

  it('R26 #10 «rifiutato» dallo strumento: scrive rifiutato_at, accettato_at resta vuoto, nessuna email', async () => {
    const p = await preventivoConMeta();
    const r = await strumento('modifica_preventivo', { id: p.id, stato: 'rifiutato' });
    expect(r.isError).toBe(false);
    const [d] = await sql`SELECT stato, rifiutato_at > NOW() - interval '5 minutes' AS recente, accettato_at FROM preventivi WHERE id = ${p.id}`;
    expect(d.stato).toBe('rifiutato');
    expect(d.recente).toBe(true);
    expect(d.accettato_at).toBeNull();
    expect(email()).toHaveLength(0);
  });

  it('R26 #11 funzione con stato null e tempi (risposta F12): lo stato resta com\'è, i tempi si salvano', async () => {
    const p = await preventivoConMeta();
    await chiudi(p.id, 'rifiutato', '2026-01-20');
    await modificaPreventivo(p.id, { stato: null, sezioni: { tempi: 'Un mese' } } as unknown as ModificaPreventivo);
    const d = await leggi(p.id);
    expect(d.stato).toBe('rifiutato');
    expect(d.meta.sezioni.tempi).toBe('Un mese');
    expect(d.rifiutato_at).not.toBeNull();
  });

  it('R26 #12 strumento senza stato, solo intro, su un archiviato: stato, accettato_at e scadenza non cambiano', async () => {
    const p = await preventivoConMeta();
    await chiudi(p.id, 'archiviato', '2026-01-20');
    const prima = await leggi(p.id);
    const r = await strumento('modifica_preventivo', { id: p.id, sezioni: { intro: 'Nuova introduzione, più breve e diretta.' } });
    expect(r.isError).toBe(false);
    const d = await leggi(p.id);
    expect(d.meta.sezioni.intro).toBe('Nuova introduzione, più breve e diretta.');
    expect(d.stato).toBe('archiviato');
    expect(d.accettato_at).toEqual(prima.accettato_at);
    expect(d.scad).toBe('2026-01-20');
  });

  it('R26 #13 cambia solo la manutenzione (da 200 a 900): il totale resta 1000', async () => {
    const p = await preventivoConMeta();
    const r = await strumento('modifica_preventivo', { id: p.id, sezioni: { manutenzione: { descrizione: 'Manutenzione evolutiva', prezzo: 900 } } });
    expect(r.isError).toBe(false);
    const d = await leggi(p.id);
    expect(Number(d.totale)).toBe(1000);
    expect(d.meta.sezioni.manutenzione).toEqual({ descrizione: 'Manutenzione evolutiva', prezzo: 900 });
    expect(d.voci).toEqual(p.voci);
  });

  it('R26 #14 tranches passate: sostituiscono l\'elenco intero; voci e totale restano', async () => {
    const p = await preventivoConMeta();
    const nuove = [
      { descrizione: 'Anticipo', percentuale: 30 },
      { descrizione: 'Stato avanzamento', percentuale: 30 },
      { descrizione: 'Saldo', percentuale: 40 },
    ];
    const r = await strumento('modifica_preventivo', { id: p.id, sezioni: { tranches: nuove } });
    expect(r.isError).toBe(false);
    const d = await leggi(p.id);
    expect(d.meta.sezioni.tranches).toEqual(nuove);
    expect(d.voci).toEqual(p.voci);
    expect(Number(d.totale)).toBe(1000);
  });

  it('R26 #15 tre voci sostituite da una sola: restano solo le voci passate e il totale è il loro', async () => {
    const p = await preventivoConMeta([
      { descrizione: 'Analisi', quantita: 1, prezzo: 300 },
      { descrizione: 'Grafica', quantita: 1, prezzo: 400 },
      { descrizione: 'Sviluppo', quantita: 2, prezzo: 500 },
    ]);
    expect(Number(p.totale)).toBe(1700);
    const r = await strumento('modifica_preventivo', { id: p.id, sezioni: { voci: { items: [{ descrizione: 'Pacchetto unico', quantita: 1, prezzo: 1200 }] } } });
    expect(r.isError).toBe(false);
    const d = await leggi(p.id);
    expect(d.voci).toEqual([{ descrizione: 'Pacchetto unico', quantita: 1, prezzo: 1200 }]);
    expect(Number(d.totale)).toBe(1200);
  });

  it('R26 #16 voci non valide (quantità 0, quantità negativa, elenco vuoto, prezzo testo, senza items): rifiutate, database identico', async () => {
    const p = await preventivoConMeta();
    const casi: unknown[] = [
      { items: [{ descrizione: 'Zero', quantita: 0, prezzo: 100 }] },
      { items: [{ descrizione: 'Negativa', quantita: -1, prezzo: 100 }] },
      { items: [] },
      { items: [{ descrizione: 'Testo', quantita: 1, prezzo: 'cento' }] },
      { modalita: 'a corpo' },
    ];
    for (const voci of casi) {
      const prima = await fotografia();
      expect(await nonRiesce('modifica_preventivo', { id: p.id, sezioni: { voci } })).toBe(true);
      expect(await fotografia()).toEqual(prima);
    }
  });

  it('R26 #17 funzione: «inviato» su un rifiutato con durata 0 (scadenza = giorno di creazione): nuova scadenza oggi (Roma), date vuote', async () => {
    const p = await preventivoConMeta();
    await chiudi(p.id, 'rifiutato', '2026-01-10');
    await modificaPreventivo(p.id, { stato: 'inviato' });
    const d = await leggi(p.id);
    expect(d.stato).toBe('inviato');
    expect(d.scad).toBe(oggiRoma());
    expect(d.rifiutato_at).toBeNull();
    expect(d.accettato_at).toBeNull();
    expect(email()).toHaveLength(0);
  });

  it('R26 #18 «inviato» su un accettato senza scadenza: la scadenza resta vuota, firmatario e conferma vuoti', async () => {
    const p = await preventivoConMeta();
    await chiudi(p.id, 'accettato', null);
    const r = await strumento('modifica_preventivo', { id: p.id, stato: 'inviato' });
    expect(r.isError).toBe(false);
    const d = await leggi(p.id);
    expect(d.stato).toBe('inviato');
    expect(d.scadenza).toBeNull();
    for (const c of AZZERATE) expect(d[c]).toBeNull();
  });

  // Durata di 14 giorni, sotto il tetto di 15 (P1): la scadenza spostata è oggi più 14.
  it('R26 #19 «inviato» su un archiviato con 14 giorni di durata: scadenza a oggi (Roma) più 14', async () => {
    const p = await preventivoConMeta();
    await chiudi(p.id, 'archiviato', '2026-01-24');
    const r = await strumento('modifica_preventivo', { id: p.id, stato: 'inviato' });
    expect(r.isError).toBe(false);
    const d = await leggi(p.id);
    expect(d.scad).toBe(piu(oggiRoma(), 14));
    for (const c of AZZERATE) expect(d[c]).toBeNull();
  });

  it('R26 #20 id di un preventivo inesistente: errore con un testo, database identico', async () => {
    const prima = await fotografia();
    const r = await strumento('modifica_preventivo', { id: 987654, sezioni: { tempi: 'Tre settimane' } });
    expect(r.isError).toBe(true);
    expect(r.testo.trim().length).toBeGreaterThan(0);
    expect(await fotografia()).toEqual(prima);
  });

  it('R26 #21 funzione con stato non ammesso («Accettato» maiuscolo): la riga non cambia', async () => {
    const p = await preventivoConMeta();
    const prima = await leggi(p.id);
    await modificaPreventivo(p.id, { stato: 'Accettato' } as unknown as ModificaPreventivo).catch(() => null);
    expect(await leggi(p.id)).toEqual(prima);
    expect(email()).toHaveLength(0);
  });

  it('R26 #22 voci con quantità frazionarie (1,5 × 100 e 2 × 0,25): totale 150,50, voci nell\'ordine passato', async () => {
    const p = await preventivoConMeta();
    const items = [
      { descrizione: 'Ore di sviluppo', quantita: 1.5, prezzo: 100 },
      { descrizione: 'Spese di invio', quantita: 2, prezzo: 0.25 },
    ];
    const r = await strumento('modifica_preventivo', { id: p.id, sezioni: { voci: { items } } });
    expect(r.isError).toBe(false);
    const d = await leggi(p.id);
    expect(Number(d.totale)).toBe(150.5);
    expect(d.voci).toEqual(items);
  });

  it('R26 #23 due modifiche di fila su sezioni diverse: la seconda non cancella la prima', async () => {
    const p = await preventivoConMeta();
    expect((await strumento('modifica_preventivo', { id: p.id, sezioni: { tempi: 'Quattro settimane' } })).isError).toBe(false);
    expect((await strumento('modifica_preventivo', { id: p.id, sezioni: { garanzia: 'Dodici mesi' } })).isError).toBe(false);
    const d = await leggi(p.id);
    expect(d.meta.sezioni.tempi).toBe('Quattro settimane');
    expect(d.meta.sezioni.garanzia).toBe('Dodici mesi');
    expect(d.meta.sezioni.esclusioni).toEqual(['Testi', 'Foto']);
  });

  it('R26 #26 preventivo creato senza meta, modificati i tempi: meta ha cliente, oggetto e voci presi dalle colonne più i tempi (risposta O19)', async () => {
    const em = `${uid('senzameta')}@esempio.test`;
    const voci = [
      { descrizione: 'Analisi', quantita: 1, prezzo: 250 },
      { descrizione: 'Sviluppo', quantita: 2, prezzo: 400 },
    ];
    const p = (await inserisciPreventivo({
      cliente: { nome: 'Fabio Senzameta', email: em },
      oggetto: 'Preventivo senza meta',
      voci,
      scadenza: traGiorni(10),
    })) as Riga;
    await sql`UPDATE preventivi SET meta = NULL WHERE id = ${p.id}`;
    const r = await strumento('modifica_preventivo', { id: p.id, sezioni: { tempi: 'Dieci giorni lavorativi' } });
    expect(r.isError).toBe(false);
    const d = await leggi(p.id);
    expect(d.meta.cliente.nome).toBe('Fabio Senzameta');
    expect(d.meta.cliente.email).toBe(em);
    expect(d.meta.preventivo.oggetto).toBe('Preventivo senza meta');
    expect(d.meta.sezioni.voci.items).toEqual(voci);
    expect(d.meta.sezioni.tempi).toBe('Dieci giorni lavorativi');
    expect(d.voci).toEqual(voci);
    expect(Number(d.totale)).toBe(1050);
    expect(d.oggetto).toBe('Preventivo senza meta');
  });

  it('R26 #27 solo l\'email del cliente: cambia la colonna cliente_email; nome, azienda e oggetto restano (risposta O18)', async () => {
    const p = await preventivoConMeta();
    const nuova = `${uid('solaemail')}@esempio.test`;
    const r = await strumento('modifica_preventivo', { id: p.id, cliente: { email: nuova } });
    expect(r.isError).toBe(false);
    const d = await leggi(p.id);
    expect(d.cliente_email).toBe(nuova);
    expect(d.meta.cliente.email).toBe(nuova);
    expect(d.cliente_nome).toBe('Dario Finto');
    expect(d.meta.cliente.nome).toBe('Dario Finto');
    expect(d.cliente_azienda).toBe('Prove Snc');
    expect(d.oggetto).toBe(p.oggetto);
  });

  it('R26 #28 funzione modificaPreventivo con azienda e oggetto: colonne cliente_azienda e oggetto aggiornate, cliente_nome invariato', async () => {
    const p = await preventivoConMeta();
    await modificaPreventivo(p.id, { cliente: { azienda: 'Gamma Sas' }, preventivo: { oggetto: 'Ecommerce rifatto' } });
    const d = await leggi(p.id);
    expect(d.cliente_azienda).toBe('Gamma Sas');
    expect(d.oggetto).toBe('Ecommerce rifatto');
    expect(d.cliente_nome).toBe('Dario Finto');
    expect(d.cliente_email).toBe(p.cliente_email);
  });

  /** Preventivo con meta.preventivo.data e scadenza scritte con SQL (non dipende da come la creazione taglia la scadenza). */
  async function conData(data: string, scadenza: string) {
    const p = await preventivoConMeta();
    const meta = { ...p.meta, preventivo: { ...p.meta.preventivo, data, scadenza } };
    await sql`UPDATE preventivi SET scadenza = ${scadenza}, meta = ${JSON.stringify(meta)}::jsonb WHERE id = ${p.id}`;
    return leggi(p.id);
  }

  it('R26 #29 si cambia solo la scadenza (data 2027-03-01 già nel preventivo): 2027-04-01 → 2027-03-16; 2027-03-16 resta; 2027-03-17 → 2027-03-16 (risposta O4)', async () => {
    const casi: [string, string][] = [
      ['2027-04-01', '2027-03-16'],
      ['2027-03-16', '2027-03-16'],
      ['2027-03-17', '2027-03-16'],
      ['2027-03-02', '2027-03-02'],
    ];
    for (const [nuova, attesa] of casi) {
      const p = await conData('2027-03-01', '2027-03-05');
      const r = await strumento('modifica_preventivo', { id: p.id, preventivo: { scadenza: nuova } });
      expect(r.isError, nuova).toBe(false);
      const d = await leggi(p.id);
      expect(d.scad, nuova).toBe(attesa);
      expect(d.meta.preventivo.scadenza, nuova).toBe(attesa);
    }
  });

  it('R26 #30 si cambia solo la data (da 2027-03-01 a 2027-02-01) con scadenza 2027-03-10: la scadenza si taglia a 2027-02-16 (risposta O4)', async () => {
    const p = await conData('2027-03-01', '2027-03-10');
    const r = await strumento('modifica_preventivo', { id: p.id, preventivo: { data: '2027-02-01' } });
    expect(r.isError).toBe(false);
    const d = await leggi(p.id);
    expect(d.scad).toBe('2027-02-16');
    expect(d.meta.preventivo.data).toBe('2027-02-01');
    expect(d.meta.preventivo.scadenza).toBe('2027-02-16');
  });

  it('R26 #32 funzione modificaPreventivo con data e scadenza a 60 giorni: colonna tagliata a data + 15', async () => {
    const p = await conData('2027-05-10', '2027-05-12');
    await modificaPreventivo(p.id, { preventivo: { data: '2027-06-01', scadenza: '2027-07-31' } });
    const d = await leggi(p.id);
    expect(d.scad).toBe('2027-06-16');
    expect(d.meta.preventivo.scadenza).toBe('2027-06-16');
  });

  it('R26 #33 sconto in modifica: voci 1 × 1000 e 1 × −250 → totale 750; voci con totale negativo rifiutate, nulla cambia (risposta O3)', async () => {
    const p = await preventivoConMeta();
    const items = [
      { descrizione: 'Sito', quantita: 1, prezzo: 1000 },
      { descrizione: 'Sconto fedeltà', quantita: 1, prezzo: -250 },
    ];
    const r = await strumento('modifica_preventivo', { id: p.id, sezioni: { voci: { items } } });
    expect(r.isError).toBe(false);
    const d = await leggi(p.id);
    expect(Number(d.totale)).toBe(750);
    expect(d.voci).toEqual(items);
    const prima = await fotografia();
    expect(
      await nonRiesce('modifica_preventivo', {
        id: p.id,
        sezioni: { voci: { items: [{ descrizione: 'Sito', quantita: 1, prezzo: 100 }, { descrizione: 'Sconto', quantita: 1, prezzo: -150 }] } },
      })
    ).toBe(true);
    expect(await fotografia()).toEqual(prima);
  });

  it('R26 #34 tre voci da 1 × 0,333 in modifica: totale 1,00 (arrotondato una volta sola, risposta O2)', async () => {
    const p = await preventivoConMeta();
    const items = [
      { descrizione: 'A', quantita: 1, prezzo: 0.333 },
      { descrizione: 'B', quantita: 1, prezzo: 0.333 },
      { descrizione: 'C', quantita: 1, prezzo: 0.333 },
    ];
    const r = await strumento('modifica_preventivo', { id: p.id, sezioni: { voci: { items } } });
    expect(r.isError).toBe(false);
    const [t] = await sql`SELECT totale::text AS t FROM preventivi WHERE id = ${p.id}`;
    expect(t.t).toBe('1.00');
  });

  it('R26 #35 «inviato» a mano con durate originali oltre 15 giorni: strumento su un rifiutato da 45 giorni e funzione su un accettato da 16 → oggi (Roma) più 15 (P1)', async () => {
    const a = await preventivoConMeta();
    await chiudi(a.id, 'rifiutato', '2026-02-24');
    const r = await strumento('modifica_preventivo', { id: a.id, stato: 'inviato' });
    expect(r.isError).toBe(false);
    const da = await leggi(a.id);
    expect(da.stato).toBe('inviato');
    expect(da.scad).toBe(piu(oggiRoma(), 15));
    const b = await preventivoConMeta();
    await chiudi(b.id, 'accettato', '2026-01-26');
    await modificaPreventivo(b.id, { stato: 'inviato' });
    const db = await leggi(b.id);
    expect(db.stato).toBe('inviato');
    expect(db.scad).toBe(piu(oggiRoma(), 15));
    for (const c of AZZERATE) expect(db[c]).toBeNull();
  });

  it('R26 #36 funzione modificaPreventivo che sposta la data dopo la scadenza attuale (data 2027-03-01 → 2027-03-20, scadenza 2027-03-05): rifiutata, la riga non cambia (P4)', async () => {
    const p = await conData('2027-03-01', '2027-03-05');
    const prima = await leggi(p.id);
    let rifiutata = false;
    try {
      await modificaPreventivo(p.id, { preventivo: { data: '2027-03-20' } });
    } catch {
      rifiutata = true;
    }
    expect(rifiutata).toBe(true);
    expect(await leggi(p.id)).toEqual(prima);
  });

  it('R26 #37 strumento con una scadenza prima della data (data 2027-03-01, scadenza 2027-02-27): errore, database identico (P4)', async () => {
    const p = await conData('2027-03-01', '2027-03-05');
    const prima = await fotografia();
    const r = await strumento('modifica_preventivo', { id: p.id, preventivo: { scadenza: '2027-02-27' } });
    expect(r.isError).toBe(true);
    expect(await fotografia()).toEqual(prima);
  });

  // Decisione Q8: lo stato rimesso a mano a «inviato» riesce anche con meta.preventivo.data nel futuro (P4 non vale);
  // la scadenza si sposta come nel reset: oggi più la durata originale (E13), tagliata a 15 (P1).
  it('R26 #38 «inviato» a mano con meta.preventivo.data nel 2099: strumento su un accettato (durata 10) e funzione su un rifiutato (durata 30) riescono', async () => {
    const a = await conData('2099-01-01', '2099-01-11');
    await chiudi(a.id, 'accettato', '2026-01-20');
    const r = await strumento('modifica_preventivo', { id: a.id, stato: 'inviato' });
    expect(r.isError).toBe(false);
    const da = await leggi(a.id);
    expect(da.stato).toBe('inviato');
    expect(da.scad).toBe(piu(oggiRoma(), 10));
    for (const c of AZZERATE) expect(da[c]).toBeNull();

    const b = await conData('2099-06-01', '2099-06-05');
    await chiudi(b.id, 'rifiutato', '2026-02-09');
    let fallita = false;
    try {
      await modificaPreventivo(b.id, { stato: 'inviato' });
    } catch {
      fallita = true;
    }
    expect(fallita).toBe(false);
    const db = await leggi(b.id);
    expect(db.stato).toBe('inviato');
    expect(db.scad).toBe(piu(oggiRoma(), 15));
    expect(db.rifiutato_at).toBeNull();
  });

  it('R26 #42 funzione modificaPreventivo: note e iva passate cambiano le colonne, "" → NULL; uno strumento che non le passa le lascia (S12)', async () => {
    const p = await preventivoConMeta();
    await sql`UPDATE preventivi SET note = 'Nota esistente', iva = false WHERE id = ${p.id}`;
    await modificaPreventivo(p.id, { sezioni: { tempi: 'Un mese' }, cliente: { email: `${uid('s12')}@esempio.test` } });
    let d = await leggi(p.id);
    expect({ note: d.note, iva: d.iva }).toEqual({ note: 'Nota esistente', iva: false });
    await modificaPreventivo(p.id, { sezioni: { note: 'Nota dalla funzione' }, preventivo: { iva: true } });
    d = await leggi(p.id);
    expect({ note: d.note, iva: d.iva }).toEqual({ note: 'Nota dalla funzione', iva: true });
    expect((await strumento('modifica_preventivo', { id: p.id, preventivo: { oggetto: 'Oggetto nuovo' }, sezioni: { garanzia: 'Sei mesi' } })).isError).toBe(false);
    d = await leggi(p.id);
    expect({ note: d.note, iva: d.iva }).toEqual({ note: 'Nota dalla funzione', iva: true });
    await modificaPreventivo(p.id, { sezioni: { note: '' } });
    d = await leggi(p.id);
    expect({ note: d.note, iva: d.iva }).toEqual({ note: null, iva: true });
    await modificaPreventivo(p.id, { preventivo: { iva: false } });
    d = await leggi(p.id);
    expect({ note: d.note, iva: d.iva }).toEqual({ note: null, iva: false });
  });

  it('R26 #43 scadenza "" come «non passata»: senza scadenza resta NULL; con la data cambiata vale la regola della data (2027-02-01 → 2027-02-16); con la funzione resta 2027-03-05 (S15)', async () => {
    const a = await preventivoConMeta();
    await sql`UPDATE preventivi SET scadenza = NULL WHERE id = ${a.id}`;
    const ra = await strumento('modifica_preventivo', { id: a.id, preventivo: { scadenza: '' } });
    expect(ra.isError).toBe(false);
    expect((await leggi(a.id)).scadenza).toBeNull();

    const b = await conData('2027-03-01', '2027-03-10');
    const rb = await strumento('modifica_preventivo', { id: b.id, preventivo: { data: '2027-02-01', scadenza: '' } });
    expect(rb.isError).toBe(false);
    const db = await leggi(b.id);
    expect(db.scad).toBe('2027-02-16');
    expect(db.meta.preventivo.scadenza).toBe('2027-02-16');

    const c = await conData('2027-03-01', '2027-03-05');
    await modificaPreventivo(c.id, { preventivo: { scadenza: '' } });
    const dc = await leggi(c.id);
    expect(dc.scad).toBe('2027-03-05');
    expect(dc.meta.preventivo.scadenza).toBe('2027-03-05');
  });

  it('R26 #44 tempi e stato accettato nella stessa chiamata su un inviato: tempi cambiati, accettato con accettato_at, nessuna email, la risposta dice accettato (F12, caso modifica 2)', async () => {
    const p = await preventivoConMeta();
    const r = await strumento('modifica_preventivo', { id: p.id, sezioni: { tempi: 'Consegna in 30 giorni' }, stato: 'accettato' });
    expect(r.isError).toBe(false);
    expect(r.json.stato).toBe('accettato');
    const d = await leggi(p.id);
    expect(d.stato).toBe('accettato');
    expect(d.meta.sezioni.tempi).toBe('Consegna in 30 giorni');
    const [t] = await sql`SELECT accettato_at > NOW() - interval '5 minutes' AS recente FROM preventivi WHERE id = ${p.id}`;
    expect(t.recente).toBe(true);
    expect(email()).toHaveLength(0);
  });

  it('R26 #45 preventivo senza meta, modifica con sezioni: {} e poi con cliente: {}: riga intera uguale, meta NULL e updated_at uguali (R26, caso modifica 3)', async () => {
    const p = (await inserisciPreventivo({
      cliente: { nome: 'Gino Senzameta', email: `${uid('vuoto')}@esempio.test` },
      oggetto: uid('Senza meta '),
      voci: [{ descrizione: 'Sito', quantita: 1, prezzo: 600 }],
      scadenza: traGiorni(10),
    })) as Riga;
    await sql`UPDATE preventivi SET meta = NULL, updated_at = NOW() - interval '10 days' WHERE id = ${p.id}`;
    const prima = await leggi(p.id);
    expect(prima.meta).toBeNull();
    const r1 = await strumento('modifica_preventivo', { id: p.id, sezioni: {} });
    expect(r1.isError).toBe(false);
    expect(await leggi(p.id)).toEqual(prima);
    const r2 = await strumento('modifica_preventivo', { id: p.id, cliente: {} });
    expect(r2.isError).toBe(false);
    expect(await leggi(p.id)).toEqual(prima);
  });

  it('R26 #46 funzione modificaPreventivo(999999, {}) su un id che non esiste: la promessa è rifiutata e il database non cambia (R18, caso modifica 4)', async () => {
    const prima = await fotografia();
    let rifiutata = false;
    try {
      await modificaPreventivo(999999, {});
    } catch {
      rifiutata = true;
    }
    expect(rifiutata).toBe(true);
    expect(await fotografia()).toEqual(prima);
  });

  it('R26 #47 meta con cliente.azienda «Vecchia Srl» e colonna «Alfa Srl»: dopo una modifica dei tempi meta.cliente.azienda è «Alfa Srl», presa dalla colonna (O19, caso modifica O19 1)', async () => {
    const em = `${uid('alfa')}@esempio.test`;
    const oggetto = uid('Sito Alfa ');
    const voci = [{ descrizione: 'Sito', quantita: 1, prezzo: 800 }];
    const meta = { cliente: { nome: 'Nora Finta', email: em, azienda: 'Vecchia Srl' }, preventivo: { oggetto }, sezioni: { voci: { items: voci } } };
    const p = (await inserisciPreventivo({ cliente: { nome: 'Nora Finta', email: em, azienda: 'Alfa Srl' }, oggetto, voci, scadenza: traGiorni(10), meta })) as Riga;
    await sql`UPDATE preventivi SET meta = ${JSON.stringify(meta)}::jsonb WHERE id = ${p.id}`;
    expect((await leggi(p.id)).cliente_azienda).toBe('Alfa Srl');
    const r = await strumento('modifica_preventivo', { id: p.id, sezioni: { tempi: 'Consegna in 30 giorni' } });
    expect(r.isError).toBe(false);
    const d = await leggi(p.id);
    expect(d.meta.cliente.azienda).toBe('Alfa Srl');
    expect(d.cliente_azienda).toBe('Alfa Srl');
    expect(d.meta.sezioni.tempi).toBe('Consegna in 30 giorni');
  });
});
