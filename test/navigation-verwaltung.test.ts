import { describe, expect, it } from 'vitest';
import { gruppenZeilenPlanen, kennungLesen, nameLesen, type VerwaltungGruppe } from '../src/module/manifest/navigation-verwaltung.js';

const gruppe = (kennung: string, offen = true): VerwaltungGruppe => ({ kennung, name: kennung, offen, module: [] });
const GRUPPEN = [gruppe('a'), gruppe('b'), gruppe('c')];
const LEER = { gruppen: [], zuordnung: new Map<string, string>() };

describe('gruppenZeilenPlanen', () => {
  it('ohne gespeicherte Einstellung schreibt ein Tausch die gezeigten Positionen aller Gruppen', () => {
    expect(gruppenZeilenPlanen(GRUPPEN, LEER, { kennung: 'b', position: 1 })).toEqual([
      { kennung: 'b', reihenfolge: 1, standardOffen: true },
      { kennung: 'a', reihenfolge: 2, standardOffen: true },
      { kennung: 'c', reihenfolge: 3, standardOffen: true },
    ]);
  });

  it('eine unveränderte, schon gespeicherte Gruppe bekommt keine neue Zeile', () => {
    const gespeichert = { gruppen: GRUPPEN.map((g, i) => ({ kennung: g.kennung, name: undefined, reihenfolge: i + 1, standardOffen: true })), zuordnung: new Map<string, string>() };
    expect(gruppenZeilenPlanen(GRUPPEN, gespeichert, { kennung: 'a', name: 'Alpha' })).toEqual([{ kennung: 'a', name: 'Alpha', reihenfolge: 1, standardOffen: true }]);
    expect(gruppenZeilenPlanen(GRUPPEN, gespeichert, { kennung: 'a', position: 1 })).toEqual([]);
  });

  it('eine Position außerhalb wird begrenzt, eine unbekannte Gruppe ändert nichts', () => {
    expect(gruppenZeilenPlanen(GRUPPEN, LEER, { kennung: 'a', position: 99 }).map((z) => z.kennung)).toEqual(['b', 'c', 'a']);
    expect(gruppenZeilenPlanen(GRUPPEN, LEER, { kennung: 'x', name: 'X' })).toEqual([]);
  });

  it('null als Name nimmt einen gespeicherten Namen zurück', () => {
    const gespeichert = { gruppen: [{ kennung: 'a', name: 'Alpha', reihenfolge: 1, standardOffen: true }], zuordnung: new Map<string, string>() };
    const zeilen = gruppenZeilenPlanen([gruppe('a')], gespeichert, { kennung: 'a', name: null });
    expect(zeilen).toEqual([{ kennung: 'a', reihenfolge: 1, standardOffen: true }]);
  });
});

describe('Eingaben', () => {
  it('Name: leer setzt zurück, über 30 Zeichen ist ein Fehler, nicht angegeben bleibt', () => {
    expect(nameLesen(undefined)).toEqual({ ok: true, wert: undefined });
    expect(nameLesen('  ')).toEqual({ ok: true, wert: null });
    expect(nameLesen(' Lager ')).toEqual({ ok: true, wert: 'Lager' });
    expect(nameLesen('x'.repeat(31)).ok).toBe(false);
  });

  it('Kennung: nur Kleinbuchstaben, Ziffern und Bindestriche', () => {
    expect(kennungLesen('lager-2').ok).toBe(true);
    expect(kennungLesen('-lager').ok).toBe(false);
    expect(kennungLesen(undefined).ok).toBe(false);
  });
});
