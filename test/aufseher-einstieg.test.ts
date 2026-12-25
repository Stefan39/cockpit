/**
 * Der Aufseher lebt so lange wie der Container: Sein Einstieg (`src/server/index.ts`) lädt nur, was er braucht, nie den Kern
 * (COPI-261). Geprüft am echten Prozess, mit allem, was er statisch oder dynamisch lädt. Sein Kind endet hier ohne Datenbank sofort.
 */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { codeOrdnerEntfernen, leererOrdner } from './modul-code-hilfen.js';

/** Schreibt im Aufseher (nicht im Kind) jede geladene Datei mit; `tsx` selbst zählt nicht. */
const MITSCHREIBEN = `
import { appendFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
if (process.env.COCKPIT_AUFSEHER === undefined) {
  registerHooks({
    load(url, kontext, weiter) {
      appendFileSync(process.env.GELADEN, url + '\\n');
      return weiter(url, kontext);
    },
  });
}
`;

/** Was der Aufseher aus `src` braucht. Kommt etwas dazu, kostet es jede Instanz dauerhaft Speicher. */
const AUFSEHER_DATEIEN = [
  'installer/quelle.ts',
  'module/code/signatur.ts',
  'module/code/verzeichnis.ts',
  'module/code/zeiten.ts',
  'server/aufseher.ts',
  'server/env.ts',
  'server/index.ts',
  'server/json-log.ts',
  'server/lizenzschluessel.ts',
  'status/wartungsfenster.ts',
];

afterAll(codeOrdnerEntfernen);

describe('Einstieg des Aufsehers', () => {
  it('lädt weder den Kern noch ein Paket', async () => {
    const ordner = leererOrdner();
    const haken = path.join(ordner, 'mitschreiben.mjs');
    const geladen = path.join(ordner, 'geladen.txt');
    writeFileSync(haken, MITSCHREIBEN);
    const prozess = spawn(process.execPath, ['--import', 'tsx', '--import', pathToFileURL(haken).href, 'src/server/index.ts'], {
      // Port 1: Das Kind erreicht keine Datenbank und endet, der Aufseher mit ihm.
      env: { PATH: process.env.PATH ?? '', DATABASE_URL: 'postgres://niemand@127.0.0.1:1/keine', COCKPIT_MODULVERZEICHNIS: ordner, GELADEN: geladen },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let ausgabe = '';
    prozess.stdout.on('data', (stueck: Buffer) => (ausgabe += stueck.toString()));
    prozess.stderr.on('data', (stueck: Buffer) => (ausgabe += stueck.toString()));
    await once(prozess, 'close');
    expect(ausgabe).toContain('der Aufseher endet auch');

    const urls = readFileSync(geladen, 'utf8').split('\n').filter((url) => url.startsWith('file:'));
    const quellen = pathToFileURL(path.resolve('src')).href + '/';
    expect(urls.filter((url) => url.includes('/node_modules/') && !url.includes('/node_modules/tsx/'))).toEqual([]);
    expect([...new Set(urls.filter((url) => url.startsWith(quellen)).map((url) => url.slice(quellen.length)))].sort()).toEqual(AUFSEHER_DATEIEN);
  }, 30_000);
});
