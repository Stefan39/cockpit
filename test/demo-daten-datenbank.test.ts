/**
 * Der Demo-Seed (COPI-249, `scripts/dev/demo-daten.ts`) gegen eine echte PostgreSQL: Er läuft vollständig durch, ist
 * wiederholbar (ein zweiter Lauf verdoppelt nichts) und schreibt keine internen Namen in die Demodaten.
 *
 * Läuft nur mit `TEST_DATABASE_URL`. Niemals gegen eine Kundendatenbank laufen lassen.
 */
import { existsSync, readdirSync } from 'node:fs';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { zugangFuerRolle } from '../src/dashboard/dashboard-rechte.js';
import { auftragMoeglich } from '../src/module/auftrag.js';
import { geltendeKanaele } from '../src/ereignisse/regeln.js';
import { kanaeleLesen, kanalAnlegen, regelnLesen, regelnSetzen } from '../src/ereignisse/kanal-speicher.js';
import { ereignisArten, registryLesen, widgetKatalog } from '../src/module/manifest/registry.js';
import { aktiveModule } from '../src/module/modul-speicher.js';
import type { Rolle } from '../src/auth/berechtigung.js';
import { demoAnfragenZuweisen } from '../scripts/dev/demo-anfragen.js';
import { DEMO_KANAL, demoKanalEinspielen } from '../scripts/dev/demo-kanal.js';
import { demoDatenEinspielen } from '../scripts/dev/demo-daten.js';
import { demoModulPaketeAbraeumen } from '../scripts/dev/demo-module-pakete.js';
import { demoOberflaecheAbraeumen } from '../scripts/dev/demo-oberflaeche.js';
import { testDatenbankUrl } from './testdatenbank.js';

const datenbankUrl = testDatenbankUrl;
const JETZT = new Date('2026-11-16T09:00:00Z');
const INTERNE_NAMEN = /jacomeit|vps\.|\bsven\b|\badam\b|\btim\b|\bstefan\b|\bheiko\b|upwork|freelancermap|agent-blueprints/i;

/** Alles, was der Seed anlegt und was ein zweiter Lauf nicht verdoppeln darf. */
const ZAEHLER = [
  `SELECT count(*) FROM cockpit.wache WHERE kennung LIKE 'demo-%'`,
  `SELECT count(*) FROM cockpit.befund WHERE wache LIKE 'demo-%'`,
  `SELECT count(*) FROM cockpit.dashboard WHERE erstellt_von = 'demo-admin' AND geloescht_am IS NULL`,
  `SELECT count(*) FROM cockpit.dashboard_widget WHERE geloescht_am IS NULL AND dashboard_id IN (SELECT id FROM cockpit.dashboard WHERE erstellt_von = 'demo-admin')`,
  `SELECT count(*) FROM cockpit.nav_gruppe WHERE gesetzt_von = 'demo-admin'`,
  `SELECT count(*) FROM cockpit.modul WHERE aktiv`,
  'SELECT count(*) FROM cockpit.agent',
  'SELECT count(*) FROM cockpit.nachricht',
  'SELECT count(*) FROM eingang.vorgang',
  'SELECT count(*) FROM eingang.anhang',
  'SELECT count(*) FROM eingang.entwurf',
  'SELECT count(*) FROM auswahl.treffer',
  'SELECT count(*) FROM auswahl.schritt',
  'SELECT count(*) FROM cockpit.auftrag',
] as const;

/** Der Text aller Zeilen, die der Seed schreibt, als eine Zeichenkette zum Durchsuchen. */
const TEXTE = [
  'SELECT row_to_json(t)::text AS zeile FROM cockpit.agent t',
  'SELECT row_to_json(t)::text AS zeile FROM cockpit.nachricht t',
  `SELECT row_to_json(t)::text AS zeile FROM cockpit.befund t WHERE wache LIKE 'demo-%'`,
  `SELECT row_to_json(t)::text AS zeile FROM cockpit.wache t WHERE kennung LIKE 'demo-%'`,
  'SELECT row_to_json(t)::text AS zeile FROM eingang.vorgang t',
  'SELECT row_to_json(t)::text AS zeile FROM eingang.entwurf t',
  'SELECT row_to_json(t)::text AS zeile FROM auswahl.treffer t',
  'SELECT row_to_json(t)::text AS zeile FROM auswahl.schritt t',
] as const;

/**
 * Räumt weg, was der Seed an Schemas und Views anlegt, in dieser Worker-Datenbank sonst für andere Tests sichtbar bliebe
 * (etwa listet `nie-loeschen-datenbank.test.ts` jede Tabelle mit `nie_loeschen`-Sperre in allen Schemas).
 */
