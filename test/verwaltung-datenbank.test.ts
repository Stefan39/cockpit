/**
 * Verwaltung (System / Betrieb und Daten) und Mein Konto (COPI-259, E5/E6) gegen eine echte PostgreSQL: welche Bereiche
 * `/verwaltung` je Rolle zeigt, wer welche Unterseite sieht (dieselben Rechte wie die früheren Abschnitte der
 * Einstellungen), und die Weiterleitungen `/einstellungen` → `/konto` und `/mehr` → `/verwaltung` bzw. `/`.
 * Läuft nur mit `TEST_DATABASE_URL`.
 */
import type { FastifyInstance } from 'fastify';
import { Writable } from 'node:stream';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Rolle, Zugang } from '../src/auth/berechtigung.js';
import { buildApp } from '../src/server/app.js';
import { zugangLesenMitNavigation } from '../src/server/navigation-lesen.js';
import { betreuerZugriffeAbraeumen, navModulEinfuegen } from './hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

const KONTO = 'verwaltung-konto';
const SYSTEM = 'System';
const BETRIEB = 'Betrieb und Daten';
const ERSCHEINUNGSBILD = '/verwaltung/system/erscheinungsbild';
const UPDATES = '/verwaltung/system/updates';
const BETREUUNG = '/verwaltung/betrieb/betreuung';

