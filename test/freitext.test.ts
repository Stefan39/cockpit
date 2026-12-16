import { describe, expect, it } from 'vitest';
import { freitextZeichenGueltig } from '../src/module/freitext.js';

const UNSICHTBAR_ODER_STEUERND = [
  ['U+0000', '\u0000'],
  ['Tabulator', '\t'],
  ['Wagenrücklauf', '\r'],
  ['Glocke (Cc)', '\u0007'],
  ['DEL', '\u007F'],
  ['C1-Steuerzeichen', '\u0085'],
  ['U+202A', '‪'],
  ['U+202E', '‮'],
  ['U+2066', '⁦'],
  ['U+2069', '⁩'],
  ['U+200B', '​'],
  ['U+200D', '‍'],
  ['U+FEFF', '﻿'],
] as const;

describe('freitextZeichenGueltig (COPI-260, M-e)', () => {
  it('nimmt gewöhnlichen Text an, auch Umlaute, Emoji und HTML-Zeichen', () => {
    expect(freitextZeichenGueltig('Größe <b>&</b> 😀', false)).toBe(true);
    expect(freitextZeichenGueltig('Größe <b>&</b> 😀', true)).toBe(true);
  });

  it('lässt einen Zeilenumbruch nur im mehrzeiligen Text zu', () => {
    expect(freitextZeichenGueltig('Zeile 1\nZeile 2', true)).toBe(true);
    expect(freitextZeichenGueltig('Zeile 1\nZeile 2', false)).toBe(false);
  });

  it.each(UNSICHTBAR_ODER_STEUERND)('lehnt %s ab, ein- wie mehrzeilig', (_name, zeichen) => {
    expect(freitextZeichenGueltig(`a${zeichen}b`, false)).toBe(false);
    expect(freitextZeichenGueltig(`a${zeichen}b`, true)).toBe(false);
  });
});
