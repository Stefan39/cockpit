/**
 * Typen für `dashboard-raster.js` (COPI-264), damit die Tests das Browser-Skript typgeprüft einbinden. Das Skript selbst ist
 * reines JavaScript ohne Build-Schritt und wird unverändert ausgeliefert.
 */
/** Ab dieser Breite startet Gridstack (`lg`). */
export const AB_LG: string;

/** Die Optionen für `GridStack.init`. */
export const RASTER_OPTIONEN: Readonly<Record<string, unknown>>;

/** Ein Knoten von Gridstack, soweit das Skript ihn liest. */
export interface RasterKnoten {
  id?: string | number;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
}

/** Die Knoten als Anordnung `[{id,x,y,b,h}]`. */
export function anordnungAus(knoten: readonly RasterKnoten[]): { id: number; x: number; y: number; b: number; h: number }[];

/** Verdrahtet die Bearbeiten-Seite; `undefined`, wenn Raster, Formular oder Gridstack fehlen. */
export function rasterVerdrahten(dokument: unknown, fenster: unknown, GridStack: unknown): { aktiv(): boolean } | undefined;