describe.skipIf(!testDatenbankUrl)('Verwaltung und Mein Konto (echte Datenbank)', () => {
  let pool: pg.Pool;
  let app: FastifyInstance;
  let rolle: Rolle;

  const get = (url: string) => app.inject({ method: 'GET', url });

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: testDatenbankUrl });
    await pool.query(
      `CREATE OR REPLACE VIEW cockpit.v_modul_nav_test AS SELECT '1'::text AS id, 'T'::text AS titel, 'offen'::text AS status, now() AS aktualisiert_am`,
    );
    await pool.query(
      `INSERT INTO cockpit."user" (id, name, email, "emailVerified", rolle) VALUES ($1, 'Verwaltung Test', $2, true, 'betriebs_admin') ON CONFLICT (id) DO NOTHING`,
      [KONTO, `${KONTO}@example.org`],
    );
  });

  afterAll(async () => {
    await betreuerZugriffeAbraeumen(pool);
    await pool.query('DELETE FROM cockpit.modul');
    await pool.query('DROP VIEW IF EXISTS cockpit.v_modul_nav_test');
    await pool.query('DELETE FROM cockpit."user" WHERE id = $1', [KONTO]);
    await pool.end();
  });

  beforeEach(async () => {
    await betreuerZugriffeAbraeumen(pool);
    await pool.query('DELETE FROM cockpit.modul');
    rolle = 'betriebs_admin';
    const angemeldet = (): Promise<Zugang> => Promise.resolve({ angemeldet: true, rolle, zweiterFaktorAktiv: true, benutzerId: KONTO });
    app = buildApp(
      { nodeEnv: 'test' },
      {
        pool,
        sitzungLesen: () => Promise.resolve({ sitzungVorhanden: true, zweiterFaktorAktiv: true }),
        zugangLesen: zugangLesenMitNavigation(angemeldet, pool),
        logStrom: new Writable({ write: (_t, _k, fertig) => fertig() }),
      },
    );
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  describe('GET /verwaltung', () => {
    it.each<[Rolle, boolean, boolean]>([
      ['betreuer', true, true],
      ['betriebs_admin', true, true],
    ])('zeigt dem %s die Bereiche System (%s) und Betrieb und Daten (%s)', async (r, system, betrieb) => {
      rolle = r;
      const antwort = await get('/verwaltung');

      expect(antwort.statusCode).toBe(200);
      expect(antwort.headers['cache-control']).toBe('no-store');
      expect(antwort.body.includes(`>${SYSTEM}<`)).toBe(system);
      expect(antwort.body.includes(`>${BETRIEB}<`)).toBe(betrieb);
      expect(antwort.body).toContain('<a href="/verwaltung" class="hauptnav-eintrag" aria-current="page">');
    });

    it('verlinkt im Bereich System Erscheinungsbild, Navigation, Dashboards, Module und Updates', async () => {
      const html = (await get('/verwaltung')).body;

      for (const href of [ERSCHEINUNGSBILD, '/verwaltung/system/navigation', '/verwaltung/system/dashboards', '/module', UPDATES]) {
        expect(html, href).toContain(`href="${href}"`);
      }
      expect(html).toMatch(/href="\/verwaltung\/system\/dashboards"[^]*?>Dashboards</);
    });

    it('verlinkt im Bereich Betrieb und Daten Benutzer, Einladen und Betreuung', async () => {
      const html = (await get('/verwaltung')).body;

      for (const href of ['/benutzer', '/einladung', BETREUUNG]) {
        expect(html, href).toContain(`href="${href}"`);
      }
    });

    it('antwortet dem Mitarbeiter, der nichts verwalten darf, mit der neutralen 404', async () => {
      rolle = 'betrieb_mitarbeiter';

      expect((await get('/verwaltung')).statusCode).toBe(404);
    });
  });

  describe('Unterseiten: dieselben Rechte wie die früheren Abschnitte', () => {
    it.each([
      [ERSCHEINUNGSBILD, 'betreuer', 200],
      [ERSCHEINUNGSBILD, 'betriebs_admin', 200],
      [ERSCHEINUNGSBILD, 'betrieb_mitarbeiter', 404],
      [UPDATES, 'betreuer', 200],
      [UPDATES, 'betriebs_admin', 200],
      [UPDATES, 'betrieb_mitarbeiter', 404],
      [BETREUUNG, 'betreuer', 200],
      [BETREUUNG, 'betriebs_admin', 200],
      [BETREUUNG, 'betrieb_mitarbeiter', 404],
      ['/konto', 'betreuer', 200],
      ['/konto', 'betriebs_admin', 200],
      ['/konto', 'betrieb_mitarbeiter', 200],
    ] as const)('%s als %s: %i', async (pfad, r, status) => {
      rolle = r;

      expect((await get(pfad)).statusCode).toBe(status);
    });

    it('Updates: der Betreuer sieht Digests und Freigabemodus, der Betriebs-Admin nur den Satz', async () => {
      rolle = 'betreuer';
      const betreuer = (await get(UPDATES)).body;
      expect(betreuer).toContain('Nur Betreuer');
      expect(betreuer).toContain('Freigabe von Updates');
      expect(betreuer).toContain('action="/einstellungen/freigabe"');

      rolle = 'betriebs_admin';
      const admin = (await get(UPDATES)).body;
      expect(admin).toContain('<p class="bereich-satz">Aktuell.</p>');
      expect(admin).not.toContain('Nur Betreuer');
      expect(admin).not.toContain('Freigabe von Updates');
    });

    it('Updates: führt auf dem Telefon zurück in die Verwaltung', async () => {
      expect((await get(UPDATES)).body).toContain('aria-label="Zurück zu Verwaltung"');
    });

    it('Betreuung: der Betriebs-Admin ändert, der Betreuer sieht nur den Stand', async () => {
      await navModulEinfuegen(pool, 'lager', 'fach', 'betriebs_admin');

      const admin = (await get(BETREUUNG)).body;
      expect(admin).toContain('action="/einstellungen/betreuer-zugriff"');

      rolle = 'betreuer';
      const betreuer = (await get(BETREUUNG)).body;
      expect(betreuer).toContain('lager');
      expect(betreuer).not.toContain('action="/einstellungen/betreuer-zugriff"');
    });

    it('Erscheinungsbild: das App-Symbol mit Zurück-Link in die Verwaltung', async () => {
      const html = (await get(ERSCHEINUNGSBILD)).body;

      expect(html).toContain('App-Symbol');
      expect(html).toContain('data-symbol="/einstellungen/app-symbol"');
      expect(html).toContain('aria-label="Zurück zu Verwaltung"');
    });

    it('Mein Konto: Darstellung, Benachrichtigungen und „Mein Konto" markiert; keine Verwaltungsabschnitte', async () => {
      rolle = 'betrieb_mitarbeiter';
      const html = (await get('/konto')).body;

      expect(html).toContain('<h1>Mein Konto</h1>');
      expect(html).toContain('Benachrichtigungen');
      expect(html).toContain('action="/darstellung"');
      expect(html).toContain('<a href="/konto" class="hauptnav-eintrag" aria-current="page">');
      expect(html).not.toContain('Versionen');
      expect(html).not.toContain('Betreuer-Zugriff');
    });
  });

  describe('alte Adressen', () => {
    it('GET /einstellungen leitet auf /konto', async () => {
      const antwort = await get('/einstellungen');

      expect(antwort.statusCode).toBe(303);
      expect(antwort.headers.location).toBe('/konto');
    });

    it('GET /mehr führt mit einem Verwaltungsrecht in die Verwaltung', async () => {
      const antwort = await get('/mehr');

      expect(antwort.statusCode).toBe(303);
      expect(antwort.headers.location).toBe('/verwaltung');
    });

    it('GET /mehr führt ohne jedes Verwaltungsrecht zum Dashboard statt in eine 404', async () => {
      rolle = 'betrieb_mitarbeiter';
      const antwort = await get('/mehr');

      expect(antwort.statusCode).toBe(303);
      expect(antwort.headers.location).toBe('/');
    });
  });
});
