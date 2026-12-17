/**
 * Die Eingaben des Anordnens (COPI-264, Task 3) lesen, streng und ohne Datenbank:
 *
 *   * `anordnungLesen` — das versteckte Feld `anordnung` des Formulars „Fertig": JSON `[{id,x,y,b,h}]`, nur ganze Zahlen,
 *     keine weiteren Felder, höchstens `WIDGETS_JE_DASHBOARD` Einträge. Leer heißt „nichts geändert" (Fertig ohne Skript
 *     oder unter `lg`). Grenzen, Mindestgröße und Überlappung prüft danach `anordnungSpeichern`.
 *   * `platzLesen` — die vier Zahlenfelder des Formulars ohne Maus. Spalte und Zeile zählen für Menschen ab 1 und werden
 *     hier auf `x`/`y` ab 0 umgerechnet.
 */
import * as z from 'zod';
import type { Platz } from './anordnung.js';
import { WIDGETS_JE_DASHBOARD, type AnordnungEintrag } from './dashboard-speicher.js';

/** Länger ist keine echte Anordnung von höchstens 30 Widgets. */
const ANORDNUNG_ZEICHEN_HOECHSTENS = 4000;

const ganz = z.number().int().min(-1000).max(1000);

const ANORDNUNG = z
  .array(z.strictObject({ id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER), x: ganz, y: ganz, b: ganz, h: ganz }))
  .max(WIDGETS_JE_DASHBOARD);

/** `leer`: kein Wert (nichts zu speichern); `undefined`: nicht lesbar. */
export function anordnungLesen(roh: string | undefined): readonly AnordnungEintrag[] | 'leer' | undefined {
  if (roh === undefined || roh.trim() === '') {
    return 'leer';
  }
  if (roh.length > ANORDNUNG_ZEICHEN_HOECHSTENS) {
    return undefined;
  }
  let wert: unknown;
  try {
    wert = JSON.parse(roh);
  } catch {
    return undefined;
  }
  const ergebnis = ANORDNUNG.safeParse(wert);
  return ergebnis.success ? ergebnis.data : undefined;
}

const ZAHL = /^[0-9]{1,3}$/;

/** Die vier Felder `spalte`, `zeile` (ab 1), `breite`, `hoehe`; `undefined`, wenn eines keine ganze Zahl ist. */
export function platzLesen(feld: (name: string) => string | undefined): Platz | undefined {
  const werte = ['spalte', 'zeile', 'breite', 'hoehe'].map((name) => feld(name)?.trim() ?? '');
  if (!werte.every((wert) => ZAHL.test(wert))) {
    return undefined;
  }
  const [spalte, zeile, b, h] = werte.map(Number) as [number, number, number, number];
  return { x: spalte - 1, y: zeile - 1, b, h };
}
