// Nascosti · R37 · Canone: riporto 0 e limiti 0/12, riporto valido un solo mese, bordi di extra e rimaste, valori fuori limite, cliente inesistente, sola lettura, interventi di altri clienti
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
const oggiRoma = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const primoDelMese = (delta: number) => {
  const o = oggiRoma();
  const anno = Number(o.slice(0, 4));
  const mese = Number(o.slice(5, 7));
  return new Date(Date.UTC(anno, mese - 1 + delta, 1)).toISOString().slice(0, 10);
};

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
    canoni: await sql`SELECT * FROM canoni ORDER BY id`,
    interventi: await sql`SELECT * FROM interventi ORDER BY id`,
    lavori: await sql`SELECT * FROM lavori ORDER BY id`,
    richieste: await sql`SELECT * FROM richieste ORDER BY id`,
    impostazioni: await sql`SELECT * FROM impostazioni ORDER BY chiave`,
  };
}

async function nuovoCliente() {
  const nome = uid('Cliente ');
  const mail = `${nome.replace(/\s/g, '').toLowerCase()}@esempio.test`;
  const [c] = await sql`INSERT INTO clienti (nome, email, portale_attivo) VALUES (${nome}, ${mail}, true) RETURNING *`;
  return c as Riga;
}
async function nuovoCanone(clienteId: number, oreMese: number, inizio: string, riporto = 1) {
  await sql`INSERT INTO canoni (cliente_id, ore_mese, prezzo_mese, tariffa_extra, inizio, riporto_mesi)
    VALUES (${clienteId}, ${oreMese}, 200, 50, ${inizio}, ${riporto})`;
}
async function intervento(clienteId: number, data: string, minuti: number) {
  await sql`INSERT INTO interventi (cliente_id, data, descrizione, minuti) VALUES (${clienteId}, ${data}, 'Intervento di prova', ${minuti})`;
}
async function meseCorrente(clienteId: number) {
  const r = await strumento('leggi_canone', { cliente_id: clienteId });
  expect(r.isError).toBe(false);
  const m = r.json.mese_corrente;
  return { incluse: m.incluse.minuti, riportate: m.riportate.minuti, usate: m.usate.minuti, rimaste: m.rimaste.minuti, extra: m.extra.minuti };
}
const BASE = { prezzo_mese: 200, tariffa_extra: 50 };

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

