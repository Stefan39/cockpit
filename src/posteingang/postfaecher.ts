/**
 * Die Postfächer, die ein Zugang sehen darf (COPI-112): Module mit `posteingang:`, deren Registry-Zugriff
 * (`modulZugriffErlaubt`) erlaubt ist. Eigene Datei, damit Posteingang und Übersicht sie ohne Kreis teilen.
 */
import type { Zugang } from '../auth/berechtigung.js';
import { mitAnsicht, type AktivesModul, type ModulMitAnsicht } from '../module/modul-speicher.js';
import { modulZugriffErlaubt } from '../module/sichtbarkeit.js';

/** Ein Modul mit `posteingang:`, das dieser Zugang sehen darf. */
export interface Postfach {
  readonly modul: ModulMitAnsicht;
  readonly posteingang: NonNullable<AktivesModul['block']['posteingang']>;
}

/** Die Postfächer, die dieser Zugang sehen darf, nach Menüname. */
export function sichtbarePostfaecher(module: readonly AktivesModul[], zugang: Zugang | undefined): Postfach[] {
  return module
    .filter(mitAnsicht)
    .flatMap((modul) => (modul.block.posteingang !== undefined && modulZugriffErlaubt(zugang, modul) ? [{ modul, posteingang: modul.block.posteingang }] : []))
    .sort((a, b) => a.modul.block.menuename.localeCompare(b.modul.block.menuename, 'de'));
}
