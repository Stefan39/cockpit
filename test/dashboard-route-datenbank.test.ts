/**
 * Die Dashboard-Seiten (COPI-259) gegen eine echte PostgreSQL: Start-Dashboard auf `GET /`, Anzeige, Bearbeiten,
 * Teilen, Startwahl und das Anlegen der Rollen-Dashboards unter Verwaltung → System. Rechte prüft der Handler; was der
 * Zugang nicht bearbeiten oder sehen darf, gibt die neutrale 404. Widgets ohne Recht fehlen ganz (Review Focus 1).
 * Läuft nur mit `TEST_DATABASE_URL`.
 */
import type { FastifyInstance } from 'fastify';
import { Writable } from 'node:stream';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Rolle, Zugang } from '../src/auth/berechtigung.js';
import type * as DashboardSpeicher from '../src/dashboard/dashboard-speicher.js';
import { EIGENE_DASHBOARDS_JE_KONTO, rollenDashboardsLesen, WIDGETS_JE_DASHBOARD } from '../src/dashboard/dashboard-speicher.js';
import { buildApp } from '../src/server/app.js';
import { betreuerDarf, betreuerZugriffeAbraeumen, DASHBOARD_TEST_VIEW, dashboardModulEinfuegen, dashboardsAbraeumen, FORMULAR_KOPF } from './hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

vi.mock('../src/dashboard/dashboard-speicher.js', async (original) => {
  const echt = await original<typeof DashboardSpeicher>();
  return { ...echt, rollenDashboardsLesen: vi.fn(echt.rollenDashboardsLesen) };
});

const ICH = 'dashboard-route-ich';
const ANDERE = 'dashboard-route-andere';
const JETZT = new Date('2026-12-15T09:00:00.000Z');
const HERKUNFT = { host: 'localhost:3000', origin: 'http://localhost:3000' };

/** Die Quellen der Platzhalter in Reihenfolge. */
const quellen = (html: string): string[] => [...html.matchAll(/data-widget-src="([^"]+)"/g)].map((treffer) => treffer[1] ?? '');

