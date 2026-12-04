// Supporto comune ai test di sicurezza del collaudo (strato 3). Solo dati finti.
import { NextRequest } from 'next/server';
import type { Sql } from '@/test/db-pglite';

/** Tabella preventivi completa come in app/api/setup + colonne aggiunte a runtime. */
export async function creaSchemaCompleto(sql: Sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS preventivi (
      id SERIAL PRIMARY KEY,
      token TEXT UNIQUE NOT NULL,
      cliente_nome TEXT NOT NULL,
      cliente_azienda TEXT,
      cliente_email TEXT NOT NULL,
      oggetto TEXT NOT NULL,
      voci JSONB NOT NULL DEFAULT '[]',
      note TEXT,
      scadenza DATE,
      totale DECIMAL(10,2) NOT NULL,
      iva BOOLEAN DEFAULT true,
      meta JSONB,
      stato TEXT DEFAULT 'inviato',
      accettato_at TIMESTAMPTZ,
      accettato_ip TEXT,
      accettato_ua TEXT,
      accettato_nome TEXT,
      accettato_cognome TEXT,
      accettato_email TEXT,
      vuole_email BOOLEAN DEFAULT false,
      tranches_stato JSONB,
      lavoro_inizio DATE,
      lavoro_fine DATE,
      richiesta_tardiva JSONB,
      conferma_email_at TIMESTAMPTZ,
      conferma_email_errore TEXT,
      cliente_id INTEGER,
      rifiutato_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )
  `;
}

/** Data AAAA-MM-GG a n giorni da oggi. */
export const traGiorni = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

let seq = 0;
/** Inserisce un preventivo finto e restituisce la riga. */
export async function nuovoPreventivo(sql: Sql, campi: Partial<Record<string, unknown>> = {}) {
  seq += 1;
  const token = (campi.token as string) ?? `tok${seq}xyz`;
  const [p] = await sql`
    INSERT INTO preventivi (token, cliente_nome, cliente_email, oggetto, voci, totale, stato, scadenza, cliente_id, meta)
    VALUES (
      ${token}, ${(campi.cliente_nome as string) ?? 'Cliente Finto'}, ${(campi.cliente_email as string) ?? 'cliente@esempio.test'},
      ${(campi.oggetto as string) ?? 'Sito di prova'}, '[]', ${(campi.totale as number) ?? 1000},
      ${(campi.stato as string) ?? 'inviato'}, ${(campi.scadenza as string) ?? traGiorni(10)},
      ${(campi.cliente_id as number | null) ?? null}, ${campi.meta ? JSON.stringify(campi.meta) : null}
    ) RETURNING *`;
  return p;
}

/** NextRequest costruita a mano. */
export function richiesta(
  url: string,
  { method = 'GET', body, headers = {}, cookie }: { method?: string; body?: unknown; headers?: Record<string, string>; cookie?: string } = {}
) {
  const h: Record<string, string> = { 'user-agent': 'Mozilla/5.0 (Macintosh) Chrome/130', ...headers };
  if (cookie) h.cookie = cookie;
  if (body !== undefined && !h['content-type']) h['content-type'] = 'application/json';
  return new NextRequest(url, {
    method,
    headers: h,
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
}

export const parametri = <T extends Record<string, string>>(p: T) => ({ params: Promise.resolve(p) });

/** fetch finto: registra le chiamate e risponde 200 a Resend e PDFShift, 404 al resto. */
export function fetchFinto() {
  const chiamate: { url: string; body: unknown }[] = [];
  const f = async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    let body: unknown = init?.body;
    try {
      body = typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body;
    } catch {
      /* testo semplice */
    }
    chiamate.push({ url, body });
    if (url.startsWith('https://api.resend.com/')) return Response.json({ id: `em_${chiamate.length}` });
    if (url.startsWith('https://api.pdfshift.io/')) return new Response(new Uint8Array([37, 80, 68, 70]), { status: 200 });
    return new Response('non trovato', { status: 404 });
  };
  return { f, chiamate };
}
