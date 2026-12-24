/**
 * Die Seiten unter Verwaltung → Module im echten Browser (COPI-261): am Handy und am Schreibtisch, hell und dunkel, mit sehr
 * langen Angaben aus einem Paket. Nichts darf seitlich aus der Seite laufen.
 *
 * Läuft nur mit `TEST_DATABASE_URL` und einem Chromium für Playwright (wie `dashboard-raster-browser.test.ts`).
 * `MODUL_BILD_ORDNER` speichert zusätzlich je Seite, Breite und Darstellung ein Bild.
 */
import type { FastifyInstance } from 'fastify';
import { existsSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import pg from 'pg';
import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { browserPfadAus } from '../scripts/handbuch-bilder.js';
import type { Zugang } from '../src/auth/berechtigung.js';
import { installerMelden } from '../src/installer/installer-speicher.js';
import { einstellungenSpeichern, einstellungenStand } from '../src/module/einstellungen-speicher.js';
import { buildApp } from '../src/server/app.js';
import { installationenAbraeumen, KENNUNG, manifestBeispiel, modulInstalliert, pruefungGeprueft } from './modul-installation-hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

const BROWSER_PFAD = browserPfadAus(process.env);
const browserDa = existsSync(BROWSER_PFAD ?? chromium.executablePath());
const LANG = 'sehrlangername'.repeat(10);

describe.skipIf(!testDatenbankUrl || !browserDa)('Module in der Verwaltung im Browser', () => {
  let pool: pg.Pool;
  let app: FastifyInstance;
  let browser: Browser;
  let basis: string;
  let pruefung: number;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: testDatenbankUrl });
    await installationenAbraeumen(pool);
    await installerMelden(pool, '2.8.0');
    const quelle = `https://github.com/${LANG}/${LANG}`;
    const einstellungen = [
      { kennung: 'adresse', label: 'Adresse des Lagers', typ: 'url', pflicht: true },
      { kennung: 'standort', label: LANG.slice(0, 80), typ: 'text', standard: 'Nord' },
      { kennung: 'menge', label: 'Mindestbestand', typ: 'zahl', standard: 2.5 },
      { kennung: 'farbe', label: 'Farbe der Etiketten', typ: 'auswahl', optionen: ['rot', LANG.slice(0, 80)] },
      { kennung: 'leise', label: 'Ohne Benachrichtigung', typ: 'schalter' },
      { kennung: 'schluessel', label: 'API-Schlüssel', typ: 'secret', pflicht: true },
    ];
    const manifest = manifestBeispiel({ quelle, herausgeber: LANG.slice(0, 80), einstellungen });
    await modulInstalliert(pool, manifest);
    const gespeichert = await einstellungenSpeichern(pool, { modul: KENNUNG, konto: 'konto-1', stand: await einstellungenStand(pool, KENNUNG), aenderungen: [{ einstellung: 'leise', wert: true }, { einstellung: 'schluessel', geheimnis: Buffer.from('x') }] });
    expect(gespeichert).toBe(true);
    pruefung = await pruefungGeprueft(pool, { quelle, manifest, versionVorher: '0.9.0' });
    const zugangLesen = (): Promise<Zugang> =>
      Promise.resolve({ angemeldet: true, rolle: 'betriebs_admin', zweiterFaktorAktiv: true, benutzerId: 'konto-1', angemeldetSeit: new Date() });
    app = buildApp(
      { nodeEnv: 'test' },
      {
        pool,
        sitzungLesen: () => Promise.resolve({ sitzungVorhanden: true, zweiterFaktorAktiv: true }),
        zugangLesen,
        logStrom: new Writable({ write: (_t, _k, fertig) => fertig() }),
      },
    );
    await app.listen({ host: '127.0.0.1', port: 0 });
    basis = `http://127.0.0.1:${String((app.server.address() as AddressInfo).port)}`;
    browser = await chromium.launch(BROWSER_PFAD === undefined ? {} : { executablePath: BROWSER_PFAD });
  });

  afterAll(async () => {
    await browser.close();
    await app.close();
    await installationenAbraeumen(pool);
    await pool.query('DELETE FROM cockpit.modul_einstellung');
    await pool.end();
  });

  it.each([
    [390, 'light'],
    [390, 'dark'],
    [1280, 'light'],
    [1280, 'dark'],
  ] as const)('%d px, %s: keine Seite rollt seitlich', { timeout: 60_000 }, async (breite, colorScheme) => {
    const kontext = await browser.newContext({ viewport: { width: breite, height: 900 }, colorScheme, locale: 'de-DE', reducedMotion: 'reduce' });
    const seite = await kontext.newPage();
    for (const [name, pfad] of [
      ['module', '/verwaltung/system/module'],
      ['einrichten', `/verwaltung/system/module/${KENNUNG}/einrichten`],
      ['hinzufuegen', '/verwaltung/system/module/hinzufuegen'],
      ['pruefung', `/verwaltung/system/module/pruefung/${String(pruefung)}`],
    ] as const) {
      const antwort = await seite.goto(`${basis}${pfad}`, { waitUntil: 'networkidle' });
      expect(antwort?.status(), name).toBe(200);
      const masse = await seite.evaluate<{ inhalt: number; fenster: number }>('({ inhalt: document.documentElement.scrollWidth, fenster: document.documentElement.clientWidth })');
      expect(masse.inhalt, `${name} ${String(breite)} px`).toBeLessThanOrEqual(masse.fenster);
      if (process.env.MODUL_BILD_ORDNER) {
        await seite.screenshot({ path: join(process.env.MODUL_BILD_ORDNER, `${name}-${String(breite)}-${colorScheme}.png`), fullPage: true });
      }
    }
    await kontext.close();
  });
});
