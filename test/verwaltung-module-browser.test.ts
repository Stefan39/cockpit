/**
 * Die Seiten unter Verwaltung → Module im echten Browser (COPI-261): am Handy und am Schreibtisch, hell und dunkel, mit sehr
 * langen Angaben aus einem Paket. Nichts darf seitlich aus der Seite laufen.
 *
 * Läuft nur mit `TEST_DATABASE_URL` und einem Chromium für Playwright (wie `dashboard-raster-browser.test.ts`).
 * `MODUL_BILD_ORDNER` speichert zusätzlich je Seite, Breite und Darstellung ein Bild.
 */
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { existsSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import pg from 'pg';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { browserPfadAus } from '../scripts/handbuch/browser.js';
import type { Rolle, Zugang } from '../src/auth/berechtigung.js';
import { installerMelden } from '../src/installer/installer-speicher.js';
import { apiTokenAnlegen } from '../src/intern/token-speicher.js';
import { einstellungenSpeichern, einstellungenStand } from '../src/module/einstellungen-speicher.js';
import { buildApp } from '../src/server/app.js';
import { ereignisseAbraeumen } from './hilfen.js';
import { CODE } from './modul-code-hilfen.js';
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
  let rolle: Rolle = 'betriebs_admin';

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
    const agenten = [
      { kennung: 'helfer', name: 'Lagerhelfer', zweck: 'Trägt Bestände ein und meldet, was zur Neige geht.', datenbank: true, vorlagen: ['n8n/bestand.n8n.json', `${LANG}.md`] },
      { kennung: 'a'.repeat(60), name: LANG.slice(0, 40), zweck: LANG.slice(0, 120) },
    ];
    const manifest = manifestBeispiel({ quelle, herausgeber: LANG.slice(0, 80), einstellungen, agenten, code: CODE });
    await modulInstalliert(pool, manifest);
    await pool.query('DELETE FROM cockpit.api_token');
    await pool.query(`INSERT INTO cockpit.modul_vorlage (inhalt_summe, pfad, inhalt) VALUES ($1, 'n8n/bestand.n8n.json', '{}') ON CONFLICT DO NOTHING`, ['f'.repeat(64)]);
    for (const agent of ['helfer', 'a'.repeat(60), 'frueher']) {
      await apiTokenAnlegen(pool, { name: agent.slice(0, 40), scopes: ['vorgang_lesen'], bindung: { modul: KENNUNG, agent } });
    }
    await pool.query(`UPDATE cockpit.api_token SET zuletzt_benutzt_am = now() - interval '5 minutes' WHERE agent_kennung = 'helfer'`);
    const gespeichert = await einstellungenSpeichern(pool, { modul: KENNUNG, konto: 'konto-1', stand: await einstellungenStand(pool, KENNUNG), aenderungen: [{ einstellung: 'leise', wert: true }, { einstellung: 'schluessel', geheimnis: Buffer.from('x') }] });
    expect(gespeichert).toBe(true);
    pruefung = await pruefungGeprueft(pool, { quelle, manifest, versionVorher: '0.9.0', signatur: 'keine' });
    const stand = { nummer: randomUUID(), module: [{ kennung: KENNUNG, version: '0.9.0', inhaltSumme: 'f'.repeat(64) }] };
    const codeLauf = { stand, ergebnis: { geladen: [], gescheitert: [{ kennung: KENNUNG, grund: LANG.repeat(5) }] } };
    const zugangLesen = (): Promise<Zugang> =>
      Promise.resolve({ angemeldet: true, rolle, zweiterFaktorAktiv: true, benutzerId: 'konto-1', angemeldetSeit: new Date() });
    app = buildApp(
      { nodeEnv: 'test' },
      {
        pool,
        sitzungLesen: () => Promise.resolve({ sitzungVorhanden: true, zweiterFaktorAktiv: true }),
        zugangLesen,
        codeLauf,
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
    await pool.query('DELETE FROM cockpit.modul_vorlage');
    await pool.query('DELETE FROM cockpit.api_token');
    await ereignisseAbraeumen(pool);
    await pool.end();
  });

  async function breitePruefen(seite: Page, name: string): Promise<void> {
    const masse = await seite.evaluate<{ inhalt: number; fenster: number }>('({ inhalt: document.documentElement.scrollWidth, fenster: document.documentElement.clientWidth })');
    expect(masse.inhalt, name).toBeLessThanOrEqual(masse.fenster);
    if (process.env.MODUL_BILD_ORDNER) {
      await seite.screenshot({ path: join(process.env.MODUL_BILD_ORDNER, `${name}.png`), fullPage: true });
    }
  }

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
      await breitePruefen(seite, `${name}-${String(breite)}-${colorScheme}`);
    }
    // Nur die Betreuung sieht den Stand des Modulverzeichnisses.
    rolle = 'betreuer';
    await seite.goto(`${basis}/verwaltung/system/module`, { waitUntil: 'networkidle' });
    expect(await seite.content()).toContain('Module mit Code: nicht eingerichtet');
    await breitePruefen(seite, `module-betreuer-${String(breite)}-${colorScheme}`);
    rolle = 'betriebs_admin';
    await seite.goto(`${basis}/verwaltung/system/module/${KENNUNG}/einrichten`);
    const formular = seite.locator(`form[action$="/agent/helfer/token"]`);
    const bisher = await formular.locator('input[name="bisher"]').inputValue();
    await formular.getByRole('button').click();
    const token = await seite.locator('#agent-token').textContent();
    expect(token).toMatch(/^cpk_/);
    await breitePruefen(seite, `token-${String(breite)}-${colorScheme}`);
    await seite.reload();
    expect(await seite.content()).not.toContain(token);
    await breitePruefen(seite, `token-neu-geladen-${String(breite)}-${colorScheme}`);
    expect((await pool.query('SELECT 1 FROM cockpit.api_token WHERE id > $1 AND agent_kennung = $2', [bisher, 'helfer'])).rowCount).toBe(1);
    await kontext.close();
  });
});
