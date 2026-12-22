/**
 * Quoten und verborgene Spalten im `cockpit:`-Block der Kennzahlen (COPI-265) — Schema-Regeln, ohne Datenbank.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { kennzahlenSpalten, modulBlockAusText, modulBlockPruefen } from '../src/module/block.js';

const BLOCK = {
  kennung: 'kundengewinnung',
  art: 'betrieb',
  menuename: 'Kundengewinnung',
  ansicht: 'kennzahlen',
  view: 'v_modul_kundengewinnung',
  spalten: [
    { name: 'wert', label: 'Werbeausgaben', format: 'euro' },
    { name: 'leads', label: 'Leads' },
    { name: 'leads_kennung', label: 'Leads mit Kennung', verborgen: true },
  ],
  quoten: [{ name: 'kosten_lead', label: 'Kosten pro Lead', zaehler: 'wert', nenner: 'leads_kennung', format: 'euro' }],
  rollen: ['betreuer'],
  eingriffe: [],
};

const LISTE = {
  kennung: 'server-zustand',
  menuename: 'Server & Dienste',
  ansicht: 'liste-detail',
  view: 'v_modul_server_zustand',
  spalten: [{ name: 'titel', label: 'Bereich' }],
  rollen: ['betreuer'],
  eingriffe: [],
};

function mit(aenderung: Record<string, unknown>, basis: Record<string, unknown> = BLOCK): unknown {
  return { ...basis, ...aenderung };
}

function grund(daten: unknown): string {
  const ergebnis = modulBlockPruefen(daten);
  return ergebnis.ok ? '' : ergebnis.grund;
}

function spaltenMit(anzahl: number, verborgen: number): unknown[] {
  return [
    { name: 'wert', label: 'Wert' },
    ...Array.from({ length: anzahl - 1 }, (_, nummer) => ({ name: `s${String(nummer)}`, label: 'S', ...(nummer < verborgen ? { verborgen: true } : {}) })),
  ];
}

describe('Modul-Block: Quoten', () => {
  it('nimmt einen Block mit Quoten und verborgener Spalte an', () => {
    expect(grund(BLOCK)).toBe('');
  });

  it('liest das Beispiel aus docs/beispiele aus echtem YAML', () => {
    const ergebnis = modulBlockAusText(readFileSync('docs/beispiele/kundengewinnung.cockpit.yaml', 'utf8'));

    expect(ergebnis.ok, !ergebnis.ok ? ergebnis.grund : undefined).toBe(true);
    expect(ergebnis.ok && ergebnis.block.quoten?.map((quote) => quote.name)).toEqual(['kosten_lead', 'kosten_auftrag', 'roas']);
    expect(ergebnis.ok && ergebnis.block.spalten.filter((spalte) => spalte.verborgen === true)).toHaveLength(2);
  });

  it('lässt die Spalten der View unverändert: Quoten bringen keine neuen Namen', () => {
    const ergebnis = modulBlockPruefen(BLOCK);

    expect(ergebnis.ok && kennzahlenSpalten(ergebnis.block).zahlen).toEqual(['wert', 'leads', 'leads_kennung']);
  });

  it.each(['zaehler', 'nenner'])('lehnt einen unbekannten %s ab', (feld) => {
    const quote = { ...BLOCK.quoten[0], [feld]: 'gibt_es_nicht' };

    expect(grund(mit({ quoten: [quote] }))).toContain(`quoten.0.${feld}: Die Spalte „gibt_es_nicht" ist nicht in spalten deklariert.`);
  });

  it('lehnt gleichen Zähler und Nenner ab', () => {
    expect(grund(mit({ quoten: [{ ...BLOCK.quoten[0], nenner: 'wert' }] }))).toContain('quoten.0.nenner: Zähler und Nenner müssen verschiedene Spalten sein.');
  });

  it('lehnt einen doppelten Namen ab, auch den einer Spalte', () => {
    const doppelt = [BLOCK.quoten[0], { ...BLOCK.quoten[0], label: 'Noch einmal' }];

    expect(grund(mit({ quoten: doppelt }))).toContain('quoten.1.name: Der Name „kosten_lead" ist schon vergeben');
    expect(grund(mit({ quoten: [{ ...BLOCK.quoten[0], name: 'leads' }] }))).toContain('quoten.0.name: Der Name „leads" ist schon vergeben');
  });

  it('lehnt mehr als 6 Quoten ab', () => {
    const quoten = Array.from({ length: 7 }, (_, nummer) => ({ ...BLOCK.quoten[0], name: `q${String(nummer)}` }));

    expect(grund(mit({ quoten }))).toContain('quoten');
  });

  it('nimmt genau 6 Quoten an', () => {
    const quoten = Array.from({ length: 6 }, (_, nummer) => ({ ...BLOCK.quoten[0], name: `q${String(nummer)}` }));

    expect(grund(mit({ quoten }))).toBe('');
  });

  it('verlangt ein Format aus euro, zahl, prozent', () => {
    const ohne = { name: 'q', label: 'Q', zaehler: 'wert', nenner: 'leads' };

    expect(grund(mit({ quoten: [ohne] }))).toContain('quoten.0.format');
    expect(grund(mit({ quoten: [{ ...ohne, format: 'text' }] }))).toContain('quoten.0.format');
    for (const format of ['euro', 'zahl', 'prozent']) {
      expect(grund(mit({ quoten: [{ ...ohne, format }] }))).toBe('');
    }
  });

  it('lehnt unbekannte Felder und ein zu langes Label ab', () => {
    expect(grund(mit({ quoten: [{ ...BLOCK.quoten[0], farbe: 'rot' }] }))).toContain('quoten');
    expect(grund(mit({ quoten: [{ ...BLOCK.quoten[0], label: 'x'.repeat(81) }] }))).toContain('quoten.0.label');
  });
});

describe('Modul-Block: verborgene Spalten und Grenzen', () => {
  it('nimmt 8 Spalten an, wenn höchstens 6 sichtbar sind', () => {
    expect(grund(mit({ spalten: spaltenMit(8, 2), quoten: undefined }))).toBe('');
  });

  it('lehnt mehr als 8 Spalten ab', () => {
    expect(grund(mit({ spalten: spaltenMit(9, 3), quoten: undefined }))).toContain('höchstens 8 Spalten');
  });

  it('lehnt mehr als 6 sichtbare Spalten ab', () => {
    expect(grund(mit({ spalten: spaltenMit(8, 1), quoten: undefined }))).toContain('höchstens 6 sichtbare Spalten');
  });

  it('lehnt verborgen an der Spalte wert ab', () => {
    const spalten = [{ name: 'wert', label: 'Wert', verborgen: true }, { name: 'leads', label: 'Leads' }];

    expect(grund(mit({ spalten, quoten: undefined }))).toContain('spalten.0.verborgen: Der Hauptwert „wert" kann nicht verborgen sein.');
  });

  it('lehnt verborgen zusammen mit davon ab', () => {
    const spalten = [{ name: 'wert', label: 'Wert' }, { name: 'leads', label: 'Leads', verborgen: true, davon: { name: 'x', text: 'y' } }];

    expect(grund(mit({ spalten, quoten: undefined }))).toContain('spalten.1.verborgen: nicht zusammen mit davon möglich.');
  });

  it('lehnt verborgen: false ab (nur true ist erlaubt)', () => {
    expect(grund(mit({ spalten: [{ name: 'wert', label: 'Wert', verborgen: false }], quoten: undefined }))).toContain('spalten.0.verborgen');
  });

  it('lässt die Grenze 4 für Aufteilungen und Anteile bestehen', () => {
    const fuenf = Array.from({ length: 5 }, (_, nummer) => ({ name: `a${String(nummer)}`, label: 'A' }));

    expect(grund(mit({ aufteilungen: fuenf }))).toContain('aufteilungen');
    expect(grund(mit({ anteile: fuenf }))).toContain('anteile');
  });
});

describe('Modul-Block: liste-detail kennt weder Quoten noch verborgene Spalten', () => {
  it('lehnt quoten ab', () => {
    expect(grund(mit({ quoten: BLOCK.quoten }, LISTE))).toContain('quoten: nur für den Ansichtstyp „kennzahlen" möglich.');
  });

  it('lehnt verborgen in den Spalten ab', () => {
    expect(grund(mit({ spalten: [{ name: 'titel', label: 'Bereich', verborgen: true }] }, LISTE))).toContain('spalten.0.verborgen: nur für den Ansichtstyp „kennzahlen" möglich.');
  });
});
