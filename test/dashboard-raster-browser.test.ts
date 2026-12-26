/**
 * Anordnen im echten Browser (COPI-264, Task 3): die Bearbeiten-Seite mit den echten Sicherheits-Headern (CSP unverändert),
 * ein Widget mit der Maus verschieben, ein anderes an der Ecke vergrößern, „Fertig" — das Dashboard zeigt danach die neuen
 * Plätze als Klassen, und kein Schritt hat die CSP verletzt.
 *
 * Dazu die Seitenleiste bei wenig Höhe (COPI-260): Menü und Fuß dürfen sich nicht überdecken, das misst nur ein Browser.
 *
 * Läuft nur mit `TEST_DATABASE_URL` und einem Chromium für Playwright: Playwrights eigenes oder das, welches
 * `HANDBUCH_BROWSER_PFAD` nennt (wie `npm run handbuch-bilder`). Ohne Browser wird der Test übersprungen, nicht rot.
 * `RASTER_BILD_PFAD` speichert zusätzlich ein Bild der Seite nach dem Vergrößern (1440 px breit).
 */
import type { FastifyInstance } from 'fastify';
import { existsSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { Writable } from 'node:stream';
import pg from 'pg';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { browserPfadAus } from '../scripts/handbuch/browser.js';
import type { Zugang } from '../src/auth/berechtigung.js';
import { buildApp } from '../src/server/app.js';
import { dashboardsAbraeumen } from './hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

const ICH = 'dashboard-raster-browser';
const BROWSER_PFAD = browserPfadAus(process.env);
const browserDa = existsSync(BROWSER_PFAD ?? chromium.executablePath());
/** Eine Zeile der Anzeige: 4 rem Zeile plus 1 rem Abstand (16 px je rem). */
const ZEILE_PX = 80;

describe.skipIf(!testDatenbankUrl || !browserDa)('Dashboard anordnen im Browser (Gridstack, CSP)', () => {
  let pool: pg.Pool;
  let app: FastifyInstance;
  let browser: Browser;
  let basis: string;

  async function widget(dashboardId: number, schluessel: string, position: number, groesse: string): Promise<number> {
    const ergebnis = await pool.query<{ id: string }>('INSERT INTO cockpit.dashboard_widget (dashboard_id, schluessel, position, groesse) VALUES ($1, $2, $3, $4) RETURNING id', [
      dashboardId,
      schluessel,
      position,
      groesse,
    ]);
    return Number(ergebnis.rows[0]?.id);
  }

  /** Zieht mit der Maus von der Mitte von `auswahl` um `dx`/`dy` Pixel, in kleinen Schritten wie ein Mensch. */
  async function ziehen(seite: Page, auswahl: string, dx: number, dy: number): Promise<void> {
    const kasten = await seite.locator(auswahl).boundingBox();
    if (kasten === null) {
      throw new Error(`${auswahl} ist nicht sichtbar`);
    }
    const x = kasten.x + kasten.width / 2;
    const y = kasten.y + kasten.height / 2;
    await seite.mouse.move(x, y);
    await seite.mouse.down();
    await seite.mouse.move(x + dx, y + dy, { steps: 20 });
    await seite.mouse.up();
  }

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: testDatenbankUrl });
    await dashboardsAbraeumen(pool);
    await pool.query(`INSERT INTO cockpit."user" (id, name, email, "emailVerified", rolle) VALUES ($1, 'Raster', $2, true, 'betriebs_admin') ON CONFLICT (id) DO NOTHING`, [
      ICH,
      `${ICH}@example.org`,
    ]);
    const zugangLesen = (): Promise<Zugang> => Promise.resolve({ angemeldet: true, rolle: 'betreuer', zweiterFaktorAktiv: true, benutzerId: ICH });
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
    await dashboardsAbraeumen(pool);
    await pool.query('DELETE FROM cockpit."user" WHERE id = $1', [ICH]);
    await pool.end();
  });

  it('verschieben und vergrößern, Fertig: das Dashboard zeigt die neuen Plätze, keine CSP-Verletzung', { timeout: 60_000 }, async () => {
    const ergebnis = await pool.query<{ id: string }>(`INSERT INTO cockpit.dashboard (titel, besitzer_id, erstellt_von) VALUES ('Raster im Browser', $1, $1) RETURNING id`, [ICH]);
    const id = Number(ergebnis.rows[0]?.id);
    const meldungen = await widget(id, 'kern.meldungen-letzte', 0, '2x1');
    const agenten = await widget(id, 'kern.agenten-status', 1, '1x1');

    const kontext = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'de-DE', reducedMotion: 'reduce' });
    const seite = await kontext.newPage();
    const verstoesse: string[] = [];
    seite.on('console', (nachricht) => {
      if (/Content Security Policy/i.test(nachricht.text())) {
        verstoesse.push(nachricht.text());
      }
    });
    seite.on('pageerror', (fehler) => verstoesse.push(`Skriptfehler: ${fehler.message}`));
    // Jede Verletzung meldet auch das Ereignis `securitypolicyviolation`; das Skript wird per CDP eingesetzt, nicht als Inline-Skript.
    await seite.addInitScript({
      content: "document.addEventListener('securitypolicyviolation', (e) => console.error('Content Security Policy: ' + e.violatedDirective + ' ' + e.blockedURI));",
    });

    const antwort = await seite.goto(`${basis}/dashboard/${String(id)}/bearbeiten`, { waitUntil: 'networkidle' });
    expect(antwort?.headers()['content-security-policy']).toContain("style-src 'self'");
    await seite.locator('[data-raster].grid-stack').waitFor();
    expect(await seite.locator('details[data-raster-genau][open]').count()).toBe(0);

    const spalte = ((await seite.locator('[data-raster]').boundingBox())?.width ?? 0) / 12;
    // „Agenten-Status“ (Spalte 9, Zeile 1) nach Spalte 1, Zeile 6: erst nach unten, dann nach links, ohne über „Letzte Meldungen“ zu fahren.
    const kopf = `[gs-id="${String(agenten)}"] .raster-kopf`;
    await ziehen(seite, kopf, 0, 5 * ZEILE_PX);
    await ziehen(seite, kopf, -8 * spalte, 0);
    // „Letzte Meldungen“ (8 × 4) an der Ecke um 2 Spalten und 1 Zeile größer.
    await seite.locator(`[gs-id="${String(meldungen)}"]`).hover();
    await ziehen(seite, `[gs-id="${String(meldungen)}"] > .ui-resizable-se`, 2 * spalte, ZEILE_PX);
    await expect.poll(() => seite.locator(`[gs-id="${String(meldungen)}"] [data-raster-platz]`).textContent()).toBe('Spalte 1 · Zeile 1 · 10 × 5');
    if (process.env.RASTER_BILD_PFAD) {
      await seite.screenshot({ path: process.env.RASTER_BILD_PFAD, fullPage: true });
    }

    await Promise.all([seite.waitForURL(`${basis}/dashboard/${String(id)}`), seite.getByRole('button', { name: 'Fertig' }).click()]);

    // Das HTML, wie der Server es schickt (im Browser ersetzt `dashboard.js` die Platzhalter schon durch die Fragmente).
    const html = await (await kontext.request.get(seite.url())).text();
    expect(html).toMatch(new RegExp(`class="widget rx-0 rb-10 ry-0 rh-5" data-widget-src="/widget/kern\\.meldungen-letzte\\?w=${String(meldungen)}&amp;r=1"`));
    expect(html).toMatch(new RegExp(`class="widget rx-0 rb-4 ry-5 rh-4" data-widget-src="/widget/kern\\.agenten-status\\?w=${String(agenten)}&amp;r=1"`));
    await seite.waitForLoadState('networkidle');
    expect(verstoesse).toEqual([]);
    await kontext.close();
  });

  it.each([
    ['Seitenleiste am Desktop', { width: 1440, height: 360 }, false],
    ['Schublade am Handy', { width: 390, height: 360 }, true],
  ])('%s: ist das Menü höher als das Fenster, rollt es, statt unter den Fuß zu rutschen', { timeout: 60_000 }, async (_, viewport, alsSchublade) => {
    const kontext = await browser.newContext({ viewport, locale: 'de-DE', reducedMotion: 'reduce' });
    const seite = await kontext.newPage();
    await seite.goto(`${basis}/konto`, { waitUntil: 'networkidle' });
    if (alsSchublade) {
      await seite.locator('.kopfzeile-menue').click();
    }
    const letzter = seite.locator('.hauptnav a').last();
    await letzter.waitFor();
    const leiste = await seite.locator('.schublade').evaluate((e) => ({ inhalt: e.scrollHeight, hoehe: e.clientHeight }));
    expect(leiste.inhalt).toBeGreaterThan(leiste.hoehe);
    const unten = await letzter.boundingBox();
    const fuss = await seite.locator('.rahmen-fuss').boundingBox();
    expect((unten?.y ?? Infinity) + (unten?.height ?? 0)).toBeLessThanOrEqual(fuss?.y ?? 0);
    await kontext.close();
  });
});
