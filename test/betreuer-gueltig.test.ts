import { describe, expect, it } from 'vitest';
import { betreuerGueltig } from '../src/auth/betreuer-gueltig.js';

const JETZT = new Date('2026-12-16T10:00:00Z');
const FRUEHER = new Date('2026-12-15T10:00:00Z');
const SPAETER = new Date('2026-12-17T10:00:00Z');

describe('betreuerGueltig', () => {
  it('lässt den Hauptbetreuer immer gelten, auch mit altem Ablauf oder Sperre in der Zeile', () => {
    expect(betreuerGueltig({ art: 'haupt', gueltigBis: FRUEHER, gesperrtAm: FRUEHER }, JETZT)).toBe(true);
  });

  it('lässt einen weiteren Betreuer ohne Ablauf und ohne Sperre gelten', () => {
    expect(betreuerGueltig({ art: 'weitere', gueltigBis: undefined, gesperrtAm: undefined }, JETZT)).toBe(true);
  });

  it('lässt einen weiteren Betreuer bis zum Ablauf gelten und nicht mehr ab dem Ablaufzeitpunkt', () => {
    expect(betreuerGueltig({ art: 'weitere', gueltigBis: SPAETER, gesperrtAm: undefined }, JETZT)).toBe(true);
    expect(betreuerGueltig({ art: 'weitere', gueltigBis: JETZT, gesperrtAm: undefined }, JETZT)).toBe(false);
    expect(betreuerGueltig({ art: 'weitere', gueltigBis: FRUEHER, gesperrtAm: undefined }, JETZT)).toBe(false);
  });

  it('lässt einen gesperrten weiteren Betreuer nicht gelten, auch ohne Ablauf', () => {
    expect(betreuerGueltig({ art: 'weitere', gueltigBis: undefined, gesperrtAm: FRUEHER }, JETZT)).toBe(false);
  });
});
