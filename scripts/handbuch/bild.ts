/** Ein Bild des Handbuchs für den Druck: Adresse der Datei und Format. */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export interface Bild {
  readonly url: string;
  readonly breite: number;
  readonly hoehe: number;
  /** `handy`: Aufnahme vom Handy, viel höher als breit; `hoch`: lange Seite vom Rechner, sie braucht mehr Höhe, um lesbar zu bleiben. */
  readonly format: 'quer' | 'hoch' | 'handy';
}

const PNG_KENNUNG = '89504e470d0a1a0a';

export function bildLesen(datei: string, wurzel: string): Bild {
  const pfad = path.resolve(wurzel, datei);
  if (!existsSync(pfad)) {
    throw new Error(`Das Bild „${datei}“ fehlt.`);
  }
  const inhalt = readFileSync(pfad);
  if (inhalt.length < 24 || inhalt.toString('hex', 0, 8) !== PNG_KENNUNG) {
    throw new Error(`Das Bild „${datei}“ ist keine PNG-Datei.`);
  }
  const breite = inhalt.readUInt32BE(16);
  const hoehe = inhalt.readUInt32BE(20);
  const verhaeltnis = hoehe / breite;
  return { url: pathToFileURL(pfad).href, breite, hoehe, format: verhaeltnis > 1.5 ? 'handy' : verhaeltnis > 0.8 ? 'hoch' : 'quer' };
}
