/** Druckt ein HTML-Dokument mit Chromium als PDF, prüft es vorher und liest die Seiten der Sprungziele. */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Browser, BrowserContext, Page } from 'playwright';
import type { Druck, Seitenzahlen } from './durchgaenge.js';
import { SATZBREITE_MM } from './vorlage.js';

const PIXEL_JE_MM = 96 / 25.4;

/**
 * Läuft im Browser und nennt, was nicht gedruckt werden darf: fehlende Bilder und Schriften und alles, was breiter ist als der
 * Satzspiegel (Chromium verkleinert sonst stillschweigend das ganze Dokument).
 */
const PRUEFUNG = `(async () => {
  const funde = [];
  const kurz = (element) => element.tagName.toLowerCase() + ' „' + (element.getAttribute('src') ?? element.textContent ?? '').trim().slice(0, 60) + '“';
  await Promise.all([...document.fonts].map((schrift) => schrift.load().catch(() => undefined)));
  for (const schrift of document.fonts) {
    if (schrift.status !== 'loaded') funde.push('Schrift nicht geladen: ' + schrift.family + ' ' + schrift.weight + ' ' + schrift.style);
  }
  await Promise.all([...document.images].map((bild) => bild.decode().catch(() => undefined)));
  for (const bild of document.images) {
    if (bild.naturalWidth === 0) funde.push('Bild nicht geladen: ' + kurz(bild));
  }
  const breite = document.documentElement.clientWidth;
  const zuBreit = new Set();
  for (const element of document.body.querySelectorAll('*')) {
    const ueberhang = ['TD', 'TH', 'PRE', 'P', 'LI'].includes(element.tagName) && element.scrollWidth > element.clientWidth + 1;
    if (!ueberhang && element.getBoundingClientRect().right <= breite + 1) continue;
    if (![...zuBreit].some((gemeldet) => gemeldet.contains(element))) funde.push('Zu breit: ' + kurz(element));
    zuBreit.add(element);
  }
  return funde;
})()`;

/** Lässt nur lokale Dateien und eingebettete Daten zu; was ins Netz wollte, steht danach in der Liste. */
async function netzSperren(seite: Page): Promise<string[]> {
  const gesperrt: string[] = [];
  await seite.route(/.*/, async (route) => {
    const adresse = route.request().url();
    if (/^(file|data):/.test(adresse)) {
      await route.continue();
      return;
    }
    gesperrt.push(adresse);
    await route.abort();
  });
  return gesperrt;
}

async function pdfErzeugen(browser: Browser, html: string): Promise<Uint8Array> {
  const ordner = mkdtempSync(path.join(tmpdir(), 'cockpit-handbuch-'));
  let kontext: BrowserContext | undefined;
  try {
    kontext = await browser.newContext({ offline: true, viewport: { width: Math.floor(SATZBREITE_MM * PIXEL_JE_MM), height: 900 } });
    const datei = path.join(ordner, 'handbuch.html');
    writeFileSync(datei, html);
    const seite = await kontext.newPage();
    const gesperrt = await netzSperren(seite);
    await seite.emulateMedia({ media: 'print' });
    await seite.goto(pathToFileURL(datei).href, { waitUntil: 'load' });
    // Erst prüfen, dann `gesperrt` lesen: Die Prüfung lädt Schriften, die bis dahin niemand gebraucht hat.
    const maengel = await seite.evaluate<string[]>(PRUEFUNG);
    const funde = [...gesperrt.map((adresse) => `Anfrage ins Netz: ${adresse}`), ...maengel];
    if (funde.length > 0) {
      throw new Error(`Das Handbuch lässt sich so nicht drucken:\n${funde.map((fund) => `- ${fund}`).join('\n')}`);
    }
    return await seite.pdf({ preferCSSPageSize: true, printBackground: true, outline: true, tagged: true });
  } finally {
    rmSync(ordner, { recursive: true, force: true });
    await kontext?.close();
  }
}

/** Die Seite jedes Sprungziels; fehlt eines im PDF, bricht der Druck ab. */
export async function seitenLesen(pdf: Uint8Array, ziele: readonly string[]): Promise<Seitenzahlen> {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  // pdf.js übernimmt den Speicher und nimmt keinen `Buffer`, deshalb eine Kopie.
  const auftrag = getDocument({ data: new Uint8Array(pdf), verbosity: 0 });
  try {
    const dokument = await auftrag.promise;
    const seiten = new Map<string, number>();
    for (const ziel of ziele) {
      const stelle = await dokument.getDestination(ziel);
      if (stelle === null) {
        throw new Error(`Die Überschrift „${ziel}“ aus dem Inhaltsverzeichnis hat im PDF keine Seite.`);
      }
      seiten.set(ziel, (await dokument.getPageIndex(stelle[0])) + 1);
    }
    return seiten;
  } finally {
    await auftrag.destroy();
  }
}

export async function drucken(browser: Browser, html: string, ziele: readonly string[]): Promise<Druck> {
  const pdf = await pdfErzeugen(browser, html);
  return { pdf, seiten: await seitenLesen(pdf, ziele) };
}
