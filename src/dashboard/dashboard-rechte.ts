/**
 * Wer ein Dashboard bearbeiten darf und welche Widgets er dabei anbieten darf (COPI-259, Task 7).
 *
 * **Bearbeiten:** ein eigenes Dashboard nur sein Besitzer; ein Rollen-Dashboard, wer `erscheinungsbild_aendern` hat (E4),
 * für jede Rolle. Der Kern-Standard hat keine Zeile und ist nie bearbeitbar. Alles andere sieht die Route als „gibt es
 * nicht" (neutrale 404) — auch ein geteiltes Dashboard für den, mit dem es geteilt ist.
 *
 * **Katalog im Bearbeiten-Modus:** nur Widgets, deren Recht der **Zielkreis** hat. Für ein Rollen-Dashboard ist das der
 * Widget-Katalog eines Zugangs der Zielrolle (`zugangFuerRolle`); für ein eigenes der Katalog des Besitzers, geschnitten
 * mit dem Katalog jeder Rolle, mit der es geteilt ist. Beim Anzeigen prüft `sichtbareWidgets` trotzdem erneut: ändert
 * sich ein Recht oder eine Freigabe später, fehlt das Widget dann still.
 */
import { hatRecht, rechteBerechnen, type Rolle, type Zugang } from '../auth/berechtigung.js';
import { modulRechteBerechnen } from '../auth/eigene-rollen.js';
import type { Abfrager } from '../auth/protokoll.js';
import { widgetKatalog, type RegistryStand, type WidgetEintrag, type WidgetGroesse } from '../module/manifest/registry.js';
import { angemeldetMitFaktor } from '../module/sichtbarkeit.js';
import { dashboardLesen, type Dashboard } from './dashboard-speicher.js';

/**
 * Ein angemeldeter Zugang mit zweitem Faktor in der Rolle — nur, um den Katalog des Zielkreises zu rechnen. Mit `stand` (COPI-260)
 * dazu die Modulrechte, die die Rolle ohne eigene Rolle hat (F4): ein Widget mit Modulrecht steht so im Katalog, wenn die Rolle es hat.
 * Ohne `stand` (Aufrufform von 2.0, Paket-API) ohne Modulrechte; `hatModulRecht` rechnet dann registryfrei aus der Rolle (nur der
 * Betriebs-Admin). Der Kern übergibt `stand` immer.
 */
export function zugangFuerRolle(rolle: Rolle, betreiberInstanz = false, stand?: RegistryStand): Zugang {
  const zugang: Zugang = { angemeldet: true, zweiterFaktorAktiv: true, rolle, benutzerId: undefined, betreiberInstanz, rechte: rechteBerechnen({ rolle, zweiterFaktorAktiv: true, betreiberInstanz }) };
  return stand === undefined ? zugang : { ...zugang, modulRechte: modulRechteBerechnen(zugang, [], stand) };
}

export function darfBearbeiten(zugang: Zugang, dashboard: Dashboard): boolean {
  if (!angemeldetMitFaktor(zugang) || dashboard.id === undefined) {
    return false;
  }
  if (dashboard.art === 'eigenes') {
    return zugang.benutzerId !== undefined && dashboard.besitzerId === zugang.benutzerId;
  }
  return dashboard.art === 'rolle' && hatRecht(zugang, 'erscheinungsbild_aendern');
}

/** Das Dashboard mit `id`, wenn der Zugang es bearbeiten darf; sonst `undefined`. */
export async function dashboardZumBearbeiten(db: Abfrager, zugang: Zugang, id: number): Promise<Dashboard | undefined> {
  const dashboard = await dashboardLesen(db, id);
  return dashboard !== undefined && darfBearbeiten(zugang, dashboard) ? dashboard : undefined;
}

/** Der Katalog des Zielkreises (siehe Kopf). */
export function bearbeitenKatalog(stand: RegistryStand, zugang: Zugang, dashboard: Dashboard): readonly WidgetEintrag[] {
  if (dashboard.art === 'rolle') {
    return dashboard.rolle === undefined ? [] : widgetKatalog(stand, zugangFuerRolle(dashboard.rolle, zugang.betreiberInstanz === true, stand));
  }
  const schnitt = dashboard.geteiltMit.map((rolle) => new Set(widgetKatalog(stand, zugangFuerRolle(rolle, zugang.betreiberInstanz === true, stand)).map((eintrag) => eintrag.schluessel)));
  return widgetKatalog(stand, zugang).filter((eintrag) => schnitt.every((erlaubt) => erlaubt.has(eintrag.schluessel)));
}

const masse = (groesse: WidgetGroesse): [number, number] => {
  const [breite, hoehe] = groesse.split('x').map(Number);
  return [breite ?? 1, hoehe ?? 1];
};

/**
 * Eine Größe ist erlaubt, wenn sie in Breite und Höhe mindestens die kleinste des Widgets ist.
 *
 * @deprecated Seit COPI-264 prüft `anordnungPruefen` (`anordnung.ts`) die Mindestgröße im Raster; bleibt nur für Aufrufer des Pakets.
 */
export function groesseErlaubt(groesse: WidgetGroesse, min: WidgetGroesse): boolean {
  const [breite, hoehe] = masse(groesse);
  const [minBreite, minHoehe] = masse(min);
  return breite >= minBreite && hoehe >= minHoehe;
}
