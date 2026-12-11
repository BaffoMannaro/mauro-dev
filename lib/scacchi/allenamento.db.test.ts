import { describe, expect, it, vi } from 'vitest';

// Registro degli allenamenti: compiti fatti in un intervallo e registro completo per profilo.

vi.mock('@/lib/db', async () => {
  const { creaSql } = await import('@/test/db-pglite');
  return { default: creaSql().sql };
});

import sql from '@/lib/db';
import { allenamentiDal, logAllenamenti, registraAllenamento } from './allenamento';
import { creaProfilo } from './db';

describe('allenamenti', () => {
  it('puzzle risolti e finali completati nell\'intervallo, solo del profilo', async () => {
    const pid = await creaProfilo({ nome: 'A1' });
    const altro = await creaProfilo({ nome: 'A2' });
    const inizio = new Date(Date.now() - 1000).toISOString();
    await registraAllenamento(pid, 'puzzle', '1', true);
    await registraAllenamento(pid, 'puzzle', '2', false);
    await registraAllenamento(pid, 'puzzle', '3', true);
    await registraAllenamento(pid, 'finale', 'donna-re', true);
    await registraAllenamento(pid, 'finale', 'donna-re', true);
    await registraAllenamento(pid, 'finale', 'torre-re', false);
    await registraAllenamento(pid, 'palestra', 'p1', true);
    await registraAllenamento(pid, 'drill', 'donna-re', true);
    await registraAllenamento(altro, 'puzzle', '9', true);
    await registraAllenamento(altro, 'finale', 'quadrato', true);
    expect(await allenamentiDal(inizio, null, pid)).toEqual({ puzzleRisolti: 2, finaliCompletati: ['donna-re'] });
    expect(await allenamentiDal(inizio, null, altro)).toEqual({ puzzleRisolti: 1, finaliCompletati: ['quadrato'] });
    // Intervallo chiuso prima degli allenamenti: niente.
    expect(await allenamentiDal(new Date(Date.now() - 5000).toISOString(), inizio, pid)).toEqual({ puzzleRisolti: 0, finaliCompletati: [] });
    // Dopo: niente.
    expect(await allenamentiDal(new Date(Date.now() + 60_000).toISOString(), null, pid)).toEqual({ puzzleRisolti: 0, finaliCompletati: [] });
  });

  it('senza profilo vale Mauro (1)', async () => {
    const inizio = new Date(Date.now() - 1000).toISOString();
    await registraAllenamento(1, 'puzzle', 'm', true);
    expect((await allenamentiDal(inizio, null)).puzzleRisolti).toBeGreaterThanOrEqual(1);
  });

  it('il registro completo è in ordine di tempo, con le date', async () => {
    const pid = await creaProfilo({ nome: 'A3' });
    await registraAllenamento(pid, 'lezione', 'centro', true);
    await registraAllenamento(pid, 'bot', '400', false);
    await sql`UPDATE scacchi_allenamento_log SET quando = NOW() - interval '1 day' WHERE profilo_id = ${pid} AND tipo = 'bot'`;
    const log = await logAllenamenti(pid);
    expect(log.map((r) => [r.tipo, r.rif, r.esito])).toEqual([['bot', '400', false], ['lezione', 'centro', true]]);
    expect(log[0].quando).toBeInstanceOf(Date);
    expect(log[0].quando.getTime()).toBeLessThan(log[1].quando.getTime());
    expect(await logAllenamenti(await creaProfilo({ nome: 'A4' }))).toEqual([]);
  });
});
