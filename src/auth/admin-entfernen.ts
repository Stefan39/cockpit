/**
 * Einen Betriebs-Admin entfernen (COPI-279, K1 und K2): der eine Weg dafür, von der Seite Benutzer wie von der Seite
 * Betriebs-Admins. Wer das darf, sagt die Route (`erlaubteAktionen`, `betriebs_admins_betreuen`); hier wird in **einer**
 * Transaktion noch einmal geprüft:
 *
 *   * unter der Sperre `ADMIN_EINLADUNG_SPERRE`, **vor** jeder Zeilensperre: Entfernungen laufen nacheinander, zwei
 *     Betriebs-Admins, die sich gleichzeitig entfernen, lassen genau einen übrig;
 *   * den Handelnden: nicht gelöscht, zweiter Faktor aktiv, Betriebs-Admin oder gültige Betreuer-Person;
 *   * die übrigen Betriebs-Admins: ihre Zeilen bleiben bis zum Ende gesperrt, noch vor der des Ziels;
 *   * das Ziel an der gesperrten Zeile: (noch) ein Betriebs-Admin;
 *   * dass danach ein anderer Betriebs-Admin mit zweitem Faktor bleibt. Ein gesperrter zählt nicht. `ausnahme` gilt nur
 *     dem Hauptbetreuer der Betreiber-Instanz.
 */
import type pg from 'pg';
import { ROLLE_ADMIN, ROLLE_BETREUER } from './berechtigung.js';
import { ADMIN_EINLADUNG_SPERRE } from './betriebs-admin-einladung.js';
import { amKonto, kontoLoeschenUndEinladungen, type BearbeitenErgebnis, type Handelnder } from './benutzer-bearbeiten-speicher.js';
import { betreuerGueltigSql } from './betreuer-gueltig.js';
import { unbrauchbarerPasswortHash } from './konto-loeschen.js';

/** Außer dem Ziel bleibt kein Betriebs-Admin mit Zugang. */
class LetzterAdminFehler extends Error {
  constructor() {
    super('Es bliebe kein Betriebs-Admin mit Zugang.');
    this.name = 'LetzterAdminFehler';
  }
}

/**
 * Darf der Handelnde das gerade noch? Seine Zeile bleibt bis zum Ende der Transaktion gesperrt, damit er nicht mittendrin
 * zurückgesetzt wird. Mit `ausnahme` nur der Hauptbetreuer.
 */
async function handelnderGueltig(client: pg.PoolClient, handelnderId: string, ausnahme: boolean): Promise<boolean> {
  // Reihenfolge wie in `betreuerUebergeben`: erst das Konto, dann die Betreuer-Person. Andersherum hielte jede Seite, was die
  // andere braucht (Deadlock). Jede Zeile in eigener Abfrage, weil `betreuerSperren` nur die Betreuer-Person sperrt: eine
  // laufende Sperre wird abgewartet, und die Prüfung darunter sieht ihren Stand.
  await client.query('SELECT 1 FROM cockpit."user" WHERE id = $1 FOR SHARE', [handelnderId]);
  await client.query('SELECT 1 FROM cockpit.betreuer_person WHERE benutzer_id = $1 FOR SHARE', [handelnderId]);
  const ergebnis = await client.query(
    `SELECT 1 FROM cockpit."user" u LEFT JOIN cockpit.betreuer_person p ON p.benutzer_id = u.id
      WHERE u.id = $1 AND u.geloescht_am IS NULL AND cockpit.zweiter_faktor_aktiv(u)
        AND ((u.rolle = $2 AND NOT $4::boolean)
          OR (u.rolle = $3 AND ${betreuerGueltigSql('u', 'p', 'now()')} AND (u.betreuer_art = 'haupt' OR NOT $4::boolean)))`,
    [handelnderId, ROLLE_ADMIN, ROLLE_BETREUER, ausnahme],
  );
  return (ergebnis.rowCount ?? 0) === 1;
}

