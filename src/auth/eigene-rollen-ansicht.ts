/**
 * Was die Seite eines Kontos (`/benutzer/:id`) zu seinen eigenen Rollen zeigt (COPI-259): die Rollen, die es hat, und die,
 * die dieser Zugang ihm geben darf (`vergebenErlaubt`). Ein Betreuer hat nie eine (Trigger): für ihn gibt es keinen Abschnitt.
 */
import type pg from 'pg';
import { registryLesen } from '../module/manifest/registry.js';
import { ROLLE_BETREUER, type Zugang } from './berechtigung.js';
import { sichtbareModulKennungen, vergebenErlaubt, wirksameRolle } from './eigene-rollen.js';
import { eigeneRollenLesen, kontoRollenLesen } from './eigene-rollen-speicher.js';

export interface EigeneRollenAnsicht {
  readonly zugewiesen: readonly { readonly id: number; readonly name: string }[];
  readonly verfuegbar: readonly { readonly id: number; readonly name: string }[];
}

/** `undefined`, wenn es nichts zu zeigen gibt: Betreuer, oder weder eine Rolle am Konto noch eine, die vergeben werden darf. */
export async function eigeneRollenAnsicht(pool: pg.Pool, handelnder: Zugang, konto: { readonly id: string; readonly rolle: string }): Promise<EigeneRollenAnsicht | undefined> {
  if (konto.rolle === ROLLE_BETREUER) {
    return undefined;
  }
  const [alle, hat, stand] = await Promise.all([eigeneRollenLesen(pool), kontoRollenLesen(pool, konto.id), registryLesen(pool)]);
  const sichtbar = sichtbareModulKennungen(stand, handelnder);
  const vorhanden = new Set(hat.map((rolle) => rolle.id));
  const ansicht: EigeneRollenAnsicht = {
    zugewiesen: hat.map(({ id, name }) => ({ id, name })),
    verfuegbar: alle.filter((rolle) => !vorhanden.has(rolle.id) && vergebenErlaubt(wirksameRolle(rolle, stand), handelnder, sichtbar)).map(({ id, name }) => ({ id, name })),
  };
  return ansicht.zugewiesen.length + ansicht.verfuegbar.length === 0 ? undefined : ansicht;
}
