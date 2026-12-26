/**
 * Verwaltung → Navigation (COPI-259) gegen eine echte PostgreSQL: wer die Seite sieht und ändert, Umbenennen, Standard
 * offen/zu, Hoch/Runter, ein Modul in eine (neue) Gruppe verschieben und die 422 bei ungültigen Eingaben.
 * Läuft nur mit `TEST_DATABASE_URL`.
 */
import type { FastifyInstance } from 'fastify';
import { Writable } from 'node:stream';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Rolle, Zugang } from '../src/auth/berechtigung.js';
import { navGruppeSetzen, navModulGruppeSetzen } from '../src/module/manifest/navigation-speicher.js';
import { buildApp } from '../src/server/app.js';
import { betreuerZugriffeAbraeumen, FORMULAR_KOPF, formular, navModulEinfuegen } from './hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

const KONTO = 'nav-verwaltung-konto';
const SEITE = '/verwaltung/system/navigation';
const HERKUNFT = { host: 'localhost:3000', origin: 'http://localhost:3000' };

describe.skipIf(!testDatenbankUrl)('Verwaltung der Navigation (echte Datenbank)', () => {
  let pool: pg.Pool;
  let app: FastifyInstance;
  let rolle: Rolle;

  const post = (pfad: string, daten: Record<string, string>, kopf: Record<string, string> = HERKUNFT) =>
    app.inject({ method: 'POST', url: `${SEITE}/${pfad}`, headers: { ...FORMULAR_KOPF, ...kopf }, payload: formular(daten) });
  const seite = () => app.inject({ method: 'GET', url: SEITE });
  const reihenfolge = (html: string): string[] => [...html.matchAll(/id="gruppe-([a-z0-9-]+)"/g)].map((treffer) => treffer[1] ?? '');

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: testDatenbankUrl });
    await pool.query(
      `CREATE OR REPLACE VIEW cockpit.v_modul_nav_test AS SELECT '1'::text AS id, 'T'::text AS titel, 'offen'::text AS status, now() AS aktualisiert_am`,
    );
    await pool.query(
      `INSERT INTO cockpit."user" (id, name, email, "emailVerified", rolle) VALUES ($1, 'Nav Verwaltung', $2, true, 'betriebs_admin') ON CONFLICT (id) DO NOTHING`,
      [KONTO, `${KONTO}@example.org`],
    );
  });

  afterAll(async () => {
    await pool.query('DELETE FROM cockpit.nav_gruppe');
    await pool.query('DELETE FROM cockpit.nav_modul_gruppe');
    await betreuerZugriffeAbraeumen(pool);
    await pool.query('DELETE FROM cockpit.modul');
    await pool.query('DROP VIEW IF EXISTS cockpit.v_modul_nav_test');
    await pool.query('DELETE FROM cockpit."user" WHERE id = $1', [KONTO]);
    await pool.end();
  });

  beforeEach(async () => {
    await pool.query('DELETE FROM cockpit.nav_gruppe');
    await pool.query('DELETE FROM cockpit.nav_modul_gruppe');
    await betreuerZugriffeAbraeumen(pool);
    await pool.query('DELETE FROM cockpit.modul');
    rolle = 'betriebs_admin';
    const angemeldet = (): Promise<Zugang> => Promise.resolve({ angemeldet: true, rolle, zweiterFaktorAktiv: true, benutzerId: KONTO });
    app = buildApp(
      { nodeEnv: 'test' },
      { pool, sitzungLesen: () => Promise.resolve({ sitzungVorhanden: true, zweiterFaktorAktiv: true }), zugangLesen: angemeldet, logStrom: new Writable({ write: (_t, _k, fertig) => fertig() }) },
    );
    await app.ready();
    await navModulEinfuegen(pool, 'lager', 'fach', 'betriebs_admin', 'fachlich');
    await navModulEinfuegen(pool, 'buero', 'fach', 'betriebs_admin', 'verwaltung-gruppe');
  });

  afterEach(async () => {
    await app.close();
  });

  it('Altzeilen der früheren Erweiterungen bleiben stehen, erscheinen nicht und sperren das Speichern nicht (COPI-261)', async () => {
    await navGruppeSetzen(pool, { kennung: 'pipeline', name: 'Pipeline', reihenfolge: 1, standardOffen: true, von: KONTO });
    await navModulGruppeSetzen(pool, { modul: 'erweiterung.pipeline-ansicht', gruppe: 'pipeline', von: KONTO });

    const vorher = await seite();
    expect(vorher.statusCode).toBe(200);
    expect(vorher.body).not.toContain('erweiterung.pipeline-ansicht');
    expect(reihenfolge(vorher.body)).not.toContain('pipeline');

    expect((await post('gruppe', { kennung: 'fachlich', name: 'Logistik', richtung: 'hoch' })).statusCode).toBe(303);
    expect((await post('modul', { modul: 'buero', gruppe: 'fachlich' })).statusCode).toBe(303);
    expect((await seite()).body).toContain('<span>Logistik</span>');
    const altzeilen = await pool.query(`SELECT 1 FROM cockpit.nav_modul_gruppe WHERE modul = 'erweiterung.pipeline-ansicht'`);
    expect(altzeilen.rowCount).toBe(1);
  });

  it('ohne das Recht: neutrale 404 für Seite und beide POST-Routen', async () => {
    rolle = 'betrieb_mitarbeiter';
    expect((await seite()).statusCode).toBe(404);
    expect((await post('gruppe', { kennung: 'fachlich', name: 'X' })).statusCode).toBe(404);
    expect((await post('modul', { modul: 'lager', gruppe: 'fachlich' })).statusCode).toBe(404);
    expect((await pool.query('SELECT 1 FROM cockpit.nav_gruppe')).rowCount).toBe(0);
  });

  it('ohne Herkunft: 403 und nichts geschrieben', async () => {
    expect((await post('gruppe', { kennung: 'fachlich', name: 'X' }, {})).statusCode).toBe(403);
    expect((await post('modul', { modul: 'lager', gruppe: 'fachlich' }, {})).statusCode).toBe(403);
    expect((await pool.query('SELECT 1 FROM cockpit.nav_gruppe')).rowCount).toBe(0);
    expect((await pool.query('SELECT 1 FROM cockpit.nav_modul_gruppe')).rowCount).toBe(0);
  });

  it('die Seite listet Gruppen und alle Module, auch ein für die Betreuung nicht freigegebenes', async () => {
    rolle = 'betreuer';
    const antwort = await seite();
    expect(antwort.statusCode).toBe(200);
    expect(antwort.headers['cache-control']).toBe('no-store');
    expect(reihenfolge(antwort.body)).toEqual(expect.arrayContaining(['fachlich', 'verwaltung-gruppe', 'betrieb']));
    expect(antwort.body).toContain('lager');
    expect(antwort.body).toContain('buero');
    expect(antwort.body).not.toContain('href="/module/lager"');
  });

  it('Umbenennen erscheint in der Navigation der nächsten Seite, ein leerer Name nimmt es zurück', async () => {
    const antwort = await post('gruppe', { kennung: 'fachlich', name: 'Logistik' });
    expect(antwort.statusCode).toBe(303);
    expect(antwort.headers.location).toBe(SEITE);
    expect((await seite()).body).toContain('<span>Logistik</span>');

    await post('gruppe', { kennung: 'fachlich', name: '' });
    const danach = (await seite()).body;
    expect(danach).not.toContain('<span>Logistik</span>');
    expect(danach).toContain('<span>fachlich</span>');
  });

  it('Speichern mit unverändertem Namen legt den Namen nicht fest: ein geänderter Manifest-Name gilt weiter', async () => {
    const antwort = await post('gruppe', { kennung: 'fachlich', name: 'fachlich', standard_offen: 'nein' });
    expect(antwort.statusCode).toBe(303);
    const zeilen = await pool.query<{ name: string | null }>(`SELECT name FROM cockpit.nav_gruppe WHERE kennung = 'fachlich'`);
    expect(zeilen.rows.map((zeile) => zeile.name)).toEqual([null]);
  });

  it('ein geänderter Name wird gespeichert, der Wunsch „Standard" durch einen leeren Namen nimmt ihn zurück', async () => {
    await post('gruppe', { kennung: 'fachlich', name: 'Logistik' });
    await post('gruppe', { kennung: 'fachlich', name: '' });
    const zeilen = await pool.query<{ name: string | null }>(`SELECT name FROM cockpit.nav_gruppe WHERE kennung = 'fachlich' ORDER BY id`);
    expect(zeilen.rows.map((zeile) => zeile.name)).toEqual(['Logistik', null]);
  });

  it('ein Modul ohne Menüeinträge steht nicht auf der Seite: die Seitenleiste zeigt es nie', async () => {
    await navModulEinfuegen(pool, 'versteckt', 'fach', 'betriebs_admin', 'nur-hier', true, true);

    const html = (await seite()).body;

    expect(html).not.toContain('versteckt');
    expect(reihenfolge(html)).not.toContain('nur-hier');
    expect((await post('modul', { modul: 'versteckt', gruppe: 'fachlich' })).statusCode).toBe(422);
  });

  it('Standard zu: die Gruppe ist in der Navigation geschlossen', async () => {
    await post('gruppe', { kennung: 'fachlich', standard_offen: 'nein' });
    const html = (await seite()).body;
    expect(html).toMatch(/data-merken="nav-fachlich">/);
    expect(html).toMatch(/data-merken="nav-betrieb" open>/);
  });

  it('hoch tauscht zwei Gruppen, runter tauscht zurück, die oberste bleibt oben', async () => {
    const vorher = reihenfolge((await seite()).body);
    const zweite = vorher[1] ?? '';
    const erste = vorher[0] ?? '';
    expect((await post('gruppe', { kennung: zweite, richtung: 'hoch' })).statusCode).toBe(303);
    const nachher = reihenfolge((await seite()).body);
    expect(nachher.slice(0, 2)).toEqual([zweite, erste]);
    expect(nachher.slice(2)).toEqual(vorher.slice(2));

    await post('gruppe', { kennung: zweite, richtung: 'hoch' });
    expect(reihenfolge((await seite()).body)).toEqual(nachher);

    await post('gruppe', { kennung: zweite, richtung: 'runter' });
    expect(reihenfolge((await seite()).body)).toEqual(vorher);
  });

  it('ein Modul in eine neue Gruppe verschieben legt diese an', async () => {
    const antwort = await post('modul', { modul: 'lager', gruppe: 'fachlich', neue_gruppe: 'werkstatt' });
    expect(antwort.statusCode).toBe(303);
    const html = (await seite()).body;
    expect(reihenfolge(html)).toContain('werkstatt');
    expect(html).toContain('<span>werkstatt</span>');
    const zuordnung = await pool.query(`SELECT gruppe FROM cockpit.nav_modul_gruppe WHERE modul = 'lager'`);
    expect(zuordnung.rows).toEqual([{ gruppe: 'werkstatt' }]);
  });

  it('eine neue Gruppe steht am Ende, auch wenn noch keine Gruppe gespeichert ist und ihr Name vorn sortiert', async () => {
    await post('modul', { modul: 'lager', gruppe: 'fachlich', neue_gruppe: 'aaa-erste' });
    expect(reihenfolge((await seite()).body).at(-1)).toBe('aaa-erste');
  });

  it('eine neue Gruppe steht am Ende, auch wenn nur einige Gruppen gespeichert sind', async () => {
    await navGruppeSetzen(pool, { kennung: 'betrieb', reihenfolge: 1, standardOffen: true, von: KONTO });
    await post('modul', { modul: 'buero', gruppe: 'fachlich', neue_gruppe: 'aaa-zweite' });
    expect(reihenfolge((await seite()).body).at(-1)).toBe('aaa-zweite');
  });

  it('ein Modul in eine vorhandene Gruppe verschieben', async () => {
    expect((await post('modul', { modul: 'lager', gruppe: 'verwaltung-gruppe' })).statusCode).toBe(303);
    const gruppen = reihenfolge((await seite()).body);
    expect(gruppen).not.toContain('fachlich');
    expect(gruppen).toContain('verwaltung-gruppe');
  });

  it('ein Name über 30 Zeichen gibt 422 mit Meldung und schreibt nichts', async () => {
    const antwort = await post('gruppe', { kennung: 'fachlich', name: 'x'.repeat(31) });
    expect(antwort.statusCode).toBe(422);
    expect(antwort.body).toContain('höchstens 30 Zeichen');
    expect((await pool.query('SELECT 1 FROM cockpit.nav_gruppe')).rowCount).toBe(0);
  });

  it('eine Modul-Kennung, die es nicht gibt, gibt 422', async () => {
    const antwort = await post('modul', { modul: 'gibt-es-nicht', gruppe: 'fachlich' });
    expect(antwort.statusCode).toBe(422);
    expect(antwort.body).toContain('Dieses Modul gibt es nicht');
    expect((await pool.query('SELECT 1 FROM cockpit.nav_modul_gruppe')).rowCount).toBe(0);
  });

  it('eine unbekannte Gruppe, eine ungültige neue Kennung und eine ungültige Richtung geben 422', async () => {
    expect((await post('gruppe', { kennung: 'gibt-es-nicht', name: 'X' })).statusCode).toBe(422);
    expect((await post('gruppe', { kennung: 'fachlich', richtung: 'seitwaerts' })).statusCode).toBe(422);
    const ungueltig = await post('modul', { modul: 'lager', gruppe: 'fachlich', neue_gruppe: 'Große Gruppe' });
    expect(ungueltig.statusCode).toBe(422);
    expect(ungueltig.body).toContain('Kleinbuchstaben');
    expect((await pool.query('SELECT 1 FROM cockpit.nav_gruppe')).rowCount).toBe(0);
  });
});