/**
 * Sperrt die Betriebs-Admins neben `zielId` und liefert ihre Kennungen. So kann keiner zurückgesetzt werden (`kontoEntsperren`),
 * zwischen der Prüfung, ob einer mit Zugang bleibt, und dem Ende der Transaktion.
 *
 * Reihenfolge (kein Deadlock):
 *   * **vor** der Zeile des Ziels: setzt das Ziel im selben Moment einen von ihnen zurück, hält `kontoEntsperren` dessen Zeile
 *     und braucht für den Link (`ausgestellt_von`) eine Schlüsselsperre auf das Ziel. Sie ist dann noch frei;
 *   * untereinander nach Kennung; Entfernungen laufen ohnehin nacheinander (`ADMIN_EINLADUNG_SPERRE`);
 *   * nach dem Handelnden: `betreuerUebergeben` sperrt den bisherigen Betreuer zuerst, also dieselbe Zeile wie wir.
 */
async function uebrigeAdminsSperren(client: pg.PoolClient, zielId: string): Promise<readonly string[]> {
  const ergebnis = await client.query<{ id: string }>(
    'SELECT id FROM cockpit."user" WHERE rolle = $1 AND id <> $2 AND geloescht_am IS NULL ORDER BY id FOR SHARE',
    [ROLLE_ADMIN, zielId],
  );
  return ergebnis.rows.map((zeile) => zeile.id);
}

/**
 * Wirft `LetzterAdminFehler`, wenn keiner der gesperrten Betriebs-Admins einen zweiten Faktor hat. Eine eigene Abfrage: sie
 * sieht den Stand nach dem Warten auf die Sperren, auch die Tabellen der Faktoren.
 */
async function anderenAdminSicherstellen(client: pg.PoolClient, uebrige: readonly string[]): Promise<void> {
  const ergebnis = await client.query(
    `SELECT 1 FROM cockpit."user" u
      WHERE u.id = ANY($1) AND u.rolle = $2 AND u.geloescht_am IS NULL AND cockpit.zweiter_faktor_aktiv(u)
      LIMIT 1`,
    [uebrige, ROLLE_ADMIN],
  );
  if ((ergebnis.rowCount ?? 0) === 0) {
    throw new LetzterAdminFehler();
  }
}

/**
 * Entfernt das Konto eines Betriebs-Admins wie `kontoEntfernen`. `verboten`: Ziel oder Handelnder passen (jetzt) nicht;
 * `letzter`: es bliebe niemand mit Zugang. In beiden Fällen ändert sich nichts.
 */
export async function adminEntfernen(
  pool: pg.Pool,
  zielId: string,
  handelnder: Handelnder,
  { ausnahme }: { readonly ausnahme: boolean },
): Promise<BearbeitenErgebnis<undefined> | { readonly ok: false; readonly grund: 'letzter' }> {
  // Argon2id rechnet, bevor die Transaktion etwas sperrt.
  const passwortHash = await unbrauchbarerPasswortHash();
  const nurAdmin: Handelnder = { id: handelnder.id, erlaubt: (ziel) => ziel.rolle === ROLLE_ADMIN && ziel.id !== handelnder.id && handelnder.erlaubt(ziel) };
  let uebrige: readonly string[] = [];
  try {
    return await amKonto(
      pool,
      zielId,
      nurAdmin,
      async (client, ziel) => {
        if (!ausnahme) {
          await anderenAdminSicherstellen(client, uebrige);
        }
        await kontoLoeschenUndEinladungen(client, ziel, handelnder.id, passwortHash);
        return undefined;
      },
      async (client) => {
        await client.query('SELECT pg_advisory_xact_lock($1)', [ADMIN_EINLADUNG_SPERRE]);
        if (!(await handelnderGueltig(client, handelnder.id, ausnahme))) {
          return false;
        }
        uebrige = ausnahme ? [] : await uebrigeAdminsSperren(client, zielId);
        return true;
      },
    );
  } catch (fehler) {
    if (fehler instanceof LetzterAdminFehler) {
      return { ok: false, grund: 'letzter' };
    }
    throw fehler;
  }
}
