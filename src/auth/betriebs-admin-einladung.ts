/**
 * Wann die Betreuung eines Kunden einen Betriebs-Admin einladen darf (COPI-259, F1N, Entscheidung Stefan 16.12.2026): nur, wenn es
 * keinen aktiven gibt. Aktiv ist ein Konto mit Rolle `betriebs_admin`, das aktiviert und nicht gelöscht ist; ein ausgesperrter
 * Betriebs-Admin zählt mit (sein Zugang kommt über das Zurücksetzen per Mail zurück). Auf der Betreiber-Instanz und für den
 * Betriebs-Admin selbst ändert sich nichts.
 *
 * Eine Stelle für die Frage: Seite (Knopf), Einladung (GET, POST), Speicher (`einladungAnlegen`, unter Sperre) und das Einlösen.
 */
import type pg from 'pg';
import { einladbareRollen, ROLLE_ADMIN, ROLLE_BETREUER, type VergebbareRolle, type Zugang } from './berechtigung.js';
import type { Abfrager } from './protokoll.js';

/** Sperrschlüssel (advisory, je Transaktion): Einladungen eines Betriebs-Admins durch die Betreuung laufen nacheinander. */
export const ADMIN_EINLADUNG_SPERRE = 7_412_903;

/** Gibt es einen aktiven Betriebs-Admin? */
export async function aktiverAdminVorhanden(db: Abfrager): Promise<boolean> {
  const ergebnis = await db.query<{ vorhanden: boolean }>(
    'SELECT EXISTS (SELECT 1 FROM cockpit."user" WHERE rolle = $1 AND aktiviert_am IS NOT NULL AND geloescht_am IS NULL) AS vorhanden',
    [ROLLE_ADMIN],
  );
  return ergebnis.rows[0]?.vorhanden === true;
}

/** Gilt für diesen Zugang die Einschränkung? Die Betreuung eines Kunden, nicht die der Betreiber-Instanz. */
export function adminEinladungBeschraenkt(zugang: Zugang): boolean {
  return zugang.rolle === ROLLE_BETREUER && zugang.betreiberInstanz !== true;
}

/** Die Rollen, die dieser Zugang jetzt einladen darf: `einladbareRollen`, für die Betreuung ohne `betriebs_admin`, solange einer aktiv ist. */
export async function einladbareRollenFuer(pool: Pick<pg.Pool, 'query'>, zugang: Zugang): Promise<readonly VergebbareRolle[]> {
  const rollen = einladbareRollen(zugang);
  if (!rollen.includes(ROLLE_ADMIN) || !adminEinladungBeschraenkt(zugang) || !(await aktiverAdminVorhanden(pool))) {
    return rollen;
  }
  return rollen.filter((rolle) => rolle !== ROLLE_ADMIN);
}

/** Eine Einladung eines Betriebs-Admins durch die Betreuung, obwohl schon einer aktiv ist. */
export class AktiverAdminVorhandenFehler extends Error {
  constructor() {
    super('Es gibt bereits einen aktiven Betriebs-Admin.');
    this.name = 'AktiverAdminVorhandenFehler';
  }
}

/**
 * Prüft in der laufenden Transaktion noch einmal, unter einer Sperre: wirft `AktiverAdminVorhandenFehler`, wenn einer aktiv ist.
 * Die Sperre hält bis zum Ende der Transaktion; gleichzeitige Einladungen warten und sehen dann den Stand danach.
 */
export async function ohneAktivenAdminSicherstellen(client: pg.PoolClient): Promise<void> {
  await client.query('SELECT pg_advisory_xact_lock($1)', [ADMIN_EINLADUNG_SPERRE]);
  if (await aktiverAdminVorhanden(client)) {
    throw new AktiverAdminVorhandenFehler();
  }
}

/**
 * Gilt diese Einladung beim Einlösen nicht mehr? Ja, wenn die Betreuung eines Kunden sie für einen Betriebs-Admin ausgestellt hat
 * und inzwischen einer aktiv ist. Die Einladung bleibt dann offen (sie verfällt nach 3 Stunden) und legt nichts an.
 */
export async function einladungHinfaellig(db: Abfrager, einladungId: string, betreiberInstanz: boolean): Promise<boolean> {
  if (betreiberInstanz) {
    return false;
  }
  const ergebnis = await db.query<{ betreuung: boolean }>(
    `SELECT (u.rolle = $2) AS betreuung
       FROM cockpit.einladung e LEFT JOIN cockpit."user" u ON u.id = e.eingeladen_von
      WHERE e.id = $1 AND e.rolle = $3`,
    [einladungId, ROLLE_BETREUER, ROLLE_ADMIN],
  );
  return ergebnis.rows[0]?.betreuung === true && (await aktiverAdminVorhanden(db));
}
