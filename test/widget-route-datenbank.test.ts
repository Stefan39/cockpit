/**
 * `GET /widget/:schluessel` (COPI-259) gegen eine echte PostgreSQL: nur Schlüssel aus dem Widget-Katalog des Zugangs,
 * mit `w` nur Widgets sichtbarer Dashboards, sonst die neutrale 404 ohne Daten; ein Fehler beim Lesen gibt 200 mit
 * Fehlerzustand und eine Warnung im Log. Jedes Kern-Widget rendert mit Daten wie in der Demo. Läuft nur mit
 * `TEST_DATABASE_URL`.
 */
import type { FastifyInstance } from 'fastify';
import { Writable } from 'node:stream';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Rolle, Zugang } from '../src/auth/berechtigung.js';
import { KERN_MANIFEST } from '../src/module/manifest/kern.js';
import { jobAnlegen } from '../src/pipeline/queue.js';
import { repoConfigPruefen, repoConfigSpeichern } from '../src/pipeline/repo-config.js';
import { buildApp } from '../src/server/app.js';
import { inventarErsetzen } from '../src/status/agenten-speicher.js';
import { befundMelden } from '../src/status/befund-speicher.js';
import { betreuerDarf, betreuerZugriffeAbraeumen, DASHBOARD_TEST_VIEW, dashboardModulEinfuegen, dashboardsAbraeumen } from './hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

const ICH = 'widget-route-ich';
const ANDERE = 'widget-route-andere';
const JETZT = new Date('2026-12-15T09:00:00.000Z');
const REPO = 'Stefan39/cockpit';

const PIPELINE_TABELLEN = 'cockpit.pipeline_usage, cockpit.pipeline_job_event, cockpit.pipeline_job, cockpit.pipeline_provider_state, cockpit.pipeline_repo_config';

