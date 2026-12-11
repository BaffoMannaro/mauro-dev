import { describe, expect, it } from 'vitest';
import { statoPercorso, TAPPE, VITTORIE_TAPPA, type ContestoPercorso } from './percorso';
import { conPercorso, PUNTI, statoPalestra, LIVELLI } from './palestra';
import { LEZIONI_BASE } from './lezioni-base';
import { FINALI } from './finali';
import { REPERTORIO } from './repertorio';

function contesto(o: { livelli?: string[]; lezioni?: string[]; finali?: string[]; linee?: string[]; vittorie?: Record<number, number> } = {}): ContestoPercorso {
  return {
    palestra: {
      livelli: LIVELLI.map((l) => ({ ...l, sbloccato: true, superato: (o.livelli ?? []).includes(l.id), totali: 50, risolti: 0, ultime: { giuste: 0, su: 0 } })),
      lezioni: LEZIONI_BASE.map((l) => ({ id: l.id, titolo: l.titolo, fatta: (o.lezioni ?? []).includes(l.id) })),
    },
    finali: o.finali ?? [],
    lineeImparate: o.linee ?? [],
    vittorieBot: o.vittorie ?? {},
  };
}

describe('percorso', () => {
  it('14 tappe con id unici e link a cose che esistono', () => {
    expect(TAPPE).toHaveLength(14);
    expect(new Set(TAPPE.map((t) => t.id)).size).toBe(14);
    for (const t of TAPPE) {
      expect(t.azioni.length).toBeGreaterThan(0);
      for (const a of t.azioni) {
        const [, , sezione, id, sotto] = a.href.split('?')[0].split('/');
        if (sezione === 'finali') expect(FINALI.map((f) => f.id), a.href).toContain(id);
        if (sezione === 'aperture') expect(REPERTORIO.map((l) => l.id)).toContain(id);
        if (sezione === 'palestra' && id === 'lezione') expect(LEZIONI_BASE.map((l) => l.id)).toContain(sotto);
        else if (sezione === 'palestra') expect(LIVELLI.map((l) => l.id)).toContain(id);
      }
    }
  });

  it('vuoto: tappa attuale la prima, niente fatto', () => {
    const p = statoPercorso(contesto());
    expect(p).toMatchObject({ fatte: 0, attuale: 0 });
    expect(p.tappe[0].passi.every((x) => !x.fatto)).toBe(true);
  });

  it('ogni tappa si completa col suo criterio; l\'ordine è consigliato, non obbligato', () => {
    // Finale di Donna fatto prima del suo turno: la tappa 4 vale, l'attuale resta la 1.
    let p = statoPercorso(contesto({ finali: ['donna-re'] }));
    expect(p.tappe.find((t) => t.id === 'matto-donna')?.fatta).toBe(true);
    expect(p).toMatchObject({ fatte: 1, attuale: 0 });
    p = statoPercorso(contesto({ lezioni: ['centro', 'sviluppo'], livelli: ['matto1'] }));
    expect(p.attuale).toBe(2);
    expect(p.tappe[0].fatta && p.tappe[1].fatta).toBe(true);
    // Mezza tappa non basta.
    expect(statoPercorso(contesto({ lezioni: ['centro'] })).tappe[0].fatta).toBe(false);
    expect(statoPercorso(contesto({ finali: ['torre-re'] })).tappe.find((t) => t.id === 'matto-torre')?.fatta).toBe(false);
  });

  it('vittorie col bot: servono 3 contro quel livello', () => {
    const due = statoPercorso(contesto({ vittorie: { 200: 2, 400: 5 } }));
    const b200 = due.tappe.find((t) => t.id === 'bot200')!;
    expect(b200.fatta).toBe(false);
    expect(b200.passi[0].testo).toBe(`2 / ${VITTORIE_TAPPA} vittorie col Bot 200`);
    expect(due.tappe.find((t) => t.id === 'bot400')?.fatta).toBe(true);
    expect(due.tappe.find((t) => t.id === 'bot400')?.passi[0].testo).toBe('3 / 3 vittorie col Bot 400');
  });

  it('tutto fatto: percorso completo e attuale null; punti e medaglie nella Palestra', () => {
    const tutto = contesto({
      livelli: LIVELLI.map((l) => l.id),
      lezioni: LEZIONI_BASE.map((l) => l.id),
      finali: FINALI.map((f) => f.id),
      linee: ['b-italiana-piano'],
      vittorie: { 200: 3, 400: 3, 600: 3 },
    });
    const p = statoPercorso(tutto);
    expect(p).toMatchObject({ fatte: 14, attuale: null });
    const s = conPercorso(statoPalestra([]), p);
    expect(s.punti).toBe(14 * PUNTI.tappa);
    expect(s.grado.nome).toBe('Torre');
    expect(s.medaglie.filter((m) => ['prima-tappa', 'meta-percorso', 'percorso'].includes(m.id)).every((m) => m.presa)).toBe(true);
    const zero = conPercorso(statoPalestra([]), statoPercorso(contesto()));
    expect(zero.medaglie.find((m) => m.id === 'prima-tappa')?.presa).toBe(false);
    expect(zero.punti).toBe(0);
  });
});
