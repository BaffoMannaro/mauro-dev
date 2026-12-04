// Area cliente su Postgres vero (PGlite): cosa vede ogni scheda. Solo dati finti.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { Sql } from '@/test/db-pglite';

vi.mock('@/lib/db', async () => {
  const { creaSql } = await import('@/test/db-pglite');
  return { default: creaSql().sql };
});

import dbSql from '@/lib/db';
import { ensureFattureXmlSchema } from '@/lib/schema';
import { creaPreventivi } from '@/test/db-pglite';
import { caricaArea, fatturaDelCliente } from './area-cliente';

const sql = dbSql as unknown as Sql;
const ids: Record<string, number> = {};

const xml = (descrizione: string) =>
  `<FatturaElettronica><FatturaElettronicaHeader><CedentePrestatore/><CessionarioCommittente/></FatturaElettronicaHeader><FatturaElettronicaBody><DatiBeniServizi><DettaglioLinee><NumeroLinea>1</NumeroLinea><Descrizione>${descrizione}</Descrizione><PrezzoTotale>300</PrezzoTotale></DettaglioLinee></DatiBeniServizi></FatturaElettronicaBody></FatturaElettronica>`;

beforeAll(async () => {
  await creaPreventivi(sql);
  await ensureFattureXmlSchema();
  await sql`ALTER TABLE preventivi ADD COLUMN IF NOT EXISTS lavoro_inizio DATE`;
  await sql`ALTER TABLE preventivi ADD COLUMN IF NOT EXISTS lavoro_fine DATE`;
  await sql`ALTER TABLE preventivi ADD COLUMN IF NOT EXISTS scadenza DATE`;
  const ins = async (nome: string, piva: string | null) =>
    (await sql`INSERT INTO clienti (nome, email, piva) VALUES (${nome}, ${nome.toLowerCase().replace(/ /g, '') + '@esempio.test'}, ${piva}) RETURNING id`)[0].id as number;
  ids.a = await ins('Cliente A', 'IT00000000001');
  ids.b = await ins('Cliente B', null);
  ids.c = await ins('Cliente C', 'IT00000000002');

  // La società con la P.IVA di A è collegata alla scheda B.
  ids.societa = (await sql`INSERT INTO intestatari (chiave, denominazione, piva, cliente_id) VALUES ('societa', 'SOCIETA FINTA SRL', 'IT00000000001', ${ids.b}) RETURNING id`)[0].id as number;

  const prev = async (token: string, oggetto: string, cliente: number | null, piva?: string) =>
    (await sql`INSERT INTO preventivi (token, cliente_nome, cliente_email, oggetto, totale, stato, cliente_id, meta)
               VALUES (${token}, 'x', 'x@esempio.test', ${oggetto}, 1000, 'accettato', ${cliente}, ${piva ? JSON.stringify({ cliente: { piva } }) : null})
               RETURNING id`)[0].id as number;
  ids.migrazione = await prev('a', 'Migrazione', ids.b);
  ids.sitoSenzaScheda = await prev('b', 'Sito senza scheda', null, '00000000001');
  ids.cPrev = await prev('c', 'Lavoro di C', ids.c, 'IT00000000002');

  const fatt = async (numero: string, cliente: number | null, intestatario: number | null, preventivo: number | null, x: string | null) =>
    (await sql`INSERT INTO fatture (cliente_id, numero, importo, data, anno, stato, intestatario_id, preventivo_id, xml)
               VALUES (${cliente}, ${numero}, 300, '2026-09-18', 2026, 'pagata', ${intestatario}, ${preventivo}, ${x})
               RETURNING id`)[0].id as number;
  ids.f24 = await fatt('24', ids.b, ids.societa, ids.migrazione, null);
  ids.f19 = await fatt('19', null, ids.societa, null, xml('Assistenza tecnica'));
  ids.fC = await fatt('7', ids.c, null, null, null);
  await sql`UPDATE fatture SET cliente_piva = 'IT00000000002' WHERE id = ${ids.fC}`;
  ids.fPrivato = await fatt('3', ids.b, null, null, null);
  ids.d = await ins('Cliente D', null);
  ids.fD = await fatt('5', ids.d, null, null, null);
  await sql`UPDATE fatture SET cliente_piva = 'IT00000000005' WHERE id = ${ids.fD}`;
});

// Riscritti dal giudice il 03/12/2026 per la decisione di Mauro: nel portale ogni cliente vede solo
// ciò che è legato alla sua scheda (cliente_id, o l'intestatario legato alla scheda); la P.IVA non dà accesso.
describe('area cliente', () => {
  it('la P.IVA non dà accesso: A non vede fatture e preventivi legati ad altre schede o a nessuna', async () => {
    const d = (await caricaArea(ids.a, '2026-11-13'))!;
    expect(d.fatture).toEqual([]);
    expect(d.preventivi).toEqual([]);
    expect(await fatturaDelCliente(ids.f19, ids.a)).toBe(false);
    expect(await fatturaDelCliente(ids.f24, ids.a)).toBe(false);
  });

  it('non mostra niente di altre schede', async () => {
    expect(await fatturaDelCliente(ids.fC, ids.a)).toBe(false);
    expect(await fatturaDelCliente(ids.fC, ids.b)).toBe(false);
    expect(await fatturaDelCliente(ids.f19, ids.c)).toBe(false);
    expect(await fatturaDelCliente(ids.fPrivato, ids.a)).toBe(false);
    expect(await fatturaDelCliente(ids.fD, ids.a)).toBe(false);
  });

  it('B vede le sue fatture, anche quella senza scheda il cui intestatario è legato a B', async () => {
    const d = (await caricaArea(ids.b, '2026-11-13'))!;
    expect(d.fatture.map((f) => f.numero).sort()).toEqual(['19', '24', '3']);
    const f19 = d.fatture.find((f) => f.numero === '19')!;
    expect(f19.descrizione).toBe('Assistenza tecnica');
    expect(f19.pdf_url).toBe(`/api/fatture/${ids.f19}/pdf`);
    expect(await fatturaDelCliente(ids.f24, ids.b)).toBe(true);
    expect(await fatturaDelCliente(ids.fPrivato, ids.b)).toBe(true);
    expect(await fatturaDelCliente(ids.fD, ids.d)).toBe(true);
    expect(d.preventivi.map((p) => p.oggetto)).toEqual(['Migrazione']);
  });
});
