import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { tresorAusUmgebung } from '../src/geheimnisse/tresor.js';

const SCHLUESSEL = randomBytes(32).toString('base64');

function tresorBauen() {
  const tresor = tresorAusUmgebung(SCHLUESSEL);
  if (tresor === undefined) {
    throw new Error('Tresor erwartet');
  }
  return tresor;
}

describe('Tresor', () => {
  it('gibt im Rundlauf den Klartext zurück und legt Version, IV und Tag vor die Daten', () => {
    const tresor = tresorBauen();
    const geheim = tresor.verschluesseln('https://hooks.slack.com/services/T000/B000/XXXX');
    expect(geheim[0]).toBe(1);
    expect(geheim.length).toBe(1 + 12 + 16 + Buffer.byteLength('https://hooks.slack.com/services/T000/B000/XXXX'));
    expect(geheim.toString('utf8')).not.toContain('hooks.slack.com');
    expect(tresor.entschluesseln(geheim)).toBe('https://hooks.slack.com/services/T000/B000/XXXX');
  });

  it('verschlüsselt denselben Text jedes Mal anders (frischer IV)', () => {
    const tresor = tresorBauen();
    expect(tresor.verschluesseln('gleich').equals(tresor.verschluesseln('gleich'))).toBe(false);
  });

  it('wirft bei manipulierten Daten: Daten, Tag, IV, Version und Länge', () => {
    const tresor = tresorBauen();
    const geheim = tresor.verschluesseln('Bot-Token');
    const geaendert = (stelle: number): Buffer => {
      const kopie = Buffer.from(geheim);
      kopie[stelle] = (kopie[stelle] ?? 0) ^ 0xff;
      return kopie;
    };
    for (const stelle of [geheim.length - 1, 20, 5, 0]) {
      expect(() => tresor.entschluesseln(geaendert(stelle))).toThrow();
    }
    expect(() => tresor.entschluesseln(geheim.subarray(0, 20))).toThrow();
    expect(() => tresor.entschluesseln(Buffer.alloc(0))).toThrow();
  });

  it('entschlüsselt nicht mit einem anderen Schlüssel', () => {
    const fremd = tresorAusUmgebung(randomBytes(32).toString('base64'));
    expect(() => fremd?.entschluesseln(tresorBauen().verschluesseln('geheim'))).toThrow();
  });

  it('wirft beim Start bei falscher Schlüssellänge, ohne den Wert zu nennen', () => {
    const zuKurz = randomBytes(16).toString('base64');
    expect(() => tresorAusUmgebung(zuKurz)).toThrow(/COCKPIT_SCHLUESSEL.*32 Byte/);
    try {
      tresorAusUmgebung(zuKurz);
    } catch (fehler) {
      expect(String(fehler)).not.toContain(zuKurz);
    }
    expect(() => tresorAusUmgebung('kein base64 !!!')).toThrow(/COCKPIT_SCHLUESSEL/);
    expect(() => tresorAusUmgebung(randomBytes(33).toString('base64'))).toThrow(/32 Byte/);
  });

  it('liefert ohne Schlüssel undefined', () => {
    expect(tresorAusUmgebung(undefined)).toBeUndefined();
    expect(tresorAusUmgebung('')).toBeUndefined();
    expect(tresorAusUmgebung('   ')).toBeUndefined();
  });
});
