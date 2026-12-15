/**
 * Die Dashboards (COPI-259, Migration 0063) lesen: welche ein Zugang sieht und mit welchem er startet.
 *
 * **Sichtbar** ist ein nicht als gelöscht markiertes Dashboard, das dem Konto gehört (`eigenes`), das Dashboard seiner
 * Rolle (`rolle`) oder ein eigenes Dashboard eines anderen Kontos, das mit seiner Rolle geteilt ist. Ohne Sitzung samt
 * zweitem Faktor oder ohne bekannte Rolle: keines. Welche Widgets davon gezeigt werden, entscheidet der Widget-Katalog des
 * Zugangs (`sichtbareWidgets`, `widgets.ts`) — ein Recht steht nie im Dashboard.
 *
 * **Start:** die jüngste Wahl des Kontos (`start_dashboard`), solange das gewählte Dashboard sichtbar ist; sonst das
 * Dashboard der Rolle; sonst der Kern-Standard (`kern-standard.ts`, mit den Bestandsübersichten aus der Registry).
 *
 * Geschrieben wird hier nichts: Anlegen, Bearbeiten und Teilen prüfen erst das Recht und kommen mit der Seite.
 */
import { istRolle, type Rolle, type Zugang } from '../auth/berechtigung.js';
import type { Abfrager } from '../auth/protokoll.js';
import { registryLesen, widgetKatalog, type WidgetGroesse } from '../module/manifest/registry.js';
import { WIDGET_GROESSEN } from '../module/manifest/schema.js';
import { angemeldetMitFaktor } from '../module/sichtbarkeit.js';
import { kernStandardDashboard } from './kern-standard.js';

export interface DashboardWidget {
  /** `undefined`: ein Widget des Kern-Standards, ohne Zeile in der Datenbank. */
  readonly id: number | undefined;
  readonly schluessel: string;
  readonly position: number;
  readonly groesse: WidgetGroesse;
  readonly einstellungen: Readonly<Record<string, unknown>>;
}

export interface Dashboard {
  /** `undefined`: der Kern-Standard. */
  readonly id: number | undefined;
  readonly titel: string;
  readonly art: 'kern' | 'rolle' | 'eigenes';
  readonly rolle: Rolle | undefined;
  readonly besitzerId: string | undefined;
  readonly geteiltMit: readonly Rolle[];
  readonly widgets: readonly DashboardWidget[];
}

interface DashboardZeile {
  id: string;
  titel: string;
  besitzer_id: string | null;
  rolle: string | null;
  geteilt_mit: string[];
}

interface WidgetZeile {
  id: string;
  dashboard_id: string;
  schluessel: string;
  position: number;
  groesse: string;
  einstellungen: Record<string, unknown>;
}

function istGroesse(wert: string): wert is WidgetGroesse {
  return (WIDGET_GROESSEN as readonly string[]).includes(wert);
}

function widgetAus(zeile: WidgetZeile): DashboardWidget[] {
  // Die Datenbank prüft die Größe per CHECK; eine unbekannte (ein späteres Raster) wird übergangen statt geraten.
  return istGroesse(zeile.groesse)
    ? [{ id: Number(zeile.id), schluessel: zeile.schluessel, position: zeile.position, groesse: zeile.groesse, einstellungen: zeile.einstellungen }]
    : [];
}

/** Die Dashboards, die der Zugang sieht (siehe Kopf): eigene zuerst, dann nach Titel. */
export async function dashboardsFuerKonto(db: Abfrager, zugang: Zugang): Promise<readonly Dashboard[]> {
  if (!angemeldetMitFaktor(zugang) || !istRolle(zugang.rolle)) {
    return [];
  }
  const dashboards = await db.query<DashboardZeile>(
    `SELECT d.id, d.titel, d.besitzer_id, d.rolle,
            coalesce(array_agg(t.rolle ORDER BY t.rolle) FILTER (WHERE t.rolle IS NOT NULL), '{}') AS geteilt_mit
       FROM cockpit.dashboard d
       LEFT JOIN cockpit.dashboard_teilen t ON t.dashboard_id = d.id AND t.geloescht_am IS NULL
      WHERE d.geloescht_am IS NULL
        AND (d.besitzer_id = $1 OR d.rolle = $2
             OR EXISTS (SELECT 1 FROM cockpit.dashboard_teilen s WHERE s.dashboard_id = d.id AND s.geloescht_am IS NULL AND s.rolle = $2))
      GROUP BY d.id
      ORDER BY (d.besitzer_id IS DISTINCT FROM $1), d.titel, d.id`,
    [zugang.benutzerId ?? null, zugang.rolle],
  );
  if (dashboards.rows.length === 0) {
    return [];
  }
  const widgets = await db.query<WidgetZeile>(
    `SELECT id, dashboard_id, schluessel, position, groesse, einstellungen
       FROM cockpit.dashboard_widget
      WHERE geloescht_am IS NULL AND dashboard_id = ANY($1::bigint[])
      ORDER BY position, id`,
    [dashboards.rows.map((zeile) => zeile.id)],
  );
  return dashboards.rows.map((zeile): Dashboard => {
    const rolle = istRolle(zeile.rolle) ? zeile.rolle : undefined;
    return {
      id: Number(zeile.id),
      titel: zeile.titel,
      art: zeile.besitzer_id === null ? 'rolle' : 'eigenes',
      rolle,
      besitzerId: zeile.besitzer_id ?? undefined,
      geteiltMit: zeile.geteilt_mit.filter(istRolle),
      widgets: widgets.rows.filter((widget) => widget.dashboard_id === zeile.id).flatMap(widgetAus),
    };
  });
}

/** Die jüngste Startwahl des Kontos: eine Dashboard-ID, `null` („das der Rolle") oder `undefined` (keine Wahl). */
async function startWahlLesen(db: Abfrager, benutzerId: string | undefined): Promise<number | null | undefined> {
  if (benutzerId === undefined) {
    return undefined;
  }
  const ergebnis = await db.query<{ dashboard_id: string | null }>(
    `SELECT dashboard_id FROM cockpit.start_dashboard WHERE benutzer_id = $1 ORDER BY id DESC LIMIT 1`,
    [benutzerId],
  );
  const zeile = ergebnis.rows[0];
  return zeile === undefined ? undefined : zeile.dashboard_id === null ? null : Number(zeile.dashboard_id);
}

/** Das Start-Dashboard: Wahl → Dashboard der Rolle → Kern-Standard (siehe Kopf). */
export async function startDashboardLesen(db: Abfrager, zugang: Zugang): Promise<Dashboard> {
  const sichtbar = await dashboardsFuerKonto(db, zugang);
  const wahl = await startWahlLesen(db, zugang.benutzerId);
  const gewaehlt = typeof wahl === 'number' ? sichtbar.find((dashboard) => dashboard.id === wahl) : undefined;
  const rolle = sichtbar.find((dashboard) => dashboard.art === 'rolle' && dashboard.rolle === zugang.rolle);
  const gefunden = gewaehlt ?? rolle;
  if (gefunden !== undefined) {
    return gefunden;
  }
  const katalog = angemeldetMitFaktor(zugang) ? widgetKatalog(await registryLesen(db), zugang) : [];
  return kernStandardDashboard(istRolle(zugang.rolle) ? zugang.rolle : undefined, katalog);
}
