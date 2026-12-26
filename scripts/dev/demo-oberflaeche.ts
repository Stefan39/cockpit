/**
 * Demodaten der Oberfläche (COPI-259, Etappe 2a): Navigationsgruppen, ein Dashboard je Rolle und ein mit Rollen
 * geteiltes eigenes Dashboard. Alles trägt das Präfix `demo-` (Gruppen) bzw. gehört dem Konto `demo-admin`, damit ein
 * zweiter Lauf es wieder abräumen kann, ohne fremde Einstellungen zu berühren.
 *
 * `demo-admin` ist ein Betriebs-Admin, nie ein Betreuer: es darf höchstens einen Betreuer geben
 * (`user_hoechstens_ein_hauptbetreuer`), und die Dev-Datenbank hat ihren vielleicht schon.
 *
 * Eine Rolle, für die die Instanz schon ein aktives Rollen-Dashboard hat, behält es (je Rolle höchstens eines).
 */
import type pg from 'pg';
import type { Rolle } from '../../src/auth/berechtigung.js';
import type { Platz } from '../../src/dashboard/anordnung.js';
import { anordnungSpeichern, dashboardAnlegen, dashboardLesen, dashboardTeilen } from '../../src/dashboard/dashboard-speicher.js';
import type { WidgetGroesse } from '../../src/module/manifest/registry.js';
import { navGruppeSetzen, navModulGruppeSetzen } from '../../src/module/manifest/navigation-speicher.js';
import { DEMO_PRAEFIX } from './demo-wachen.js';

export const DEMO_KONTO = `${DEMO_PRAEFIX}admin`;
/** Eine weitere Betreuer-Person (COPI-259, E4): damit die Seite Betreuung eine Person zeigt, der sich eine Vertretung erteilen lässt. */
const DEMO_BETREUERIN = `${DEMO_PRAEFIX}betreuerin`;

interface WidgetWahl {
  readonly schluessel: string;
  readonly groesse: WidgetGroesse;
}

const ROLLEN_DASHBOARDS: readonly { readonly rolle: Rolle; readonly titel: string; readonly widgets: readonly WidgetWahl[]; readonly plaetze: readonly Platz[] }[] = [
  {
    rolle: 'betreuer',
    titel: 'Betreuung',
    widgets: [
      { schluessel: 'kern.freigaben-offen', groesse: '1x1' },
      { schluessel: 'kern.zustand', groesse: '2x1' },
      { schluessel: 'kern.ki-verbrauch', groesse: '1x1' },
      { schluessel: 'kern.agenten-status', groesse: '1x1' },
      { schluessel: 'kern.meldungen-letzte', groesse: '2x1' },
      { schluessel: 'server-zustand.uebersicht', groesse: '2x1' },
    ],
    plaetze: [
      { x: 0, y: 0, b: 4, h: 4 },
      { x: 4, y: 0, b: 8, h: 4 },
      { x: 0, y: 4, b: 4, h: 4 },
      { x: 4, y: 4, b: 4, h: 4 },
      { x: 8, y: 4, b: 4, h: 8 },
      { x: 0, y: 8, b: 8, h: 4 },
    ],
  },
  {
    rolle: 'betriebs_admin',
    titel: 'Betrieb im Blick',
    widgets: [
      { schluessel: 'kern.meldungen-letzte', groesse: '2x1' },
      { schluessel: 'kern.agenten-status', groesse: '1x1' },
      { schluessel: 'server-zustand.uebersicht', groesse: '2x1' },
    ],
    plaetze: [
      { x: 0, y: 0, b: 8, h: 5 },
      { x: 8, y: 0, b: 4, h: 5 },
      { x: 0, y: 5, b: 12, h: 4 },
    ],
  },
  {
    rolle: 'betrieb_mitarbeiter',
    titel: 'Mein Tag',
    widgets: [
      { schluessel: 'kern.meldungen-letzte', groesse: '2x1' },
      { schluessel: 'kern.agenten-status', groesse: '1x1' },
      // Persönlich (COPI-260): nur die Anfragen des angemeldeten Kontos.
      { schluessel: 'demo-anfragen.meine', groesse: '2x1' },
    ],
    plaetze: [
      { x: 0, y: 0, b: 8, h: 5 },
      { x: 8, y: 0, b: 4, h: 5 },
      { x: 0, y: 5, b: 8, h: 3 },
    ],
  },
];

const GETEILT_TITEL = 'Gemeinsame Übersicht';
const GETEILT_WIDGETS: readonly WidgetWahl[] = [
  { schluessel: 'kern.meldungen-letzte', groesse: '2x1' },
  { schluessel: 'kern.agenten-status', groesse: '1x1' },
];
const GETEILT_PLAETZE: readonly Platz[] = [
  { x: 0, y: 0, b: 8, h: 5 },
  { x: 8, y: 0, b: 4, h: 5 },
];

const GRUPPEN = [
  { kennung: `${DEMO_PRAEFIX}posteingang`, name: 'Posteingang', reihenfolge: 20, module: ['eingang', 'auswahl', 'demo-anfragen'] },
  { kennung: `${DEMO_PRAEFIX}auswertung`, name: 'Auswertung', reihenfolge: 30, module: ['ki-verbrauch', 'server-zustand'] },
] as const;

