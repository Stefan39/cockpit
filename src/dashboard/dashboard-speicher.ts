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
 * **Platz im Raster** (COPI-264, Migration 0076): jedes Widget trägt immer einen `platz`. Ist er gespeichert (`x, y, b, h`),
 * gilt er. Fehlt er einem Widget, legt `flussAnordnung` (`anordnung.ts`) es beim Lesen aus — nach den gespeicherten, deren
 * Plätze zuerst belegt sind; fehlt allen der Platz (Bestand), ergibt das das frühere 3-Spalten-Raster. Entfernte Widgets
 * lassen eine Lücke, beim Anzeigen rückt nichts nach. `widgetsOrdnen` und `widgetGroesseSetzen` (alte Bedienung) löschen die
 * Plätze des Dashboards, damit wieder der Fluss gilt.
 *
 * **Schreiben** (Task 7): die Funktionen unten prüfen kein Recht — das tut die Route vorher (`dashboard-rechte.ts`).
 * Entfernen markiert nur (`geloescht_am`/`geloescht_von`), die Startwahl wird nur angehängt (Migration 0063).
 */
import { istRolle, type Rolle, type Zugang } from '../auth/berechtigung.js';
import type { Abfrager } from '../auth/protokoll.js';
import { registryLesen, widgetKatalog, type RegistryStand, type WidgetGroesse } from '../module/manifest/registry.js';
import { WIDGET_GROESSEN } from '../module/manifest/schema.js';
import { angemeldetMitFaktor } from '../module/sichtbarkeit.js';
import pg from 'pg';
import { inTransaktion } from '../datenbank/transaktion.js';
import { AnordnungUngueltig, RASTER_ZEILEN, anordnungPruefen, flussAnordnung, groesseAusPlatz, type Platz, platzAusGroesse } from './anordnung.js';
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
  /** Immer gesetzt: der gespeicherte Platz oder der aus `flussAnordnung` berechnete (siehe Kopf). */
  readonly platz: Platz;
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
  /**
   * Mindestens ein Widget trägt einen gespeicherten Platz (`x, y, b, h`). Erst dann gilt das 12-Spalten-Raster; sonst zeigt die
   * Anzeige das Dashboard wie vor COPI-264 (3 Spalten, `position`-Reihenfolge) und ein neues Widget bleibt ohne Platz.
   */
  readonly rasterGespeichert: boolean;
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
  x: number | null;
  y: number | null;
  b: number | null;
  h: number | null;
  einstellungen: Record<string, unknown>;
}

function istGroesse(wert: string): wert is WidgetGroesse {
  return (WIDGET_GROESSEN as readonly string[]).includes(wert);
}

function gespeicherterPlatz(zeile: WidgetZeile): Platz | undefined {
  return zeile.x === null || zeile.y === null || zeile.b === null || zeile.h === null ? undefined : { x: zeile.x, y: zeile.y, b: zeile.b, h: zeile.h };
}

/** Die Plätze aller Widgets eines Dashboards: gespeicherte zuerst, die ohne Platz danach im Fluss (siehe Kopf). */
function effektivePlaetze(
  zeilen: readonly {
    id: number;
    position: number;
    groesse: WidgetGroesse;
    platz: Platz | undefined;
  }[],
): Map<number, Platz> {
  const ergebnis = new Map<number, Platz>();
  for (const zeile of zeilen) {
    if (zeile.platz !== undefined) {
      ergebnis.set(zeile.id, zeile.platz);
    }
  }
  const ohne = zeilen.filter((zeile) => zeile.platz === undefined);
  for (const [id, platz] of flussAnordnung(ohne, [...ergebnis.values()])) {
    ergebnis.set(id, platz);
  }
  return ergebnis;
}

