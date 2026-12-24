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

export async function installerStand(db: Abfrager, jetzt: Date): Promise<InstallerStand> {
  const ergebnis = await db.query<{ gemeldet_am: Date }>('SELECT gemeldet_am FROM cockpit.installer');
  const gemeldet = ergebnis.rows[0]?.gemeldet_am;
  return gemeldet !== undefined && jetzt.getTime() - gemeldet.getTime() < FEHLT_AB_MS ? 'verbunden' : 'fehlt';
}
