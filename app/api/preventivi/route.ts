import { NextRequest, NextResponse } from 'next/server';
import { richiediAdmin } from '@/lib/admin';
import sql from '@/lib/db';
import { creaPreventivo, ErrorePreventivo, leggiModello, type NuovoPreventivoInput, type Voce } from '@/lib/preventivi';
import { corpoOggetto, eNumero, eTesto, eTestoPieno, protetta, rifiuto } from '@/lib/rotte';
import { ErroreScadenza } from '@/lib/scadenza';

export async function GET() {
  const negato = await richiediAdmin();
  if (negato) return negato;
  return protetta(async () => {
    const preventivi = await sql`SELECT * FROM preventivi ORDER BY created_at DESC, id DESC`;
    return NextResponse.json(preventivi);
  });
}

const voceValida = (v: unknown): v is Voce =>
  !!v && typeof v === 'object' && eTesto((v as Voce).descrizione) && eNumero((v as Voce).quantita) && eNumero((v as Voce).prezzo);

/** Controlla il corpo (NuovoPreventivoInput); null se un campo manca o è del tipo sbagliato. */
function leggiInput(b: Record<string, unknown>): NuovoPreventivoInput | null {
  const c = b.cliente as Record<string, unknown> | null;
  if (!c || typeof c !== 'object' || !eTestoPieno(c.nome) || !eTesto(c.email)) return null;
  if (!(c.azienda === undefined || c.azienda === null || eTesto(c.azienda))) return null;
  if (!eTestoPieno(b.oggetto)) return null;
  if (!Array.isArray(b.voci) || !b.voci.every(voceValida)) return null;
  if (!(b.note === undefined || b.note === null || eTesto(b.note))) return null;
  if (!(b.scadenza === undefined || b.scadenza === null || eTesto(b.scadenza))) return null;
  if (!(b.iva === undefined || typeof b.iva === 'boolean')) return null;
  if (!(b.meta === undefined || b.meta === null || (typeof b.meta === 'object' && !Array.isArray(b.meta)))) return null;
  return {
    cliente: { nome: c.nome, email: c.email, azienda: (c.azienda as string | null | undefined) ?? null },
    oggetto: b.oggetto,
    voci: b.voci,
    note: (b.note as string | null | undefined) ?? null,
    scadenza: (b.scadenza as string | null | undefined) || null,
    iva: b.iva === true,
    meta: b.meta ?? undefined,
  };
}

export async function POST(req: NextRequest) {
  const negato = await richiediAdmin();
  if (negato) return negato;
  return protetta(async () => {
    const b = await corpoOggetto(req);
    if (!b) return rifiuto('Corpo non valido: serve un oggetto JSON');
    const input = leggiInput(b);
    if (!input) return rifiuto('Dati del preventivo non validi: servono cliente (nome, email), oggetto e voci');
    try {
      const modello = await leggiModello();
      return NextResponse.json(await creaPreventivo(input, modello.validita_giorni));
    } catch (e) {
      if (e instanceof ErrorePreventivo || e instanceof ErroreScadenza) return rifiuto(e.message);
      throw e;
    }
  });
}
