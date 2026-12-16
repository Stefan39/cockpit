/**
 * Umstieg bestehender Instanzen (COPI-259, E11) gegen eine echte PostgreSQL: Plan, Probelauf, Ausführen, zweiter Lauf.
 * Läuft nur mit `TEST_DATABASE_URL`. Niemals gegen eine Kundendatenbank laufen lassen.
 */
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { befehlLesen, cliAusfuehren, EXIT_ABGELEHNT, EXIT_BEDIENUNG, EXIT_ERLEDIGT } from '../src/cli/befehle.js';
import { umstellPlanAusfuehren, umstellPlanBauen } from '../src/cli/umstellen.js';
import { rollenDashboardsLesen } from '../src/dashboard/dashboard-speicher.js';
import { registryLesen } from '../src/module/manifest/registry.js';
import { navEinstellungenLesen } from '../src/module/manifest/navigation-speicher.js';
import { betreuerDarf, betreuerZugriffeAbraeumen, DASHBOARD_TEST_VIEW, dashboardModulEinfuegen, kontenLoeschen } from './hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

const BETREUER = 'umstellen-betreuer';

describe('Server-Kommando: umstellen-2-0 (Bedienung)', () => {
  it('erkennt den Befehl, mit und ohne --ausfuehren, und lehnt Fremdes ab', () => {
    expect(befehlLesen(['umstellen-2-0'])).toEqual({ befehl: 'umstellen-2-0', ausfuehren: false });
    expect(befehlLesen(['umstellen-2-0', '--ausfuehren'])).toEqual({ befehl: 'umstellen-2-0', ausfuehren: true });
    expect(befehlLesen(['umstellen-2-0', '--status'])).toHaveProperty('fehler');
    expect(befehlLesen(['umstellen-2-0', '--email', 'a@b.de'])).toHaveProperty('fehler');
  });
});

