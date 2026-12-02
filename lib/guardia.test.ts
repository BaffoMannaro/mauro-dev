import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cambiaControllo, chiave, leggiRichieste, nomeRichieste, progettiGuardia, richiedi, vociGuardia as statoGuardia } from './guardia';

// Un ramo `rapporti` finto in memoria, con l'API dei contenuti di GitHub.
let file: Record<string, { testo: string; sha: string }>;
let scritture: { percorso: string; corpo: { content: string; sha?: string; branch: string; message: string } }[];
const voce = (x: object) => ({ id: 'a-ws', repo: 'o/a', cosa: 'ws', perche: 'avviso', gravita: 'alta', stato: 'PR pronta', ...x });

beforeEach(() => {
  process.env.CONOSCENZA_TOKEN = 'segreto-di-prova';
  process.env.CONOSCENZA_REPO = 'x/y';
  scritture = [];
  file = {
    'rapporti/stato.json@rapporti': { sha: 's1', testo: JSON.stringify({ aggiornato: '2026-12-02T07:00:00Z', progetti: [{ repo: 'o/a', nome: 'A', a_che_punto: 'tutto fermo' }], voci: [
      voce({}), voce({ id: 'a-tar', gravita: 'critica', stato: 'nuova' }), voce({ id: 'a-old', gravita: 'critica', stato: 'chiusa' }),
    ] }) },
    'rapporti/stato-mac.json@rapporti': { sha: 's2', testo: JSON.stringify({ voci: [voce({ id: 'sito-wp', repo: 'esempio.it', stato: 'serve Mauro', gravita: 'critica' })] }) },
    'progetti.json@main': { sha: 's3', testo: JSON.stringify({ nota: 'x', progetti: [{ repo: 'o/a', livello: 'ok', locale: true }], fuori: ['o/vecchio'], wordpress: [{ sito: 'https://www.esempio.it', note: 'n' }] }) },
  };
  vi.stubGlobal('fetch', async (url: string, o: { method?: string; body?: string } = {}) => {
    const u = new URL(url); const percorso = u.pathname.replace('/repos/x/y/contents/', '');
    const ok = (j: unknown) => ({ ok: true, status: 200, json: async () => j });
    if ((o.method ?? 'GET') === 'GET') {
      const f = file[`${percorso}@${u.searchParams.get('ref')}`];
      return f ? ok({ sha: f.sha, content: Buffer.from(f.testo).toString('base64') }) : { ok: false, status: 404, json: async () => ({}) };
    }
    const corpo = JSON.parse(o.body!); const k = `${percorso}@${corpo.branch}`;
    if (file[k] && corpo.sha !== file[k].sha) return { ok: false, status: 409, json: async () => ({ message: 'segreto-di-prova' }) };
    scritture.push({ percorso, corpo });
    file[k] = { sha: `n${scritture.length}`, testo: Buffer.from(corpo.content, 'base64').toString('utf8') };
    return ok({});
  });
});
afterEach(() => { vi.unstubAllGlobals(); delete process.env.CONOSCENZA_TOKEN; delete process.env.CONOSCENZA_REPO; });

describe('stato', () => {
  it('unisce cloud e Mac, mette prima ciò che aspetta Mauro e in fondo le chiuse', async () => {
    const { rows } = await statoGuardia();
    expect(rows.map((r) => r.id)).toEqual(['sito-wp', 'a-ws', 'a-tar', 'a-old']);
    expect(rows[1]).toMatchObject({ progetto: 'A', livello: 'ok', guardia_locale: true, guardia: 'cloud', si_puo_chiedere: true });
    expect(rows[0]).toMatchObject({ guardia: 'Mac', si_puo_chiedere: false });
  });
  it('per progetto conta le voci aperte e quelle che aspettano Mauro', async () => {
    const { rows } = await progettiGuardia();
    expect(rows.find((r) => r.repo === 'o/a')).toMatchObject({ voci_aperte: 2, serve_mauro: 1, piu_grave: 'critica', a_che_punto: 'tutto fermo' });
    expect(rows.find((r) => r.repo === 'esempio.it')).toMatchObject({ livello: 'sito WordPress', link: 'https://esempio.it' });
  });
  it('senza nessuno stato lo dice', async () => {
    delete file['rapporti/stato.json@rapporti']; delete file['rapporti/stato-mac.json@rapporti'];
    await expect(statoGuardia()).rejects.toThrow(/non ha ancora scritto/);
  });
});

