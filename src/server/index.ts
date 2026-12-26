import { realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { aufseherStarten, istKind, lebenszeichenStarten } from './aufseher.js';
import { loadEnv } from './env.js';
import { lizenzschluesselEntfernen } from './lizenzschluessel.js';

/**
 * Der Start des Cockpits: Umgebung lesen, dann Pool, Auth, Mailversand, App und Listen (`aufbau.ts`). Eigene Seiten kommen als Modul mit
 * Code dazu (`docs/modul-code.md`), nicht über diesen Einstieg.
 *
 * Mit `COCKPIT_MODULVERZEICHNIS` ist dieser Prozess nur der Aufseher (`aufseher.ts`); er startet denselben Einstieg noch einmal als Kind.
 *
 * Diese Datei importiert statisch nur, was der Aufseher braucht: Er läuft so lange wie der Container, jeder weitere Import kostet
 * dauerhaft Speicher. Den Kern holt `import()` erst in dem Prozess, der das Cockpit ist (Test: `test/aufseher-einstieg.test.ts`).
 */
export function cockpitStarten(): void {
  // Vor allem anderen: gilt für den Aufseher vor dem Start des Kindes wie für den Server vor dem Laden von Modulcode.
  lizenzschluesselEntfernen();
  const env = loadEnv();
  const { databaseUrl, modulverzeichnis } = env;

  if (!databaseUrl) {
    throw new Error('DATABASE_URL ist nicht gesetzt');
  }

  if (modulverzeichnis === undefined) {
    // Ohne `catch`: Ein Fehler beim Aufbau beendet den Prozess mit Meldung und Aufrufstapel.
    void import('./aufbau.js').then(({ imProzessStarten }) => imProzessStarten(env, databaseUrl));
    return;
  }
  if (istKind()) {
    // Vor dem Laden des Kerns: Auch währenddessen läuft das Kind nie ohne Aufseher weiter.
    lebenszeichenStarten();
    import('./aufbau.js')
      .then(({ alsKindStarten }) => alsKindStarten(env, databaseUrl, modulverzeichnis))
      .catch((fehler: unknown) => {
        process.stderr.write(`\nCOCKPIT STARTET NICHT\n${fehler instanceof Error ? (fehler.stack ?? fehler.message) : 'unbekannt'}\n\n`);
        process.exit(1);
      });
    return;
  }
  const einstieg = process.argv[1];
  if (einstieg === undefined) {
    throw new Error('Der Aufseher braucht die Datei, mit der das Cockpit gestartet wurde.');
  }
  aufseherStarten(einstieg, { ordner: path.resolve(modulverzeichnis) });
}

/**
 * Ist diese Datei der Einstieg des Prozesses (`node dist/server/index.js`) und nicht nur importiert? Wer sie
 * importiert (etwa der Einstieg eines erweiternden Projekts), startet selbst. `metaUrl` ist `import.meta.url` des Einstiegs.
 */
export function istEinstieg(metaUrl: string): boolean {
  const aufgerufen = process.argv[1];
  if (aufgerufen === undefined) {
    return false;
  }
  try {
    return realpathSync(aufgerufen) === realpathSync(fileURLToPath(metaUrl));
  } catch {
    return false;
  }
}

if (istEinstieg(import.meta.url)) {
  cockpitStarten();
}
