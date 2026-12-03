# Contratto · Mauro Dev App · collaudo cieco (strato 4)

Questo file dice **come si chiama** il codice e **che forma hanno** i dati. Non dice cosa fa il codice oggi: quello che deve fare sta nei requisiti (`requisiti.md`). Se un requisito e questo contratto sembrano in contrasto su un comportamento, vale il requisito.

Regole di lettura:
- Gli elenchi dei **codici HTTP** dicono quali codici una rotta usa oggi, non quali sono giusti né in quali casi escono. Quando un requisito chiede un rifiuto senza dire il codice, il test accetti qualunque risposta `4xx` (o `400`–`499`). Dove il requisito dice il codice (per esempio `401` in R17), il test controlli quel codice.
- Le **risposte di errore** hanno la forma `{ error: string }`, salvo dove è indicato altro.
- **Nessun test apre i file del progetto** fuori da quelli indicati qui. In particolare non si leggono i test che esistono già (`test/sicurezza-collaudo/`, `lib/**/*.test.ts`).
- Dati solo finti: email `@esempio.test`, nomi inventati, P.IVA inventate.

Copia del progetto: `/Users/mauro/Desktop/COLLAUDI/mauro-dev-prova` (Next 16, Postgres, vitest 5). Alias `@` = radice del progetto.

---

## 1. Come si scrive un test con il database

### 1.1 Dove mettere i test e come lanciarli

I file vanno **dentro** il progetto, con nome `*.test.ts` (vitest prende `**/*.test.ts` a partire dalla radice). Cartella consigliata: `test/collaudo-cieco/`.

Comando, dalla radice del progetto, un file o una cartella per volta:

```bash
npx vitest run test/collaudo-cieco --maxWorkers=1 --exclude '.stryker-tmp/**' --root /Users/mauro/Desktop/COLLAUDI/mauro-dev-prova
```

Non lanciare la suite intera e non toccare `.stryker-tmp/`.

### 1.2 Database finto

`test/db-pglite.ts` esporta:

| Nome | Firma | Note |
|---|---|---|
| `creaSql()` | `() => { db: PGlite; sql: Sql }` | Postgres vero in memoria. `sql` è un template tag come quello di Neon: ``await sql`SELECT … WHERE id = ${id}` `` restituisce un array di righe. I frammenti ``sql`…` `` annidati si inseriscono nel testo. |
| `Sql` | tipo | Il tipo di `sql`. |

Si sostituisce il modulo `@/lib/db` (che di default esporta il client Neon):

```ts
vi.mock('@/lib/db', async () => {
  const { creaSql } = await import('@/test/db-pglite');
  return { default: creaSql().sql };
});
import dbSql from '@/lib/db';
const sql = dbSql as unknown as Sql;
```

- Un database per **file** di test: tutti i test dello stesso file vedono le stesse tabelle e le stesse righe. Usa dati distinti per ogni test (nomi, email, token diversi) o svuota le tabelle che ti servono.
- Tipi restituiti da PGlite: `SERIAL`/`INTEGER` → `number`; `DECIMAL` → `string` (usa `Number(...)`); `DATE` e `TIMESTAMPTZ` → `Date`; `JSONB` → oggetto; `TEXT[]` → array; `BOOLEAN` → `boolean`.
- `NOW()` e `CURRENT_DATE` di PGlite usano l'orologio vero. Per le date usa valori calcolati rispetto a oggi (per esempio `new Date(Date.now() + n * 86400000).toISOString().slice(0, 10)`) e, per i timestamp, SQL come `NOW() - interval '31 days'`. Non usare i timer finti di vitest su tutto (`vi.useFakeTimers()` senza opzioni blocca PGlite).

### 1.3 Creare lo schema

Nessuna funzione crea da sola la tabella `preventivi`: la crea la rotta di setup. La sequenza completa, da chiamare una volta nel `beforeAll` del file, **dopo** il mock del database:

```ts
import { GET as setup } from '@/app/api/setup/route';
import { ensureCanoneSchema } from '@/lib/canone';
import { ensureVisiteSchema } from '@/lib/visite';
import { ensureTardivaSchema } from '@/lib/tardiva';
import { ensureConfermaSchema } from '@/lib/email-accettazione';

beforeAll(async () => {
  await setup();                // preventivi, clienti, fatture, impostazioni, abbonamenti
  await ensureCanoneSchema();   // chiama ensureFattureXmlSchema → ensurePortaleSchema → ensureClientiSchema;
                                // crea intestatari, pagamenti_fattura, canoni, interventi, lavori, richieste
  await ensureVisiteSchema();   // preventivi_visite
  await ensureTardivaSchema();  // preventivi.richiesta_tardiva
  await ensureConfermaSchema(); // preventivi.conferma_email_at, conferma_email_errore
}, 60000);
```

Le funzioni `ensure*` di `lib/schema.ts` (`ensureClientiSchema`, `ensurePortaleSchema`, `ensureFattureXmlSchema`, `migraPagamentiFattura`) sono comprese nella catena sopra.

**Clausola per chi corregge il codice:** questa sequenza resta valida. Se una correzione aggiunge tabelle o colonne, le aggiunge una di queste funzioni (o la rotta di setup), così i test non cambiano.

### 1.4 Sessione admin (`@/lib/auth`)

Le rotte admin chiamano `auth()` di next-auth. Nei test si sostituisce il modulo:

```ts
const sessione = vi.hoisted(() => ({ valore: null as null | { user: { email: string }; expires: string } }));
vi.mock('@/lib/auth', () => ({
  auth: vi.fn(async () => sessione.valore),
  signIn: vi.fn(),
  signOut: vi.fn(),
  handlers: { GET: vi.fn(), POST: vi.fn() },
}));
const ADMIN = { user: { email: 'admin@esempio.test' }, expires: '2099-01-01T00:00:00.000Z' };
// admin collegato:   sessione.valore = ADMIN
// nessuna sessione:  sessione.valore = null
```

Le rotte chiamate direttamente nei test non passano da `proxy.ts` (il middleware degli host): il test vede solo il controllo che fa la rotta.

### 1.5 `after()` di `next/server`

Alcune rotte rimandano lavoro (per esempio le email) con `after()`. Nei test si raccoglie e si aspetta a mano:

```ts
const pendenti = vi.hoisted(() => [] as Promise<unknown>[]);
vi.mock('next/server', async (orig) => ({
  ...(await orig<typeof import('next/server')>()),
  after: (fn: () => unknown) => { pendenti.push(Promise.resolve().then(fn)); },
}));
const finisci = async () => { while (pendenti.length) await pendenti.shift(); };
```

Chiama `await finisci()` dopo ogni chiamata a una rotta e **prima** di contare le email o di leggere il database. Mettilo anche in `afterEach`.

### 1.6 `fetch` (Resend e PDFShift)

Il progetto chiama servizi esterni solo con il `fetch` globale:
- Resend (email): `POST https://api.resend.com/emails`;
- PDFShift (PDF): `POST https://api.pdfshift.io/v3/convert/pdf`.

