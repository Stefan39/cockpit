/**
 * `tabelle: true` an einer Aufteilung (COPI-272) — Schema-Regeln, ohne Datenbank.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { modulBlockAusText, modulBlockPruefen } from '../src/module/block.js';

const BLOCK = {
  kennung: 'kundengewinnung',
  art: 'betrieb',
  menuename: 'Kundengewinnung',
  ansicht: 'kennzahlen',
  view: 'v_modul_kundengewinnung',
  spalten: [{ name: 'wert', label: 'Werbeausgaben', format: 'euro' }],
  aufteilungen: [{ name: 'bereich', label: 'Je Standort', filter: true, tabelle: true }],
  rollen: ['betreuer'],
  eingriffe: [],
};

function grund(daten: unknown): string {
  const ergebnis = modulBlockPruefen(daten);
  return ergebnis.ok ? '' : ergebnis.grund;
}

describe('Modul-Block: Vergleichstabelle', () => {
  it('nimmt tabelle: true zusammen mit filter: true an', () => {
    expect(grund(BLOCK)).toBe('');
  });

  it('lehnt tabelle: true ohne filter: true mit Feld und Grund ab', () => {
    const ohneFilter = { ...BLOCK, aufteilungen: [{ name: 'bereich', label: 'Je Standort', tabelle: true }] };
    const filterAus = { ...BLOCK, aufteilungen: [{ name: 'bereich', label: 'Je Standort', filter: false, tabelle: true }] };

    expect(grund(ohneFilter)).toContain('aufteilungen.0.tabelle: nur zusammen mit filter: true.');
    expect(grund(filterAus)).toContain('aufteilungen.0.tabelle: nur zusammen mit filter: true.');
  });

  it('lehnt tabelle bei einer anderen Aufteilung ohne Filter ab, auch wenn eine andere filtert', () => {
    const aufteilungen = [BLOCK.aufteilungen[0], { name: 'kanal', label: 'Je Kanal', tabelle: true }];

    expect(grund({ ...BLOCK, aufteilungen })).toContain('aufteilungen.1.tabelle');
  });

  it('lehnt einen Wert, der kein Wahrheitswert ist, ab', () => {
    expect(grund({ ...BLOCK, aufteilungen: [{ name: 'bereich', label: 'Je Standort', filter: true, tabelle: 'ja' }] })).toContain('aufteilungen.0.tabelle');
  });

  it('liest das Beispiel aus docs/beispiele mit tabelle: true', () => {
    const ergebnis = modulBlockAusText(readFileSync('docs/beispiele/kundengewinnung.cockpit.yaml', 'utf8'));

    expect(ergebnis.ok, !ergebnis.ok ? ergebnis.grund : undefined).toBe(true);
    expect(ergebnis.ok && ergebnis.block.aufteilungen?.map((aufteilung) => aufteilung.tabelle)).toEqual([true, undefined]);
  });
});
