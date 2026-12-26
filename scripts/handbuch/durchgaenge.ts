/**
 * Seitenzahlen im Inhaltsverzeichnis: Chromium kennt `target-counter` nicht, deshalb wird gedruckt, gelesen, auf welcher Seite
 * jede Überschrift steht, und mit diesen Zahlen noch einmal gedruckt.
 */

export type Seitenzahlen = ReadonlyMap<string, number>;

export interface Druck {
  readonly pdf: Uint8Array;
  readonly seiten: Seitenzahlen;
}

/** Der erste Druck ohne Zahlen, der zweite mit, der dritte nur, wenn die Zahlen das Verzeichnis verschoben haben. */
const HOECHSTENS = 3;

const gleich = (a: Seitenzahlen, b: Seitenzahlen): boolean => a.size === b.size && [...a].every(([ziel, seite]) => b.get(ziel) === seite);

/** Druckt, bis die Zahlen im Verzeichnis zu den Seiten passen. */
export async function inDurchgaengenDrucken(drucken: (seitenzahlen: Seitenzahlen | undefined) => Promise<Druck>): Promise<Druck> {
  let vorher: Seitenzahlen | undefined;
  for (let durchgang = 1; durchgang <= HOECHSTENS; durchgang += 1) {
    const druck = await drucken(vorher);
    if (vorher !== undefined && gleich(vorher, druck.seiten)) {
      return druck;
    }
    vorher = druck.seiten;
  }
  throw new Error(`Die Seitenzahlen im Inhaltsverzeichnis stimmen auch nach ${HOECHSTENS} Durchgängen nicht.`);
}
