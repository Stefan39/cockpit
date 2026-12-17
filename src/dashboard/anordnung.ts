/**
 * Das Raster der Dashboard-Widgets (COPI-264, Migration 0076): 12 Spalten, Zeilen von fester Höhe. Ein Widget sitzt auf
 * einem `Platz` — Spalte `x` (0–11), Zeile `y` (0–199), Breite `b` (1–12 Spalten), Höhe `h` (1–16 Zeilen), `y + h` höchstens 200.
 *
 * **Reine Logik, ohne Datenbank.** `flussAnordnung` legt Widgets ohne gespeicherten Platz so aus, wie das frühere
 * 3-Spalten-Raster sie gezeigt hat (Breite `W` → `b = 4·W`, Höhe `H` → `h = 4·H`): in `position`-Reihenfolge, von links oben,
 * wie CSS `grid-auto-flow: row dense` (`.dashboard-raster` in `input.css`): jedes Widget sucht von links oben den ersten freien Platz, füllt also auch Lücken. `anordnungPruefen` prüft eine ganze Anordnung, bevor
 * sie gespeichert wird: jedes Widget genau einmal, Grenzen, Mindestgröße, keine Überlappung.
 */
import { WIDGET_GROESSEN } from '../module/manifest/schema.js';
import type { WidgetGroesse } from '../module/manifest/registry.js';

export interface Platz {
  readonly x: number;
  readonly y: number;
  readonly b: number;
  readonly h: number;
}

export const RASTER_SPALTEN = 12;
export const RASTER_MAX_Y = 199;
/** Die Zeilen des Rasters: `y + h` darf nicht darüber hinausreichen (nur die Anwendung prüft das, nicht die Datenbank). */
export const RASTER_ZEILEN = RASTER_MAX_Y + 1;
export const RASTER_MAX_H = 16;
/** Eine Stufe der Widget-Größe (1–3 Breite, 1–2 Höhe) entspricht so vielen Spalten bzw. Zeilen. */
const STUFE = 4;

/** Die Rückweisung einer Anordnung; gespeichert wurde nichts. `meldung` ist für Menschen gedacht („Sie"). */
export class AnordnungUngueltig extends Error {
  constructor(meldung: string) {
    super(meldung);
    this.name = 'AnordnungUngueltig';
  }
}

function stufen(groesse: WidgetGroesse): [number, number] {
  const [breite, hoehe] = groesse.split('x').map(Number);
  return [breite ?? 1, hoehe ?? 1];
}

/** Der Platz einer Größenstufe an der Stelle 0/0 (Breite und Höhe, wie sie das Raster vorgibt). */
export function platzAusGroesse(groesse: WidgetGroesse): Platz {
  const [breite, hoehe] = stufen(groesse);
  return { x: 0, y: 0, b: breite * STUFE, h: hoehe * STUFE };
}

/** Die kleinste Breite und Höhe, die ein Widget mit der Mindestgröße `groesse` haben darf. */
export function mindestPlatz(groesse: WidgetGroesse): {
  minB: number;
  minH: number;
} {
  const [breite, hoehe] = stufen(groesse);
  return { minB: breite * STUFE, minH: hoehe * STUFE };
}

/** Die nächstliegende der sechs Größenstufen zu einem Platz (für die Spalte `groesse`, die ältere Leser brauchen). */
export function groesseAusPlatz(platz: Pick<Platz, 'b' | 'h'>): WidgetGroesse {
  const breite = Math.min(3, Math.max(1, Math.round(platz.b / STUFE)));
  const hoehe = Math.min(2, Math.max(1, Math.round(platz.h / STUFE)));
  const groesse = `${breite}x${hoehe}`;
  return WIDGET_GROESSEN.find((wert) => wert === groesse) ?? '1x1';
}

/** Überschneiden sich die Flächen zweier Plätze? Eine gemeinsame Kante zählt nicht. */
export function ueberlappt(a: Platz, b: Platz): boolean {
  return a.x < b.x + b.b && b.x < a.x + a.b && a.y < b.y + b.h && b.y < a.y + a.h;
}

/** Die Widgets nach `y`, dann `x` (Lesereihenfolge; so stapelt das Dashboard unter `lg`). Die Eingabe bleibt unverändert. */
export function nachPlatzOrdnen<T extends { readonly platz: Platz }>(widgets: readonly T[]): T[] {
  return [...widgets].sort((a, b) => a.platz.y - b.platz.y || a.platz.x - b.platz.x);
}

