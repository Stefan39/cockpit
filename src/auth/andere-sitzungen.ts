/**
 * Alle anderen Sitzungen eines Kontos beenden: beim Passwortwechsel (COPI-269) und wenn ein zweiter Faktor entfernt wird
 * (COPI-279). Die eigene Sitzung bleibt. Sitzungen sind technische Kurzzeitdaten und dürfen gelöscht werden (Ausnahme in
 * Migration 0025).
 */
import type pg from 'pg';

/** Läuft in der Transaktion des Aufrufers, zusammen mit seiner Änderung und seinem Protokoll. Liefert die Anzahl. */
export async function andereSitzungenBeenden(client: pg.PoolClient, benutzerId: string, eigeneSitzungId: string): Promise<number> {
  const beendet = await client.query('DELETE FROM cockpit.session WHERE "userId" = $1 AND id <> $2', [benutzerId, eigeneSitzungId]);
  return beendet.rowCount ?? 0;
}
