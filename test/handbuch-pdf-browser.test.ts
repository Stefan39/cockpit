/**
 * Die Prüfung vor dem Druck des Handbuchs (COPI-262) im echten Browser: Was zu breit ist oder ins Netz will, bricht den Druck ab.
 *
 * Läuft nur mit einem Chromium für Playwright oder `HANDBUCH_BROWSER_PFAD` (wie `dashboard-raster-browser.test.ts`).
 */
import { existsSync } from 'node:fs';
import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { browserPfadAus, browserStarten } from '../scripts/handbuch/browser.js';
import { drucken } from '../scripts/handbuch/drucken.js';
import { dokument } from '../scripts/handbuch/vorlage.js';

const browserDa = existsSync(browserPfadAus(process.env) ?? chromium.executablePath());

describe.skipIf(!browserDa)('Handbuch-PDF im Browser', () => {
  let browser: Browser;

  const mitInhalt = (inhalt: string): string =>
    dokument({ titel: 'Handbuch', version: '1.0.0', stand: '1. Januar 2027', verzeichnis: '<a href="#k1">Eins</a>', inhalt: `<section class="kapitel"><h1 id="k1">Eins</h1>${inhalt}</section>` });

  beforeAll(async () => {
    browser = await browserStarten();
  });
  afterAll(async () => {
    await browser.close();
  });

  it('druckt und nennt die Seite jeder Überschrift', async () => {
    const { pdf, seiten } = await drucken(browser, mitInhalt('<p>Text.</p>'), ['k1']);
    expect(Buffer.from(pdf.slice(0, 5)).toString()).toBe('%PDF-');
    expect(seiten).toEqual(new Map([['k1', 3]]));
  });

  it('bricht ab, wenn etwas breiter ist als der Satzspiegel', async () => {
    await expect(drucken(browser, mitInhalt('<p style="width: 300mm">Zu lang.</p>'), ['k1'])).rejects.toThrow('- Zu breit: p „Zu lang.“');
  });

  it('bricht ab, wenn das Dokument beim Laden etwas aus dem Netz holt', async () => {
    await expect(drucken(browser, mitInhalt('<img src="https://bild.invalid/a.png">'), ['k1'])).rejects.toThrow('- Anfrage ins Netz: https://bild.invalid/a.png');
  });

  it('bemerkt auch Anfragen, die erst die Prüfung auslöst', async () => {
    const schrift = "<style>@font-face { font-family: 'Fremd'; src: url('https://schrift.invalid/a.woff2'); }</style>";
    await expect(drucken(browser, mitInhalt(schrift), ['k1'])).rejects.toThrow('- Anfrage ins Netz: https://schrift.invalid/a.woff2');
  });

  it('schließt die Seite auch nach einem Abbruch', () => {
    expect(browser.contexts()).toEqual([]);
  });
});