Fetch finto che registra tutto e risponde come i servizi:

```ts
function fetchFinto() {
  const chiamate: { url: string; body: unknown }[] = [];
  const f = async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    let body: unknown = init?.body;
    try { body = typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body; } catch { /* testo */ }
    chiamate.push({ url, body });
    if (url.startsWith('https://api.resend.com/')) return Response.json({ id: `em_${chiamate.length}` });
    if (url.startsWith('https://api.pdfshift.io/')) return new Response(new Uint8Array([37, 80, 68, 70]), { status: 200 });
    return new Response('non trovato', { status: 404 });
  };
  return { f, chiamate };
}
let rete = fetchFinto();
beforeEach(() => { rete = fetchFinto(); vi.stubGlobal('fetch', rete.f); });
```

Per simulare un servizio che non risponde, restituisci per quell'URL una `Response` con status `500`.

### 1.7 Variabili d'ambiente

Alcuni moduli le leggono **quando vengono caricati**: vanno impostate in `vi.hoisted`, prima degli import del progetto. Valori finti:

```ts
vi.hoisted(() => {
  process.env.CLIENT_AUTH_SECRET = 'segreto-finto-portale';   // firma dei token del portale
  process.env.RESEND_API_KEY = 'chiave-finta-resend';         // email
  process.env.PDFSHIFT_API_KEY = 'chiave-finta-pdfshift';     // PDF
  process.env.EMAIL_NOTIFICHE = 'mauro@esempio.test';         // indirizzo degli avvisi a Mauro
  process.env.EMAIL_FROM = 'Prove <prove@esempio.test>';      // mittente
  process.env.SITE_URL = 'https://sito.esempio.test';         // sito dei link pubblici /p/<token>
  process.env.APP_HOST = 'app.esempio.test';                  // host del gestionale
  process.env.CLIENT_URL = 'https://area.esempio.test';       // host del portale (link d'accesso)
});
```

Altre variabili lette dal progetto, che i test di questo contratto non devono impostare: `VERCEL_PROJECT_PRODUCTION_URL`, `CLIENT_HOST`, `AUTH_SECRET`, `NEXTAUTH_SECRET`, `MCP_AUTH_SECRET`, `MCP_TOKEN_VERSION`, `VERCEL`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `DATABASE_URL`.

### 1.8 Chiamare una rotta

Un handler di `app/**/route.ts` è una funzione esportata con il nome del metodo (`GET`, `POST`, `PATCH`, `DELETE`). Si importa e si chiama con una `NextRequest`; le rotte con segmenti dinamici (`[id]`, `[token]`) ricevono un secondo argomento `{ params: Promise<{ … }> }`, con valori **stringa**.

```ts
import { NextRequest } from 'next/server';

function richiesta(
  url: string,
  { method = 'GET', body, headers = {}, cookie }: { method?: string; body?: unknown; headers?: Record<string, string>; cookie?: string } = {}
) {
  const h: Record<string, string> = { 'user-agent': 'Mozilla/5.0 (Macintosh) Chrome/130', ...headers };
  if (cookie) h.cookie = cookie;
  if (body !== undefined && !h['content-type']) h['content-type'] = 'application/json';
  return new NextRequest(url, {
    method, headers: h,
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
}
const parametri = <T extends Record<string, string>>(p: T) => ({ params: Promise.resolve(p) });

// esempio
import { POST as reset } from '@/app/api/preventivi/[id]/reset/route';
const res = await reset(richiesta('https://app.esempio.test/api/preventivi/1/reset', { method: 'POST', body: { accettazione: true } }), parametri({ id: '1' }));
res.status;          // codice HTTP
await res.json();    // corpo JSON
res.headers.get('location'); res.headers.get('set-cookie');
```

- Intestazioni che le rotte possono leggere: `user-agent`, `x-forwarded-for` (IP del cliente), `host`, `cookie`. Mettile come farebbe un browser vero: `host` uguale all'host dell'URL.
- Un corpo non JSON si manda come stringa (`body: 'non json'`).
- Un'eccezione non gestita dentro un handler chiamato direttamente diventa una **Promise rifiutata** (in produzione Next risponderebbe `500`). Se un test vuole accettare entrambe le forme, usa `await handler(...).catch(() => null)`.

### 1.9 Sessione del portale

File `lib/client-auth.ts`:

| Esportazione | Firma |
|---|---|
| `CLIENT_COOKIE` | `'cliente_sessione'` (nome del cookie) |
| `createMagicToken` | `(clienteId: number) => Promise<string>` · token del link d'accesso (`/entra?token=…`) |
| `createSessionToken` | `(clienteId: number) => Promise<string>` · valore del cookie di sessione |
| `verifyClientToken` | `(token: string) => Promise<{ cid: number; scope: 'magic' \| 'session' } \| null>` |

File `lib/portale-session.ts`:

| Esportazione | Firma |
|---|---|
| `clienteDallaRichiesta` | `(req: NextRequest) => Promise<number \| null>` · id del cliente della sessione |

Forma dei token: JWT `HS256` firmato con `CLIENT_AUTH_SECRET`; payload `{ cid: number, scope: 'magic' | 'session', iat, exp }`. La libreria `jose` è installata (`SignJWT`) se un test di sicurezza deve costruire un token a mano; per una sessione normale usa `createSessionToken` o il percorso vero (`createMagicToken` → `GET /entra`).

Il cookie si manda nell'intestazione `cookie`:

```ts
const cookie = `${CLIENT_COOKIE}=${await createSessionToken(clienteId)}`;
await accettaPortale(richiesta('https://area.esempio.test/api/portale/accetta', { method: 'POST', body: { preventivo_id: 1 }, cookie }));
```

Il cookie impostato da una risposta si legge così:

```ts
const cookieDi = (res: Response) => res.headers.get('set-cookie')?.match(new RegExp(`${CLIENT_COOKIE}=([^;]*)`))?.[1] ?? '';
```

### 1.10 Richieste in contemporanea (opzionale)

PGlite esegue le query una alla volta e senza attese, quindi due chiamate lanciate con `Promise.all` difficilmente si intrecciano. Per simulare un database in rete si può aggiungere una latenza regolabile a ogni query (al posto del mock del §1.2):

```ts
const latenza = vi.hoisted(() => ({ ms: 0 }));
vi.mock('@/lib/db', async () => {
  const { creaSql } = await import('@/test/db-pglite');
  const { sql } = creaSql();
  const conLatenza = (strings: TemplateStringsArray, ...values: unknown[]) => {
    const q = sql(strings, ...values);
    const esegui = q.then.bind(q);
    (q as { then: unknown }).then = (ok: never, ko: never) =>
      new Promise((r) => setTimeout(r, latenza.ms)).then(() => esegui(ok, ko));
    return q;
  };
  return { default: conLatenza };
});
// nel test: latenza.ms = 20; await Promise.all([chiamata1, chiamata2]); latenza.ms = 0;
```

### 1.11 Esempio completo minimo

