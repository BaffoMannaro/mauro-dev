// Script delle fatture vecchie su PGlite: prova di default, collega solo con una P.IVA di una sola scheda.
import { beforeEach, describe, expect, it } from 'vitest';
import { creaSql, type Sql } from '@/test/db-pglite';
import { collegaFatturePiva, testoRapporto } from './collega-fatture-piva';

let sql: Sql;
const id = async (q: PromiseLike<Record<string, unknown>[]>) => Number((await q)[0].id);
const schedaDi = async (fattura: number) => (await sql`SELECT cliente_id FROM fatture WHERE id = ${fattura}`)[0].cliente_id as number | null;

async function prepara() {
  sql = creaSql().sql;
  await sql`CREATE TABLE clienti (id SERIAL PRIMARY KEY, nome TEXT NOT NULL, piva TEXT)`;
  await sql`CREATE TABLE intestatari (id SERIAL PRIMARY KEY, denominazione TEXT NOT NULL, piva TEXT, cliente_id INTEGER)`;
  await sql`CREATE TABLE fatture (id SERIAL PRIMARY KEY, cliente_id INTEGER, intestatario_id INTEGER, numero TEXT,
            cliente_nome TEXT, cliente_piva TEXT, updated_at TIMESTAMPTZ DEFAULT NOW())`;
}
const scheda = (nome: string, piva: string | null) => id(sql`INSERT INTO clienti (nome, piva) VALUES (${nome}, ${piva}) RETURNING id`);
const fattura = (piva: string | null, o: { cliente?: number; intestatario?: number } = {}) =>
  id(sql`INSERT INTO fatture (cliente_id, intestatario_id, numero, cliente_nome, cliente_piva)
         VALUES (${o.cliente ?? null}, ${o.intestatario ?? null}, 'F1', 'Ragione Sociale Riservata', ${piva}) RETURNING id`);

beforeEach(prepara);

describe('collega-fatture-piva', () => {
  it('di default è una prova: elenca cosa farebbe e non scrive nulla', async () => {
    const s = await scheda('Unica Srl', '01234567890');
    const f = await fattura('01234567890');

    const r = await collegaFatturePiva(sql);

    expect(r.prova).toBe(true);
    expect(r.collegate).toEqual([{ fattura: f, scheda: s }]);
    expect(await schedaDi(f)).toBeNull();
  });

  it('in scrittura collega la fattura alla sola scheda con la stessa P.IVA (anche con IT e spazi)', async () => {
    const s = await scheda('Unica Srl', 'IT 01234567890');
    const f = await fattura('IT01234567890');

    const r = await collegaFatturePiva(sql, { prova: false });

    expect(r.collegate).toEqual([{ fattura: f, scheda: s }]);
    expect(await schedaDi(f)).toBe(s);
  });

  it('P.IVA di più schede, di nessuna scheda o assente: non tocca la fattura e la elenca', async () => {
    await scheda('Doppia A', '11111111111');
    await scheda('Doppia B', '11111111111');
    const ambigua = await fattura('11111111111');
    const orfana = await fattura('99999999999');
    const vuota = await fattura(null);

    const r = await collegaFatturePiva(sql, { prova: false });

    expect(r.collegate).toEqual([]);
    expect(r.ambigue).toEqual([{ fattura: ambigua, schede: 2 }]);
    expect(r.senzaScheda).toEqual([orfana]);
    expect(r.senzaPiva).toEqual([vuota]);
    for (const f of [ambigua, orfana, vuota]) expect(await schedaDi(f)).toBeNull();
  });

  it('non tocca le fatture che hanno già una scheda o un intestatario legato a una scheda', async () => {
    const s = await scheda('Unica Srl', '01234567890');
    const altra = await scheda('Altra Srl', '22222222222');
    const giaCollegata = await fattura('01234567890', { cliente: altra });
    const i = await id(sql`INSERT INTO intestatari (denominazione, piva, cliente_id) VALUES ('Società', '01234567890', ${altra}) RETURNING id`);
    const conIntestatario = await fattura('01234567890', { intestatario: i });
    const iLibero = await id(sql`INSERT INTO intestatari (denominazione, piva) VALUES ('Società libera', '01234567890') RETURNING id`);
    const conIntestatarioLibero = await fattura(null, { intestatario: iLibero });

    const r = await collegaFatturePiva(sql, { prova: false });

    expect(r.collegate).toEqual([{ fattura: conIntestatarioLibero, scheda: s }]);
    expect(await schedaDi(giaCollegata)).toBe(altra);
    expect(await schedaDi(conIntestatario)).toBeNull();
  });

  it('il rapporto mostra solo id e conteggi, mai nomi', async () => {
    await scheda('Nome Scheda Riservato', '01234567890');
    await fattura('01234567890');
    await fattura('99999999999');

    const testo = testoRapporto(await collegaFatturePiva(sql));

    expect(testo).toContain('PROVA');
    for (const nome of ['Nome Scheda Riservato', 'Ragione Sociale Riservata', 'Riservat']) expect(testo).not.toContain(nome);
  });
});
