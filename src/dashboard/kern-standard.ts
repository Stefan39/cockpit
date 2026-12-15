/**
 * Der Kern-Standard der Dashboards (COPI-259): was ein Konto sieht, solange es weder selbst ein Start-Dashboard gewählt
 * hat noch für seine Rolle eines angelegt ist.
 *
 * **Bestandsmodule erst beim Lesen.** Die Konstante hält nur die Kern-Widgets je Rolle. Die Übersichten der Bestandsmodule
 * (`<modul>.uebersicht`, 2x1) hängt `kernStandardDashboard` beim Lesen an — aus dem Widget-Katalog des Zugangs, also nur
 * die sichtbaren (`modulZugriffErlaubt`). So steht nie ein Modul in der Konstante, das es auf der Instanz nicht gibt, und
 * ein neu eingespieltes Bestandsmodul erscheint ohne Migration. Widgets aus Manifesten (`quelle: 'modul'`) nimmt der
 * Kern-Standard nie auf: die wählt ein Mensch.
 */
import type { Rolle } from '../auth/berechtigung.js';
import type { WidgetEintrag, WidgetGroesse } from '../module/manifest/registry.js';
import type { Dashboard, DashboardWidget } from './dashboard-speicher.js';

export const KERN_STANDARD_DASHBOARD: Readonly<Record<Rolle, readonly { schluessel: string; groesse: WidgetGroesse }[]>> = {
  betreuer: [
    { schluessel: 'kern.freigaben-offen', groesse: '1x1' },
    { schluessel: 'kern.server-zustand', groesse: '1x1' },
    { schluessel: 'kern.ki-verbrauch', groesse: '1x1' },
    { schluessel: 'kern.agenten-status', groesse: '1x1' },
    { schluessel: 'kern.meldungen-letzte', groesse: '2x1' },
  ],
  betriebs_admin: [
    { schluessel: 'kern.meldungen-letzte', groesse: '2x1' },
    { schluessel: 'kern.agenten-status', groesse: '1x1' },
  ],
  betrieb_mitarbeiter: [{ schluessel: 'kern.meldungen-letzte', groesse: '2x1' }],
};

/** Welche Rollen im Kern-Standard die Übersichten der sichtbaren Bestandsmodule bekommen (siehe Kopf). */
const MIT_BESTAND: Readonly<Record<Rolle, boolean>> = { betreuer: false, betriebs_admin: true, betrieb_mitarbeiter: true };

const BESTAND_GROESSE: WidgetGroesse = '2x1';

/** Der Titel des Kern-Standards in der Auswahl der Dashboards. */
export const KERN_STANDARD_TITEL = 'Übersicht';

/** Der Kern-Standard für `rolle`, mit den Bestandsübersichten aus `katalog` (dem Widget-Katalog des Zugangs). */
export function kernStandardDashboard(rolle: Rolle | undefined, katalog: readonly WidgetEintrag[]): Dashboard {
  const kern = rolle === undefined ? [] : KERN_STANDARD_DASHBOARD[rolle];
  const bestand = rolle !== undefined && MIT_BESTAND[rolle] ? katalog.filter((eintrag) => eintrag.quelle === 'bestand').map((eintrag) => ({ schluessel: eintrag.schluessel, groesse: BESTAND_GROESSE })) : [];
  const widgets = [...kern, ...bestand].map(
    (eintrag, position): DashboardWidget => ({ id: undefined, schluessel: eintrag.schluessel, position, groesse: eintrag.groesse, einstellungen: {} }),
  );
  return { id: undefined, titel: KERN_STANDARD_TITEL, art: 'kern', rolle, besitzerId: undefined, geteiltMit: [], widgets };
}
