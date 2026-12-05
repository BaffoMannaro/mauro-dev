import { NextRequest, NextResponse } from 'next/server';
import sql from '@/lib/db';
import { sessioneAdmin } from '@/lib/admin';
import { clienteDellaSessione, CLIENT_COOKIE } from '@/lib/client-auth';
import { parseFattura } from '@/lib/fattura/parse';
import { rispostaPdf } from '@/lib/fattura/server';
import { verifica } from '@/lib/mcp/oauth';
import { fatturaDelCliente } from '@/lib/area-cliente';
import { protetta } from '@/lib/rotte';

// PDF di una fattura in archivio. Accessibile all'admin, al cliente della scheda a cui appartiene
// (vedi fatturaDelCliente) e con un link firmato dal connettore Claude. Sempre rigenerato dall'XML.
// Prima si controlla chi chiede, poi si guarda il database: senza credenziali la risposta è la
// stessa per una fattura che esiste e per una che non esiste.
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  return protetta(async () => {
    const { id } = await params;
    const fid = Number(id);
    const negato = () => NextResponse.json({ error: 'Non autorizzato' }, { status: 401 });
    if (!Number.isInteger(fid) || fid <= 0) return negato();

    // Link firmato generato dal connettore Claude: valido senza login per 24 ore, solo per quella fattura.
    const t = req.nextUrl.searchParams.get('t');
    const firmato = t ? await verifica('download', t) : null;
    let ammesso = (firmato && firmato.fid === fid) || (await sessioneAdmin());
    if (!ammesso) {
      const cid = await clienteDellaSessione(req.cookies.get(CLIENT_COOKIE)?.value);
      ammesso = !!cid && (await fatturaDelCliente(fid, cid));
    }
    if (!ammesso) return negato();

    const [row] = await sql`SELECT xml, con_logo FROM fatture WHERE id = ${fid}`;
    if (!row?.xml) return NextResponse.json({ error: 'Not found' }, { status: 404 });

    const logoParam = req.nextUrl.searchParams.get('logo');
    const logo = logoParam === null ? row.con_logo !== false : logoParam !== '0';
    return rispostaPdf(parseFattura(row.xml), logo);
  });
}
