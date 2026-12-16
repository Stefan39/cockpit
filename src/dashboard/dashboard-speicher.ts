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
 * **Schreiben** (Task 7): die Funktionen unten prüfen kein Recht — das tut die Route vorher (`dashboard-rechte.ts`).
 * Entfernen markiert nur (`geloescht_am`/`geloescht_von`), die Startwahl wird nur angehängt (Migration 0063).
 */
import { istRolle, type Rolle, type Zugang } from '../auth/berechtigung.js';
import type { Abfrager } from '../auth/protokoll.js';
import { registryLesen, widgetKatalog, type RegistryStand, type WidgetGroesse } from '../module/manifest/registry.js';
import { WIDGET_GROESSEN } from '../module/manifest/schema.js';
import { angemeldetMitFaktor } from '../module/sichtbarkeit.js';
import { kernStandardDashboard } from './kern-standard.js';

/** Wie viele Widgets ein Dashboard höchstens trägt (Punkt 67). */
export const WIDGETS_JE_DASHBOARD = 30;

/** Wie viele eigene Dashboards ein Konto höchstens anlegt (Punkt 67); Rollen-Dashboards zählen nicht. */
export const EIGENE_DASHBOARDS_JE_KONTO = 20;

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

/** Liest Dashboards samt aktiver Freigaben und Widgets; `bedingung` ist SQL über `d` mit den Parametern `werte`. */
async function dashboardsLesen(db: Abfrager, bedingung: string, werte: readonly unknown[], reihenfolge = 'd.titel, d.id'): Promise<readonly Dashboard[]> {
  const dashboards = await db.query<DashboardZeile>(
    `SELECT d.id, d.titel, d.besitzer_id, d.rolle,
            coalesce(array_agg(t.rolle ORDER BY t.rolle) FILTER (WHERE t.rolle IS NOT NULL), '{}') AS geteilt_mit
       FROM cockpit.dashboard d
       LEFT JOIN cockpit.dashboard_teilen t ON t.dashboard_id = d.id AND t.geloescht_am IS NULL
      WHERE d.geloescht_am IS NULL AND (${bedingung})
      GROUP BY d.id
      ORDER BY ${reihenfolge}`,
    [...werte],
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

/** Die Dashboards, die der Zugang sieht (siehe Kopf): eigene zuerst, dann nach Titel. */
export async function dashboardsFuerKonto(db: Abfrager, zugang: Zugang): Promise<readonly Dashboard[]> {
  if (!angemeldetMitFaktor(zugang) || !istRolle(zugang.rolle)) {
    return [];
  }
  return dashboardsLesen(
    db,
    `d.besitzer_id = $1 OR d.rolle = $2
     OR EXISTS (SELECT 1 FROM cockpit.dashboard_teilen s WHERE s.dashboard_id = d.id AND s.geloescht_am IS NULL AND s.rolle = $2)`,
    [zugang.benutzerId ?? null, zugang.rolle],
    '(d.besitzer_id IS DISTINCT FROM $1), d.titel, d.id',
  );
}

/** Ein nicht gelöschtes Dashboard nach ID, ohne jede Rechteprüfung (die macht der Aufrufer). */
export async function dashboardLesen(db: Abfrager, id: number): Promise<Dashboard | undefined> {
  return (await dashboardsLesen(db, 'd.id = $1', [id]))[0];
}

/** Die aktiven Rollen-Dashboards (Verwaltung → System → Dashboards). */
export async function rollenDashboardsLesen(db: Abfrager): Promise<readonly Dashboard[]> {
  return dashboardsLesen(db, 'd.rolle IS NOT NULL', [], 'd.rolle');
}

/** Wie viele eigene, nicht entfernte Dashboards das Konto hat (Grenze `EIGENE_DASHBOARDS_JE_KONTO`). */
export async function eigeneDashboardsZaehlen(db: Abfrager, benutzerId: string): Promise<number> {
  const ergebnis = await db.query<{ anzahl: string }>('SELECT count(*) AS anzahl FROM cockpit.dashboard WHERE besitzer_id = $1 AND geloescht_am IS NULL', [benutzerId]);
  return Number(ergebnis.rows[0]?.anzahl ?? 0);
}

/** Der Titel des Dashboards, das das Konto selbst als Start gewählt hat und noch sieht; sonst `undefined` („das Standard-Dashboard"). */
export async function eigeneStartWahlTitel(db: Abfrager, zugang: Zugang): Promise<string | undefined> {
  const wahl = await startWahlLesen(db, zugang.benutzerId);
  return typeof wahl === 'number' ? (await dashboardsFuerKonto(db, zugang)).find((dashboard) => dashboard.id === wahl)?.titel : undefined;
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

/**
 * Das Start-Dashboard: Wahl → Dashboard der Rolle → Kern-Standard (siehe Kopf). `registry` liest die Registry für den
 * Kern-Standard; eine Route reicht die ihrer Anfrage (`registryJeAnfrage`), damit eine Seite sie nur einmal liest.
 */
export async function startDashboardLesen(db: Abfrager, zugang: Zugang, registry: () => Promise<RegistryStand> = () => registryLesen(db)): Promise<Dashboard> {
  const sichtbar = await dashboardsFuerKonto(db, zugang);
  const wahl = await startWahlLesen(db, zugang.benutzerId);
  const gewaehlt = typeof wahl === 'number' ? sichtbar.find((dashboard) => dashboard.id === wahl) : undefined;
  const rolle = sichtbar.find((dashboard) => dashboard.art === 'rolle' && dashboard.rolle === zugang.rolle);
  const gefunden = gewaehlt ?? rolle;
  if (gefunden !== undefined) {
    return gefunden;
  }
  const katalog = angemeldetMitFaktor(zugang) ? widgetKatalog(await registry(), zugang) : [];
  return kernStandardDashboard(istRolle(zugang.rolle) ? zugang.rolle : undefined, katalog);
}

/** Legt ein Dashboard an — eigenes (`besitzerId`) oder das einer Rolle (`rolle`) — samt Widgets in dieser Reihenfolge. */
export async function dashboardAnlegen(
  db: Abfrager,
  werte: { readonly titel: string; readonly von: string; readonly besitzerId?: string; readonly rolle?: Rolle; readonly widgets?: readonly { schluessel: string; groesse: WidgetGroesse }[] },
): Promise<number> {
  const ergebnis = await db.query<{ id: string }>('INSERT INTO cockpit.dashboard (titel, besitzer_id, rolle, erstellt_von) VALUES ($1, $2, $3, $4) RETURNING id', [
    werte.titel,
    werte.besitzerId ?? null,
    werte.rolle ?? null,
    werte.von,
  ]);
  const id = Number(ergebnis.rows[0]?.id);
  for (const widget of werte.widgets ?? []) {
    await widgetHinzufuegen(db, id, widget.schluessel, widget.groesse);
  }
  return id;
}

/** Hängt ein Widget hinten an. */
export async function widgetHinzufuegen(db: Abfrager, dashboardId: number, schluessel: string, groesse: WidgetGroesse): Promise<void> {
  await db.query(
    `INSERT INTO cockpit.dashboard_widget (dashboard_id, schluessel, position, groesse)
     SELECT $1, $2, coalesce(max(position) + 1, 0), $3 FROM cockpit.dashboard_widget WHERE dashboard_id = $1 AND geloescht_am IS NULL`,
    [dashboardId, schluessel, groesse],
  );
}

/** Schreibt die Reihenfolge fest: `ids` in der neuen Ordnung bekommen die Positionen 0 … n-1. */
export async function widgetsOrdnen(db: Abfrager, dashboardId: number, ids: readonly number[]): Promise<void> {
  await db.query(
    `UPDATE cockpit.dashboard_widget w SET position = neu.position - 1
       FROM unnest($2::bigint[]) WITH ORDINALITY AS neu(id, position)
      WHERE w.id = neu.id AND w.dashboard_id = $1 AND w.geloescht_am IS NULL AND w.position IS DISTINCT FROM neu.position - 1`,
    [dashboardId, ids],
  );
}

export async function widgetGroesseSetzen(db: Abfrager, widgetId: number, groesse: WidgetGroesse): Promise<void> {
  await db.query('UPDATE cockpit.dashboard_widget SET groesse = $2 WHERE id = $1 AND geloescht_am IS NULL', [widgetId, groesse]);
}

export async function widgetEntfernen(db: Abfrager, widgetId: number, von: string): Promise<void> {
  await db.query('UPDATE cockpit.dashboard_widget SET geloescht_am = now(), geloescht_von = $2 WHERE id = $1 AND geloescht_am IS NULL', [widgetId, von]);
}

/** Teilt mit genau diesen Rollen: neue Freigaben anhängen, nicht mehr gewählte markieren. */
export async function dashboardTeilen(db: Abfrager, dashboardId: number, rollen: readonly Rolle[], von: string): Promise<void> {
  await db.query(
    `UPDATE cockpit.dashboard_teilen SET geloescht_am = now(), geloescht_von = $3
      WHERE dashboard_id = $1 AND geloescht_am IS NULL AND NOT (rolle = ANY($2::text[]))`,
    [dashboardId, rollen, von],
  );
  await db.query(
    `INSERT INTO cockpit.dashboard_teilen (dashboard_id, rolle, geteilt_von)
     SELECT $1, neu.rolle, $3 FROM unnest($2::text[]) AS neu(rolle)
      WHERE NOT EXISTS (SELECT 1 FROM cockpit.dashboard_teilen t WHERE t.dashboard_id = $1 AND t.rolle = neu.rolle AND t.geloescht_am IS NULL)`,
    [dashboardId, rollen, von],
  );
}

export async function dashboardEntfernen(db: Abfrager, dashboardId: number, von: string): Promise<void> {
  await db.query('UPDATE cockpit.dashboard SET geloescht_am = now(), geloescht_von = $2 WHERE id = $1 AND geloescht_am IS NULL', [dashboardId, von]);
}

/** Hängt eine Startwahl an: eine Dashboard-ID oder `null` („das der Rolle"). */
export async function startWaehlen(db: Abfrager, benutzerId: string, dashboardId: number | null): Promise<void> {
  await db.query('INSERT INTO cockpit.start_dashboard (benutzer_id, dashboard_id) VALUES ($1, $2)', [benutzerId, dashboardId]);
}