/** Die Widgets eines Dashboards aus ihren Zeilen; eine unbekannte Größe (ein späteres Raster) wird übergangen statt geraten. */
function widgetsAus(zeilen: readonly WidgetZeile[]): DashboardWidget[] {
  // Die Datenbank prüft die Größe per CHECK.
  const bekannte = zeilen.flatMap((zeile) =>
    istGroesse(zeile.groesse)
      ? [
          {
            zeile,
            id: Number(zeile.id),
            groesse: zeile.groesse,
            platz: gespeicherterPlatz(zeile),
          },
        ]
      : [],
  );
  const plaetze = effektivePlaetze(
    bekannte.map((eintrag) => ({
      id: eintrag.id,
      position: eintrag.zeile.position,
      groesse: eintrag.groesse,
      platz: eintrag.platz,
    })),
  );
  return bekannte.map((eintrag): DashboardWidget => ({
    id: eintrag.id,
    schluessel: eintrag.zeile.schluessel,
    position: eintrag.zeile.position,
    groesse: eintrag.groesse,
    platz: plaetze.get(eintrag.id) ?? platzAusGroesse(eintrag.groesse),
    einstellungen: eintrag.zeile.einstellungen,
  }));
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
    `SELECT id, dashboard_id, schluessel, position, groesse, x, y, b, h, einstellungen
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
      widgets: widgetsAus(widgets.rows.filter((widget) => widget.dashboard_id === zeile.id)),
      rasterGespeichert: widgets.rows.some((widget) => widget.dashboard_id === zeile.id && gespeicherterPlatz(widget) !== undefined),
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
  const ergebnis = await db.query<{ dashboard_id: string | null }>(`SELECT dashboard_id FROM cockpit.start_dashboard WHERE benutzer_id = $1 ORDER BY id DESC LIMIT 1`, [
    benutzerId,
  ]);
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

/** Legt ein Dashboard an — eigenes (`besitzerId`) oder das einer Rolle (`rolle`) — samt Widgets in dieser Reihenfolge, ohne gespeicherten Platz (es gilt der Fluss, siehe Kopf). */
export async function dashboardAnlegen(
  db: Abfrager,
  werte: {
    readonly titel: string;
    readonly von: string;
    readonly besitzerId?: string;
    readonly rolle?: Rolle;
    readonly widgets?: readonly {
      schluessel: string;
      groesse: WidgetGroesse;
    }[];
  },
): Promise<number> {
  const ergebnis = await db.query<{ id: string }>('INSERT INTO cockpit.dashboard (titel, besitzer_id, rolle, erstellt_von) VALUES ($1, $2, $3, $4) RETURNING id', [
    werte.titel,
    werte.besitzerId ?? null,
    werte.rolle ?? null,
    werte.von,
  ]);
  const id = Number(ergebnis.rows[0]?.id);
  for (const widget of werte.widgets ?? []) {
    await widgetEinfuegen(db, id, widget.schluessel, widget.groesse, undefined);
  }
  return id;
}

/** Fügt ein Widget hinten an; `platz` `undefined` lässt den Platz ungespeichert (es gilt der Fluss). */
async function widgetEinfuegen(db: Abfrager, dashboardId: number, schluessel: string, groesse: WidgetGroesse, platz: Platz | undefined): Promise<void> {
  await db.query(
    `INSERT INTO cockpit.dashboard_widget (dashboard_id, schluessel, position, groesse, x, y, b, h)
     SELECT $1, $2, coalesce(max(position) + 1, 0), $3, $4::int, $5::int, $6::int, $7::int FROM cockpit.dashboard_widget WHERE dashboard_id = $1 AND geloescht_am IS NULL`,
    [dashboardId, schluessel, groesse, platz?.x ?? null, platz?.y ?? null, platz?.b ?? null, platz?.h ?? null],
  );
}

/**
 * Führt `arbeit` unter einer Zeilensperre des Dashboards aus, damit Lesen, Prüfen und Schreiben nicht mit einer anderen
 * Anordnung verschränken. Mit einem Pool in einer eigenen Transaktion; mit einer Verbindung (`PoolClient`) in der des Aufrufers.
 */
async function mitDashboardSperre<T>(db: Abfrager, dashboardId: number, arbeit: (db: Abfrager) => Promise<T>): Promise<T> {
  const gesperrt = async (verbindung: Abfrager): Promise<T> => {
    await verbindung.query('SELECT id FROM cockpit.dashboard WHERE id = $1 FOR UPDATE', [dashboardId]);
    return arbeit(verbindung);
  };
  if (db instanceof pg.Pool) {
    return (
      await inTransaktion(db, async (client) => ({
        wert: await gesperrt(client),
      }))
    )?.wert as T;
  }
  return gesperrt(db);
}

/**
 * Hängt ein Widget hinten an. Hat noch kein Widget des Dashboards einen gespeicherten Platz, bleibt auch das neue ohne Platz
 * (das Dashboard bleibt im alten Modus). Sonst: Breite und Höhe aus `groesse`, links unter allen anderen Widgets (erste Zeile darunter).
 */
export async function widgetHinzufuegen(db: Abfrager, dashboardId: number, schluessel: string, groesse: WidgetGroesse): Promise<void> {
  await mitDashboardSperre(db, dashboardId, async (verbindung) => {
    const vorhanden = (await widgetZeilenLesen(verbindung, dashboardId)).flatMap((zeile) =>
      istGroesse(zeile.groesse)
        ? [
            {
              id: Number(zeile.id),
              position: zeile.position,
              groesse: zeile.groesse,
              platz: gespeicherterPlatz(zeile),
            },
          ]
        : [],
    );
    if (vorhanden.every((eintrag) => eintrag.platz === undefined)) {
      await widgetEinfuegen(verbindung, dashboardId, schluessel, groesse, undefined);
      return;
    }
    const unten = Math.max(0, ...[...effektivePlaetze(vorhanden).values()].map((platz) => platz.y + platz.h));
    const platz = { ...platzAusGroesse(groesse), y: unten };
    if (unten + platz.h > RASTER_ZEILEN) {
      throw new AnordnungUngueltig('Auf dem Dashboard ist kein Platz mehr für ein weiteres Widget.');
    }
    await widgetEinfuegen(verbindung, dashboardId, schluessel, groesse, platz);
  });
}

async function widgetZeilenLesen(db: Abfrager, dashboardId: number): Promise<WidgetZeile[]> {
  const ergebnis = await db.query<WidgetZeile>(
    `SELECT id, dashboard_id, schluessel, position, groesse, x, y, b, h, einstellungen
       FROM cockpit.dashboard_widget WHERE dashboard_id = $1 AND geloescht_am IS NULL ORDER BY position, id`,
    [dashboardId],
  );
  return ergebnis.rows;
}

const PLATZ_LOESCHEN = 'x = NULL, y = NULL, b = NULL, h = NULL';

/**
 * Schreibt die Reihenfolge fest: `ids` in der neuen Ordnung bekommen die Positionen 0 … n-1. Löscht dabei die Plätze nur der
 * genannten Widgets (nicht die des ganzen Dashboards; `widgetGroesseSetzen` tut das). Die alte Bedienung nennt immer alle.
 */
export async function widgetsOrdnen(db: Abfrager, dashboardId: number, ids: readonly number[]): Promise<void> {
  await db.query(
    `UPDATE cockpit.dashboard_widget w SET position = neu.position - 1, ${PLATZ_LOESCHEN}
       FROM unnest($2::bigint[]) WITH ORDINALITY AS neu(id, position)
      WHERE w.id = neu.id AND w.dashboard_id = $1 AND w.geloescht_am IS NULL`,
    [dashboardId, ids],
  );
}

/** Setzt die Größenstufe und löscht die Plätze des Dashboards, damit der Fluss gilt (siehe Kopf). */
export async function widgetGroesseSetzen(db: Abfrager, widgetId: number, groesse: WidgetGroesse): Promise<void> {
  await db.query(
    `UPDATE cockpit.dashboard_widget SET groesse = CASE WHEN id = $1 THEN $2 ELSE groesse END, ${PLATZ_LOESCHEN}
      WHERE geloescht_am IS NULL AND dashboard_id = (SELECT dashboard_id FROM cockpit.dashboard_widget WHERE id = $1)`,
    [widgetId, groesse],
  );
}

/** Eine Anordnung: für jedes zu ändernde Widget sein neuer Platz. */
export type AnordnungEintrag = { readonly id: number } & Platz;

/**
 * Speichert eine Anordnung (siehe Kopf von `anordnung.ts`): prüft sie gegen die Widgets des Dashboards und schreibt `x, y, b, h`,
 * `groesse` (aus `b`/`h`) und `position` (Rang nach `y`, `x`) in einem einzigen Statement, also ganz oder gar nicht.
 * Widgets, die `eintraege` nicht nennt (etwa unsichtbare), behalten ihren Platz und gelten als belegt. `mindest` gibt je
 * Widget die kleinste Breite und Höhe an (`mindestPlatz`); fehlt ein Eintrag, gilt 1 mal 1. Läuft unter einer Zeilensperre des Dashboards (`mitDashboardSperre`) und wirft `AnordnungUngueltig`.
 */
export async function anordnungSpeichern(
  db: Abfrager,
  dashboardId: number,
  eintraege: readonly AnordnungEintrag[],
  mindest: ReadonlyMap<number, { minB: number; minH: number; name?: string | undefined }>,
): Promise<void> {
  await mitDashboardSperre(db, dashboardId, (verbindung) => anordnungSchreiben(verbindung, dashboardId, eintraege, mindest));
}

async function anordnungSchreiben(
  db: Abfrager,
  dashboardId: number,
  eintraege: readonly AnordnungEintrag[],
  mindest: ReadonlyMap<number, { minB: number; minH: number; name?: string | undefined }>,
): Promise<void> {
  const zeilen = (await widgetZeilenLesen(db, dashboardId)).flatMap((zeile) =>
    istGroesse(zeile.groesse)
      ? [
          {
            id: Number(zeile.id),
            position: zeile.position,
            groesse: zeile.groesse,
            platz: gespeicherterPlatz(zeile),
          },
        ]
      : [],
  );
  const genannt = new Set(eintraege.map((eintrag) => eintrag.id));
  const bleibt = effektivePlaetze(zeilen);
  const alle = [
    ...eintraege,
    ...zeilen
      .filter((zeile) => !genannt.has(zeile.id))
      .map((zeile) => ({
        id: zeile.id,
        ...(bleibt.get(zeile.id) ?? platzAusGroesse(zeile.groesse)),
      })),
  ];
  const pruefung = anordnungPruefen(
    alle,
    zeilen.map((zeile) => ({
      id: zeile.id,
      minB: mindest.get(zeile.id)?.minB ?? 1,
      minH: mindest.get(zeile.id)?.minH ?? 1,
      name: mindest.get(zeile.id)?.name,
    })),
  );
  if (!pruefung.ok) {
    throw new AnordnungUngueltig(pruefung.grund);
  }
  const rang = [...alle].sort((a, b) => a.y - b.y || a.x - b.x);
  const ergebnis = await db.query(
    `UPDATE cockpit.dashboard_widget w SET x = neu.x, y = neu.y, b = neu.b, h = neu.h, groesse = neu.groesse, position = neu.position
       FROM unnest($2::bigint[], $3::int[], $4::int[], $5::int[], $6::int[], $7::text[], $8::int[]) AS neu(id, x, y, b, h, groesse, position)
      WHERE w.id = neu.id AND w.dashboard_id = $1 AND w.geloescht_am IS NULL`,
    [
      dashboardId,
      rang.map((eintrag) => eintrag.id),
      rang.map((eintrag) => eintrag.x),
      rang.map((eintrag) => eintrag.y),
      rang.map((eintrag) => eintrag.b),
      rang.map((eintrag) => eintrag.h),
      rang.map((eintrag) => groesseAusPlatz(eintrag)),
      rang.map((_eintrag, index) => index),
    ],
  );
  if (ergebnis.rowCount !== rang.length) {
    throw new AnordnungUngueltig('Das Dashboard hat sich geändert; bitte laden Sie die Seite neu.');
  }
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
