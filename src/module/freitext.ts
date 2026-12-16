/**
 * Der gemeinsame Freitext-Prüfer (COPI-260): Begründungen, Felder einer Erfassung (`text`, `langtext`) und `daten.titel` eines
 * Modul-Ereignisses gehen durch dieselbe Zeichenregel.
 *
 * **Abgelehnt** werden alle Steuerzeichen (Unicode-Kategorie Cc: U+0000–U+001F, U+007F–U+009F) außer Zeilenumbruch `\n` und
 * Tabulator `\t` im mehrzeiligen Text (eingefügter Text aus Mail, Textverarbeitung oder Tabelle), die Bidi-Steuerzeichen
 * (U+202A–U+202E, U+2066–U+2069) und die unsichtbaren Zeichen U+200B–U+200D und U+FEFF.
 * U+0000 nimmt Postgres weder in `text` noch in `jsonb` an (22021); die übrigen verstecken oder verdrehen Text in der Anzeige.
 * `\r\n` normalisiert der Aufrufer vorher zu `\n`; ein einzelnes `\r` ist danach ungültig. Einzeilig (`text`, `daten.titel`) sind
 * auch `\n` und `\t` ungültig.
 */

/** Alle verbotenen Zeichen außer `\n` und `\t` (die regelt `mehrzeilig`). */
// eslint-disable-next-line no-control-regex -- genau diese Steuerzeichen sollen abgelehnt werden.
const VERBOTEN = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u200B-\u200D\u202A-\u202E\u2066-\u2069\uFEFF]/u;

/** Ob `text` nur erlaubte Zeichen enthält; `\n` und `\t` nur mit `mehrzeilig`. Länge und Leerraum am Rand prüft der Aufrufer. */
export function freitextZeichenGueltig(text: string, mehrzeilig: boolean): boolean {
  return !VERBOTEN.test(text) && (mehrzeilig || !/[\n\t]/.test(text));
}