describe.skipIf(!testDatenbankUrl)('GET /widget/:schluessel (echte Datenbank)', () => {
  let pool: pg.Pool;
  let app: FastifyInstance;
  let rolle: Rolle;
  let log: string;

  const holen = (pfad: string) => app.inject({ method: 'GET', url: pfad });

  async function dashboard(besitzer: string): Promise<number> {
    const ergebnis = await pool.query<{ id: string }>(`INSERT INTO cockpit.dashboard (titel, besitzer_id, erstellt_von) VALUES ('Privat', $1, $1) RETURNING id`, [besitzer]);
    return Number(ergebnis.rows[0]?.id);
  }
  async function widget(dashboardId: number, schluessel: string): Promise<number> {
    const ergebnis = await pool.query<{ id: string }>(`INSERT INTO cockpit.dashboard_widget (dashboard_id, schluessel, position, groesse) VALUES ($1, $2, 0, '2x1') RETURNING id`, [dashboardId, schluessel]);
    return Number(ergebnis.rows[0]?.id);
  }

  async function aufraeumen(): Promise<void> {
    await dashboardsAbraeumen(pool);
    await betreuerZugriffeAbraeumen(pool);
    await pool.query('DELETE FROM cockpit.modul');
    await pool.query('DELETE FROM cockpit.befund');
    await pool.query('DELETE FROM cockpit.wache');
    await pool.query('DELETE FROM cockpit.agent');
    await pool.query('DELETE FROM cockpit.verbrauch_tag');
    await pool.query(`TRUNCATE ${PIPELINE_TABELLEN}`);
  }

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: testDatenbankUrl });
    await pool.query(DASHBOARD_TEST_VIEW);
    await pool.query(`CREATE OR REPLACE VIEW cockpit.v_modul_dash_zahlen AS
      SELECT 'Offene Aufträge'::text AS titel, 42::numeric AS wert, 'Stück'::text AS einheit, 'seit Montag'::text AS hinweis, now() AS stand`);
    await pool.query(`CREATE OR REPLACE VIEW cockpit.v_modul_dash_kaputt AS
      SELECT 'Kaputte Zahl'::text AS titel, (1 / (SELECT count(*) FROM cockpit.modul WHERE kennung = 'gibt-es-nicht'))::numeric AS wert,
             ''::text AS einheit, ''::text AS hinweis, now() AS stand`);
    for (const id of [ICH, ANDERE]) {
      await pool.query(`INSERT INTO cockpit."user" (id, name, email, "emailVerified", rolle) VALUES ($1, 'Widget', $2, true, 'betriebs_admin') ON CONFLICT (id) DO NOTHING`, [id, `${id}@example.org`]);
    }
  });

  afterAll(async () => {
    await aufraeumen();
    await pool.query('DROP VIEW IF EXISTS cockpit.v_modul_dash_test, cockpit.v_modul_dash_zahlen, cockpit.v_modul_dash_kaputt');
    await pool.query('DELETE FROM cockpit."user" WHERE id = ANY($1)', [[ICH, ANDERE]]);
    await pool.end();
  });

  beforeEach(async () => {
    await aufraeumen();
    rolle = 'betreuer';
    log = '';
    const zugangLesen = (): Promise<Zugang> => Promise.resolve({ angemeldet: true, rolle, zweiterFaktorAktiv: true, benutzerId: ICH });
    app = buildApp(
      { nodeEnv: 'test' },
      {
        pool,
        jetzt: () => JETZT,
        sitzungLesen: () => Promise.resolve({ sitzungVorhanden: true, zweiterFaktorAktiv: true }),
        zugangLesen,
        logStrom: new Writable({
          write: (teil: Buffer, _kodierung, fertig) => {
            log += teil.toString();
            fertig();
          },
        }),
      },
    );
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  it('ein Kern-Widget ohne Recht gibt die neutrale 404 ohne Daten', async () => {
    rolle = 'betrieb_mitarbeiter';
    await befundMelden(pool, { wache: 'server', status: 'rot', textIntern: 'Platte voll', kundensichtbar: false, taktSekunden: 300, quelle: 'admin-agent', jetzt: JETZT });
    const antwort = await holen('/widget/kern.server-zustand');
    expect(antwort.statusCode).toBe(404);
    expect(antwort.body).not.toContain('Platte voll');
    expect(antwort.body).not.toContain('data-widget');
  });

  it('ein unbekannter Schlüssel gibt dieselbe neutrale 404', async () => {
    const unbekannt = await holen('/widget/kern.gibt-es-nicht');
    const ohneRecht = await holen('/widget/lager.uebersicht');
    expect(unbekannt.statusCode).toBe(404);
    expect(ohneRecht.statusCode).toBe(404);
    expect(unbekannt.body).toBe(ohneRecht.body);
  });

  it('zeigt in einem Manifest-Widget ISO-Text und date-Spalte als TT.MM.JJJJ, einen Zeitpunkt wie bisher (COPI-280)', async () => {
    await pool.query(`CREATE OR REPLACE VIEW cockpit.v_modul_dash_datum AS
      SELECT '2026-12-30'::text AS titel, date '2027-01-05' AS wert, ''::text AS einheit, 'Az. 2026-12-30'::text AS hinweis, timestamptz '2026-12-15 08:15:00+01' AS stand`);
    try {
      await dashboardModulEinfuegen(pool, 'technik', 'betrieb', 'betreuer', 'v_modul_dash_datum');

      const html = (await holen('/widget/technik.zahlen')).body;

      for (const erwartet of ['30.12.2026', '05.01.2027', 'Az. 2026-12-30', '15.12.26, 08:15']) {
        expect(html).toContain(erwartet);
      }
      expect(html).not.toContain('>2026-12-30');
    } finally {
      await pool.query('DROP VIEW cockpit.v_modul_dash_datum');
    }
  });

  it('ein Fachmodul-Widget: 404 für den Betreuer ohne Freigabe, 200 mit „lesen"', async () => {
    await dashboardModulEinfuegen(pool, 'lager', 'fach', 'betriebs_admin');
    const ohne = await holen('/widget/lager.uebersicht');
    expect(ohne.statusCode).toBe(404);
    expect(ohne.body).not.toContain('Kühlhaus');

    await betreuerDarf(pool, 'lager', 'lesen');
    const mit = await holen('/widget/lager.uebersicht');
    expect(mit.statusCode).toBe(200);
    expect(mit.headers['cache-control']).toBe('no-store');
    expect(mit.body).toContain('data-widget="lager.uebersicht"');
    expect(mit.body).toContain('Übersicht lager');
    expect(mit.body).toContain('Kühlhaus');
    expect(mit.body).not.toContain('<html');
  });

  it('mit w: nur ein Widget eines sichtbaren Dashboards mit demselben Schlüssel', async () => {
    const fremd = await widget(await dashboard(ANDERE), 'kern.meldungen-letzte');
    const eigenes = await widget(await dashboard(ICH), 'kern.meldungen-letzte');

    expect((await holen(`/widget/kern.meldungen-letzte?w=${String(fremd)}`)).statusCode).toBe(404);
    expect((await holen(`/widget/kern.ki-verbrauch?w=${String(eigenes)}`)).statusCode).toBe(404);
    expect((await holen('/widget/kern.meldungen-letzte?w=abc')).statusCode).toBe(404);
    const antwort = await holen(`/widget/kern.meldungen-letzte?w=${String(eigenes)}`);
    expect(antwort.statusCode).toBe(200);
    expect(antwort.body).toContain(`data-widget-id="${String(eigenes)}"`);
    expect(antwort.body).toContain('data-groesse="2x1"');
    expect(antwort.body).not.toContain('tabindex');
    expect((await holen(`/widget/kern.meldungen-letzte?w=${String(eigenes)}&r=1`)).body).toContain('tabindex="0" role="region"');
  });

  it('ein Manifest-Widget liest seine View; scheitert die Abfrage: 200 mit Fehlerzustand und Warnung im Log', async () => {
    await dashboardModulEinfuegen(pool, 'zahlen', 'betrieb', 'betriebs_admin', 'v_modul_dash_zahlen');
    await dashboardModulEinfuegen(pool, 'kaputt', 'betrieb', 'betriebs_admin', 'v_modul_dash_kaputt');

    const gut = await holen('/widget/zahlen.zahlen');
    expect(gut.statusCode).toBe(200);
    expect(gut.body).toContain('Offene Aufträge');
    expect(gut.body).toContain('42');
    expect(gut.body).toContain('Stück');
    expect(gut.body).not.toContain('data-widget-fehler');

    const schlecht = await holen('/widget/kaputt.zahlen');
    expect(schlecht.statusCode).toBe(200);
    expect(schlecht.body).toContain('data-widget-fehler');
    expect(schlecht.body).not.toContain('Kaputte Zahl');
    expect(schlecht.body).not.toContain('division');
    expect(log).toMatch(/"level":40[^\n]*kaputt\.zahlen/);
  });

  it('jedes Kern-Widget rendert für den Betreuer mit Daten wie in der Demo', async () => {
    await befundMelden(pool, { wache: 'server', status: 'gelb', textIntern: 'Platte zu 85 % voll', kundensichtbar: false, taktSekunden: 300, quelle: 'admin-agent', anzeigename: 'Server', jetzt: JETZT });
    await inventarErsetzen(pool, [{ kennung: 'agent-rechnung', rolle: 'Rechnungs-Agent', version: '1.2.0', grenzen: { 'Betrag je Rechnung': 5000 }, zeitplan: [] }], JETZT);
    await pool.query(
      `INSERT INTO cockpit.verbrauch_tag (tag, modell, quelle, qualitaet, waehrung, einsaetze, tokens_eingabe, tokens_ausgabe, tokens_cache_schreiben_5m, tokens_cache_schreiben_1h, tokens_cache_lesen, kosten)
       VALUES ('2026-12-15', 'modell-a', 'claude-code', 'gemessen', 'EUR', 3, 10, 10, 0, 0, 0, 1.5),
              ('2026-12-12', 'modell-a', 'claude-code', 'gemessen', 'EUR', 2, 10, 10, 0, 0, 0, 2.25),
              ('2026-12-01', 'modell-a', 'claude-code', 'gemessen', 'EUR', 9, 10, 10, 0, 0, 0, 99)`,
    );
    const config = repoConfigPruefen(`repo: ${REPO}\nquelle: github\n`);
    if (!config.ok) {
      throw new Error(config.grund);
    }
    await repoConfigSpeichern(pool, config.wert, JETZT);
    const job = await jobAnlegen(pool, { ticketKey: 'COPI-259', repo: REPO, kind: 'implement', payload: { titel: 'Dashboards bauen' } }, JETZT);
    if (job.art !== 'angelegt') {
      throw new Error(job.art);
    }
    await pool.query("INSERT INTO cockpit.pipeline_job_event (job_id, runner, ts, type, data) VALUES ($1, 'mini-pc', $2, 'merge.approval_requested', $3)", [job.job.id, JETZT, { pr: 4711 }]);

    const erwartet: Readonly<Record<string, readonly string[]>> = {
      'freigaben-offen': ['Offene Freigaben', 'COPI-259 · Dashboards bauen', 'PR #4711'],
      'meldungen-letzte': ['Letzte Meldungen', 'Platte zu 85 % voll'],
      'ki-verbrauch': ['KI-Verbrauch', 'Heute', '1,50\u00a0€', '3 Einsätze', 'Letzte 7 Tage', '3,75\u00a0€', '5 Einsätze'],
      'agenten-status': ['Agenten-Status', 'Rechnungs-Agent', 'agent-rechnung', 'href="/agenten"'],
      'server-zustand': ['Server-Zustand', 'Platte zu 85 % voll', 'Server'],
      zustand: ['Zustand', 'Server', 'Achtung', 'id="widget-kern.zustand-status-satz"'],
      woche: ['Letzte 7 Tage', 'Noch keine Verlaufsdaten'],
    };
    expect(Object.keys(erwartet).sort()).toEqual(KERN_MANIFEST.widgets.map((w) => w.kennung).sort());
    for (const [kennung, texte] of Object.entries(erwartet)) {
      const antwort = await holen(`/widget/kern.${kennung}`);
      expect(antwort.statusCode, kennung).toBe(200);
      expect(antwort.body, kennung).not.toContain('data-widget-fehler');
      for (const text of texte) {
        expect(antwort.body, `${kennung}: ${text}`).toContain(text);
      }
    }
  });

  it('Zustand und Woche (Punkt 48/57) zeigen mit einem Modul Statuszeile, Verfügbarkeitsband, Wachen und den Verlauf der Modulkarten', async () => {
    await dashboardModulEinfuegen(pool, 'dienste', 'betrieb', 'betreuer');
    await befundMelden(pool, { wache: 'server', status: 'rot', textIntern: 'Platte voll', kundensichtbar: false, taktSekunden: 300, quelle: 'admin-agent', anzeigename: 'Server', jetzt: JETZT });

    const zustand = (await holen('/widget/kern.zustand')).body;
    expect(zustand).toContain('class="statuszeile statuszeile-gelb"');
    expect(zustand).toContain('Kühlhaus');
    expect(zustand).toContain('Verfügbarkeit, letzte 24 Stunden');
    expect(zustand).toContain('class="band band-duenn"');
    expect(zustand).toContain('Platte voll');
    // Der Rahmen hat eine Spalte mit `minmax(0, 1fr)`: ohne sie weitet eine Zeile ohne Umbruch (Statuszeile) das Widget über die Zelle.
    expect(zustand).toContain('grid-cols-[minmax(0,1fr)]');
    // Die Statuskarte der Wachen entfällt, solange Module melden: die Statuszeile trägt den Satz.
    expect(zustand).not.toContain('class="status status-');

    const woche = (await holen('/widget/kern.woche')).body;
    expect(woche).toContain('class="woche-diagramm"');
    expect(woche).not.toContain('Noch keine Verlaufsdaten');
  });

  it('Zustand und Woche gehören dem technik_sehen: der Mitarbeiter bekommt die neutrale 404', async () => {
    rolle = 'betrieb_mitarbeiter';
    for (const schluessel of ['kern.zustand', 'kern.woche']) {
      expect((await holen(`/widget/${schluessel}`)).statusCode, schluessel).toBe(404);
    }
  });

  it('Zustand und Woche zeigen von einem Fachmodul erst mit Freigabe des Betriebs-Admins etwas', async () => {
    await dashboardModulEinfuegen(pool, 'lager', 'fach', 'betriebs_admin');
    expect((await holen('/widget/kern.zustand')).body).not.toContain('Kühlhaus');

    await betreuerDarf(pool, 'lager', 'lesen');

    expect((await holen('/widget/kern.zustand')).body).toContain('Kühlhaus');
  });

  it('Kern-Widgets ohne Daten zeigen ihren Leerzustand, keinen Fehler', async () => {
    for (const widget of KERN_MANIFEST.widgets) {
      const antwort = await holen(`/widget/kern.${widget.kennung}`);
      expect(antwort.statusCode, widget.kennung).toBe(200);
      expect(antwort.body, widget.kennung).not.toContain('data-widget-fehler');
    }
    expect((await holen('/widget/kern.ki-verbrauch')).body).toContain('0,00\u00a0€');
  });
});