Crea un cliente e un preventivo e chiama le rotte principali. Non contiene asserzioni sul comportamento. Verificato: gira con il comando del §1.1 (2 test, 2 superati). Copia identica in `bozze/esempio-contratto.test.ts`.

```ts
// Esempio minimo del contratto: prepara il database finto, crea un cliente e un preventivo,
// chiama le rotte. Nessuna asserzione sul comportamento: controlla solo che le chiamate arrivino.
// Solo dati finti (@esempio.test).
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import type { Sql } from '@/test/db-pglite';

// 1. Variabili d'ambiente: PRIMA degli import del progetto (alcuni moduli le leggono al caricamento).
vi.hoisted(() => {
  process.env.CLIENT_AUTH_SECRET = 'segreto-finto-portale';
  process.env.RESEND_API_KEY = 'chiave-finta-resend';
  process.env.PDFSHIFT_API_KEY = 'chiave-finta-pdfshift';
  process.env.EMAIL_NOTIFICHE = 'mauro@esempio.test'; // indirizzo degli avvisi a Mauro
  process.env.EMAIL_FROM = 'Prove <prove@esempio.test>';
  process.env.SITE_URL = 'https://sito.esempio.test';
  process.env.APP_HOST = 'app.esempio.test';
  process.env.CLIENT_URL = 'https://area.esempio.test';
});

// 2. Database: Postgres in memoria (PGlite) al posto di Neon. Uno per file di test.
vi.mock('@/lib/db', async () => {
  const { creaSql } = await import('@/test/db-pglite');
  return { default: creaSql().sql };
});

// 3. Sessione admin (next-auth): null = nessuna sessione; un oggetto = admin collegato.
const sessione = vi.hoisted(() => ({ valore: null as null | { user: { email: string }; expires: string } }));
vi.mock('@/lib/auth', () => ({
  auth: vi.fn(async () => sessione.valore),
  signIn: vi.fn(),
  signOut: vi.fn(),
  handlers: { GET: vi.fn(), POST: vi.fn() },
}));
const ADMIN = { user: { email: 'admin@esempio.test' }, expires: '2099-01-01T00:00:00.000Z' };

// 4. after() di next/server: le funzioni rimandate si raccolgono e si aspettano a mano.
const pendenti = vi.hoisted(() => [] as Promise<unknown>[]);
vi.mock('next/server', async (orig) => ({
  ...(await orig<typeof import('next/server')>()),
  after: (fn: () => unknown) => {
    pendenti.push(Promise.resolve().then(fn));
  },
}));
const finisci = async () => {
  while (pendenti.length) await pendenti.shift();
};

// 5. Componente client della pagina pubblica: sostituito, così si leggono solo le props.
vi.mock('@/components/PreventivoCliente', () => ({ default: function PreventivoCliente() { return null; } }));

// Import del progetto (dopo i mock).
import dbSql from '@/lib/db';
import { GET as setup } from '@/app/api/setup/route';
import { ensureCanoneSchema } from '@/lib/canone';
import { ensureVisiteSchema } from '@/lib/visite';
import { ensureTardivaSchema } from '@/lib/tardiva';
import { ensureConfermaSchema } from '@/lib/email-accettazione';
import { inserisciPreventivo } from '@/lib/preventivi';
import { CLIENT_COOKIE, createMagicToken, createSessionToken } from '@/lib/client-auth';
import { caricaArea } from '@/lib/area-cliente';
import { POST as accettaPubblico } from '@/app/api/p/[token]/accetta/route';
import { POST as accettaPortale } from '@/app/api/portale/accetta/route';
import { POST as resetAdmin } from '@/app/api/preventivi/[id]/reset/route';
import { GET as entra } from '@/app/entra/route';
import PreventivoPage from '@/app/p/[token]/page';
import { McpServer, InMemoryTransport } from '@modelcontextprotocol/server';
import { Client } from '@modelcontextprotocol/client';
import { registraStrumenti } from '@/lib/mcp/tools';

const sql = dbSql as unknown as Sql;

// ── Aiuti ──
const HOST = 'https://area.esempio.test';

function richiesta(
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
const parametri = <T extends Record<string, string>>(p: T) => ({ params: Promise.resolve(p) });

/** fetch finto: registra ogni chiamata; 200 a Resend e PDFShift, 404 al resto. */
function fetchFinto() {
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
let rete = fetchFinto();

/** Email mandate finora: una voce per chiamata a Resend. */
const email = () =>
  rete.chiamate
    .filter((c) => c.url === 'https://api.resend.com/emails')
    .map((c) => c.body as { from: string; to: string[]; subject: string; html: string; text: string; reply_to?: string });

/** La pagina ha chiamato notFound() di Next? */
const nonTrovata = (e: unknown) => (e as { digest?: string } | null)?.digest?.startsWith('NEXT_HTTP_ERROR_FALLBACK;404') === true;

async function nuovoCliente(nome: string) {
  const [c] = await sql`
    INSERT INTO clienti (nome, email, portale_attivo)
    VALUES (${nome}, ${nome.toLowerCase() + '@esempio.test'}, true) RETURNING *`;
  return c;
}

// ── Preparazione ──
beforeAll(async () => {
  await setup(); // preventivi, clienti, fatture, impostazioni, abbonamenti
  await ensureCanoneSchema(); // + colonne di clienti/fatture, intestatari, pagamenti_fattura, canoni, interventi, lavori, richieste
  await ensureVisiteSchema(); // preventivi_visite
  await ensureTardivaSchema(); // preventivi.richiesta_tardiva
  await ensureConfermaSchema(); // preventivi.conferma_email_at, conferma_email_errore
}, 60000);

beforeEach(() => {
  sessione.valore = null;
  rete = fetchFinto();
  vi.stubGlobal('fetch', rete.f);
});

afterEach(async () => {
  await finisci();
});

describe('esempio del contratto', () => {
  it('crea un cliente e un preventivo e chiama le rotte', async () => {
    const cliente = await nuovoCliente('Ada');
    const p = await inserisciPreventivo({
      cliente: { nome: 'Ada Finta', email: 'ada@esempio.test' },
      oggetto: 'Sito di prova',
      voci: [{ descrizione: 'Sviluppo', quantita: 1, prezzo: 1000 }],
      scadenza: new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10),
    });
    await sql`UPDATE preventivi SET cliente_id = ${cliente.id} WHERE id = ${p.id}`;

    // Rotta pubblica, anonima, con il token del preventivo.
    const r1 = await accettaPubblico(
      richiesta(`https://sito.esempio.test/api/p/${p.token}/accetta`, {
        method: 'POST',
        body: { nome: 'Ada', cognome: 'Finta', email: 'firmataria@esempio.test' },
      }),
      parametri({ token: p.token })
    );
    await finisci(); // prima di contare le email
    expect(typeof r1.status).toBe('number');
    expect(Array.isArray(email())).toBe(true);

    // Rotta del portale con il cookie di sessione del cliente.
    const cookie = `${CLIENT_COOKIE}=${await createSessionToken(cliente.id)}`;
    const r2 = await accettaPortale(richiesta(`${HOST}/api/portale/accetta`, { method: 'POST', body: { preventivo_id: p.id }, cookie }));
    expect(typeof r2.status).toBe('number');

    // Rotta admin con la sessione admin.
    sessione.valore = ADMIN;
    const r3 = await resetAdmin(
      richiesta(`https://app.esempio.test/api/preventivi/${p.id}/reset`, { method: 'POST', body: { accettazione: true } }),
      parametri({ id: String(p.id) })
    );
    expect(typeof r3.status).toBe('number');
    sessione.valore = null;

    // Link d'accesso al portale: GET /entra?token=…
    const magic = await createMagicToken(cliente.id);
    const r4 = await entra(richiesta(`${HOST}/entra?token=${encodeURIComponent(magic)}`, { headers: { host: 'area.esempio.test' } }));
    const location = r4.headers.get('location');
    const nuovoCookie = r4.headers.get('set-cookie')?.match(new RegExp(`${CLIENT_COOKIE}=([^;]*)`))?.[1] ?? '';
    expect(typeof location === 'string' || location === null).toBe(true);
    expect(typeof nuovoCookie).toBe('string');

    // Pagina pubblica: si chiama come funzione e si leggono le props dell'elemento restituito.
    let props: Record<string, unknown> | null = null;
    let errore: unknown = null;
    try {
      const el = (await PreventivoPage({ params: Promise.resolve({ token: p.token }), searchParams: Promise.resolve({}) })) as {
        props: Record<string, unknown>;
      };
      props = el.props;
    } catch (e) {
      errore = e;
    }
    expect(props !== null || nonTrovata(errore)).toBe(true);

    // Cosa vede il cliente.
    const oggi = new Date().toISOString().slice(0, 10);
    const area = await caricaArea(cliente.id, oggi);
    expect(area === null || typeof area === 'object').toBe(true);

    // Lettura diretta del database.
    const [riga] = await sql`SELECT * FROM preventivi WHERE id = ${p.id}`;
    expect(riga.id).toBe(p.id);
  });

  it('chiama uno strumento MCP con un client in memoria', async () => {
    const server = new McpServer({ name: 'prova', version: '1.0.0' });
    registraStrumenti(server);
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    const client = new Client({ name: 'prova-client', version: '1.0.0' });
    await client.connect(b);

    const { tools } = await client.listTools();
    expect(Array.isArray(tools)).toBe(true);

    const r = (await client.callTool({ name: 'gestisci_accettazione_tardiva', arguments: { id: 999999, azione: 'rifiuta' } })) as {
      content: { type: string; text: string }[];
      isError?: boolean;
    };
    expect(Array.isArray(r.content)).toBe(true);
  });
});
```

---

## 2. Tabelle

Struttura dopo la sequenza del §1.3. Nessuna colonna `cliente_id` ha un vincolo di chiave esterna dichiarato: il legame è solo per valore. L'unico vincolo dichiarato è `pagamenti_fattura.fattura_id`.

### `clienti` (la «scheda»)

| Colonna | Tipo |
|---|---|
| `id` | `SERIAL PRIMARY KEY` |
| `nome` | `TEXT NOT NULL` |
| `azienda`, `email`, `telefono`, `piva`, `codice_fiscale`, `indirizzo`, `pec`, `codice_sdi`, `note` | `TEXT` |
| `data_inizio` | `DATE DEFAULT CURRENT_DATE` |
| `fonte` | `TEXT` · valori: `'diretto'`, `'astrolancer'`, `'cream'`, `NULL` |
| `portale_attivo` | `BOOLEAN DEFAULT false` |
| `ultimo_accesso_portale` | `TIMESTAMPTZ` |
| `created_at`, `updated_at` | `TIMESTAMPTZ DEFAULT NOW()` |

### `preventivi`

| Colonna | Tipo |
|---|---|
| `id` | `SERIAL PRIMARY KEY` |
| `token` | `TEXT UNIQUE NOT NULL` (il segmento `/p/<token>`) |
| `cliente_id` | `INTEGER` → `clienti.id` |
| `cliente_nome` | `TEXT NOT NULL` |
| `cliente_azienda` | `TEXT` |
| `cliente_email` | `TEXT NOT NULL` |
| `oggetto` | `TEXT NOT NULL` |
| `voci` | `JSONB NOT NULL` · `{ descrizione: string; quantita: number; prezzo: number }[]` |
| `note` | `TEXT` |
| `scadenza` | `DATE` |
| `totale` | `DECIMAL(10,2) NOT NULL` (euro) |
| `iva` | `BOOLEAN DEFAULT true` |
| `meta` | `JSONB` · forma `PreventivoJson`, vedi sotto |
| `stato` | `TEXT DEFAULT 'inviato'` · valori ammessi: `'inviato'`, `'accettato'`, `'rifiutato'`, `'archiviato'` |
| `accettato_at` | `TIMESTAMPTZ` |
| `accettato_ip`, `accettato_ua` | `TEXT` |
| `accettato_nome`, `accettato_cognome`, `accettato_email` | `TEXT` (il firmatario) |
| `vuole_email` | `BOOLEAN DEFAULT false` |
| `rifiutato_at` | `TIMESTAMPTZ` |
| `tranches_stato` | `JSONB` · `{ percentuale: number; pagato: boolean }[]` |
| `lavoro_inizio`, `lavoro_fine` | `DATE` |
| `richiesta_tardiva` | `JSONB` · forma `RichiestaTardiva`, vedi sotto |
| `conferma_email_at` | `TIMESTAMPTZ` |
| `conferma_email_errore` | `TEXT` |
| `created_at`, `updated_at` | `TIMESTAMPTZ DEFAULT NOW()` |

`PreventivoJson` (colonna `meta`, tutti i campi facoltativi salvo dove indicato):

```ts
{
  cliente: { nome: string; email: string; azienda?: string; piva?: string; telefono?: string };
  preventivo: { oggetto: string; data?: string; scadenza?: string; iva?: boolean; modalita_pagamento?: string; schema_pagamento?: string };
  sezioni: {
    intro?: string; descrizione?: string;
    voci?: { modalita?: string; items: { descrizione: string; quantita: number; prezzo: number }[] };
    tranches?: { descrizione: string; percentuale: number }[];
    tempi?: string; garanzia?: string; esclusioni?: string[];
    manutenzione?: { descrizione: string; prezzo: number };
    fasi_successive?: string; note?: string;
  };
}
```

`RichiestaTardiva` (colonna `richiesta_tardiva`):

```ts
{ nome: string; cognome: string; email: string; messaggio: string | null; ip: string | null; ua: string | null;
  inviata_at: string /* ISO */; esito?: 'approvata' | 'riaperta' | 'rifiutata'; esito_at?: string }
