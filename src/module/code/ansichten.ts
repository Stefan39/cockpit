/**
 * Die Ansichten eines Moduls (COPI-261): je Modul eine eigene Eta-Instanz mit Maskierung, die nur den Ordner `code.ansichten`
 * liest. Der Name kommt aus dem Modulcode und darf den Ordner nicht verlassen. In der Vorlage liegen die Daten auf `it`, dazu
 * `it.formular()` (die versteckten Felder der Bestätigung) und `it.pfad('/neu')` (der volle Pfad).
 */
import path from 'node:path';
import { Eta } from 'eta';
import type { ModulManifest } from '../manifest/schema.js';

const NAME = /^[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*(\.eta)?$/;

export interface AnsichtHelfer {
  readonly formular: (pfad?: string) => string;
  readonly pfad: (pfad: string) => string;
}

/** Ein Fehler der Laufzeit mit festem Text: nur solche Texte stehen im Log, nie die einer Ausnahme aus dem Modul. */
export class ModulCodeFehler extends Error {}

export type AnsichtRendern = (name: string, daten: unknown, helfer: AnsichtHelfer) => Promise<string>;

export function ansichtenBauen(modul: { readonly manifest: ModulManifest; readonly ordner: string }): AnsichtRendern {
  const ansichten = modul.manifest.code?.ansichten;
  const eta = ansichten === undefined ? undefined : new Eta({ views: path.join(modul.ordner, ansichten), autoEscape: true, cache: true });
  return async (name, daten, helfer) => {
    if (eta === undefined || !NAME.test(name)) {
      throw new ModulCodeFehler('Ansicht außerhalb des Ansichten-Ordners');
    }
    return eta.renderAsync(name, { ...(typeof daten === 'object' ? daten : {}), ...helfer });
  };
}
