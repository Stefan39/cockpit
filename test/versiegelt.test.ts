/** Das Siegel der Bestätigung in der Aktion (COPI-277): Verschlüsselung, Ablauf und Einmal-Nummer. */
import { describe, expect, it } from 'vitest';
import { SIEGEL_HOECHSTENS, siegelBauen, type Vorhaben } from '../src/auth/versiegelt.js';

const MINUTE = 60_000;
const KLARTEXT = 'streng-geheimer-wert-4711';
const VORHABEN: Vorhaben = {
  sitzungId: 'sitzung-a',
  benutzerId: 'konto-a',
  adresse: '/verwaltung/beispiel?teil=1',
  koerper: { schluessel: KLARTEXT, rollen: ['eins', 'zwei'], leer: '' },
  anlass: 'Sie möchten etwas ändern.',
  zurueck: '/verwaltung/beispiel',
};

/** Ein Siegel mit eigener Uhr. */
function mitUhr() {
  const uhr = { jetzt: new Date('2026-12-26T10:00:00Z') };
  return { siegel: siegelBauen(() => uhr.jetzt), vor: (ms: number) => { uhr.jetzt = new Date(uhr.jetzt.getTime() + ms); } };
}

describe('Siegel', () => {
  it('gibt das Vorhaben unverändert zurück, auch Listenwerte, und vergibt je Siegel eine eigene Nummer', () => {
    const { siegel } = mitUhr();
    const erstes = siegel.oeffnen(siegel.versiegeln(VORHABEN));
    const zweites = siegel.oeffnen(siegel.versiegeln(VORHABEN));

    expect(erstes).toEqual({ ...VORHABEN, nummer: erstes?.nummer });
    expect(erstes?.nummer).toMatch(/^[A-Za-z0-9_-]{22,}$/);
    expect(zweites?.nummer).not.toBe(erstes?.nummer);
  });

  it('enthält den Klartext nicht, auch nicht nach dem Dekodieren', () => {
    const { siegel } = mitUhr();
    const wert = siegel.versiegeln(VORHABEN);

    expect(wert).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(wert).not.toContain(KLARTEXT);
    expect(wert).not.toContain(Buffer.from(KLARTEXT).toString('base64url').slice(0, 20));
    expect(Buffer.from(wert, 'base64url').toString('latin1')).not.toContain(KLARTEXT);
  });

  it('gilt nicht mehr, sobald ein beliebiges Byte verändert ist', () => {
    const { siegel } = mitUhr();
    const daten = Buffer.from(siegel.versiegeln({ ...VORHABEN, koerper: {} }), 'base64url');

    for (let stelle = 0; stelle < daten.length; stelle += 1) {
      const kopie = Buffer.from(daten);
      kopie[stelle] = (kopie[stelle] ?? 0) ^ 1;
      expect(siegel.oeffnen(kopie.toString('base64url')), `Byte ${String(stelle)}`).toBeUndefined();
    }
  });

  it('gilt nicht unter einem anderen Schlüssel (nach einem Neustart)', () => {
    const wert = mitUhr().siegel.versiegeln(VORHABEN);
    expect(mitUhr().siegel.oeffnen(wert)).toBeUndefined();
  });

  it('gilt zehn Minuten lang', () => {
    const { siegel, vor } = mitUhr();
    const wert = siegel.versiegeln(VORHABEN);

    vor(10 * MINUTE - 1);
    expect(siegel.oeffnen(wert)).toBeDefined();
    vor(1);
    expect(siegel.oeffnen(wert)).toBeUndefined();
  });

  it.each([undefined, null, '', 'kein Siegel!', 'AAAA', 7, ['a', 'b'], {}, 'A'.repeat(SIEGEL_HOECHSTENS + 1)])('weist Unbrauchbares ab, ohne zu werfen (%#)', (wert) => {
    expect(mitUhr().siegel.oeffnen(wert)).toBeUndefined();
  });

  it('verbraucht jede Nummer genau einmal', () => {
    const { siegel } = mitUhr();

    expect(siegel.verbraucht('n1')).toBe(false);
    expect(siegel.verbrauchen('n1')).toBe(true);
    expect(siegel.verbraucht('n1')).toBe(true);
    expect(siegel.verbrauchen('n1')).toBe(false);
    expect(siegel.verbrauchen('n2')).toBe(true);
  });

  it('merkt sich eine verbrauchte Nummer mindestens so lange, wie ihr Siegel gilt, und räumt sie danach weg', () => {
    const { siegel, vor } = mitUhr();
    const wert = siegel.versiegeln(VORHABEN);
    const nummer = siegel.oeffnen(wert)?.nummer ?? '';
    siegel.verbrauchen(nummer);

    vor(10 * MINUTE - 1);
    siegel.verbrauchen('andere');
    expect(siegel.oeffnen(wert)).toBeDefined();
    expect(siegel.verbraucht(nummer)).toBe(true);

    vor(1);
    siegel.verbrauchen('noch-eine');
    expect(siegel.oeffnen(wert)).toBeUndefined();
    expect(siegel.verbraucht(nummer)).toBe(false);
  });
});
