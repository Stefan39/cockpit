/** Das Lebenszeichen des Installers in `cockpit.installer` (COPI-261, Migration 0082): eine Zeile. */
import type { Abfrager } from '../auth/protokoll.js';

/** Ab so lange ohne Meldung fehlt der Installer. */
const FEHLT_AB_MS = 2 * 60_000;

export type InstallerStand = 'verbunden' | 'fehlt';

export async function installerMelden(db: Abfrager, version: string): Promise<void> {
  await db.query(
    `INSERT INTO cockpit.installer (version) VALUES ($1)
     ON CONFLICT (id) DO UPDATE SET version = EXCLUDED.version, gemeldet_am = now()`,
    [version],
  );
}

export async function installerMeldungLesen(db: Abfrager): Promise<{ readonly version: string; readonly gemeldetAm: Date } | undefined> {
  const zeile = (await db.query<{ version: string; gemeldet_am: Date }>('SELECT version, gemeldet_am FROM cockpit.installer')).rows[0];
  return zeile === undefined ? undefined : { version: zeile.version, gemeldetAm: zeile.gemeldet_am };
}

/** Wie `InstallerStand`, unterscheidet aber, ob sich je ein Installer gemeldet hat: ohne ihn läuft die Instanz wie bisher. */
export type InstallerZustand = InstallerStand | 'nie';

export async function installerZustand(db: Abfrager, jetzt: Date): Promise<InstallerZustand> {
  const ergebnis = await db.query<{ gemeldet_am: Date }>('SELECT gemeldet_am FROM cockpit.installer');
  const gemeldet = ergebnis.rows[0]?.gemeldet_am;
  if (gemeldet === undefined) {
    return 'nie';
  }
  return jetzt.getTime() - gemeldet.getTime() < FEHLT_AB_MS ? 'verbunden' : 'fehlt';
}

export async function installerStand(db: Abfrager, jetzt: Date): Promise<InstallerStand> {
  return (await installerZustand(db, jetzt)) === 'verbunden' ? 'verbunden' : 'fehlt';
}
