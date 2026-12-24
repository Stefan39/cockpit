/**
 * Das Block-Feld `filter` der Ansicht Liste+Detail (COPI-260): welche Spalten ein Modul als Filter deklarieren darf.
 */
import { describe, expect, it } from 'vitest';
import { modulBlockPruefen } from '../src/module/block.js';
import { filterLeiste, listenFilterAus } from '../src/module/listen-filter.js';

const BLOCK = {
  kennung: 'vorgaenge',
  menuename: 'Vorgänge',
  ansicht: 'liste-detail',
  view: 'v_modul_vorgaenge',
  spalten: [
    { name: 'titel', label: 'Titel' },
    { name: 'status', label: 'Zustand' },
    { name: 'kanal', label: 'Kanal', format: 'text' },
    { name: 'region', label: 'Region' },
    { name: 'ort', label: 'Ort' },
    { name: 'team', label: 'Team' },
    { name: 'mail', label: 'Mail', format: 'langtext' },
    { name: 'url', label: 'Adresse', format: 'link', domains: ['example.com'] },
    { name: 'eingang', label: 'Eingang', format: 'zeitpunkt' },
    { name: 'anzahl', label: 'Anzahl', format: 'zahl' },
  ],
  rollen: ['betriebs_admin'],
  eingriffe: [],
};

function grund(filter: unknown, aenderung: Record<string, unknown> = {}): string {
  const ergebnis = modulBlockPruefen({ ...BLOCK, ...aenderung, filter });
  return ergebnis.ok ? '' : ergebnis.grund;
}

describe('Block-Feld filter (COPI-260)', () => {
  it('nimmt Textspalten mit und ohne Format an, auch die deklarierte Pflichtspalte status', () => {
    const ergebnis = modulBlockPruefen({ ...BLOCK, filter: ['kanal', 'region', 'status'] });

    expect(ergebnis.ok && ergebnis.block.filter).toEqual(['kanal', 'region', 'status']);
  });

  it('bleibt ohne das Feld gültig und ergänzt nichts', () => {
    const ergebnis = modulBlockPruefen(BLOCK);

    expect(ergebnis.ok && ergebnis.block).toEqual(BLOCK);
  });

  it('nimmt filter zusammen mit darstellung: kacheln an', () => {
    expect(grund(['kanal'], { darstellung: 'kacheln' })).toBe('');
  });

  it.each([
    ['eine leere Liste', []],
    ['mehr als vier Spalten', ['kanal', 'region', 'ort', 'team', 'status']],
    ['keine Liste', 'kanal'],
    ['ein Name mit SQL', ['kanal; DROP TABLE x']],
  ])('lehnt %s ab', (_name, filter) => {
    expect(grund(filter)).toContain('filter');
  });

  it('lehnt eine doppelt genannte Spalte ab', () => {
    expect(grund(['kanal', 'kanal'])).toContain('„kanal" steht mehrfach');
  });

  it.each(['mail', 'url', 'eingang', 'anzahl'])('lehnt die Spalte „%s" wegen ihres Formats ab', (spalte) => {
    expect(grund([spalte])).toContain(`„${spalte}" ist keine Textspalte`);
  });

  it.each(['unbekannt', 'id'])('lehnt die nicht deklarierte Spalte „%s" ab', (spalte) => {
    expect(grund([spalte])).toContain(`„${spalte}" ist nicht in spalten deklariert`);
  });

  it('lehnt filter bei Kennzahlen ab', () => {
    expect(grund(['kanal'], { ansicht: 'kennzahlen', spalten: [{ name: 'wert', label: 'Wert' }] })).toContain('nur für den Ansichtstyp „liste-detail"');
  });
});

describe('filterLeiste (COPI-260)', () => {
  it('kommt mit Spaltennamen zurecht, die jedes Objekt schon trägt', () => {
    const geprueft = modulBlockPruefen({ ...BLOCK, spalten: [...BLOCK.spalten, { name: 'constructor', label: 'Bauart' }], filter: ['constructor'] });
    if (!geprueft.ok) {
      throw new Error(geprueft.grund);
    }

    const leiste = filterLeiste('vorgaenge', geprueft.block, {}, listenFilterAus({}, geprueft.block));

    expect(leiste?.felder).toEqual([{ id: 'filter-constructor', name: 'f_constructor', label: 'Bauart', werte: [], aktuell: undefined }]);
  });
});