async function seedAufraeumen(pool: pg.Pool): Promise<void> {
  await demoOberflaecheAbraeumen(pool);
  // Das installierte Demo-Paket wäre für die Tests der Versions-Suche ein fälliges Modul.
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL session_replication_role = replica');
    await demoModulPaketeAbraeumen(client);
    // Auch alle Befunde und Wachen (nicht nur `demo-%`): andere Dateien desselben Workers sähen sie als eigene.
    await client.query('DELETE FROM cockpit.befund');
    await client.query('DELETE FROM cockpit.wache');
    await client.query('COMMIT');
  } finally {
    client.release();
  }
  const ordner = ['docs/beispiele', 'docs/demo'].filter((name) => existsSync(name));
  const views = ordner.flatMap((name) => readdirSync(name).filter((datei) => /^v_modul_[a-z0-9_]+\.sql$/.test(datei)).map((datei) => datei.slice(0, -4)));
  const schemas = ordner.flatMap((name) => (existsSync(`${name}/fach`) ? readdirSync(`${name}/fach`) : []));
  for (const view of [...views, 'v_modul_demo_anfragen', 'v_modul_demo_anfragen_meine', 'v_modul_demo_aufgaben']) {
    await pool.query(`DROP VIEW IF EXISTS cockpit.${pg.escapeIdentifier(view)}`);
  }
  for (const schema of [...schemas, 'demo']) {
    await pool.query(`DROP SCHEMA IF EXISTS ${pg.escapeIdentifier(schema)} CASCADE`);
  }
}