```

### `fatture`

| Colonna | Tipo |
|---|---|
| `id` | `SERIAL PRIMARY KEY` |
| `cliente_id` | `INTEGER` (può essere `NULL`) → `clienti.id` |
| `intestatario_id` | `INTEGER` → `intestatari.id` |
| `preventivo_id` | `INTEGER` → `preventivi.id` |
| `numero` | `TEXT` |
| `anno` | `INTEGER` |
| `importo` | `DECIMAL(10,2)` (euro, totale documento) |
| `imponibile`, `contributo` | `DECIMAL(10,2)` |
| `data` | `DATE` |
| `stato` | `TEXT DEFAULT 'da_pagare'` · valori: `'da_pagare'`, `'parziale'`, `'pagata'` |
| `pagata_il` | `DATE` |
| `pdf_url` | `TEXT` |
| `note` | `TEXT` |
| `xml` | `TEXT` (FatturaPA) |
| `cliente_nome`, `cliente_piva` | `TEXT` |
| `con_logo` | `BOOLEAN DEFAULT true` |
| `created_at`, `updated_at` | `TIMESTAMPTZ DEFAULT NOW()` |

Indice unico `fatture_xml_numero_anno` su `(numero, anno) WHERE xml IS NOT NULL`: due fatture con XML non possono avere stessi numero e anno.

XML minimo che il parser delle fatture accetta (per i test che chiedono il PDF di una fattura):

```xml
<FatturaElettronica><FatturaElettronicaHeader><CedentePrestatore/><CessionarioCommittente/></FatturaElettronicaHeader><FatturaElettronicaBody><DatiBeniServizi><DettaglioLinee><NumeroLinea>1</NumeroLinea><Descrizione>Lavoro di prova</Descrizione><PrezzoTotale>300</PrezzoTotale></DettaglioLinee></DatiBeniServizi></FatturaElettronicaBody></FatturaElettronica>
```

### `intestatari` (società che ricevono le fatture)

| Colonna | Tipo |
|---|---|
| `id` | `SERIAL PRIMARY KEY` |
| `chiave` | `TEXT UNIQUE NOT NULL` |
| `denominazione` | `TEXT NOT NULL` |
| `piva`, `codice_fiscale`, `indirizzo`, `localita`, `codice_destinatario`, `pec` | `TEXT` |
| `cliente_id` | `INTEGER` → `clienti.id` |
| `dati_al` | `DATE` |
| `created_at`, `updated_at` | `TIMESTAMPTZ DEFAULT NOW()` |

### `pagamenti_fattura`

| Colonna | Tipo |
|---|---|
| `id` | `SERIAL PRIMARY KEY` |
| `fattura_id` | `INTEGER NOT NULL REFERENCES fatture(id) ON DELETE CASCADE` |
| `data` | `DATE NOT NULL` |
| `importo` | `INTEGER NOT NULL CHECK (importo > 0)` · **centesimi** |
| `metodo`, `nota` | `TEXT` |
| `creato_il` | `TIMESTAMPTZ NOT NULL DEFAULT NOW()` |

Legame con la scheda: `pagamenti_fattura.fattura_id` → `fatture.id` → `fatture.cliente_id` (o `fatture.intestatario_id` → `intestatari.cliente_id`).

### `canoni`

| Colonna | Tipo |
|---|---|
| `id` | `SERIAL PRIMARY KEY` |
| `cliente_id` | `INTEGER NOT NULL` → `clienti.id` · indice **unico** `canoni_cliente` (un canone per scheda) |
| `ore_mese` | `DECIMAL(6,2) NOT NULL` |
| `prezzo_mese`, `tariffa_extra` | `DECIMAL(10,2) NOT NULL` |
| `inizio` | `DATE NOT NULL` |
| `fine` | `DATE` |
| `riporto_mesi` | `INTEGER NOT NULL DEFAULT 1` |
| `siti` | `TEXT[] NOT NULL DEFAULT '{}'` |
| `note` | `TEXT` |
| `created_at`, `updated_at` | `TIMESTAMPTZ DEFAULT NOW()` |

### `interventi`

| Colonna | Tipo |
|---|---|
| `id` | `SERIAL PRIMARY KEY` |
| `cliente_id` | `INTEGER NOT NULL` → `clienti.id` |
| `data` | `DATE NOT NULL` |
| `sito`, `richiesto_da` | `TEXT` |
| `descrizione` | `TEXT NOT NULL` |
| `minuti` | `INTEGER NOT NULL CHECK (minuti > 0)` |
| `fuori_canone` | `BOOLEAN NOT NULL DEFAULT false` |
| `richiesta_id` | `INTEGER` → `richieste.id` |
| `lavoro_id` | `INTEGER` → `lavori.id` |
| `created_at` | `TIMESTAMPTZ DEFAULT NOW()` |

### `lavori`

| Colonna | Tipo |
|---|---|
| `id` | `SERIAL PRIMARY KEY` |
| `cliente_id` | `INTEGER NOT NULL` → `clienti.id` |
| `preventivo_id` | `INTEGER` → `preventivi.id` |
| `titolo` | `TEXT NOT NULL` |
| `sito`, `attesa_cliente`, `note` | `TEXT` |
| `stato` | `TEXT NOT NULL DEFAULT 'da_avviare'` · valori: `'da_avviare'`, `'in_corso'`, `'attesa_cliente'`, `'completato'` |
| `inizio`, `consegna_prevista`, `completato_il` | `DATE` |
| `ore_stimate` | `DECIMAL(6,2)` |
| `created_at`, `updated_at` | `TIMESTAMPTZ DEFAULT NOW()` |

### `richieste`

| Colonna | Tipo |
|---|---|
| `id` | `SERIAL PRIMARY KEY` |
| `cliente_id` | `INTEGER NOT NULL` → `clienti.id` |
| `sito`, `risposta` | `TEXT` |
| `testo` | `TEXT NOT NULL` |
| `urgente` | `BOOLEAN NOT NULL DEFAULT false` |
| `stato` | `TEXT NOT NULL DEFAULT 'nuova'` · valori: `'nuova'`, `'stimata'`, `'approvata'`, `'rifiutata'`, `'completata'` |
| `ore_stimate` | `DECIMAL(6,2)` |
| `consegna_prevista` | `DATE` |
| `created_at` | `TIMESTAMPTZ DEFAULT NOW()` |
| `stimata_il`, `decisa_il`, `completata_il` | `TIMESTAMPTZ` |

### `preventivi_visite` (aperture del link pubblico)

| Colonna | Tipo |
|---|---|
| `id` | `SERIAL PRIMARY KEY` |
| `preventivo_id` | `INTEGER NOT NULL` → `preventivi.id` |
| `visita_id` | `TEXT UNIQUE NOT NULL` |
| `iniziata_at`, `ultima_at` | `TIMESTAMPTZ DEFAULT NOW()` |
| `durata_s` | `INTEGER DEFAULT 0` |
| `sezioni` | `TEXT[] DEFAULT '{}'` |
| `pdf` | `BOOLEAN DEFAULT false` |
| `dispositivo`, `browser`, `sistema`, `citta`, `paese`, `referrer` | `TEXT` |

Legame con la scheda: `preventivi_visite.preventivo_id` → `preventivi.cliente_id`.

### Riepilogo dei legami con `clienti.id`

| Tabella | Colonna |
|---|---|
| `preventivi` | `cliente_id` |
| `fatture` | `cliente_id` (e indirettamente `intestatario_id`) |
| `intestatari` | `cliente_id` |
| `canoni` | `cliente_id` |
| `interventi` | `cliente_id` |
| `lavori` | `cliente_id` |
| `richieste` | `cliente_id` |
| `pagamenti_fattura` | tramite `fattura_id` |
| `preventivi_visite` | tramite `preventivo_id` |

---

## 3. Rotte e funzioni

Chiamanti:
- **anonimo**: chiunque abbia il link, nessun cookie e nessuna sessione admin;
- **cliente**: cookie `cliente_sessione` (§1.9);
- **admin**: `auth()` restituisce una sessione (§1.4).

### 3.1 Link pubblico del preventivo

#### `POST /api/p/[token]/accetta`
- File: `app/api/p/[token]/accetta/route.ts`, export `POST(req, { params: Promise<{ token: string }> })`.
- Chiamante: anonimo.
- Corpo JSON: `{ nome: string; cognome: string; email: string }`.
- Intestazioni lette: `x-forwarded-for`, `user-agent`.
- Successo: `200` `{ ok: true }`.
- Codici: `200`, `400`, `404`.

#### `POST /api/p/[token]/richiesta-tardiva`
- File: `app/api/p/[token]/richiesta-tardiva/route.ts`, export `POST(req, { params: Promise<{ token: string }> })`.
- Chiamante: anonimo.
- Corpo JSON: `{ nome: string; cognome: string; email: string; messaggio?: string }`.
- Intestazioni lette: `x-forwarded-for`, `user-agent`.
- Successo: `200` `{ ok: true }`.
- Codici: `200`, `400`, `404`.

#### Pagina `/p/[token]`
- File: `app/p/[token]/page.tsx`. Export di default `PreventivoPage({ params, searchParams })`, asincrona. Export anche `generateMetadata({ params })` → `Promise<{ title: string; robots: string }>`.
- Chiamante: anonimo.
- Argomenti: `params: Promise<{ token: string }>`, `searchParams: Promise<{ theme?: string; pdf?: string }>`.
- Come si chiama in un test: sostituisci il componente client e leggi le props dell'elemento React restituito.

```ts
vi.mock('@/components/PreventivoCliente', () => ({ default: function PreventivoCliente() { return null; } }));
import PreventivoPage from '@/app/p/[token]/page';