describe('R37 · canone (casi nascosti)', () => {
  it('R37 #7 riporto_mesi 0: le ore non usate il mese scorso non passano a questo mese', async () => {
    const c = await nuovoCliente();
    await nuovoCanone(c.id, 10, primoDelMese(-1), 0);
    expect(await meseCorrente(c.id)).toEqual({ incluse: 600, riportate: 0, usate: 0, rimaste: 600, extra: 0 });
  });

  it('R37 #8 le ore riportate valgono solo per il mese dopo: due mesi interi non usati danno 10 ore riportate, non 20', async () => {
    const c = await nuovoCliente();
    await nuovoCanone(c.id, 10, primoDelMese(-2));
    expect(await meseCorrente(c.id)).toEqual({ incluse: 600, riportate: 600, usate: 0, rimaste: 1200, extra: 0 });
  });

  it('R37 #9 bordi del monte ore senza riporto (canone da questo mese, 10 ore): rimaste ed extra per 0, 599, 600, 601 e 900 minuti usati', async () => {
    const casi: [number, number, number][] = [
      [0, 600, 0],
      [599, 1, 0],
      [600, 0, 0],
      [601, 0, 1],
      [900, 0, 300],
    ];
    for (const [usati, rimaste, extra] of casi) {
      const c = await nuovoCliente();
      await nuovoCanone(c.id, 10, primoDelMese(0));
      if (usati > 0) await intervento(c.id, primoDelMese(0), usati);
      expect(await meseCorrente(c.id)).toEqual({ incluse: 600, riportate: 0, usate: usati, rimaste, extra });
    }
  });

  it('R37 #10 con 4 ore riportate il monte del mese è 14 ore: 840 minuti usati → extra 0; 841 → extra 1 minuto', async () => {
    const a = await nuovoCliente();
    await nuovoCanone(a.id, 10, primoDelMese(-1));
    await intervento(a.id, primoDelMese(-1), 360);
    await intervento(a.id, primoDelMese(0), 840);
    expect(await meseCorrente(a.id)).toEqual({ incluse: 600, riportate: 240, usate: 840, rimaste: 0, extra: 0 });

    const b = await nuovoCliente();
    await nuovoCanone(b.id, 10, primoDelMese(-1));
    await intervento(b.id, primoDelMese(-1), 360);
    await intervento(b.id, primoDelMese(0), 841);
    expect(await meseCorrente(b.id)).toEqual({ incluse: 600, riportate: 240, usate: 841, rimaste: 0, extra: 1 });
  });

  it('R37 #11 riporto_mesi -1 e 2.5 rifiutati: nessun canone creato, nulla cambia', async () => {
    for (const riporto of [-1, 2.5]) {
      const c = await nuovoCliente();
      const prima = await fotografia();
      expect(await nonRiesce('imposta_canone', { cliente_id: c.id, ore_mese: 4, ...BASE, inizio: primoDelMese(0), riporto_mesi: riporto })).toBe(true);
      expect(await fotografia()).toEqual(prima);
    }
  });

  it('R37 #12 riporto_mesi ai limiti 0 e 12: accettati e salvati così', async () => {
    for (const riporto of [0, 12]) {
      const c = await nuovoCliente();
      const r = await strumento('imposta_canone', { cliente_id: c.id, ore_mese: 4, ...BASE, inizio: primoDelMese(0), riporto_mesi: riporto });
      expect(r.isError).toBe(false);
      expect(r.json.riporto_mesi).toBe(riporto);
      const [riga] = await sql`SELECT riporto_mesi FROM canoni WHERE cliente_id = ${c.id}`;
      expect(riga.riporto_mesi).toBe(riporto);
    }
  });

  it('R37 #13 ore_mese 0 o negativa: rifiutata, nulla cambia', async () => {
    for (const ore of [0, -2]) {
      const c = await nuovoCliente();
      const prima = await fotografia();
      expect(await nonRiesce('imposta_canone', { cliente_id: c.id, ore_mese: ore, ...BASE, inizio: primoDelMese(0) })).toBe(true);
      expect(await fotografia()).toEqual(prima);
    }
  });

  it('R37 #14 modifica di un canone esistente con riporto_mesi 13: rifiutata, il canone resta com\'era', async () => {
    const c = await nuovoCliente();
    const r = await strumento('imposta_canone', { cliente_id: c.id, ore_mese: 4, ...BASE, inizio: primoDelMese(0), riporto_mesi: 2 });
    expect(r.isError).toBe(false);
    const prima = await fotografia();
    expect(await nonRiesce('imposta_canone', { cliente_id: c.id, ore_mese: 9, ...BASE, inizio: primoDelMese(0), riporto_mesi: 13 })).toBe(true);
    expect(await fotografia()).toEqual(prima);
  });

  it('R37 #15 imposta_canone per un cliente che non esiste: isError con un motivo, nessun canone creato', async () => {
    const prima = await fotografia();
    const r = await strumento('imposta_canone', { cliente_id: 987654, ore_mese: 4, ...BASE, inizio: primoDelMese(0) });
    expect(r.isError).toBe(true);
    expect(r.testo.trim().length).toBeGreaterThan(0);
    expect(await fotografia()).toEqual(prima);
  });

  it('R37 #16 leggi_canone: una richiesta completata non è tra le aperte; lavori e richieste di un altro cliente non compaiono', async () => {
    const c = await nuovoCliente();
    const altro = await nuovoCliente();
    await nuovoCanone(c.id, 4, primoDelMese(0));
    const [aperta] = await sql`INSERT INTO richieste (cliente_id, testo) VALUES (${c.id}, 'Richiesta aperta di prova') RETURNING *`;
    await sql`INSERT INTO richieste (cliente_id, testo, stato) VALUES (${c.id}, 'Richiesta chiusa di prova', 'completata')`;
    await sql`INSERT INTO richieste (cliente_id, testo) VALUES (${altro.id}, 'Richiesta di un altro')`;
    const [lav] = await sql`INSERT INTO lavori (cliente_id, titolo) VALUES (${c.id}, 'Lavoro mio') RETURNING *`;
    await sql`INSERT INTO lavori (cliente_id, titolo) VALUES (${altro.id}, 'Lavoro di un altro')`;
    const r = await strumento('leggi_canone', { cliente_id: c.id });
    expect(r.isError).toBe(false);
    expect(r.json.richieste_aperte.map((x: any) => x.id)).toEqual([aperta.id]);
    expect(r.json.lavori.map((x: any) => x.id)).toEqual([lav.id]);
  });

  it('R37 #17 leggi_canone è di sola lettura: il database resta identico', async () => {
    const c = await nuovoCliente();
    await nuovoCanone(c.id, 4, primoDelMese(-1));
    await intervento(c.id, primoDelMese(-1), 30);
    await intervento(c.id, primoDelMese(0), 500);
    const prima = await fotografia();
    const r = await strumento('leggi_canone', { cliente_id: c.id });
    expect(r.isError).toBe(false);
    expect(await fotografia()).toEqual(prima);
  });

  it('R37 #18 cambiando ore_mese con imposta_canone il mese corrente usa il nuovo monte ore', async () => {
    const c = await nuovoCliente();
    expect((await strumento('imposta_canone', { cliente_id: c.id, ore_mese: 5, ...BASE, inizio: primoDelMese(0) })).isError).toBe(false);
    await intervento(c.id, primoDelMese(0), 420);
    expect(await meseCorrente(c.id)).toEqual({ incluse: 300, riportate: 0, usate: 420, rimaste: 0, extra: 120 });
    expect((await strumento('imposta_canone', { cliente_id: c.id, ore_mese: 8, ...BASE, inizio: primoDelMese(0) })).isError).toBe(false);
    expect(await meseCorrente(c.id)).toEqual({ incluse: 480, riportate: 0, usate: 420, rimaste: 60, extra: 0 });
    expect((await sql`SELECT COUNT(*)::int AS n FROM canoni WHERE cliente_id = ${c.id}`)[0].n).toBe(1);
  });

  it('R37 #19 gli interventi di un altro cliente non contano e quelli del cliente si sommano (30 + 45 + 90 minuti)', async () => {
    const c = await nuovoCliente();
    const altro = await nuovoCliente();
    await nuovoCanone(c.id, 3, primoDelMese(0));
    await nuovoCanone(altro.id, 3, primoDelMese(0));
    await intervento(c.id, primoDelMese(0), 30);
    await intervento(c.id, primoDelMese(0), 45);
    await intervento(c.id, primoDelMese(0), 90);
    await intervento(altro.id, primoDelMese(0), 170);
    expect(await meseCorrente(c.id)).toEqual({ incluse: 180, riportate: 0, usate: 165, rimaste: 15, extra: 0 });
    expect(await meseCorrente(altro.id)).toEqual({ incluse: 180, riportate: 0, usate: 170, rimaste: 10, extra: 0 });
  });

  it('R37 #20 due chiamate di imposta_canone su due clienti diversi: un canone ciascuno, nessuno sovrascrive l\'altro', async () => {
    const a = await nuovoCliente();
    const b = await nuovoCliente();
    expect((await strumento('imposta_canone', { cliente_id: a.id, ore_mese: 3, ...BASE, inizio: primoDelMese(0) })).isError).toBe(false);
    expect((await strumento('imposta_canone', { cliente_id: b.id, ore_mese: 7, ...BASE, inizio: primoDelMese(0) })).isError).toBe(false);
    const righe = await sql`SELECT cliente_id, ore_mese FROM canoni WHERE cliente_id IN (${a.id}, ${b.id}) ORDER BY cliente_id`;
    expect(righe.map((r: any) => [r.cliente_id, Number(r.ore_mese)])).toEqual([
      [a.id, 3],
      [b.id, 7],
    ]);
  });

  it('R37 #21 lo storico mesi è in minuti (risposta O50): mese scorso con 6 ore usate su 10 → incluse 600, usate 360, rimaste 240, riporto al mese dopo 240', async () => {
    const c = await nuovoCliente();
    await nuovoCanone(c.id, 10, primoDelMese(-1));
    await intervento(c.id, primoDelMese(-1), 360);
    const r = await strumento('leggi_canone', { cliente_id: c.id });
    expect(r.isError).toBe(false);
    const scorso = r.json.mesi.find((m: any) => m.mese === primoDelMese(-1).slice(0, 7));
    expect(scorso).toMatchObject({ incluse: 600, riportate: 0, usate: 360, extra: 0, rimaste: 240, riporto_prossimo: 240 });
  });

  it('R37 #22 prima le riportate (risposta O51): con 10 incluse + 10 riportate il mese scorso, al mese corrente passano 600, 600, 600, 300, 0, 0 minuti per 0, 300, 600, 900, 1200, 1500 minuti usati', async () => {
    const casi: [number, number][] = [
      [0, 600],
      [300, 600],
      [600, 600],
      [900, 300],
      [1200, 0],
      [1500, 0],
    ];
    for (const [usati, riportate] of casi) {
      const c = await nuovoCliente();
      await nuovoCanone(c.id, 10, primoDelMese(-2));
      if (usati > 0) await intervento(c.id, primoDelMese(-1), usati);
      const m = await meseCorrente(c.id);
      expect({ usati, riportate: m.riportate }).toEqual({ usati, riportate });
    }
  });

  it('R37 #23 riporto_mesi 2: si usano prima le ore riportate più vecchie (risposta O52); 600, 900, 1500, 1800 minuti usati il mese scorso → riportate 1200, 900, 300, 0', async () => {
    // canone da tre mesi fa, nessun intervento nei primi due mesi: il mese scorso ha 600 riportate che scadono (da tre mesi fa),
    // 600 riportate che valgono ancora questo mese (da due mesi fa) e 600 incluse
    const casi: [number, number][] = [
      [600, 1200],
      [900, 900],
      [1500, 300],
      [1800, 0],
    ];
    for (const [usati, riportate] of casi) {
      const c = await nuovoCliente();
      await nuovoCanone(c.id, 10, primoDelMese(-3), 2);
      await intervento(c.id, primoDelMese(-1), usati);
      const m = await meseCorrente(c.id);
      expect({ usati, riportate: m.riportate, incluse: m.incluse }).toEqual({ usati, riportate, incluse: 600 });
    }
  });

  it('R37 #24 imposta_canone su un canone esistente senza riporto_mesi, siti, note e fine: quei campi restano com\'erano (risposta O53)', async () => {
    const c = await nuovoCliente();
    const r1 = await strumento('imposta_canone', {
      cliente_id: c.id, ore_mese: 4, ...BASE, inizio: primoDelMese(0), fine: '2099-12-31', riporto_mesi: 3,
      siti: ['uno.esempio.test', 'due.esempio.test'], note: 'Nota del canone',
    });
    expect(r1.isError).toBe(false);
    const r2 = await strumento('imposta_canone', { cliente_id: c.id, ore_mese: 6, prezzo_mese: 300, tariffa_extra: 40, inizio: primoDelMese(0) });
    expect(r2.isError).toBe(false);
    const righe = await sql`SELECT ore_mese::float AS ore_mese, prezzo_mese::float AS prezzo_mese, tariffa_extra::float AS tariffa_extra,
      riporto_mesi, siti, note, to_char(fine, 'YYYY-MM-DD') AS fine FROM canoni WHERE cliente_id = ${c.id}`;
    expect(righe).toEqual([
      { ore_mese: 6, prezzo_mese: 300, tariffa_extra: 40, riporto_mesi: 3, siti: ['uno.esempio.test', 'due.esempio.test'], note: 'Nota del canone', fine: '2099-12-31' },
    ]);
  });

  it('R37 #25 leggi_canone di un cliente senza canone: nessun errore, canone null, e ci sono interventi, lavori e richieste aperte (risposta O54)', async () => {
    const c = await nuovoCliente();
    const [lav] = await sql`INSERT INTO lavori (cliente_id, titolo) VALUES (${c.id}, 'Lavoro senza canone') RETURNING id`;
    const [ric] = await sql`INSERT INTO richieste (cliente_id, testo, stato) VALUES (${c.id}, 'Richiesta senza canone', 'approvata') RETURNING id`;
    const [intv] = await sql`INSERT INTO interventi (cliente_id, data, descrizione, minuti, fuori_canone)
      VALUES (${c.id}, ${primoDelMese(0)}, 'Intervento senza canone', 45, true) RETURNING id`;
    const prima = await fotografia();
    const r = await strumento('leggi_canone', { cliente_id: c.id });
    expect(r.isError).toBe(false);
    expect(r.json.canone).toBeNull();
    expect(r.json.lavori.map((x: any) => x.id)).toEqual([lav.id]);
    expect(r.json.richieste_aperte.map((x: any) => x.id)).toEqual([ric.id]);
    expect(r.json.interventi_recenti.map((x: any) => x.id)).toEqual([intv.id]);
    expect(await fotografia()).toEqual(prima);
  });

  it('R37 #26 costo_extra del mese = minuti extra × tariffa_extra / 60, al centesimo (risposta O55)', async () => {
    // [tariffa, minuti usati su 10 ore, costo atteso]
    const casi: [number, number, number][] = [
      [45, 620, 15],
      [50, 607, 5.83],
      [50, 601, 0.83],
      [60, 690, 90],
      [50, 600, 0],
    ];
    for (const [tariffa, usati, costo] of casi) {
      const c = await nuovoCliente();
      await sql`INSERT INTO canoni (cliente_id, ore_mese, prezzo_mese, tariffa_extra, inizio, riporto_mesi)
        VALUES (${c.id}, 10, 200, ${tariffa}, ${primoDelMese(0)}, 1)`;
      await intervento(c.id, primoDelMese(0), usati);
      const r = await strumento('leggi_canone', { cliente_id: c.id });
      expect(r.isError).toBe(false);
      expect({ tariffa, usati, costo: r.json.mese_corrente.costo_extra }).toEqual({ tariffa, usati, costo });
    }
  });
});
