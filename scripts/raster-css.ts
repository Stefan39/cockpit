/**
 * Erzeugt den Block der Rasterklassen in `assets/css/input.css` (COPI-264): `rx-0..11` (Spalte), `rb-1..12` (Breite),
 * `ry-0..199` (Zeile), `rh-1..16` (Höhe), nur ab `lg` (64 rem) und nur im `.dashboard-gitter`. Die Klassen stehen als
 * einfaches CSS im Stylesheet, weil Tailwind dynamisch zusammengesetzte Namen nicht findet. `npm run raster-css` schreibt
 * den Block zwischen den Markierungen neu; `test/dashboard-anzeige.test.ts` prüft, dass er aktuell ist.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { RASTER_MAX_H, RASTER_MAX_Y, RASTER_SPALTEN } from '../src/dashboard/anordnung.js';

export const RASTER_BEGINN = '/* raster-klassen:beginn (erzeugt von scripts/raster-css.ts, nicht von Hand ändern) */';
export const RASTER_ENDE = '/* raster-klassen:ende */';

const bis = (anzahl: number, ab: number): number[] => Array.from({ length: anzahl }, (_leer, i) => i + ab);

export function rasterBlock(): string {
  const regeln = [
    ...bis(RASTER_SPALTEN, 0).map((x) => `  .dashboard-gitter .rx-${String(x)} { grid-column-start: ${String(x + 1)}; }`),
    ...bis(RASTER_SPALTEN, 1).map((b) => `  .dashboard-gitter .rb-${String(b)} { grid-column-end: span ${String(b)}; }`),
    ...bis(RASTER_MAX_Y + 1, 0).map((y) => `  .dashboard-gitter .ry-${String(y)} { grid-row-start: ${String(y + 1)}; }`),
    ...bis(RASTER_MAX_H, 1).map((h) => `  .dashboard-gitter .rh-${String(h)} { grid-row-end: span ${String(h)}; }`),
  ];
  return [RASTER_BEGINN, '@media (min-width: 64rem) {', ...regeln, '}', RASTER_ENDE].join('\n');
}

/** Ersetzt den Block zwischen den Markierungen; `undefined`, wenn die Markierungen fehlen. */
export function mitRasterBlock(css: string): string | undefined {
  const von = css.indexOf(RASTER_BEGINN);
  const nach = css.indexOf(RASTER_ENDE);
  if (von < 0 || nach < von) {
    return undefined;
  }
  return css.slice(0, von) + rasterBlock() + css.slice(nach + RASTER_ENDE.length);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const datei = 'assets/css/input.css';
  const neu = mitRasterBlock(readFileSync(datei, 'utf8'));
  if (neu === undefined) {
    throw new Error(`Markierungen fehlen in ${datei}`);
  }
  writeFileSync(datei, neu);
}