const el = (await PreventivoPage({ params: Promise.resolve({ token }), searchParams: Promise.resolve({}) })) as { props: Record<string, unknown> };
el.props.preventivo;
```

- Props dell'elemento: 
  - `preventivo`: oggetto con campi di una riga di `preventivi`; forma attesa dal componente: `{ id: number; token: string; cliente_nome: string; cliente_azienda: string | null; cliente_email: string; oggetto: string; voci: Voce[]; note: string | null; scadenza: string | null; totale: number; iva: boolean; stato: string; created_at: string; meta?: PreventivoJson }`;
  - `scadutoAlServer?: boolean`;
  - `richiestaInviata?: boolean`;
  - `temaChiaro?: boolean`;
  - `pdf?: boolean`.
- Pagina non trovata: la funzione lancia l'errore di `notFound()` di Next. Si riconosce così:

```ts
const nonTrovata = (e: unknown) => (e as { digest?: string } | null)?.digest?.startsWith('NEXT_HTTP_ERROR_FALLBACK;404') === true;
let errore: unknown = null;
try { await PreventivoPage({ params: Promise.resolve({ token }), searchParams: Promise.resolve({}) }); } catch (e) { errore = e; }
nonTrovata(errore);
```

#### Altre rotte pubbliche con lo stesso token
Servono per i requisiti che parlano di «tutte le rotte pubbliche con quel token».
- `GET /api/p/[token]/pdf` · `app/api/p/[token]/pdf/route.ts`, export `GET(req, { params: Promise<{ token: string }> })`. Nessun corpo. Successo: `200` con corpo binario, `Content-Type: application/pdf`, `Content-Disposition: attachment; filename="…pdf"`. Chiama PDFShift. Codici: `200`, `404`, `500`.
- `POST /api/p/[token]/visita` · `app/api/p/[token]/visita/route.ts`, export `POST(req, { params: Promise<{ token: string }> })`. Corpo (testo JSON): `{ evento: 'inizio' | 'sezione' | 'pdf' | 'fine'; visita_id: string; sezione?: string; durata_ms?: number; referrer?: string }`. Risposta: `204` senza corpo. Scrive in `preventivi_visite`.

### 3.2 Portale

#### `POST /api/portale/accetta`
- File: `app/api/portale/accetta/route.ts`, export `POST(req)`.
- Chiamante: cliente.
- Corpo JSON: `{ preventivo_id: number }`.
- Intestazioni lette: `cookie`, `x-forwarded-for`, `user-agent`.
- Successo: `200` `{ ok: true }`.
- Codici: `200`, `400`, `401`, `404`.

#### `POST /api/portale/rifiuta`
- File: `app/api/portale/rifiuta/route.ts`, export `POST(req)`.
- Chiamante: cliente.
- Corpo JSON: `{ preventivo_id: number }`.
- Successo: `200` `{ ok: true }`.
- Codici: `200`, `400`, `401`, `404`.

#### `POST /api/portale/esci`
- File: `app/api/portale/esci/route.ts`. **Oggi** l'export è `POST()` senza argomenti, ma per R14 la rotta dovrà ricevere la richiesta con il cookie. Nei test chiamala così, perché compili sia oggi sia dopo la correzione:
  `const esci = (await import('@/app/api/portale/esci/route')).POST as unknown as (req: NextRequest) => Promise<Response>; await esci(richiestaConCookie);`
- Chiamante: cliente.
- Nessun corpo.
- Successo: `200` `{ ok: true }`; può contenere `Set-Cookie` per `cliente_sessione`.
- Codici: `200`.

#### `GET /entra?token=<magic>`
- File: `app/entra/route.ts`, export `GET(req)`.
- Chiamante: anonimo con il token del link d'accesso (`createMagicToken`).
- Parametri: query `token`. Intestazione `host` uguale all'host dell'URL.
- Risposta: sempre un redirect `307`, intestazione `Location` (un indirizzo dello stesso host: `/portale` oppure `/accedi?errore=link`); può contenere `Set-Cookie: cliente_sessione=<token>; …`.
- **Definizione per i test**: una sessione si è aperta quando la risposta imposta un cookie `cliente_sessione` non vuoto. Per provare che vale davvero, usalo su una rotta del portale (`/api/portale/accetta`, `/api/portale/rifiuta`, `/api/portale/richieste`, `/api/fatture/[id]/pdf`).

```ts
import { GET as entra } from '@/app/entra/route';
const res = await entra(richiesta(`https://area.esempio.test/entra?token=${encodeURIComponent(magic)}`, { headers: { host: 'area.esempio.test' } }));
```

#### Disattivare il portale di una scheda
Oggi non c'è una rotta per disattivarlo: nei test si fa con SQL, `UPDATE clienti SET portale_attivo = false WHERE id = …`. L'attivazione passa da `POST /api/clienti/[id]/invita` (§3.4) o da SQL.

#### Rotte collegate del portale (per R12)
- `POST /api/portale/richieste` · `app/api/portale/richieste/route.ts`, export `POST(req)`. Chiamante: cliente. Corpo: `{ testo: string; sito?: string; urgente?: boolean }`. Successo: `200` `{ ok: true; id: number }`. Codici: `200`, `400`, `401`, `403`.
- `POST /api/portale/richieste/[id]` · `app/api/portale/richieste/[id]/route.ts`, export `POST(req, { params: Promise<{ id: string }> })`. Chiamante: cliente. Corpo: `{ azione: 'approva' | 'rifiuta' }`. Successo: `200` `{ ok: true }`. Codici: `200`, `400`, `401`.
- `GET /api/fatture/[id]/pdf` · `app/api/fatture/[id]/pdf/route.ts`, export `GET(req, { params: Promise<{ id: string }> })`. Chiamante: admin o cliente (cookie). Query facoltative: `logo` (`'0'` | `'1'`), `t` (link firmato del connettore Claude, fuori da questo contratto). Successo: `200` corpo PDF (`Content-Type: application/pdf`), chiama PDFShift. Codici: `200`, `401`, `404`, `500`. Il PDF si genera dalla colonna `fatture.xml` (XML minimo nel §2).

#### Pagina `/portale`
`app/portale/page.tsx` legge il cookie con `cookies()` di `next/headers` e i dati con `caricaArea`. Per provare «cosa vede il cliente» usa direttamente le funzioni del §3.5.

### 3.3 Preventivi (admin)

#### `POST /api/preventivi` (crea)
- File: `app/api/preventivi/route.ts`, export `POST(req)`. C'è anche `GET(req)` → `200` array di righe di `preventivi`; codici `200`, `401`.
- Chiamante: admin.
- Corpo JSON (`NuovoPreventivoInput`):

```ts
{ cliente: { nome: string; azienda?: string | null; email: string };
  oggetto: string;
  voci: { descrizione: string; quantita: number; prezzo: number }[];
  note?: string | null;
  scadenza?: string | null;   // 'AAAA-MM-GG'
  iva?: boolean;
  meta?: PreventivoJson }