describe.skipIf(!testDatenbankUrl)('Dashboard-Seiten (echte Datenbank)', () => {
  let pool: pg.Pool;
  let app: FastifyInstance;
  let rolle: Rolle;
  let konto: string;

  const holen = (pfad: string) => app.inject({ method: 'GET', url: pfad });
  const senden = (pfad: string, felder: readonly (readonly [string, string])[], kopf: Record<string, string> = HERKUNFT) =>
    app.inject({ method: 'POST', url: pfad, headers: { ...FORMULAR_KOPF, ...kopf }, payload: new URLSearchParams(felder.map(([a, b]) => [a, b])).toString() });

  async function dashboardAnlegen(werte: { besitzer?: string; rolle?: Rolle; titel?: string }): Promise<number> {
    const ergebnis = await pool.query<{ id: string }>(
      'INSERT INTO cockpit.dashboard (titel, besitzer_id, rolle, erstellt_von) VALUES ($1, $2, $3, $4) RETURNING id',
      [werte.titel ?? 'Test', werte.besitzer ?? null, werte.rolle ?? null, werte.besitzer ?? ICH],
    );
    return Number(ergebnis.rows[0]?.id);
  }
  async function widgetAnlegen(dashboardId: number, schluessel: string, position: number): Promise<number> {
    const ergebnis = await pool.query<{ id: string }>(
      `INSERT INTO cockpit.dashboard_widget (dashboard_id, schluessel, position, groesse) VALUES ($1, $2, $3, '1x1') RETURNING id`,
      [dashboardId, schluessel, position],
    );
    return Number(ergebnis.rows[0]?.id);
  }
  async function teilen(dashboardId: number, mit: Rolle): Promise<void> {
    await pool.query('INSERT INTO cockpit.dashboard_teilen (dashboard_id, rolle, geteilt_von) VALUES ($1, $2, $3)', [dashboardId, mit, ICH]);
  }
  async function aktiveWidgets(dashboardId: number): Promise<{ id: number; schluessel: string; groesse: string }[]> {
    const ergebnis = await pool.query<{ id: string; schluessel: string; groesse: string }>(
      'SELECT id, schluessel, groesse FROM cockpit.dashboard_widget WHERE dashboard_id = $1 AND geloescht_am IS NULL ORDER BY position, id',
      [dashboardId],
    );
    return ergebnis.rows.map((zeile) => ({ id: Number(zeile.id), schluessel: zeile.schluessel, groesse: zeile.groesse }));
  }
  async function aufraeumen(): Promise<void> {
    await dashboardsAbraeumen(pool);
    await betreuerZugriffeAbraeumen(pool);
    await pool.query('DELETE FROM cockpit.modul');
  }

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: testDatenbankUrl });
    await pool.query(DASHBOARD_TEST_VIEW);
    for (const id of [ICH, ANDERE]) {
      await pool.query(`INSERT INTO cockpit."user" (id, name, email, "emailVerified", rolle) VALUES ($1, 'Dashboard', $2, true, 'betriebs_admin') ON CONFLICT (id) DO NOTHING`, [id, `${id}@example.org`]);
    }
  });

  afterAll(async () => {
    await aufraeumen();
    await pool.query('DROP VIEW IF EXISTS cockpit.v_modul_dash_test');
    await pool.query('DELETE FROM cockpit."user" WHERE id = ANY($1)', [[ICH, ANDERE]]);
    await pool.end();
  });

  beforeEach(async () => {
    await aufraeumen();
    rolle = 'betreuer';
    konto = ICH;
    const zugangLesen = (): Promise<Zugang> => Promise.resolve({ angemeldet: true, rolle, zweiterFaktorAktiv: true, benutzerId: konto });
    app = buildApp(
      { nodeEnv: 'test' },
      {
        pool,
        jetzt: () => JETZT,
        sitzungLesen: () => Promise.resolve({ sitzungVorhanden: true, zweiterFaktorAktiv: true }),
        zugangLesen,
        logStrom: new Writable({ write: (_t, _k, fertig) => fertig() }),
      },
    );
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  describe('GET / zeigt das Start-Dashboard', () => {
    it('ohne Rollen-Dashboard den Kern-Standard der Rolle: je Widget ein Platzhalter; die Statuskarte nur im Widget „Zustand"', async () => {
      const antwort = await holen('/');
      expect(antwort.statusCode).toBe(200);
      expect(antwort.headers['cache-control']).toBe('no-store');
      expect(quellen(antwort.body)).toEqual(['/widget/kern.freigaben-offen', '/widget/kern.zustand', '/widget/kern.ki-verbrauch', '/widget/kern.agenten-status', '/widget/kern.meldungen-letzte']);
      expect(antwort.body).not.toContain('status-satz');
      expect((await holen('/widget/kern.zustand')).body).toContain('id="widget-kern.zustand-status-satz"');
      expect(antwort.body).toContain('<script type="module" src="/dashboard.js"></script>');
      expect(antwort.body).toMatch(/<noscript><a href="\/widget\/kern\.meldungen-letzte">/);
      expect(antwort.body).toMatch(/class="widget widget-2x1" data-widget-src="\/widget\/kern\.meldungen-letzte"/);
      expect(antwort.body).toContain('class="dashboard-raster"');
      expect(antwort.body).not.toMatch(/\brx-\d/);
      expect(antwort.body).not.toMatch(/\sstyle=/);
    });

    it('ohne „Zustand" auf dem Dashboard steht die Statuskarte oben, einmal', async () => {
      const rollenDashboard = await dashboardAnlegen({ rolle: 'betreuer', titel: 'Betreuung' });
      await widgetAnlegen(rollenDashboard, 'kern.ki-verbrauch', 0);
      const seite = (await holen('/')).body;
      expect(seite.split('id="status-satz"').length - 1).toBe(1);
      expect(seite.indexOf('id="status-satz"')).toBeLessThan(seite.indexOf('data-widget-src'));
    });

    it('für den Betreuer die Übersichten der Betriebsmodule, eine rote Zeile im Widget; ein Fachmodul erst mit Freigabe', async () => {
      await dashboardModulEinfuegen(pool, 'dienste', 'betrieb', 'betreuer');
      await dashboardModulEinfuegen(pool, 'lager', 'fach', 'betreuer');
      await pool.query(`CREATE OR REPLACE VIEW cockpit.v_modul_dash_test AS
        SELECT '1'::text AS id, 'Webserver'::text AS titel, 'rot'::text AS status, now() AS aktualisiert_am, 'Antwortet nicht'::text AS text`);
      try {
        expect(quellen((await holen('/')).body)).toContain('/widget/dienste.uebersicht');
        expect(quellen((await holen('/')).body)).not.toContain('/widget/lager.uebersicht');
        const widget = await holen('/widget/dienste.uebersicht');
        expect(widget.statusCode).toBe(200);
        expect(widget.body).toContain('Webserver');
        expect(widget.body).toContain('pille pille-rot');
        expect((await holen('/widget/lager.uebersicht')).statusCode).toBe(404);
      } finally {
        await pool.query(DASHBOARD_TEST_VIEW);
      }
    });

    it('für den Mitarbeiter nur die Widgets seiner Rolle, mit den Übersichten seiner Module', async () => {
      rolle = 'betrieb_mitarbeiter';
      await dashboardModulEinfuegen(pool, 'lager', 'fach', 'betrieb_mitarbeiter');
      expect(quellen((await holen('/')).body)).toEqual(['/widget/kern.meldungen-letzte', '/widget/lager.uebersicht']);
    });

    it('das Rollen-Dashboard vor dem Kern-Standard, die eigene Startwahl vor beidem', async () => {
      const rollenDashboard = await dashboardAnlegen({ rolle: 'betreuer', titel: 'Betreuung' });
      const rollenWidget = await widgetAnlegen(rollenDashboard, 'kern.ki-verbrauch', 0);
      expect(quellen((await holen('/')).body)).toEqual([`/widget/kern.ki-verbrauch?w=${String(rollenWidget)}`]);

      const eigenes = await dashboardAnlegen({ besitzer: ICH, titel: 'Mein Blick' });
      const eigenesWidget = await widgetAnlegen(eigenes, 'kern.agenten-status', 0);
      const wahl = await senden('/dashboard/start', [['dashboard', String(eigenes)]]);
      expect(wahl.statusCode).toBe(303);
      expect(wahl.headers.location).toBe('/');
      const seite = (await holen('/')).body;
      expect(quellen(seite)).toEqual([`/widget/kern.agenten-status?w=${String(eigenesWidget)}`]);
      expect(seite).toContain('Mein Blick');

      expect((await senden('/dashboard/start', [['dashboard', '']])).statusCode).toBe(303);
      expect(quellen((await holen('/')).body)).toEqual([`/widget/kern.ki-verbrauch?w=${String(rollenWidget)}`]);
      expect((await pool.query('SELECT 1 FROM cockpit.start_dashboard WHERE benutzer_id = $1', [ICH])).rowCount).toBe(2);
    });

    it('der Kern-Standard heißt „Dashboard“, nicht „Übersicht“ (Punkt 95)', async () => {
      const seite = (await holen('/')).body;
      expect(seite).toContain('<h2 id="dashboard-titel">Dashboard</h2>');
      expect(seite).not.toContain('<h2 id="dashboard-titel">Übersicht</h2>');
    });

    it('das Start-Dashboard steht nicht noch einmal neben „Start“ in der Auswahl (Punkt 97)', async () => {
      const rollenDashboard = await dashboardAnlegen({ rolle: 'betreuer', titel: 'Betreuung' });
      await widgetAnlegen(rollenDashboard, 'kern.ki-verbrauch', 0);
      await dashboardAnlegen({ besitzer: ICH, titel: 'Mein Blick' });

      const reiter = [...(await holen('/')).body.matchAll(/class="dashboard-reiter"[^>]*>([^<]*)</g)].map((treffer) => treffer[1]);

      expect(reiter).toEqual(['Start', 'Mein Blick']);
    });

    it('„Zurück zum Standard“ unter Mein Konto nur mit eigener Startwahl, und es führt zurück auf Mein Konto (Punkt 66)', async () => {
      const eigenes = await dashboardAnlegen({ besitzer: ICH, titel: 'Mein Blick' });
      await widgetAnlegen(eigenes, 'kern.agenten-status', 0);
      expect((await holen('/konto')).body).not.toContain('Zurück zum Standard');

      await senden('/dashboard/start', [['dashboard', String(eigenes)]]);
      const konto = (await holen('/konto')).body;
      expect(konto).toContain('Zurück zum Standard');
      expect(konto).toContain('Mein Blick');

      const zurueck = await senden('/dashboard/start', [['dashboard', ''], ['zurueck', '/konto']]);
      expect(zurueck.statusCode).toBe(303);
      expect(zurueck.headers.location).toBe('/konto');
      expect((await holen('/konto')).body).not.toContain('Zurück zum Standard');
      expect((await senden('/dashboard/start', [['dashboard', ''], ['zurueck', 'https://fremd.example']])).headers.location).toBe('/');
    });

    it('eine Startwahl auf ein fremdes Dashboard gibt die neutrale 404 und schreibt nichts', async () => {
      const fremd = await dashboardAnlegen({ besitzer: ANDERE, titel: 'Fremd' });
      expect((await senden('/dashboard/start', [['dashboard', String(fremd)]])).statusCode).toBe(404);
      expect((await pool.query('SELECT 1 FROM cockpit.start_dashboard')).rowCount).toBe(0);
    });
  });

  describe('eigene Dashboards bearbeiten', () => {
    it('anlegen, Widgets hinzufügen (Standardgröße), entfernen: jeweils 303 und danach die Reihenfolge', async () => {
      const neu = await senden('/dashboard', [['titel', 'Mein Dashboard']]);
      expect(neu.statusCode).toBe(303);
      const id = Number(/^\/dashboard\/(\d+)\/bearbeiten$/.exec(neu.headers.location ?? '')?.[1]);
      expect(id).toBeGreaterThan(0);

      for (const schluessel of ['kern.meldungen-letzte', 'kern.agenten-status', 'kern.server-zustand']) {
        const antwort = await senden(`/dashboard/${String(id)}/widget`, [['schluessel', schluessel], ['groesse', '']]);
        expect(antwort.statusCode).toBe(303);
        expect(antwort.headers.location).toBe(`/dashboard/${String(id)}/bearbeiten`);
      }
      const widgets = await aktiveWidgets(id);
      expect(widgets.map((w) => w.schluessel)).toEqual(['kern.meldungen-letzte', 'kern.agenten-status', 'kern.server-zustand']);
      expect(widgets.map((w) => w.groesse)).toEqual(['2x1', '1x1', '1x1']);

      const dritter = widgets[2]?.id ?? 0;
      expect((await senden(`/dashboard/${String(id)}/widget/${String(dritter)}`, [['aktion', 'entfernen']])).statusCode).toBe(303);
      expect((await aktiveWidgets(id)).map((w) => w.schluessel)).toEqual(['kern.meldungen-letzte', 'kern.agenten-status']);
      const markiert = await pool.query<{ geloescht_von: string }>('SELECT geloescht_von FROM cockpit.dashboard_widget WHERE id = $1', [dritter]);
      expect(markiert.rows[0]?.geloescht_von).toBe(ICH);

      const seite = await holen(`/dashboard/${String(id)}`);
      expect(seite.statusCode).toBe(200);
      expect(quellen(seite.body)).toHaveLength(2);
    });

    it('ein Widget, das der Katalog nicht kennt, steht im Bearbeiten-Modus nie mit dem rohen Schlüssel als Titel (Punkt 97)', async () => {
      const id = await dashboardAnlegen({ besitzer: ICH });
      await widgetAnlegen(id, 'kern.gibt-es-nicht', 0);

      const seite = await holen(`/dashboard/${String(id)}/bearbeiten`);

      expect(seite.statusCode).toBe(200);
      expect(seite.body).not.toContain('kern.gibt-es-nicht');
      expect(seite.body).toContain('Widget nicht verfügbar');
    });

    it('mit einem gespeicherten Platz zeigt das Dashboard das Raster für alle Widgets, nach y und x geordnet', async () => {
      const id = await dashboardAnlegen({ besitzer: ICH });
      const unten = await widgetAnlegen(id, 'kern.agenten-status', 0);
      await widgetAnlegen(id, 'kern.ki-verbrauch', 1);
      await pool.query('UPDATE cockpit.dashboard_widget SET x = 0, y = 8, b = 6, h = 4 WHERE id = $1', [unten]);

      const html = (await holen(`/dashboard/${String(id)}`)).body;

      expect(html).toContain('class="dashboard-gitter"');
      expect(html).not.toContain('widget-1x1');
      expect(quellen(html)).toEqual([`/widget/kern.ki-verbrauch?w=${String(unten + 1)}&amp;r=1`, `/widget/kern.agenten-status?w=${String(unten)}&amp;r=1`]);
      expect(html).toMatch(/rx-0 rb-6 ry-8 rh-4/);
    });

    it('ein Dashboard ohne gespeicherten Platz bleibt im alten Modus', async () => {
      const id = await dashboardAnlegen({ besitzer: ICH });
      await widgetAnlegen(id, 'kern.agenten-status', 0);

      const html = (await holen(`/dashboard/${String(id)}`)).body;

      expect(html).toContain('class="dashboard-raster"');
      expect(html).toContain('widget-1x1');
      expect(html).not.toMatch(/\br[xbyh]-\d/);
    });

    it('Anzeige- und Bearbeiten-Seite eines Dashboards tragen kein style-Attribut (CSP)', async () => {
      const id = await dashboardAnlegen({ besitzer: ICH });
      await widgetAnlegen(id, 'kern.agenten-status', 0);

      expect((await holen(`/dashboard/${String(id)}`)).body).not.toMatch(/\sstyle=/);
      expect((await holen(`/dashboard/${String(id)}/bearbeiten`)).body).not.toMatch(/\sstyle=/);
    });

    it('höchstens 30 Widgets je Dashboard: das 31. gibt 422 mit Hinweis und schreibt nichts (Punkt 67)', async () => {
      const id = await dashboardAnlegen({ besitzer: ICH });
      for (let position = 0; position < WIDGETS_JE_DASHBOARD; position += 1) {
        await widgetAnlegen(id, 'kern.agenten-status', position);
      }

      const antwort = await senden(`/dashboard/${String(id)}/widget`, [['schluessel', 'kern.agenten-status'], ['groesse', '1x1']]);

      expect(antwort.statusCode).toBe(422);
      expect(antwort.body).toContain('höchstens 30 Widgets');
      expect(await aktiveWidgets(id)).toHaveLength(WIDGETS_JE_DASHBOARD);
    });

    it('höchstens 20 eigene Dashboards je Konto: das 21. gibt 422 mit Hinweis und schreibt nichts, ein fremdes zählt nicht (Punkt 67)', async () => {
      await dashboardAnlegen({ besitzer: ANDERE });
      for (let nummer = 0; nummer < EIGENE_DASHBOARDS_JE_KONTO; nummer += 1) {
        await dashboardAnlegen({ besitzer: ICH, titel: `Eigenes ${String(nummer)}` });
      }

      const antwort = await senden('/dashboard', [['titel', 'Noch eins']]);

      expect(antwort.statusCode).toBe(422);
      expect(antwort.body).toContain('höchstens 20 eigene Dashboards');
      expect((await pool.query('SELECT 1 FROM cockpit.dashboard WHERE besitzer_id = $1', [ICH])).rowCount).toBe(EIGENE_DASHBOARDS_JE_KONTO);
    });

    it('ein unbekannter Widget-Schlüssel oder ein leerer Titel geben 422 und schreiben nichts', async () => {
      const id = await dashboardAnlegen({ besitzer: ICH });
      expect((await senden(`/dashboard/${String(id)}/widget`, [['schluessel', 'kern.gibt-es-nicht'], ['groesse', '1x1']])).statusCode).toBe(422);
      expect((await senden('/dashboard', [['titel', '   ']])).statusCode).toBe(422);
      expect(await aktiveWidgets(id)).toEqual([]);
      expect((await pool.query('SELECT 1 FROM cockpit.dashboard')).rowCount).toBe(1);
    });

    it('eine unbekannte Aktion gibt 422; „einstellen" wird angenommen und ändert nichts', async () => {
      const id = await dashboardAnlegen({ besitzer: ICH });
      const widget = await widgetAnlegen(id, 'kern.agenten-status', 0);
      expect((await senden(`/dashboard/${String(id)}/widget/${String(widget)}`, [['aktion', 'sprengen']])).statusCode).toBe(422);
      expect((await senden(`/dashboard/${String(id)}/widget/${String(widget)}`, [['aktion', 'einstellen'], ['farbe', 'rot']])).statusCode).toBe(303);
      const zeile = await pool.query<{ einstellungen: unknown }>('SELECT einstellungen FROM cockpit.dashboard_widget WHERE id = $1', [widget]);
      expect(zeile.rows[0]?.einstellungen).toEqual({});
    });

    it('ein fremdes eigenes Dashboard: Seite, Bearbeiten und jede Änderung geben die neutrale 404', async () => {
      const fremd = await dashboardAnlegen({ besitzer: ANDERE, titel: 'Fremd' });
      const widget = await widgetAnlegen(fremd, 'kern.agenten-status', 0);
      expect((await holen(`/dashboard/${String(fremd)}`)).statusCode).toBe(404);
      expect((await holen(`/dashboard/${String(fremd)}/bearbeiten`)).statusCode).toBe(404);
      expect((await senden(`/dashboard/${String(fremd)}/widget`, [['schluessel', 'kern.ki-verbrauch']])).statusCode).toBe(404);
      expect((await senden(`/dashboard/${String(fremd)}/widget/${String(widget)}`, [['aktion', 'entfernen']])).statusCode).toBe(404);
      expect((await senden(`/dashboard/${String(fremd)}/teilen`, [['rollen[]', 'betreuer']])).statusCode).toBe(404);
      expect((await senden(`/dashboard/${String(fremd)}/entfernen`, [])).statusCode).toBe(404);
      expect((await holen('/dashboard/abc')).statusCode).toBe(404);
      expect(await aktiveWidgets(fremd)).toHaveLength(1);
    });

    it('ein Widget eines anderen Dashboards gibt die neutrale 404', async () => {
      const meins = await dashboardAnlegen({ besitzer: ICH });
      const anderes = await dashboardAnlegen({ besitzer: ICH, titel: 'Zwei' });
      const widget = await widgetAnlegen(anderes, 'kern.agenten-status', 0);
      expect((await senden(`/dashboard/${String(meins)}/widget/${String(widget)}`, [['aktion', 'entfernen']])).statusCode).toBe(404);
    });

    it('ohne Herkunft: 403 und nichts geschrieben', async () => {
      const id = await dashboardAnlegen({ besitzer: ICH });
      expect((await senden(`/dashboard/${String(id)}/widget`, [['schluessel', 'kern.agenten-status']], {})).statusCode).toBe(403);
      expect((await senden('/dashboard', [['titel', 'X']], {})).statusCode).toBe(403);
      expect(await aktiveWidgets(id)).toEqual([]);
    });

    it('teilen nur mit Rollen: die Auswahl ersetzt die bisherige, eine unbekannte Rolle gibt 422', async () => {
      const id = await dashboardAnlegen({ besitzer: ICH });
      expect((await senden(`/dashboard/${String(id)}/teilen`, [['rollen[]', 'betrieb_mitarbeiter'], ['rollen[]', 'betriebs_admin']])).statusCode).toBe(303);
      expect((await senden(`/dashboard/${String(id)}/teilen`, [['rollen[]', 'betrieb_mitarbeiter']])).statusCode).toBe(303);
      const aktiv = await pool.query<{ rolle: string }>('SELECT rolle FROM cockpit.dashboard_teilen WHERE dashboard_id = $1 AND geloescht_am IS NULL', [id]);
      expect(aktiv.rows.map((zeile) => zeile.rolle)).toEqual(['betrieb_mitarbeiter']);
      expect((await pool.query('SELECT 1 FROM cockpit.dashboard_teilen WHERE dashboard_id = $1 AND geloescht_von = $2', [id, ICH])).rowCount).toBe(1);
      expect((await senden(`/dashboard/${String(id)}/teilen`, [['rollen[]', 'kunde']])).statusCode).toBe(422);
    });

    it('entfernen markiert das Dashboard; danach gibt seine Seite die neutrale 404', async () => {
      const id = await dashboardAnlegen({ besitzer: ICH });
      const antwort = await senden(`/dashboard/${String(id)}/entfernen`, []);
      expect(antwort.statusCode).toBe(303);
      expect(antwort.headers.location).toBe('/');
      const zeile = await pool.query<{ geloescht_von: string }>('SELECT geloescht_von FROM cockpit.dashboard WHERE id = $1', [id]);
      expect(zeile.rows[0]?.geloescht_von).toBe(ICH);
      expect((await holen(`/dashboard/${String(id)}`)).statusCode).toBe(404);
    });

    it('entfernen eines Rollen-Dashboards führt zurück in die Verwaltung der Dashboards', async () => {
      const id = await dashboardAnlegen({ rolle: 'betrieb_mitarbeiter', titel: 'Team' });
      const antwort = await senden(`/dashboard/${String(id)}/entfernen`, []);
      expect(antwort.statusCode).toBe(303);
      expect(antwort.headers.location).toBe('/verwaltung/system/dashboards');
    });
  });

  describe('Rückfrage vor dem Entfernen (COPI-280)', () => {
    const aktiv = async (id: number) => (await pool.query('SELECT 1 FROM cockpit.dashboard WHERE id = $1 AND geloescht_am IS NULL', [id])).rowCount === 1;

    it('GET zeigt Frage, Folge und Abbrechen und ändert nichts', async () => {
      const id = await dashboardAnlegen({ besitzer: ICH, titel: 'Meins' });
      const antwort = await holen(`/dashboard/${String(id)}/entfernen`);
      expect(antwort.statusCode).toBe(200);
      expect(antwort.headers['cache-control']).toBe('no-store');
      expect(antwort.body).toContain('„Meins“ entfernen?');
      expect(antwort.body).toContain('Das Dashboard verschwindet, auch bei allen, mit denen Sie es geteilt haben.');
      expect(antwort.body).toContain('Das lässt sich nicht rückgängig machen.');
      expect(antwort.body).not.toContain('mit dem Standard');
      expect(antwort.body).toContain(`<form method="post" action="/dashboard/${String(id)}/entfernen"`);
      expect(antwort.body).toContain('knopf-gefahr');
      expect(antwort.body).toContain(`<a href="/dashboard/${String(id)}/bearbeiten" class="knopf knopf-sekundaer">Abbrechen</a>`);
      expect(await aktiv(id)).toBe(true);
    });

    it('nennt beim Rollen-Dashboard den Rückfall auf den Standard', async () => {
      const id = await dashboardAnlegen({ rolle: 'betrieb_mitarbeiter', titel: 'Team' });
      const seite = (await holen(`/dashboard/${String(id)}/entfernen`)).body;
      expect(seite).toContain('Die Rolle startet danach wieder mit dem Standard.');
      expect(seite).not.toContain('geteilt haben');
    });

    it('die Bearbeiten-Seite verlinkt nur auf die Rückfrage', async () => {
      const id = await dashboardAnlegen({ besitzer: ICH });
      const seite = (await holen(`/dashboard/${String(id)}/bearbeiten`)).body;
      expect(seite).toContain(`href="/dashboard/${String(id)}/entfernen"`);
      expect(seite).not.toContain(`action="/dashboard/${String(id)}/entfernen"`);
    });

    it('ohne Recht, unbekannt oder schon entfernt: neutrale 404, auch beim Bestätigen', async () => {
      const fremd = await dashboardAnlegen({ besitzer: ANDERE });
      expect((await holen(`/dashboard/${String(fremd)}/entfernen`)).statusCode).toBe(404);
      expect((await holen('/dashboard/abc/entfernen')).statusCode).toBe(404);
      const id = await dashboardAnlegen({ besitzer: ICH });
      expect((await holen(`/dashboard/${String(id)}/entfernen`)).statusCode).toBe(200);
      await senden(`/dashboard/${String(id)}/entfernen`, []);
      expect((await holen(`/dashboard/${String(id)}/entfernen`)).statusCode).toBe(404);
      expect((await senden(`/dashboard/${String(id)}/entfernen`, [])).statusCode).toBe(404);
    });

    it('zeigt einen Titel mit HTML als Text', async () => {
      const id = await dashboardAnlegen({ besitzer: ICH, titel: '<script>x</script>' });
      const seite = (await holen(`/dashboard/${String(id)}/entfernen`)).body;
      expect(seite).toContain('&lt;script&gt;x&lt;/script&gt;');
      expect(seite).not.toContain('<script>x');
    });
  });

  describe('geteilte und Rollen-Dashboards', () => {
    it('ein mit dem Mitarbeiter geteiltes Dashboard zeigt ihm „Server-Zustand" nicht, auch nicht im HTML (Review Focus 1)', async () => {
      const id = await dashboardAnlegen({ besitzer: ICH, titel: 'Geteilt' });
      await widgetAnlegen(id, 'kern.server-zustand', 0);
      const meldungen = await widgetAnlegen(id, 'kern.meldungen-letzte', 1);
      await teilen(id, 'betrieb_mitarbeiter');
      rolle = 'betrieb_mitarbeiter';
      konto = ANDERE;
      const antwort = await holen(`/dashboard/${String(id)}`);
      expect(antwort.statusCode).toBe(200);
      expect(quellen(antwort.body)).toEqual([`/widget/kern.meldungen-letzte?w=${String(meldungen)}`]);
      expect(antwort.body).not.toContain('server-zustand');
      expect(antwort.body).not.toContain('Server-Zustand');
      expect((await holen(`/dashboard/${String(id)}/bearbeiten`)).statusCode).toBe(404);
    });

    it('ein mit dem Betreuer geteiltes Dashboard zeigt ihm ein Fachmodul-Widget ohne Freigabe nicht: Seite, Katalog und Route', async () => {
      await dashboardModulEinfuegen(pool, 'lager', 'fach', 'betriebs_admin');
      const id = await dashboardAnlegen({ besitzer: ANDERE, titel: 'Vom Kunden' });
      const lager = await widgetAnlegen(id, 'lager.uebersicht', 0);
      const agenten = await widgetAnlegen(id, 'kern.agenten-status', 1);
      await teilen(id, 'betreuer');
      const eigenes = await dashboardAnlegen({ besitzer: ICH, titel: 'Mein Blick' });

      const seite = await holen(`/dashboard/${String(id)}`);
      expect(seite.statusCode).toBe(200);
      expect(quellen(seite.body)).toEqual([`/widget/kern.agenten-status?w=${String(agenten)}`]);
      expect(seite.body).not.toContain('lager');
      expect((await holen(`/dashboard/${String(eigenes)}/bearbeiten`)).body).not.toContain('value="lager.uebersicht"');
      expect((await holen(`/widget/lager.uebersicht?w=${String(lager)}`)).statusCode).toBe(404);
      expect((await holen('/widget/lager.uebersicht')).statusCode).toBe(404);

      await betreuerDarf(pool, 'lager', 'lesen');
      expect(quellen((await holen(`/dashboard/${String(id)}`)).body)).toContain(`/widget/lager.uebersicht?w=${String(lager)}`);
      expect((await holen(`/dashboard/${String(eigenes)}/bearbeiten`)).body).toContain('value="lager.uebersicht"');
      expect((await holen(`/widget/lager.uebersicht?w=${String(lager)}`)).statusCode).toBe(200);
    });

    it('ein Rollen-Dashboard bearbeiten ohne erscheinungsbild_aendern gibt die neutrale 404; ansehen darf die Rolle es', async () => {
      const id = await dashboardAnlegen({ rolle: 'betrieb_mitarbeiter', titel: 'Team' });
      rolle = 'betrieb_mitarbeiter';
      expect((await holen(`/dashboard/${String(id)}`)).statusCode).toBe(200);
      expect((await holen(`/dashboard/${String(id)}/bearbeiten`)).statusCode).toBe(404);
      expect((await senden(`/dashboard/${String(id)}/widget`, [['schluessel', 'kern.meldungen-letzte']])).statusCode).toBe(404);
      expect(await aktiveWidgets(id)).toEqual([]);
    });

    it('der Bearbeiten-Katalog eines Mitarbeiter-Rollen-Dashboards hat kein „Server-Zustand"; hinzufügen gibt 422', async () => {
      const id = await dashboardAnlegen({ rolle: 'betrieb_mitarbeiter', titel: 'Team' });
      const seite = await holen(`/dashboard/${String(id)}/bearbeiten`);
      expect(seite.statusCode).toBe(200);
      expect(seite.body).toContain('value="kern.meldungen-letzte"');
      expect(seite.body).not.toContain('value="kern.server-zustand"');
      expect((await senden(`/dashboard/${String(id)}/widget`, [['schluessel', 'kern.server-zustand']])).statusCode).toBe(422);
      expect((await senden(`/dashboard/${String(id)}/widget`, [['schluessel', 'kern.meldungen-letzte']])).statusCode).toBe(303);
    });

    it('der Katalog eines geteilten eigenen Dashboards ist der Schnitt aus eigenem und dem der Rollen', async () => {
      const id = await dashboardAnlegen({ besitzer: ICH });
      const vorher = (await holen(`/dashboard/${String(id)}/bearbeiten`)).body;
      expect(vorher).toContain('value="kern.server-zustand"');
      await teilen(id, 'betrieb_mitarbeiter');
      const nachher = (await holen(`/dashboard/${String(id)}/bearbeiten`)).body;
      expect(nachher).not.toContain('value="kern.server-zustand"');
      expect(nachher).toContain('value="kern.agenten-status"');
    });

    it('ein Widget eines deaktivierten Moduls fehlt still, der Rest lädt (Review Focus 3)', async () => {
      await dashboardModulEinfuegen(pool, 'lager', 'betrieb', 'betriebs_admin');
      const id = await dashboardAnlegen({ besitzer: ICH });
      await widgetAnlegen(id, 'lager.uebersicht', 0);
      await widgetAnlegen(id, 'kern.agenten-status', 1);
      await pool.query('UPDATE cockpit.modul SET aktiv = false, aktiv_seit = NULL');
      const antwort = await holen(`/dashboard/${String(id)}`);
      expect(antwort.statusCode).toBe(200);
      expect(quellen(antwort.body).map((quelle) => quelle.split('?')[0])).toEqual(['/widget/kern.agenten-status']);
    });
  });

  describe('Verwaltung → System → Dashboards', () => {
    it('legt das Rollen-Dashboard als Kopie des Kern-Standards an; die Rolle startet damit', async () => {
      rolle = 'betriebs_admin';
      const seite = await holen('/verwaltung/system/dashboards');
      expect(seite.statusCode).toBe(200);
      expect(seite.body).toContain('Mitarbeiter');

      const antwort = await senden('/verwaltung/system/dashboards', [['rolle', 'betrieb_mitarbeiter']]);
      expect(antwort.statusCode).toBe(303);
      const zeile = await pool.query<{ id: string; erstellt_von: string }>("SELECT id, erstellt_von FROM cockpit.dashboard WHERE rolle = 'betrieb_mitarbeiter' AND geloescht_am IS NULL");
      expect(zeile.rows[0]?.erstellt_von).toBe(ICH);
      const id = Number(zeile.rows[0]?.id);
      expect(antwort.headers.location).toBe(`/dashboard/${String(id)}/bearbeiten`);
      expect((await aktiveWidgets(id)).map((w) => `${w.schluessel} ${w.groesse}`)).toEqual(['kern.meldungen-letzte 2x1']);

      expect((await senden('/verwaltung/system/dashboards', [['rolle', 'betrieb_mitarbeiter']])).statusCode).toBe(422);
      expect((await senden('/verwaltung/system/dashboards', [['rolle', 'kunde']])).statusCode).toBe(422);

      rolle = 'betrieb_mitarbeiter';
      konto = ANDERE;
      const start = await holen('/');
      expect(quellen(start.body)).toEqual([`/widget/kern.meldungen-letzte?w=${String((await aktiveWidgets(id))[0]?.id)}`]);
    });

    it('legen zwei Betreuer dasselbe Rollen-Dashboard zugleich an, gibt der zweite 422 statt 500 (Punkt 51)', async () => {
      rolle = 'betriebs_admin';
      await dashboardAnlegen({ rolle: 'betrieb_mitarbeiter', titel: 'Schneller war der andere' });
      // Der zweite hat vor dem Anlegen noch „keins“ gelesen: die Prüfung geht ins Leere, der Unique-Index (23505) hält die Regel.
      vi.mocked(rollenDashboardsLesen).mockResolvedValueOnce([]);

      const antwort = await senden('/verwaltung/system/dashboards', [['rolle', 'betrieb_mitarbeiter']]);

      expect(antwort.statusCode).toBe(422);
      expect(antwort.body).toContain('gibt es schon ein Dashboard');
      expect((await pool.query("SELECT 1 FROM cockpit.dashboard WHERE rolle = 'betrieb_mitarbeiter' AND geloescht_am IS NULL")).rowCount).toBe(1);
    });

    it('das Rollen-Dashboard einer anderen Rolle führt aus dem Bearbeiten zurück in die Verwaltung, nie in eine 404', async () => {
      rolle = 'betriebs_admin';
      const angelegt = await senden('/verwaltung/system/dashboards', [['rolle', 'betrieb_mitarbeiter']]);
      const bearbeiten = angelegt.headers.location ?? '';
      const id = /^\/dashboard\/(\d+)\/bearbeiten$/.exec(bearbeiten)?.[1] ?? '';
      const seite = await holen(bearbeiten);
      expect(seite.statusCode).toBe(200);
      expect(seite.body).toContain('<a href="/verwaltung/system/dashboards" class="knopf knopf-sekundaer">Abbrechen</a>');
      expect(seite.body).not.toContain(`href="/dashboard/${id}"`);

      const widget = (await aktiveWidgets(Number(id)))[0]?.id ?? 0;
      for (const [pfad, felder] of [
        [`/dashboard/${id}/widget`, [['schluessel', 'kern.agenten-status']]],
        [`/dashboard/${id}/widget/${String(widget)}/platz`, [['spalte', '1'], ['zeile', '2'], ['breite', '8'], ['hoehe', '4']]],
        [`/dashboard/${id}/anordnung`, [['anordnung', '']]],
      ] as const) {
        const antwort = await senden(pfad, felder);
        expect(antwort.statusCode).toBe(303);
        expect((await holen(antwort.headers.location ?? '')).statusCode).toBe(200);
      }
      // Jeder Link der Seite auf ein Dashboard oder die Dashboard-Verwaltung führt auf eine Seite (`/verwaltung` selbst kommt mit Task 8).
      for (const ziel of [...seite.body.matchAll(/href="(\/(?:dashboard\/|verwaltung\/system\/dashboards)[^"]*)"/g)].map((treffer) => treffer[1] ?? '')) {
        expect((await holen(ziel)).statusCode, ziel).toBe(200);
      }
    });

    it('ohne erscheinungsbild_aendern: Seite und Anlegen geben die neutrale 404', async () => {
      rolle = 'betrieb_mitarbeiter';
      expect((await holen('/verwaltung/system/dashboards')).statusCode).toBe(404);
      expect((await senden('/verwaltung/system/dashboards', [['rolle', 'betrieb_mitarbeiter']])).statusCode).toBe(404);
      expect((await pool.query('SELECT 1 FROM cockpit.dashboard')).rowCount).toBe(0);
    });
  });
});