/** Räumt das Konto `demo-admin` samt allem ab, was es angelegt hat. Ein eigener Löschschutz-Umgehungs-Block wie in `demo-daten.ts`. */
export async function demoOberflaecheAbraeumen(pool: pg.Pool): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL session_replication_role = replica');
    const eigene = `SELECT id FROM cockpit.dashboard WHERE erstellt_von = $1`;
    await client.query(`DELETE FROM cockpit.dashboard_widget WHERE dashboard_id IN (${eigene})`, [DEMO_KONTO]);
    await client.query(`DELETE FROM cockpit.dashboard_teilen WHERE dashboard_id IN (${eigene})`, [DEMO_KONTO]);
    await client.query(`DELETE FROM cockpit.start_dashboard WHERE dashboard_id IN (${eigene}) OR benutzer_id = $1`, [DEMO_KONTO]);
    await client.query('DELETE FROM cockpit.dashboard WHERE erstellt_von = $1', [DEMO_KONTO]);
    // Aufträge der Demo-Module (COPI-260), auch die in der Vorschau selbst erteilten: jeder Lauf beginnt gleich.
    await client.query('DELETE FROM cockpit.auftrag WHERE von_modul LIKE $1', [`${DEMO_PRAEFIX}%`]);
    await client.query('DELETE FROM cockpit.admin_vertretung WHERE an = $1', [DEMO_BETREUERIN]);
    await client.query('DELETE FROM cockpit.betreuer_person WHERE benutzer_id = $1', [DEMO_BETREUERIN]);
    await client.query('DELETE FROM cockpit."user" WHERE id = $1', [DEMO_BETREUERIN]);
    await client.query('DELETE FROM cockpit.nav_gruppe WHERE gesetzt_von = $1', [DEMO_KONTO]);
    await client.query('DELETE FROM cockpit.nav_modul_gruppe WHERE gesetzt_von = $1', [DEMO_KONTO]);
    await client.query('DELETE FROM cockpit."user" WHERE id = $1', [DEMO_KONTO]);
    await client.query('COMMIT');
  } catch (fehler) {
    await client.query('ROLLBACK');
    throw fehler;
  } finally {
    client.release();
  }
}

async function rolleHatDashboard(pool: pg.Pool, rolle: Rolle): Promise<boolean> {
  const treffer = await pool.query('SELECT 1 FROM cockpit.dashboard WHERE rolle = $1 AND geloescht_am IS NULL', [rolle]);
  return (treffer.rowCount ?? 0) > 0;
}

/** Speichert die Plätze der Reihe nach für die Widgets des Dashboards: die Demo zeigt so das Raster (COPI-264). */
export async function plaetzeSetzen(pool: pg.Pool, dashboardId: number, plaetze: readonly Platz[]): Promise<void> {
  const widgets = (await dashboardLesen(pool, dashboardId))?.widgets ?? [];
  const eintraege = widgets.flatMap((widget, index) => (widget.id === undefined || plaetze[index] === undefined ? [] : [{ id: widget.id, ...plaetze[index] }]));
  await anordnungSpeichern(pool, dashboardId, eintraege, new Map());
}

/** Spielt die Oberflächen-Demodaten ein (nach `demoOberflaecheAbraeumen`); liefert die Meldung für die Konsole. */
export async function demoOberflaecheEinspielen(pool: pg.Pool): Promise<string> {
  await pool.query(
    `INSERT INTO cockpit."user" (id, name, email, "emailVerified", rolle, aktiviert_am)
     VALUES ($1, 'Demo Verwaltung', $2, true, 'betriebs_admin', now())
     ON CONFLICT (id) DO NOTHING`,
    [DEMO_KONTO, `${DEMO_KONTO}@demo.invalid`],
  );
  await pool.query(
    `INSERT INTO cockpit."user" (id, name, email, "emailVerified", rolle, betreuer_art, aktiviert_am)
     VALUES ($1, 'Demo Betreuerin', $2, true, 'betreuer', 'weitere', now())
     ON CONFLICT (id) DO NOTHING`,
    [DEMO_BETREUERIN, `${DEMO_BETREUERIN}@demo.invalid`],
  );
  await pool.query('INSERT INTO cockpit.betreuer_person (benutzer_id, eingeladen_von) VALUES ($1, $2) ON CONFLICT DO NOTHING', [DEMO_BETREUERIN, DEMO_KONTO]);
  for (const gruppe of GRUPPEN) {
    await navGruppeSetzen(pool, { kennung: gruppe.kennung, name: gruppe.name, reihenfolge: gruppe.reihenfolge, standardOffen: true, von: DEMO_KONTO });
    for (const modul of gruppe.module) {
      await navModulGruppeSetzen(pool, { modul, gruppe: gruppe.kennung, von: DEMO_KONTO });
    }
  }
  let rollen = 0;
  for (const dashboard of ROLLEN_DASHBOARDS) {
    if (!(await rolleHatDashboard(pool, dashboard.rolle))) {
      const angelegt = await dashboardAnlegen(pool, { titel: dashboard.titel, von: DEMO_KONTO, rolle: dashboard.rolle, widgets: dashboard.widgets });
      await plaetzeSetzen(pool, angelegt, dashboard.plaetze);
      rollen += 1;
    }
  }
  const geteilt = await dashboardAnlegen(pool, { titel: GETEILT_TITEL, von: DEMO_KONTO, besitzerId: DEMO_KONTO, widgets: GETEILT_WIDGETS });
  await plaetzeSetzen(pool, geteilt, GETEILT_PLAETZE);
  await dashboardTeilen(pool, geteilt, ['betriebs_admin', 'betrieb_mitarbeiter'], DEMO_KONTO);
  return `Oberfläche: ${String(GRUPPEN.length)} Navigationsgruppen, ${String(rollen)} Rollen-Dashboards, 1 geteiltes Dashboard.`;
}
