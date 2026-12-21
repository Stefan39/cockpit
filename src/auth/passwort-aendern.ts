/**
 * Das eigene Passwort ändern (COPI-269) — nach einer frischen Bestätigung durch einen vorhandenen Faktor, nicht durch
 * das alte Passwort. So lässt sich ein vergessenes Passwort ersetzen, solange man angemeldet ist und einen Faktor hat.
 * Die Bestätigung prüft die Route (`routes/sicherheit.ts`); diese Datei setzt nur um.
 *
 * In **einer** Transaktion: der neue Hash in `account.password` (nur der Zugang mit Passwort, `providerId =
 * 'credential'`), alle **anderen** Sitzungen des Kontos beendet (wer das alte Passwort kannte, ist danach draußen; die
 * eigene Sitzung bleibt), und der Protokolleintrag. Gilt eines nicht, gilt keins.
 *
 * Sitzungen sind technische Kurzzeitdaten und dürfen gelöscht werden (Ausnahme in Migration 0025).
 */
import type pg from 'pg';
import { inTransaktion } from '../datenbank/transaktion.js';
import { protokollSchreiben } from './protokoll.js';

export interface PasswortGeaendert {
  /** Wie viele andere Sitzungen beendet wurden. */
  readonly beendeteSitzungen: number;
}

/**
 * Setzt den schon berechneten Argon2id-Hash (`passwortHashen`, außerhalb der Transaktion: Argon2id rechnet, bevor eine
 * Zeile gesperrt ist). `undefined`, wenn das Konto keinen Zugang mit Passwort hat — dann ändert sich nichts.
 */
export async function passwortAendern(
  pool: pg.Pool,
  benutzerId: string,
  passwortHash: string,
  eigeneSitzungId: string,
): Promise<PasswortGeaendert | undefined> {
  return inTransaktion(pool, async (client) => {
    const gesetzt = await client.query(
      `UPDATE cockpit.account SET password = $2, "updatedAt" = now()
        WHERE "userId" = $1 AND "providerId" = 'credential'`,
      [benutzerId, passwortHash],
    );
    if (gesetzt.rowCount !== 1) {
      return undefined;
    }
    const beendet = await client.query('DELETE FROM cockpit.session WHERE "userId" = $1 AND id <> $2', [benutzerId, eigeneSitzungId]);
    await protokollSchreiben(client, {
      art: 'passwort_geaendert',
      akteur: benutzerId,
      // Nur wie viele, nie welche: Sitzungen sind keine Protokollgegenstände.
      einzelheiten: { anzahl: beendet.rowCount ?? 0 },
    });
    return { beendeteSitzungen: beendet.rowCount ?? 0 };
  });
}
