/**
 * Wächter (COPI-261): Nur `src/module/view-zugang.ts` setzt den Namen einer Modul-View zusammen. Ein `cockpit.` mit angehängtem Ausdruck
 * liest eine View mit der Rolle des Cockpits, und dann läuft Code eines installierten Moduls mit dessen Rechten. Ebenso verboten ist es,
 * den Namen einer View außerhalb dieser Datei zu maskieren: das ist der erste Schritt zum selben Fehler.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ERLAUBT = path.join('src', 'module', 'view-zugang.ts');

const VERBOTEN: readonly RegExp[] = [
  // `cockpit.${…}`, auch "cockpit".${…}; nicht der Dateiname des Stylesheets (`cockpit.${hashVon(css)}.css`).
  /"?cockpit"?\."?\$\{(?!hashVon\(css\)\}\.css)/,
  // 'cockpit.' + …
  /["'`]?cockpit"?\."?["'`]\s*\+/,
  // escapeIdentifier(block.view), escapeIdentifier(anhaenge) …
  /escapeIdentifier\([^)]*\b(?:view|anhaenge|hinweise|verlauf)\)/,
];

function verstoesse(datei: string, text: string): string[] {
  return text.split('\n').flatMap((zeile, stelle) => (VERBOTEN.some((muster) => muster.test(zeile)) ? [`${datei}:${String(stelle + 1)}`] : []));
}

function quelltexte(): string[] {
  return readdirSync('src', { recursive: true, encoding: 'utf8' })
    .filter((datei) => datei.endsWith('.ts'))
    .map((datei) => path.join('src', datei))
    .filter((datei) => datei !== ERLAUBT);
}

describe('Namen von Modul-Views', () => {
  it('setzt außerhalb von view-zugang.ts niemand zusammen', () => {
    const dateien = quelltexte();
    expect(dateien.length).toBeGreaterThan(100);
    expect(dateien.flatMap((datei) => verstoesse(datei, readFileSync(datei, 'utf8')))).toEqual([]);
  });

  it.each([
    '`SELECT 1 FROM cockpit.${escapeIdentifier(block.view)}`',
    '`SELECT 1 FROM cockpit.${view} v`',
    '`SELECT 1 FROM "cockpit".${view}`',
    '`SELECT 1 FROM cockpit."${view}"`',
    `'SELECT 1 FROM cockpit.' + view`,
    'const view = escapeIdentifier(modul.block.view);',
    'const quelle = escapeIdentifier(anhaenge);',
  ])('meldet %s', (zeile) => {
    expect(verstoesse('probe.ts', `// Kopf\n${zeile}`)).toEqual(['probe.ts:2']);
  });

  it.each(['`FROM cockpit.freigabe f`', 'const name = escapeIdentifier(spalte);', '`cockpit.${hashVon(css)}.css`', '`FROM ${views.relation(modul, modul.block.view)}`'])('lässt %s zu', (zeile) => {
    expect(verstoesse('probe.ts', zeile)).toEqual([]);
  });
});
