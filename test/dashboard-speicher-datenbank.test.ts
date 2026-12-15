/**
 * Dashboards (COPI-259, Migration 0063) gegen eine echte PostgreSQL: was die Datenbank sichert (ein aktives Dashboard je
 * Rolle, kein DELETE, nur erlaubte Änderungen), welche Dashboards ein Konto sieht, mit welchem es startet und welche
 * Widgets davon übrig bleiben. Läuft nur mit `TEST_DATABASE_URL`.
 */
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Rolle, Zugang } from '../src/auth/berechtigung.js';
import { dashboardsFuerKonto, startDashboardLesen, type Dashboard } from '../src/dashboard/dashboard-speicher.js';
import { KERN_STANDARD_DASHBOARD } from '../src/dashboard/kern-standard.js';
import { sichtbareWidgets } from '../src/dashboard/widgets.js';
import { registryLesen, widgetKatalog } from '../src/module/manifest/registry.js';
import { betreuerDarf, betreuerZugriffeAbraeumen, DASHBOARD_TEST_VIEW, dashboardModulEinfuegen, dashboardsAbraeumen, wieImBetrieb } from './hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

const ICH = 'dash-speicher-ich';
const ANDERE = 'dash-speicher-andere';

describe.skipIf(!testDatenbankUrl)('Dashboards: Speicher (echte Datenbank)', () => {
  let pool: pg.Pool;

  const zugang = (rolle: Rolle, benutzerId = ICH): Zugang => ({ angemeldet: true, rolle, zweiterFaktorAktiv: true, benutzerId });

  async function dashboard(titel: string, besitzer: { besitzer?: string; rolle?: Rolle }): Promise<number> {
    const ergebnis = await pool.query<{ id: string }>(
      `INSERT INTO cockpit.dashboard (titel, besitzer_id, rolle, erstellt_von) VALUES ($1, $2, $3, $4) RETURNING id`,
      [titel, besitzer.besitzer ?? null, besitzer.rolle ?? null, ICH],
    );
    return Number(ergebnis.rows[0]?.id);
  }
  async function widget(dashboardId: number, schluessel: string, position = 0, groesse = '1x1'): Promise<number> {
    const ergebnis = await pool.query<{ id: string }>(
      `INSERT INTO cockpit.dashboard_widget (dashboard_id, schluessel, position, groesse) VALUES ($1, $2, $3, $4) RETURNING id`,
      [dashboardId, schluessel, position, groesse],
    );
    return Number(ergebnis.rows[0]?.id);
  }
  const teilen = (dashboardId: number, rolle: Rolle) => pool.query(`INSERT INTO cockpit.dashboard_teilen (dashboard_id, rolle, geteilt_von) VALUES ($1, $2, $3)`, [dashboardId, rolle, ANDERE]);
  const loeschen = (dashboardId: number) => pool.query(`UPDATE cockpit.dashboard SET geloescht_am = now(), geloescht_von = $2 WHERE id = $1`, [dashboardId, ICH]);
  const waehlen = (dashboardId: number | null, benutzer = ICH) => pool.query(`INSERT INTO cockpit.start_dashboard (benutzer_id, dashboard_id) VALUES ($1, $2)`, [benutzer, dashboardId]);
  const titel = (liste: readonly Dashboard[]) => liste.map((d) => d.titel);

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: testDatenbankUrl });
    await pool.query(DASHBOARD_TEST_VIEW);
    for (const id of [ICH, ANDERE]) {
      await pool.query(`INSERT INTO cockpit."user" (id, name, email, "emailVerified", rolle) VALUES ($1, 'Dash', $2, true, 'betriebs_admin') ON CONFLICT (id) DO NOTHING`, [id, `${id}@example.org`]);
    }
  });
  afterAll(async () => {
    await dashboardsAbraeumen(pool);
    await betreuerZugriffeAbraeumen(pool);
    await pool.query('DELETE FROM cockpit.modul');
    await pool.query('DROP VIEW IF EXISTS cockpit.v_modul_dash_test');
    await pool.query('DELETE FROM cockpit."user" WHERE id = ANY($1)', [[ICH, ANDERE]]);
    await pool.end();
  });
  beforeEach(async () => {
    await dashboardsAbraeumen(pool);
    await betreuerZugriffeAbraeumen(pool);
    await pool.query('DELETE FROM cockpit.modul');
  });

  describe('Datenbank', () => {
    it('ein zweites aktives Rollen-Dashboard wird abgewiesen, nach dem Löschen geht ein neues', async () => {
      const erstes = await dashboard('Team', { rolle: 'betriebs_admin' });
      await expect(dashboard('Noch eins', { rolle: 'betriebs_admin' })).rejects.toThrow(/dashboard_ein_aktives_je_rolle/);
      await dashboard('Andere Rolle', { rolle: 'betrieb_mitarbeiter' });
      await loeschen(erstes);
      await expect(dashboard('Neu', { rolle: 'betriebs_admin' })).resolves.toBeGreaterThan(0);
    });

    it('genau eines von Besitzer und Rolle, Titel 1–60 Zeichen', async () => {
      await expect(dashboard('Beides', { besitzer: ICH, rolle: 'betreuer' })).rejects.toThrow(/dashboard_besitzer_oder_rolle/);
      await expect(dashboard('Keins', {})).rejects.toThrow(/dashboard_besitzer_oder_rolle/);
      await expect(dashboard('x'.repeat(61), { besitzer: ICH })).rejects.toThrow(/dashboard_titel_laenge/);
      await expect(dashboard('  ', { besitzer: ICH })).rejects.toThrow(/dashboard_titel_laenge/);
    });

    it('DELETE wird an allen vier Tabellen abgewiesen', async () => {
      const id = await dashboard('Meins', { besitzer: ICH });
      await widget(id, 'kern.meldungen-letzte');
      await teilen(id, 'betrieb_mitarbeiter');
      await waehlen(id);
      for (const tabelle of ['dashboard', 'dashboard_teilen', 'dashboard_widget', 'start_dashboard']) {
        await expect(wieImBetrieb(pool, `DELETE FROM cockpit.${tabelle}`), tabelle).rejects.toThrow(/nie_loeschen/);
      }
    });

    it('Widget: Position, Größe und Einstellungen änderbar, der Schlüssel nicht; die Startwahl gar nicht; gelöscht bleibt gelöscht', async () => {
      const id = await dashboard('Meins', { besitzer: ICH });
      const w = await widget(id, 'kern.meldungen-letzte');
      await pool.query(`UPDATE cockpit.dashboard_widget SET position = 3, groesse = '2x2', einstellungen = '{"anzahl": 5}' WHERE id = $1`, [w]);
      await expect(pool.query(`UPDATE cockpit.dashboard_widget SET schluessel = 'kern.ki-verbrauch' WHERE id = $1`, [w])).rejects.toThrow(/dashboard_widget_unveraenderlich/);
      await expect(pool.query(`UPDATE cockpit.dashboard_widget SET groesse = '4x4' WHERE id = $1`, [w])).rejects.toThrow(/dashboard_widget_groesse/);
      await expect(pool.query(`UPDATE cockpit.dashboard SET besitzer_id = $2 WHERE id = $1`, [id, ANDERE])).rejects.toThrow(/dashboard_unveraenderlich/);
      await pool.query(`UPDATE cockpit.dashboard SET titel = 'Umbenannt' WHERE id = $1`, [id]);
      await waehlen(id);
      await expect(pool.query(`UPDATE cockpit.start_dashboard SET dashboard_id = NULL`)).rejects.toThrow(/start_dashboard_bleibt/);
      await loeschen(id);
      await expect(pool.query(`UPDATE cockpit.dashboard SET geloescht_am = NULL, geloescht_von = NULL WHERE id = $1`, [id])).rejects.toThrow(/dashboard_geloescht_endgueltig/);
    });
  });

  describe('dashboardsFuerKonto', () => {
    it('eigene, das der Rolle und mit der Rolle geteilte — kein fremdes privates, kein gelöschtes', async () => {
      const meins = await dashboard('Meins', { besitzer: ICH });
      await widget(meins, 'kern.agenten-status', 1);
      await widget(meins, 'kern.meldungen-letzte', 0, '2x1');
      await dashboard('Team', { rolle: 'betriebs_admin' });
      await dashboard('Mitarbeiter', { rolle: 'betrieb_mitarbeiter' });
      const geteilt = await dashboard('Geteilt', { besitzer: ANDERE });
      await teilen(geteilt, 'betriebs_admin');
      await teilen(geteilt, 'betreuer');
      await dashboard('Fremd privat', { besitzer: ANDERE });
      await loeschen(await dashboard('Gelöscht', { besitzer: ICH }));

      const liste = await dashboardsFuerKonto(pool, zugang('betriebs_admin'));
      expect(titel(liste)).toEqual(['Meins', 'Geteilt', 'Team']);
      const eigenes = liste[0];
      expect(eigenes).toMatchObject({ id: meins, art: 'eigenes', besitzerId: ICH, rolle: undefined, geteiltMit: [] });
      expect(eigenes?.widgets.map((w) => [w.schluessel, w.position, w.groesse])).toEqual([
        ['kern.meldungen-letzte', 0, '2x1'],
        ['kern.agenten-status', 1, '1x1'],
      ]);
      expect(liste[1]).toMatchObject({ art: 'eigenes', besitzerId: ANDERE, geteiltMit: ['betreuer', 'betriebs_admin'] });
      expect(liste[2]).toMatchObject({ art: 'rolle', rolle: 'betriebs_admin', besitzerId: undefined });
    });

    it('ohne zweiten Faktor oder ohne bekannte Rolle: keines', async () => {
      await dashboard('Meins', { besitzer: ICH });
      expect(await dashboardsFuerKonto(pool, { ...zugang('betriebs_admin'), zweiterFaktorAktiv: false })).toEqual([]);
      expect(await dashboardsFuerKonto(pool, { ...zugang('betriebs_admin'), rolle: undefined })).toEqual([]);
    });
  });

  describe('startDashboardLesen', () => {
    it('ohne alles: der Kern-Standard der Rolle', async () => {
      const start = await startDashboardLesen(pool, zugang('betreuer'));
      expect(start.art).toBe('kern');
      expect(start.widgets.map((w) => w.schluessel)).toEqual(KERN_STANDARD_DASHBOARD.betreuer.map((e) => e.schluessel));
    });

    it('der Kern-Standard nimmt die sichtbaren Bestandsübersichten auf, keine Manifest-Widgets', async () => {
      await dashboardModulEinfuegen(pool, 'lager', 'fach', 'betriebs_admin');
      await dashboardModulEinfuegen(pool, 'technik', 'fach', 'betrieb_mitarbeiter');
      await dashboardModulEinfuegen(pool, 'neu', 'fach', 'betriebs_admin', 'v_modul_dash_test');
      const start = await startDashboardLesen(pool, zugang('betriebs_admin'));
      expect(start.widgets.map((w) => w.schluessel)).toEqual(['kern.meldungen-letzte', 'kern.agenten-status', 'lager.uebersicht']);
    });

    it('Wahl vor Rolle vor Kern; eine gelöschte Wahl fällt auf das Rollen-Dashboard zurück; NULL heißt Rolle', async () => {
      const team = await dashboard('Team', { rolle: 'betriebs_admin' });
      expect((await startDashboardLesen(pool, zugang('betriebs_admin'))).id).toBe(team);

      const meins = await dashboard('Meins', { besitzer: ICH });
      await waehlen(meins);
      expect((await startDashboardLesen(pool, zugang('betriebs_admin'))).id).toBe(meins);

      await loeschen(meins);
      expect((await startDashboardLesen(pool, zugang('betriebs_admin'))).id).toBe(team);

      const zweites = await dashboard('Zweites', { besitzer: ICH });
      await waehlen(zweites);
      await waehlen(null);
      expect((await startDashboardLesen(pool, zugang('betriebs_admin'))).id).toBe(team);
    });

    it('eine Wahl, die das Konto nicht (mehr) sehen darf, wirkt nicht', async () => {
      const fremd = await dashboard('Fremd', { besitzer: ANDERE });
      await waehlen(fremd);
      expect((await startDashboardLesen(pool, zugang('betrieb_mitarbeiter'))).art).toBe('kern');
    });
  });

  describe('sichtbareWidgets', () => {
    it('entfernt Widgets ohne Recht, gelöschter Module und nicht freigegebener Fachmodule', async () => {
      await dashboardModulEinfuegen(pool, 'lager', 'fach', 'betriebs_admin');
      await dashboardModulEinfuegen(pool, 'technik', 'betrieb', 'betriebs_admin');
      const id = await dashboard('Meins', { besitzer: ICH });
      for (const [stelle, schluessel] of ['kern.server-zustand', 'kern.meldungen-letzte', 'lager.uebersicht', 'technik.uebersicht', 'weg.uebersicht'].entries()) {
        await widget(id, schluessel, stelle);
      }
      const meins = (z: Zugang) => dashboardsFuerKonto(pool, z).then((liste) => liste.find((d) => d.id === id));
      const sichtbar = async (z: Zugang) => {
        const d = await meins(z);
        return d === undefined ? [] : sichtbareWidgets(d, widgetKatalog(await registryLesen(pool), z)).map((w) => w.schluessel);
      };

      expect(await sichtbar(zugang('betriebs_admin'))).toEqual(['kern.meldungen-letzte', 'lager.uebersicht', 'technik.uebersicht']);
      expect(await sichtbar(zugang('betreuer'))).toEqual(['kern.server-zustand', 'kern.meldungen-letzte', 'technik.uebersicht']);
      await betreuerDarf(pool, 'lager', 'lesen');
      expect(await sichtbar(zugang('betreuer'))).toEqual(['kern.server-zustand', 'kern.meldungen-letzte', 'lager.uebersicht', 'technik.uebersicht']);
      await pool.query(`UPDATE cockpit.modul SET aktiv = false, aktiv_seit = NULL WHERE kennung = 'lager'`);
      expect(await sichtbar(zugang('betriebs_admin'))).toEqual(['kern.meldungen-letzte', 'technik.uebersicht']);
    });
  });
});