describe.skipIf(!datenbankUrl)('Demo-Seed (echte Datenbank)', () => {
  let pool: pg.Pool;
  const meldungen: string[] = [];

  async function stand(): Promise<number[]> {
    const zahlen: number[] = [];
    for (const sql of ZAEHLER) {
      zahlen.push(Number((await pool.query<{ count: string }>(sql)).rows[0]?.count));
    }
    return zahlen;
  }

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: datenbankUrl });
    await seedAufraeumen(pool);
    await demoDatenEinspielen(pool, JETZT, (zeile) => meldungen.push(zeile));
  });

  afterAll(async () => {
    await seedAufraeumen(pool);
    await pool.end();
  });

  it('legt Wachen, Module, Agenten und die Fachdaten der Demo-Module an', async () => {
    const zahlen = await stand();

    expect(zahlen.every((zahl) => zahl > 0)).toBe(true);
    const module = await pool.query<{ kennung: string }>('SELECT kennung FROM cockpit.modul WHERE aktiv ORDER BY kennung');
    expect(module.rows.map((zeile) => zeile.kennung)).toEqual(expect.arrayContaining(['auswahl', 'eingang', 'ki-verbrauch', 'kundengewinnung', 'server-zustand']));
    expect(meldungen.at(-1)).toMatch(/^Demodaten angelegt: \d+ Wachen, \d+ Befunde\.$/);
  });

  it('legt je Rolle ein Rollen-Dashboard und mindestens zwei Navigationsgruppen an, alle mit Präfix demo-', async () => {
    const dashboards = await pool.query<{ rolle: string; titel: string }>(
      `SELECT rolle, titel FROM cockpit.dashboard WHERE erstellt_von = 'demo-admin' AND rolle IS NOT NULL AND geloescht_am IS NULL ORDER BY rolle`,
    );
    expect(dashboards.rows.map((zeile) => zeile.rolle)).toEqual(['betreuer', 'betriebs_admin', 'betrieb_mitarbeiter'].sort());
    const geteilt = await pool.query(
      `SELECT 1 FROM cockpit.dashboard d JOIN cockpit.dashboard_teilen t ON t.dashboard_id = d.id WHERE d.erstellt_von = 'demo-admin' AND d.besitzer_id IS NOT NULL AND t.geloescht_am IS NULL`,
    );
    expect(geteilt.rowCount).toBeGreaterThan(0);

    const gruppen = await pool.query<{ kennung: string }>(`SELECT DISTINCT kennung FROM cockpit.nav_gruppe WHERE gesetzt_von = 'demo-admin'`);
    expect(gruppen.rowCount).toBeGreaterThanOrEqual(2);
    expect(gruppen.rows.every((zeile) => zeile.kennung.startsWith('demo-'))).toBe(true);
    // Es darf höchstens einen Hauptbetreuer geben, und die Dev-Datenbank hat ihren vielleicht schon: Demo-Konten sind nie einer.
    // Eine weitere Betreuer-Person (COPI-259, E4) ist erlaubt: sie ist das Ziel der Vertretung auf den Handbuch-Bildern.
    const konten = await pool.query<{ id: string; rolle: string; betreuer_art: string | null }>(`SELECT id, rolle, betreuer_art FROM cockpit."user" WHERE id LIKE 'demo-%'`);
    expect(konten.rows.every((zeile) => zeile.rolle !== 'betreuer' || zeile.betreuer_art === 'weitere')).toBe(true);
  });

  it('nutzt auf den Demo-Dashboards nur Widgets, die jede Zielrolle im Katalog hat', async () => {
    const stand = await registryLesen(pool);
    const zeilen = await pool.query<{ id: string; titel: string; rolle: string | null; teilen: string[] }>(
      `SELECT d.id, d.titel, d.rolle,
              coalesce(array_agg(t.rolle) FILTER (WHERE t.rolle IS NOT NULL AND t.geloescht_am IS NULL), '{}') AS teilen
         FROM cockpit.dashboard d LEFT JOIN cockpit.dashboard_teilen t ON t.dashboard_id = d.id
        WHERE d.erstellt_von = 'demo-admin' AND d.geloescht_am IS NULL GROUP BY d.id`,
    );
    expect(zeilen.rows.length).toBeGreaterThan(3);
    for (const zeile of zeilen.rows) {
      const ziele = (zeile.rolle === null ? ['betriebs_admin', ...zeile.teilen] : [zeile.rolle]) as Rolle[];
      const widgets = await pool.query<{ schluessel: string }>('SELECT schluessel FROM cockpit.dashboard_widget WHERE dashboard_id = $1 AND geloescht_am IS NULL', [zeile.id]);
      expect(widgets.rows.length).toBeGreaterThan(1);
      for (const rolle of ziele) {
        const katalog = new Set(widgetKatalog(stand, zugangFuerRolle(rolle, false, stand)).map((eintrag) => eintrag.schluessel));
        for (const widget of widgets.rows) {
          expect(katalog.has(widget.schluessel), `${zeile.titel}: ${widget.schluessel} für ${rolle}`).toBe(true);
        }
      }
    }
  });

  it('zeigt Filter, möglichen und erledigten Auftrag und ein persönliches Widget (COPI-260)', async () => {
    const aktive = await aktiveModule(pool);
    const anfragen = aktive.find((modul) => modul.kennung === 'demo-anfragen');
    const auftrag = anfragen?.block.auftraege?.[0];

    expect(anfragen?.block.filter).toEqual(['objekt']);
    expect(auftrag !== undefined && auftragMoeglich(auftrag, aktive)).toBe(true);
    expect(anfragen?.manifest?.widgets[0]?.quelle).toMatchObject({ konto: 'bearbeiter_mail', verweis: 'anfrage_id' });
    const erledigt = await pool.query('SELECT 1 FROM cockpit.auftrag WHERE von_modul = $1 AND erledigt_am IS NOT NULL', ['demo-anfragen']);
    expect(erledigt.rowCount).toBe(1);
  });

  it('zeigt die Kundengewinnung auch dem Betriebs-Admin', async () => {
    const stand = await registryLesen(pool);
    expect(stand.module.find((modul) => modul.kennung === 'kundengewinnung')?.block?.rollen).toEqual(expect.arrayContaining(['betreuer', 'betriebs_admin']));
  });

  it('legt den Kanal für das Handbuch-Bild mit zwei Regeln an, auch bei einem zweiten Lauf nur einmal', async () => {
    await demoKanalEinspielen(pool, 'demo-admin');
    await demoKanalEinspielen(pool, 'demo-admin');

    const kanaele = (await kanaeleLesen(pool)).filter((kanal) => kanal.name === DEMO_KANAL);
    expect(kanaele).toHaveLength(1);
    expect((await regelnLesen(pool)).filter((regel) => regel.kanalId === kanaele[0]?.id && regel.aktiv)).toHaveLength(2);
  });

  it('lässt beim Anlegen des Demo-Kanals die Regeln anderer Kanäle gelten und räumt nur den eigenen wieder ab', async () => {
    await demoDatenEinspielen(pool, JETZT, () => undefined);
    const eigener = await kanalAnlegen(pool, undefined, { art: 'mail', name: 'Eigener Kanal', ziel: 'eigen@example.org', von: 'demo-admin' });
    await regelnSetzen(pool, 'demo-admin', new Set([`kern.anmeldung-neu|${String(eigener)}`]), ereignisArten(await registryLesen(pool)));

    await demoKanalEinspielen(pool, 'demo-admin');
    const geltend = geltendeKanaele(await regelnLesen(pool), 'kern.anmeldung-neu');
    await demoDatenEinspielen(pool, JETZT, () => undefined);

    expect(geltend).toEqual([eigener]);
    expect((await kanaeleLesen(pool)).map((kanal) => kanal.name)).toEqual(['Eigener Kanal']);
    expect(new Set((await regelnLesen(pool)).map((regel) => regel.kanalId))).toEqual(new Set([eigener]));
  });

  it('gibt die persönlichen Anfragen der geänderten Adresse des Vorschau-Kontos', async () => {
    await demoAnfragenZuweisen(pool, 'demo-empfang@demo.invalid');

    const eigene = await pool.query("SELECT 1 FROM cockpit.v_modul_demo_anfragen_meine WHERE bearbeiter_mail = 'demo-empfang@demo.invalid'");
    expect(eigene.rowCount).toBeGreaterThan(0);
  });

  it('ist wiederholbar: ein zweiter Lauf verdoppelt nichts', async () => {
    const vorher = await stand();

    await demoDatenEinspielen(pool, JETZT, () => undefined);

    expect(await stand()).toEqual(vorher);
  });

  it('schreibt keine internen Namen in die Demodaten', async () => {
    let geprueft = 0;
    for (const sql of TEXTE) {
      for (const zeile of (await pool.query<{ zeile: string }>(sql)).rows) {
        expect(zeile.zeile).not.toMatch(INTERNE_NAMEN);
        geprueft += 1;
      }
    }
    expect(geprueft).toBeGreaterThan(50);
  });
});