describe.skipIf(!testDatenbankUrl)('Server-Kommando: umstellen-2-0 (echte Datenbank)', () => {
  let pool: pg.Pool;

  async function laufen(argumente: string[]) {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const code = await cliAusfuehren(argumente, {
      pool,
      basisUrl: 'http://localhost:3000',
      ausgabe: (zeile) => stdout.push(zeile),
      fehlerausgabe: (zeile) => stderr.push(zeile),
      eingabeLesen: () => Promise.resolve(''),
    });
    return { code, stdout: stdout.join('\n'), stderr: stderr.join('\n') };
  }

  /** Heftet ein schon eingespieltes Modul an: eine neue Version (Zeilen einer Version ändern sich nie). */
  async function pinnen(kennung: string): Promise<void> {
    await pool.query('DELETE FROM cockpit.modul WHERE kennung = $1', [kennung]);
    await dashboardModulEinfuegen(pool, kennung, 'fach', 'betriebs_admin', undefined, true);
  }

  const plan = async () => umstellPlanBauen(pool, await registryLesen(pool));
  const schluessel = (widgets: readonly { schluessel: string }[]) => widgets.map((w) => w.schluessel);

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: testDatenbankUrl });
    await pool.query(DASHBOARD_TEST_VIEW);
  });
  afterAll(async () => {
    await betreuerZugriffeAbraeumen(pool);
    await pool.query('DELETE FROM cockpit.modul');
    await kontenLoeschen(pool);
    await pool.query('DROP VIEW IF EXISTS cockpit.v_modul_dash_test');
    await pool.end();
  });
  beforeEach(async () => {
    await betreuerZugriffeAbraeumen(pool);
    await pool.query('DELETE FROM cockpit.modul');
    await kontenLoeschen(pool);
    await pool.query(
      `INSERT INTO cockpit."user" (id, name, email, "emailVerified", rolle, betreuer_art) VALUES ($1, 'Betreuer', $2, true, 'betreuer', 'haupt')`,
      [BETREUER, `${BETREUER}@example.org`],
    );
    await dashboardModulEinfuegen(pool, 'lager', 'fach', 'betriebs_admin, betrieb_mitarbeiter', undefined, true);
    await dashboardModulEinfuegen(pool, 'kasse', 'fach', 'betriebs_admin');
  });

  it('angeheftetes Modul bleibt in Module, nicht angeheftetes kommt in Weitere Module', async () => {
    const geplant = await plan();
    expect(geplant.zuordnung).toEqual([{ modul: 'kasse', gruppe: 'weitere-module' }]);
    expect(geplant.gruppen).toEqual([
      { kennung: 'module', name: 'Module', reihenfolge: 1, standardOffen: true },
      { kennung: 'weitere-module', name: 'Weitere Module', reihenfolge: 2, standardOffen: false },
    ]);
    await umstellPlanAusfuehren(pool, geplant, BETREUER);
    const nav = await navEinstellungenLesen(pool);
    expect(nav.zuordnung.get('kasse')).toBe('weitere-module');
    expect(nav.zuordnung.has('lager')).toBe(false);
    expect(nav.gruppen.map((g) => [g.kennung, g.name, g.standardOffen])).toEqual(
      expect.arrayContaining([
        ['module', 'Module', true],
        ['weitere-module', 'Weitere Module', false],
      ]),
    );
  });

  it('Rollen-Dashboard je Grundrolle mit Übersicht-Widgets angehefteter Module, die die Rolle sieht', async () => {
    await pinnen('kasse');
    await betreuerDarf(pool, 'lager');
    await umstellPlanAusfuehren(pool, await plan(), BETREUER);
    const dashboards = await rollenDashboardsLesen(pool);
    const je = (rolle: string) => schluessel(dashboards.find((d) => d.rolle === rolle)?.widgets ?? []);
    expect(dashboards.map((d) => d.rolle).sort()).toEqual(['betreuer', 'betrieb_mitarbeiter', 'betriebs_admin']);
    expect(je('betriebs_admin')).toEqual(['kern.meldungen-letzte', 'kern.agenten-status', 'kasse.uebersicht', 'lager.uebersicht']);
    expect(je('betrieb_mitarbeiter')).toEqual(['kern.meldungen-letzte', 'lager.uebersicht']);
    expect(dashboards.find((d) => d.rolle === 'betriebs_admin')?.widgets.every((w) => w.id !== undefined)).toBe(true);
  });

  it('Betreuer-Dashboard ohne Fachmodul ohne Freigabe, mit Freigabe samt Modul', async () => {
    await pinnen('kasse');
    const ohne = await plan();
    expect(schluessel(ohne.dashboards.find((d) => d.rolle === 'betreuer')?.widgets ?? [])).not.toContain('lager.uebersicht');
    expect(schluessel(ohne.dashboards.find((d) => d.rolle === 'betreuer')?.widgets ?? [])).not.toContain('kasse.uebersicht');
    await betreuerDarf(pool, 'lager', 'lesen');
    const mit = await plan();
    const betreuer = schluessel(mit.dashboards.find((d) => d.rolle === 'betreuer')?.widgets ?? []);
    expect(betreuer).toContain('lager.uebersicht');
    expect(betreuer).not.toContain('kasse.uebersicht');
  });

  it('ein vorhandenes Rollen-Dashboard wird übersprungen und im Plan genannt', async () => {
    await pool.query(`INSERT INTO cockpit.dashboard (titel, rolle, erstellt_von) VALUES ('Team', 'betriebs_admin', $1)`, [BETREUER]);
    const geplant = await plan();
    expect(geplant.dashboards.map((d) => d.rolle)).toEqual(['betreuer', 'betrieb_mitarbeiter']);
    expect(geplant.uebersprungen.join('\n')).toMatch(/betriebs_admin/);
    await umstellPlanAusfuehren(pool, geplant, BETREUER);
    const titel = (await rollenDashboardsLesen(pool)).find((d) => d.rolle === 'betriebs_admin')?.titel;
    expect(titel).toBe('Team');
  });

  it('eine tote Zuordnung der alten Sammelgruppe wird genannt, nie gelöscht', async () => {
    await pool.query(`INSERT INTO cockpit.nav_modul_gruppe (modul, gruppe, gesetzt_von) VALUES ('erweiterung', 'sonstiges', $1)`, [BETREUER]);
    const geplant = await plan();
    expect(geplant.uebersprungen.join('\n')).toMatch(/erweiterung/);
    await umstellPlanAusfuehren(pool, geplant, BETREUER);
    const zeilen = await pool.query(`SELECT 1 FROM cockpit.nav_modul_gruppe WHERE modul = 'erweiterung'`);
    expect(zeilen.rowCount).toBe(1);
  });

  it('der zweite Lauf ändert nichts', async () => {
    const erster = await laufen(['umstellen-2-0', '--ausfuehren']);
    expect(erster.code).toBe(EXIT_ERLEDIGT);
    const zaehlen = async () =>
      (await pool.query<{ n: string }>(`SELECT (SELECT count(*) FROM cockpit.nav_gruppe) + (SELECT count(*) FROM cockpit.nav_modul_gruppe) + (SELECT count(*) FROM cockpit.dashboard) + (SELECT count(*) FROM cockpit.dashboard_widget) AS n`)).rows[0]?.n;
    const davor = await zaehlen();
    expect(Number(davor)).toBeGreaterThan(0);
    const zweiter = await laufen(['umstellen-2-0', '--ausfuehren']);
    expect(zweiter.code).toBe(EXIT_ERLEDIGT);
    expect(await zaehlen()).toBe(davor);
    const leer = await plan();
    expect([leer.gruppen, leer.zuordnung, leer.dashboards].map((liste) => liste.length)).toEqual([0, 0, 0]);
  });

  it('ohne Hauptbetreuer Abbruch mit Exit 1, auch im Probelauf', async () => {
    await kontenLoeschen(pool);
    for (const argumente of [['umstellen-2-0'], ['umstellen-2-0', '--ausfuehren']]) {
      const ergebnis = await laufen(argumente);
      expect(ergebnis.code).toBe(EXIT_ABGELEHNT);
      expect(ergebnis.stderr).toMatch(/Hauptbetreuer/);
    }
    expect((await pool.query('SELECT 1 FROM cockpit.nav_gruppe')).rowCount).toBe(0);
  });

  it('der Probelauf schreibt nichts und zeigt Gruppen, Zuordnungen und Dashboards je Rolle', async () => {
    const ergebnis = await laufen(['umstellen-2-0']);
    expect(ergebnis.code).toBe(EXIT_ERLEDIGT);
    expect(ergebnis.stdout).toMatch(/Probelauf/);
    expect(ergebnis.stdout).toMatch(/Weitere Module/);
    expect(ergebnis.stdout).toMatch(/kasse -> weitere-module/);
    expect(ergebnis.stdout).toMatch(/betriebs_admin/);
    expect(ergebnis.stdout).toMatch(/lager\.uebersicht/);
    for (const tabelle of ['nav_gruppe', 'nav_modul_gruppe', 'dashboard', 'dashboard_widget']) {
      expect((await pool.query(`SELECT 1 FROM cockpit.${tabelle}`)).rowCount).toBe(0);
    }
  });

  it('Bedienfehler bleiben Exit 2', async () => {
    expect((await laufen(['umstellen-2-0', '--foo'])).code).toBe(EXIT_BEDIENUNG);
  });
});