```

- Successo: `200` con la riga intera di `preventivi` appena creata (tutte le colonne del §2, compreso `token`).
- Codici: `200`, `401`.
- Il token nasce in `inserisciPreventivo` (`lib/preventivi.ts`): `inserisciPreventivo(body: NuovoPreventivoInput) => Promise<riga di preventivi>`. Si può chiamare direttamente nei test per creare un preventivo senza passare dalla rotta; il token si legge dalla riga restituita.
- Il corpo non ha un campo per la scheda: il legame con `clienti` si fa con `PATCH /api/clienti/[id]` (`link_ids`) o con SQL (`UPDATE preventivi SET cliente_id = …`).

#### `PATCH /api/preventivi/[id]`
- File: `app/api/preventivi/[id]/route.ts`, export `PATCH(req, { params: Promise<{ id: string }> })`.
- Chiamante: admin.
- Corpo JSON, tutti facoltativi: `{ stato?: string; tranches_stato?: { percentuale: number; pagato: boolean }[]; lavoro_inizio?: string; lavoro_fine?: string }` (date `'AAAA-MM-GG'`).
- Successo: `200` con la riga di `preventivi`.
- Codici usati oggi: `200`, `401`.

#### `DELETE /api/preventivi/[id]`
- Stesso file, export `DELETE(req, { params: Promise<{ id: string }> })`.
- Chiamante: admin. Nessun corpo.
- Successo: `200` `{ ok: true }`.
- Codici: `200`, `401`.

#### `POST /api/preventivi/[id]/reset`
- File: `app/api/preventivi/[id]/reset/route.ts`, export `POST(req, { params: Promise<{ id: string }> })`.
- Chiamante: admin.
- Corpo JSON: `{ aperture?: boolean; accettazione?: boolean }`.
- Successo: `200` `{ aperture_cancellate: number | null; accettazione_azzerata: boolean; nuova_scadenza: string | null; preventivo: riga di preventivi }`.
- Codici: `200`, `400`, `401`.
- Funzione sottostante: `resetPreventivo(id: number, cosa: { aperture?: boolean; accettazione?: boolean })` in `lib/reset-preventivo.ts`, stessa forma di risultato; in caso di errore lancia `Error`.

#### `POST /api/preventivi/[id]/tardiva`
- File: `app/api/preventivi/[id]/tardiva/route.ts`, export `POST(req, { params: Promise<{ id: string }> })`.
- Chiamante: admin.
- Corpo JSON: `{ azione: 'approva' | 'riapri' | 'rifiuta' }`.
- Successo: `200` con la riga di `preventivi`.
- Codici: `200`, `400`, `401`.

### 3.4 Schede cliente (admin)

#### `POST /api/clienti/[id]/merge`
- File: `app/api/clienti/[id]/merge/route.ts`, export `POST(req, { params: Promise<{ id: string }> })`.
- Chiamante: admin.
- `id` = scheda che **resta** (D). Corpo JSON: `{ source_id: number }` = scheda che **sparisce** (S).
- Successo: `200` con la riga di `clienti` della scheda che resta.
- Codici: `200`, `400`, `401`, `404`, `500`. La risposta `500` ha la forma `{ error: string; detail: string }`.

#### `DELETE /api/clienti/[id]`
- File: `app/api/clienti/[id]/route.ts`, export `DELETE(req, { params: Promise<{ id: string }> })`.
- Chiamante: admin. Nessun corpo.
- Successo: `200` `{ ok: true }`.
- Codici usati oggi: `200`, `401`. Un rifiuto con messaggio ha la forma `{ error: string }`.

Nello stesso file, utili per preparare o leggere i dati:
- `GET` → `200` `{ cliente: riga di clienti; preventivi: righe di preventivi }`; codici `200`, `401`, `404`.
- `PATCH` → corpo con i campi di `clienti` (`nome`, `azienda`, `email`, `telefono`, `piva`, `codice_fiscale`, `indirizzo`, `pec`, `codice_sdi`, `note`, `data_inizio`, `fonte`) più `link_ids?: number[]` e `unlink_ids?: number[]` (id di preventivi); `200` con la riga di `clienti`; codici `200`, `401`, `404`.

Creazione di una scheda: `POST /api/clienti` (`app/api/clienti/route.ts`), admin, corpo con gli stessi campi di `clienti` (`nome` obbligatorio) più `link_ids?: number[]` e `link_email?: string`; `200` con la riga creata; codici `200`, `400`, `401`. Oppure SQL diretto (`INSERT INTO clienti …`).

#### `POST /api/clienti/[id]/invita`
- File: `app/api/clienti/[id]/invita/route.ts`, export `POST(req, { params: Promise<{ id: string }> })`.
- Chiamante: admin. Nessun corpo.
- Successo: `200` `{ url: string }`, nella forma `${CLIENT_URL}/entra?token=<magic>`.
- Codici: `200`, `401`, `404`.
- `CLIENT_URL` si legge al caricamento del modulo: impostala in `vi.hoisted` (§1.7).

### 3.5 Cosa vede un cliente (`lib/area-cliente.ts`)

#### `caricaArea(clienteId: number, oggi: string): Promise<DatiArea | null>`
`oggi` nel formato `'AAAA-MM-GG'`. Forma di `DatiArea`:

```ts
{
  oggi: string;
  cliente: { id: number; nome: string; azienda: string | null; email: string | null; telefono: string | null; piva: string | null };
  preventivi: {
    id: number; token: string; oggetto: string; totale: number; stato: string;
    tranches_stato: { percentuale: number; pagato: boolean }[] | null;
    lavoro_inizio: string | null; lavoro_fine: string | null; accettato_at: string | null; // 'AAAA-MM-GG'
    scaduto: boolean;
  }[];
  fatture: {
    id: number; numero: string | null; importo: number | null; data: string | null; stato: string;
    residuo: number | null; preventivo_id: number | null; pdf_url: string | null; descrizione: string | null;
  }[];
  canone: null | {
    canone: Canone; mesi: MeseCanone[]; corrente: MeseCanone | null;
    interventi: Intervento[]; lavori: Lavoro[]; richieste: Richiesta[]; pagamenti: Scadenza[];
  };
}
```

Tipi del canone (`lib/canone.ts`, `lib/canone-calcolo.ts`):

```ts
Canone     = { id; cliente_id; ore_mese: number; prezzo_mese: number; tariffa_extra: number; inizio: string; fine: string | null; riporto_mesi: number; siti: string[]; note: string | null }
Intervento = { id; data: string; sito: string | null; descrizione: string; minuti: number; richiesto_da: string | null; fuori_canone: boolean; richiesta_id: number | null; lavoro_id: number | null }
Lavoro     = { id; preventivo_id: number | null; titolo: string; sito: string | null; stato: StatoLavoro; inizio: string | null; consegna_prevista: string | null; completato_il: string | null; ore_stimate: number | null; minuti_usati: number; attesa_cliente: string | null; note: string | null }
Richiesta  = { id; sito: string | null; testo: string; urgente: boolean; stato: StatoRichiesta; ore_stimate: number | null; consegna_prevista: string | null; risposta: string | null; creata_il: string | null }
MeseCanone = { mese: 'AAAA-MM'; incluse; riportate; usate; da_riporto; da_incluse; extra; rimaste; scadono; riporto_prossimo; fuori_canone: number /* minuti */; costo_extra: number /* euro */ }
Scadenza   = { tipo: 'fattura' | 'tranche' | 'canone'; descrizione: string; importo: number; data: string | null; pdf_url?: string | null }
```

Funzione collegata: `datiCanone(clienteId: number, oggi?: string)` in `lib/canone.ts` restituisce `{ canone: Canone | null; mesi; corrente; interventi; lavori; richieste; pagamenti }` con gli stessi tipi.

#### `fatturaDelCliente(fatturaId: number, clienteId: number): Promise<boolean>`
Dice se la fattura è visibile (e scaricabile) dal cliente.

### 3.6 Strumento MCP `gestisci_accettazione_tardiva`

- Nome: `gestisci_accettazione_tardiva`.
- Parametri: `{ id: number /* intero, id del preventivo */; azione: 'approva' | 'riapri' | 'rifiuta' }`.
- Registrazione: `registraStrumenti(server: McpServer)` in `lib/mcp/tools.ts` registra tutti gli strumenti del connettore.
- Risposta: `{ content: { type: 'text'; text: string }[]; isError?: boolean }`. Il testo è JSON o un messaggio; `isError: true` segnala un errore dello strumento.

Chiamata in un test con un client MCP in memoria (servono i mock del §1.2 e le variabili del §1.7):

```ts
import { McpServer, InMemoryTransport } from '@modelcontextprotocol/server';
import { Client } from '@modelcontextprotocol/client';
import { registraStrumenti } from '@/lib/mcp/tools';

