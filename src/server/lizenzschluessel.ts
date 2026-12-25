/**
 * `COCKPIT_LIZENZSCHLUESSEL` gehört nur zum Installer (COPI-261). Die Compose-Vorlagen geben ihn dem Cockpit nicht; steht er
 * trotzdem in seiner Umgebung, etwa über eine `env_file` für alle Dienste, nimmt das Cockpit ihn vor allem anderen aus
 * `process.env`, damit er nicht an das Kind des Aufsehers weitergeht. Das ist nur ein Notbehelf: `/proc/<pid>/environ` des
 * Prozesses, der ihn beim Start bekam, bleibt unverändert, und Modulcode mit derselben UID kann den Wert dort weiter lesen.
 */
import { jsonLog } from './json-log.js';

export function lizenzschluesselEntfernen(umgebung: NodeJS.ProcessEnv = process.env): void {
  const gesetzt = (umgebung.COCKPIT_LIZENZSCHLUESSEL ?? '') !== '';
  delete umgebung.COCKPIT_LIZENZSCHLUESSEL;
  if (gesetzt) {
    jsonLog.warn({}, 'COCKPIT_LIZENZSCHLUESSEL gehört nur zum Installer und wurde aus der Umgebung des Cockpits entfernt.');
  }
}