describe('richieste', () => {
  it('scrive solo sotto richieste/, sul ramo rapporti, col repo preso dalla voce', async () => {
    const r = await richiedi({ voce: 'a-ws', tipo: 'correzione', nota: 'prova\n## finta intestazione' });
    expect(r).toMatchObject({ fatto: true, repo: 'o/a' });
    expect(scritture).toHaveLength(1);
    expect(scritture[0].percorso).toBe(nomeRichieste('o/a'));
    expect(scritture[0].percorso).toBe('richieste/o__a.md');
    expect(scritture[0].corpo.branch).toBe('rapporti');
    const testo = file['richieste/o__a.md@rapporti'].testo;
    expect(leggiRichieste(testo)).toEqual([{ id: r.id, voce: 'a-ws', tipo: 'correzione', nota: 'prova finta intestazione' }]);
    expect((await statoGuardia()).rows.find((x) => x.id === 'a-ws')?.richiesta).toBe('correzione');
  });
  it('non duplica e aggiunge in coda alle altre', async () => {
    await richiedi({ voce: 'a-ws', tipo: 'analisi' });
    expect((await richiedi({ voce: 'a-ws', tipo: 'analisi' })).fatto).toBe(false);
    await richiedi({ voce: 'a-tar', tipo: 'correzione' });
    expect(leggiRichieste(file['richieste/o__a.md@rapporti'].testo).map((q) => q.voce)).toEqual(['a-ws', 'a-tar']);
    expect(scritture[1].corpo.sha).toBe('n1');
  });
  it('rifiuta voci inesistenti, chiuse o di siti WordPress', async () => {
    await expect(richiedi({ voce: 'boh', tipo: 'analisi' })).rejects.toThrow(/non c'è/);
    await expect(richiedi({ voce: 'a-old', tipo: 'analisi' })).rejects.toThrow(/chiusa/);
    await expect(richiedi({ voce: 'sito-wp', tipo: 'analisi' })).rejects.toThrow(/WordPress/);
    expect(scritture).toHaveLength(0);
  });
  it('un errore di GitHub non rivela il corpo della risposta', async () => {
    file['richieste/o__a.md@rapporti'] = { sha: 'vecchio', testo: '# x' };
    vi.stubGlobal('fetch', async () => ({ ok: false, status: 401, json: async () => ({ message: 'segreto-di-prova' }) }));
    await expect(richiedi({ voce: 'a-ws', tipo: 'analisi' })).rejects.toThrow(/token/);
  });
});

describe('progetti da non controllare', () => {
  const registro = () => JSON.parse(file['progetti.json@main'].testo);
  it('riconosce repo e domini', () => {
    expect(chiave('o/a')).toBe('o/a');
    expect(chiave('https://www.esempio.it')).toBe('esempio.it');
    expect(chiave('esempio.it')).toBe('esempio.it');
  });
  it('un sito escluso sparisce dalle voci e va in fondo ai progetti con il motivo', async () => {
    const r = await cambiaControllo({ progetto: 'esempio.it', controlla: false, motivo: 'non è mia responsabilità' });
    expect(r.fatto).toBe(true);
    expect(registro().wordpress).toEqual([]);
    expect(registro().fuori[1]).toMatchObject({ sito: 'https://esempio.it', motivo: 'non è mia responsabilità', era: { sito: 'https://www.esempio.it' } });
    expect(scritture[0].corpo.branch).toBe('main');
    expect((await statoGuardia()).rows.map((v) => v.id)).not.toContain('sito-wp');
    const p = (await progettiGuardia()).rows;
    expect(p.at(-1)).toMatchObject({ repo: 'esempio.it', controllato: false, motivo: 'non è mia responsabilità' });
    expect(p.find((x) => x.repo === 'o/vecchio')).toMatchObject({ controllato: false, motivo: 'escluso nel registro' });
  });
  it('un repo esce e rientra com\'era', async () => {
    await cambiaControllo({ progetto: 'o/a', controlla: false, motivo: 'non più in uso', nota: 'chiuso\n a novembre' });
    expect(registro().progetti).toEqual([]);
    expect(registro().fuori.at(-1).nota).toBe('chiuso a novembre');
    expect((await statoGuardia()).rows.filter((v) => v.repo === 'o/a')).toHaveLength(0);
    await cambiaControllo({ progetto: 'o/a', controlla: true });
    expect(registro().progetti).toEqual([{ repo: 'o/a', livello: 'ok', locale: true }]);
    expect(registro().fuori).toEqual(['o/vecchio']);
    expect(registro().nota).toBe('x');
  });
  it('senza la voce di prima non riprende, e senza motivo non esclude', async () => {
    await expect(cambiaControllo({ progetto: 'o/vecchio', controlla: true })).rejects.toThrow(/guardia-progetti/);
    await expect(cambiaControllo({ progetto: 'o/a', controlla: false })).rejects.toThrow(/motivo/);
    expect(scritture).toHaveLength(0);
  });
});
