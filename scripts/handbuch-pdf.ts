/**
 * `npm run handbuch-pdf -- [--teil <teil>] [--ziel <ordner>]` (COPI-262): druckt das Handbuch als PDF, ohne Angabe alle vier Teile
 * nach `handbuch-pdf/`. Die Texte kommen aus `docs/`, die Version aus `package.json`.
 *
 * Den Browser nennt `HANDBUCH_BROWSER_PFAD` wie bei `npm run handbuch-bilder`; ohne die Variable startet Playwrights eigenes
 * Chromium. Das Datum auf der Titelseite ist das des letzten Commits, `HANDBUCH_STAND` (JJJJ-MM-TT) ersetzt es.
 * Verweise ins Repo zeigen auf den Tag der Version; vor dem Release gibt es ihn noch nicht. Der Lauf gehört nicht in `npm test`.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { direktStarten } from './dev/direkt-starten.js';
import { browserStarten } from './handbuch/browser.js';
import { drucken } from './handbuch/drucken.js';
import { inDurchgaengenDrucken } from './handbuch/durchgaenge.js';
import { TEILE, type Teil } from './handbuch/regeln.js';
import { htmlBauen, verzeichnisZiele } from './handbuch/zusammensetzen.js';

export interface Argumente {
  readonly teile: readonly Teil[];
  readonly ziel: string;
}

const istTeil = (name: string): name is Teil => (TEILE as readonly string[]).includes(name);

export function argumenteLesen(argumente: readonly string[]): Argumente {
  const { values } = parseArgs({ args: [...argumente], options: { teil: { type: 'string' }, ziel: { type: 'string', default: 'handbuch-pdf' } } });
  if (values.teil === undefined) {
    return { teile: TEILE, ziel: values.ziel };
  }
  if (!istTeil(values.teil)) {
    throw new Error(`Den Teil „${values.teil}“ gibt es nicht. Möglich sind: ${TEILE.join(', ')}.`);
  }
  return { teile: [values.teil], ziel: values.ziel };
}

export const pdfName = (teil: Teil, version: string): string => `cockpit-handbuch-${teil}-${version}.pdf`;

/** „2026-12-27“ als „27. Dezember 2026“. */
export function standText(datum: string): string {
  const zeit = new Date(`${datum}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(datum) || Number.isNaN(zeit.getTime()) || !zeit.toISOString().startsWith(datum)) {
    throw new Error(`„${datum}“ ist kein Datum der Form JJJJ-MM-TT.`);
  }
  return new Intl.DateTimeFormat('de-DE', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(zeit);
}

const letzterCommit = (): string => execFileSync('git', ['log', '-1', '--format=%cs'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

/** Das Datum für die Titelseite: `HANDBUCH_STAND`, sonst das des letzten Commits. */
export function standBestimmen(umgebung: Readonly<Record<string, string | undefined>>, commitDatum: () => string = letzterCommit): string {
  const gesetzt = umgebung.HANDBUCH_STAND;
  if (gesetzt !== undefined && gesetzt !== '') {
    return standText(gesetzt);
  }
  let datum: string;
  try {
    datum = commitDatum();
  } catch (fehler) {
    throw new Error('Das Datum des letzten Commits ist nicht lesbar (kein Git-Repo?). Nennen Sie es in HANDBUCH_STAND, etwa HANDBUCH_STAND=2026-12-27.', { cause: fehler });
  }
  return standText(datum);
}

async function main(): Promise<void> {
  const { teile, ziel } = argumenteLesen(process.argv.slice(2));
  const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
  const stand = standBestimmen(process.env);
  mkdirSync(ziel, { recursive: true });
  const browser = await browserStarten();
  try {
    for (const teil of teile) {
      const ziele = verzeichnisZiele(teil);
      const { pdf } = await inDurchgaengenDrucken((seitenzahlen) => drucken(browser, htmlBauen(teil, { version, stand, ...(seitenzahlen === undefined ? {} : { seitenzahlen }) }), ziele));
      const datei = path.join(ziel, pdfName(teil, version));
      writeFileSync(datei, pdf);
      console.warn(`${datei} (${(pdf.length / 1_000_000).toFixed(1).replace('.', ',')} MB)`);
    }
  } finally {
    await browser.close();
  }
}

direktStarten(import.meta.url, main);