const server = new McpServer({ name: 'prova', version: '1.0.0' });
registraStrumenti(server);
const [a, b] = InMemoryTransport.createLinkedPair();
await server.connect(a);
const client = new Client({ name: 'prova-client', version: '1.0.0' });
await client.connect(b);

const { tools } = await client.listTools();             // elenco: tools.map((t) => t.name)
const r = await client.callTool({ name: 'gestisci_accettazione_tardiva', arguments: { id: 1, azione: 'rifiuta' } });
```

Se lo strumento non esiste, `callTool` può rispondere con `isError: true` oppure lanciare un errore: per controllare che non ci sia, usa `listTools()`.

---

## 4. Email

- Tutte le email passano da `inviaEmail` in `lib/email.ts`: `inviaEmail(e: { to: string | string[]; subject: string; html: string; text: string; replyTo?: string }) => Promise<{ id: string }>`.
- `inviaEmail` fa **una** chiamata `fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: 'Bearer <RESEND_API_KEY>', 'Content-Type': 'application/json' }, body })` per ogni email.
- Corpo JSON inviato a Resend:

```ts
{ from: string;          // EMAIL_FROM
  to: string[];          // destinatari, sempre un array
  subject: string;
  html: string;
  text: string;
  reply_to?: string }
```

- Gli avvisi a Mauro vanno all'indirizzo di `EMAIL_NOTIFICHE` (nei test `mauro@esempio.test`, §1.7).
- Con il fetch finto del §1.6:

```ts
const email = () =>
  rete.chiamate
    .filter((c) => c.url === 'https://api.resend.com/emails')
    .map((c) => c.body as { from: string; to: string[]; subject: string; html: string; text: string; reply_to?: string });

const emailA = (indirizzo: string) => email().filter((m) => m.to.includes(indirizzo));
// es.: emailA('mauro@esempio.test').length, emailA('ada@esempio.test').length, email().length
```

- Le email possono partire dentro `after()`: fai `await finisci()` (§1.5) prima di contarle.


---

## 5. Errori di tipo trovati da `consegna` (da correggere nei test)

`consegna` controlla i test visibili con `npx tsc --noEmit -p .` e si ferma se non compilano. Al terzo giro:

- `test/collaudo/R14.test.ts(104,29): error TS2554: Expected 0 arguments, but got 1.` Il file è `visibili/R14.test.ts`, nella funzione `esci`, dove `esciRotta` è importato con `import { POST as esciRotta }`. Oggi `POST` non ha parametri. Usa il cast del §3.2, per esempio:
  `import * as rottaEsci from '@/app/api/portale/esci/route'; const esciRotta = rottaEsci.POST as unknown as (req: NextRequest) => Promise<Response>;`

  Controlla se lo stesso problema c'è nei nascosti di R14.
