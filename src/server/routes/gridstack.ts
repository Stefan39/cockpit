/**
 * Gridstack (COPI-264, D8): die Bibliothek fürs Anordnen der Dashboard-Widgets, fest gepinnt in `dependencies` und vom
 * Cockpit selbst ausgeliefert (CSP `script-src 'self'`, kein CDN). Gelesen wird beim Start aus `node_modules`; fehlt das
 * Paket, startet die Anwendung nicht.
 *
 *   * Skript: das UMD-Bündel `gridstack-all.js` (setzt `self.GridStack`). Der Verweis auf die Source-Map fällt weg — die
 *     Map liefert das Cockpit nicht aus, der Browser fragte sonst ins Leere.
 *   * Stylesheet: `gridstack.css` ohne das eingebettete `data:`-Bild der Griffe. Die CSP erlaubt `img-src 'self'`; das Bild
 *     wäre ein CSP-Verstoß (Probe in Task 3). Den Griff zeichnet `input.css` (`.raster-bearbeiten .ui-resizable-se`).
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const lesen = (datei: string): string => readFileSync(require.resolve(`gridstack/dist/${datei}`), 'utf8');

/** Entfernt `//# sourceMappingURL=…` am Ende eines Skripts. */
export function ohneSourceMap(skript: string): string {
  return skript.replace(/\n\/\/# sourceMappingURL=\S+\s*$/, '\n');
}

/** Entfernt jede Deklaration `background-image: url(data:…)` aus einem Stylesheet. */
export function ohneDataBilder(stil: string): string {
  return stil.replace(/\s*background-image:\s*url\((["']?)data:[^)]*\1\);/g, '');
}

export function gridstackLesen(): { readonly skript: string; readonly stil: string } {
  return { skript: ohneSourceMap(lesen('gridstack-all.js')), stil: ohneDataBilder(lesen('gridstack.css')) };
}
