/**
 * Das Modul „Kundengewinnung" für `./dev demo` (COPI-272): die Kennzahlen-Seite mit Quoten, Trichter und
 * Vergleichstabelle, mit genau den Beispielzahlen aus `docs/beispiele/v_modul_kundengewinnung.sql`.
 *
 * **Nur lokal** wie das ganze Demo-Skript (`demo-daten.ts`). Die Beispiel-View zählt ihre Tage von `CURRENT_DATE` zurück,
 * also von der Uhr der Datenbank. Die Demo hat ihre eigene Uhr (`VORSCHAU_JETZT`, für die Bilder des Handbuchs): hier
 * tritt deshalb der Tag von `jetzt` an die Stelle von `CURRENT_DATE`. Wiederholbar, die View wird ersetzt.
 */
import { readFileSync } from 'node:fs';
import type pg from 'pg';
import { modulEinspielen } from '../../src/module/modul-speicher.js';

const VIEW_DATEI = 'docs/beispiele/v_modul_kundengewinnung.sql';
const MODUL_YAML_DATEI = 'docs/beispiele/kundengewinnung.cockpit.yaml';

const BERLINER_TAG = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin' });

export async function kundengewinnungEinspielen(pool: pg.Pool, jetzt: Date, akteur: string): Promise<string> {
  const view = readFileSync(VIEW_DATEI, 'utf8')
    .replace('CREATE VIEW', 'CREATE OR REPLACE VIEW')
    .replaceAll('CURRENT_DATE', `'${BERLINER_TAG.format(jetzt)}'::date`);
  await pool.query(view);
  // Das Beispiel gehört nur dem Betreuer; in der Demo sieht es auch der Betriebs-Admin, für das Handbuch.
  const rohtext = readFileSync(MODUL_YAML_DATEI, 'utf8').replace('rollen: [betreuer]', 'rollen: [betreuer, betriebs_admin]');
  const ergebnis = await modulEinspielen(pool, {
    rohtext,
    akteur,
    herkunft: 'scripts/dev/demo-kundengewinnung.ts',
  });
  if (!ergebnis.ok) {
    throw new Error(`Modul „Kundengewinnung" konnte nicht eingespielt werden: ${ergebnis.grund}`);
  }
  return `Modul ${ergebnis.kennung}: ${ergebnis.status}, Version ${String(ergebnis.version)}.`;
}
