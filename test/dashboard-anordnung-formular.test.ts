/**
 * Die Eingaben des Anordnens (COPI-264, `anordnung-formular.ts`) und die Aufbereitung von Gridstack (`gridstack.ts`) ohne
 * Datenbank: streng gelesen, Spalte und Zeile ab 1, kein `data:`-Bild und keine Source-Map in der Auslieferung.
 */
import { describe, expect, it } from 'vitest';
import { anordnungLesen, platzLesen } from '../src/dashboard/anordnung-formular.js';
import { gridstackLesen, ohneDataBilder, ohneSourceMap } from '../src/server/routes/gridstack.js';

describe('anordnungLesen', () => {
  it('liest eine Liste aus {id,x,y,b,h} mit ganzen Zahlen', () => {
    expect(anordnungLesen('[{"id":3,"x":0,"y":4,"b":6,"h":5}]')).toEqual([{ id: 3, x: 0, y: 4, b: 6, h: 5 }]);
  });

  it('leer oder nur Leerzeichen heißt „nichts geändert"', () => {
    expect(anordnungLesen(undefined)).toBe('leer');
    expect(anordnungLesen('  ')).toBe('leer');
  });

  it.each([
    ['kein JSON', '[{'],
    ['keine Liste', '{"id":1}'],
    ['Kommazahl', '[{"id":1,"x":0.5,"y":0,"b":4,"h":4}]'],
    ['ID 0', '[{"id":0,"x":0,"y":0,"b":4,"h":4}]'],
    ['fehlendes Feld', '[{"id":1,"x":0,"y":0,"b":4}]'],
    ['zusätzliches Feld', '[{"id":1,"x":0,"y":0,"b":4,"h":4,"z":1}]'],
    ['zu lang', `[${' '.repeat(4000)}]`],
  ])('weist ab: %s', (_fall, roh) => {
    expect(anordnungLesen(roh)).toBeUndefined();
  });
});

describe('platzLesen', () => {
  const felder = (werte: Record<string, string>) => (name: string) => werte[name];

  it('rechnet Spalte und Zeile (ab 1) auf x und y (ab 0) um', () => {
    expect(platzLesen(felder({ spalte: '3', zeile: ' 10 ', breite: '6', hoehe: '4' }))).toEqual({ x: 2, y: 9, b: 6, h: 4 });
  });

  it('weist leere, fehlende, negative und zu lange Werte ab', () => {
    expect(platzLesen(felder({ spalte: '', zeile: '1', breite: '4', hoehe: '4' }))).toBeUndefined();
    expect(platzLesen(felder({ zeile: '1', breite: '4', hoehe: '4' }))).toBeUndefined();
    expect(platzLesen(felder({ spalte: '-1', zeile: '1', breite: '4', hoehe: '4' }))).toBeUndefined();
    expect(platzLesen(felder({ spalte: '1000', zeile: '1', breite: '4', hoehe: '4' }))).toBeUndefined();
  });
});

describe('gridstack.ts', () => {
  it('entfernt den Verweis auf die Source-Map am Ende', () => {
    expect(ohneSourceMap('a();\n//# sourceMappingURL=gridstack-all.js.map\n')).toBe('a();\n');
  });

  it('entfernt data:-Bilder, lässt andere Deklarationen stehen', () => {
    const stil = ".a {\n  background-image: url('data:image/svg+xml;utf8,<svg/>');\n  z-index: 1;\n}";
    expect(ohneDataBilder(stil)).toBe('.a {\n  z-index: 1;\n}');
  });

  it.each([/createElement\(\s*['"`]style['"`]\s*\)/, /\.insertRule\(/, /setAttribute\(\s*['"`]style['"`]/, /\.cssText\s*=/, /innerHTML\s*=\s*['"`]<style/])(
    'das ausgelieferte Gridstack setzt keine Stile außer per CSSOM-Eigenschaft (CSP, Schutz vor einem Renovate-Sprung): %s',
    (muster) => {
      expect(gridstackLesen().skript).not.toMatch(muster);
    },
  );

  it('liefert das Bündel mit GridStack und ein Stylesheet ohne data:', () => {
    const { skript, stil } = gridstackLesen();
    expect(skript).toContain('GridStack');
    expect(skript).not.toContain('sourceMappingURL');
    expect(stil).toContain('.grid-stack');
    expect(stil).not.toContain('data:');
  });
});