/**
 * Legt `widgets` in `position`-Reihenfolge aus (siehe Kopf). `belegt` sind schon vergebene Plätze (gespeicherte Widgets
 * desselben Dashboards), denen die Auslage ausweicht. Gesucht wird in Schritten einer Stufe (4), wie die Zellen des CSS-Rasters.
 */
export function flussAnordnung(widgets: readonly { id: number; position: number; groesse: WidgetGroesse }[], belegt: readonly Platz[] = []): Map<number, Platz> {
  const ergebnis = new Map<number, Platz>();
  const vergeben: Platz[] = [...belegt];
  for (const widget of [...widgets].sort((a, b) => a.position - b.position || a.id - b.id)) {
    const platz = ersterFreierPlatz(platzAusGroesse(widget.groesse), vergeben);
    ergebnis.set(widget.id, platz);
    vergeben.push(platz);
  }
  return ergebnis;
}

/** Der erste freie Platz in der Größe von `mass`, zeilenweise von links oben (Zeilen und Spalten in Schritten einer Stufe). */
function ersterFreierPlatz(mass: Platz, vergeben: readonly Platz[]): Platz {
  for (let y = 0; ; y += STUFE) {
    for (let x = 0; x + mass.b <= RASTER_SPALTEN; x += STUFE) {
      const versuch = { x, y, b: mass.b, h: mass.h };
      if (!vergeben.some((anderes) => ueberlappt(versuch, anderes))) {
        return versuch;
      }
    }
  }
}

function grenzenVerletzt(platz: Platz, minB: number, minH: number, name: string | undefined): string | undefined {
  const ganz = [platz.x, platz.y, platz.b, platz.h].every(Number.isInteger);
  if (!ganz) {
    return 'Spalte, Zeile, Breite und Höhe müssen ganze Zahlen sein.';
  }
  if (platz.x < 0 || platz.b < 1 || platz.x + platz.b > RASTER_SPALTEN) {
    return `Ein Widget muss innerhalb der ${RASTER_SPALTEN} Spalten liegen.`;
  }
  if (platz.y < 0 || platz.y > RASTER_MAX_Y || platz.h < 1 || platz.h > RASTER_MAX_H) {
    return `Zeile 1 bis ${RASTER_ZEILEN} und Höhe 1 bis ${RASTER_MAX_H} sind erlaubt.`;
  }
  if (platz.y + platz.h > RASTER_ZEILEN) {
    return `Ein Widget darf nicht über Zeile ${RASTER_ZEILEN} hinausreichen (Zeile plus Höhe höchstens ${RASTER_ZEILEN}).`;
  }
  if (platz.b < minB || platz.h < minH) {
    const wer = name === undefined ? `an Spalte ${platz.x + 1}, Zeile ${platz.y + 1}` : `„${name}“`;
    return `Das Widget ${wer} darf nicht kleiner als ${minB} Spalten mal ${minH} Zeilen sein.`;
  }
  return undefined;
}

/** Prüft eine ganze Anordnung gegen die Widgets des Dashboards (siehe Kopf); der Grund ist für Menschen gedacht. */
export function anordnungPruefen(
  eintraege: readonly ({ id: number } & Platz)[],
  widgets: readonly { id: number; minB: number; minH: number; name?: string | undefined }[],
): { ok: true } | { ok: false; grund: string } {
  const bekannt = new Map(widgets.map((widget) => [widget.id, widget]));
  const gesehen = new Set<number>();
  for (const eintrag of eintraege) {
    const widget = bekannt.get(eintrag.id);
    if (widget === undefined || gesehen.has(eintrag.id)) {
      return {
        ok: false,
        grund: 'Die Anordnung nennt ein Widget, das es hier nicht gibt, oder eines doppelt.',
      };
    }
    gesehen.add(eintrag.id);
    const grund = grenzenVerletzt(eintrag, widget.minB, widget.minH, widget.name);
    if (grund !== undefined) {
      return { ok: false, grund };
    }
  }
  if (gesehen.size !== bekannt.size) {
    return { ok: false, grund: 'Die Anordnung nennt nicht alle Widgets.' };
  }
  for (const [index, eintrag] of eintraege.entries()) {
    if (eintraege.slice(index + 1).some((anderes) => ueberlappt(eintrag, anderes))) {
      return { ok: false, grund: 'Widgets dürfen sich nicht überlappen.' };
    }
  }
  return { ok: true };
}
