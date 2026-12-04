import { createHash } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import sql from '@/lib/db';
import { preventivoDelLink } from '@/lib/stato-preventivo';

// Ogni conversione PDFShift costa: si tiene l'ultimo PDF di ogni preventivo e si rigenera
// solo quando cambia quello che la pagina mostra (contenuto, stato, firma) o cambia il giorno
// (la pagina dice «scaduto» in base alla data).
let cachePronta: Promise<void> | null = null;
function ensurePdfCache() {
  cachePronta ??= (async () => {
    await sql`CREATE TABLE IF NOT EXISTS preventivi_pdf_cache (
      preventivo_id INTEGER PRIMARY KEY,
      versione TEXT NOT NULL,
      pdf TEXT NOT NULL,
      creato_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`;
  })().catch((e) => {
    cachePronta = null;
    throw e;
  });
  return cachePronta;
}

function versioneDi(p: Record<string, unknown>) {
  const giorno = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(new Date());
  const campi = ['cliente_nome', 'cliente_azienda', 'cliente_email', 'oggetto', 'voci', 'note', 'scadenza', 'totale', 'iva', 'stato', 'meta',
    'accettato_at', 'accettato_nome', 'accettato_cognome', 'rifiutato_at', 'updated_at'];
  const firma = JSON.stringify([giorno, ...campi.map((k) => p[k] ?? null)]);
  return createHash('sha256').update(firma).digest('base64url');
}

const SITE_URL =
  process.env.SITE_URL ||
  (process.env.VERCEL_PROJECT_PRODUCTION_URL
    ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
    : 'https://maurodev.it');

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ token: string }> }
) {
  const { token } = await params;

  // Token inesistente o link scaduto: stessa risposta.
  const p = await preventivoDelLink(token);
  if (!p) return NextResponse.json({ error: 'Not found' }, { status: 404 });

  const { oggetto, cliente_nome } = p;
  const filename = `preventivo-${oggetto}-${cliente_nome}`
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .concat('.pdf');
  const rispondi = (buffer: ArrayBuffer | Buffer) =>
    new NextResponse(new Uint8Array(buffer), {
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${filename}"`,
      },
    });

  await ensurePdfCache();
  const versione = versioneDi(p);
  const [inCache] = await sql`SELECT pdf FROM preventivi_pdf_cache WHERE preventivo_id = ${p.id} AND versione = ${versione}`;
  if (inCache) return rispondi(Buffer.from(String(inCache.pdf), 'base64'));

  const pdfRes = await fetch('https://api.pdfshift.io/v3/convert/pdf', {
    method: 'POST',
    headers: {
      Authorization: `Basic ${Buffer.from(`api:${process.env.PDFSHIFT_API_KEY}`).toString('base64')}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      // pdf=1: la generazione del PDF non conta come apertura del cliente.
      source: `${SITE_URL}/p/${token}?theme=light&pdf=1`,
      use_print: true,
      format: 'A4',
      // A tutta pagina: nessun margine bianco, lo sfondo del tema chiaro arriva ai bordi.
      margin: { top: '0', right: '0', bottom: '0', left: '0' },
    }),
  });

  if (!pdfRes.ok) {
    const err = await pdfRes.text();
    console.error('PDFShift error:', err);
    return NextResponse.json({ error: 'PDF generation failed' }, { status: 500 });
  }

  const buffer = await pdfRes.arrayBuffer();
  const base64 = Buffer.from(buffer).toString('base64');
  await sql`
    INSERT INTO preventivi_pdf_cache (preventivo_id, versione, pdf) VALUES (${p.id}, ${versione}, ${base64})
    ON CONFLICT (preventivo_id) DO UPDATE SET versione = EXCLUDED.versione, pdf = EXCLUDED.pdf, creato_at = NOW()
  `;
  return rispondi(buffer);
}
