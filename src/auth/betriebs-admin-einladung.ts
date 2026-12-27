/**
 * Wann die Betreuung eines Kunden einen Betriebs-Admin einladen darf (COPI-259, F1N, Entscheidung Stefan 16.12.2026): nur, wenn es
 * keinen aktiven gibt. Aktiv ist ein Konto mit Rolle `betriebs_admin`, das aktiviert und nicht gelöscht ist; ein ausgesperrter
 * Betriebs-Admin zählt mit (sein Zugang kommt über das Zurücksetzen per Mail zurück). Auf der Betreiber-Instanz und für den
 * Betriebs-Admin selbst ändert sich nichts; auf der Betreiber-Instanz gilt das nur für den Hauptbetreuer (M5).
 *
 * Eine Stelle für die Frage: Seite (Knopf), Einladung (GET, POST), Speicher (`einladungAnlegen`, unter Sperre) und das Einlösen.
 */
import type pg from 'pg';
import { einladbareRollen, ROLLE_ADMIN, ROLLE_BETREUER, ROLLE_DEFAULT, type VergebbareRolle, type Zugang } from './berechtigung.js';
import { betreuerGueltigSql } from './betreuer-gueltig.js';
import { letzteUebergabeSql, type Abfrager } from './protokoll.js';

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

/** Ob eine Seite das Einladen anbietet (COPI-280): der Knopf, der Satz zum fehlenden Mailversand oder nichts. */
export type EinladenStand = 'ja' | 'kein-mailversand' | 'nein';

/**
 * Die eine Stelle für diese Frage (COPI-280). `einladungsMail`: Mailversand und Basis-URL sind da, nur dann gibt es `/einladung`.
 * `ziel`: nur, wenn die Seite genau diese Rolle anbietet. Ohne Datenbank (Tests, Entwicklung) zählen die Rollen allein.
 */
export async function einladenStand(pool: Pick<pg.Pool, 'query'> | undefined, zugang: Zugang, einladungsMail: boolean, ziel?: VergebbareRolle): Promise<EinladenStand> {
  const rollen = pool ? await einladbareRollenFuer(pool, zugang) : einladbareRollen(zugang);
  if (ziel === undefined ? rollen.length === 0 : !rollen.includes(ziel)) {
    return 'nein';
  }
  return einladungsMail ? 'ja' : 'kein-mailversand';
}

/** Der Satz statt des Knopfs (W3): der Kunde wendet sich an den Betreuer, der Betreuer richtet den Versand selbst ein. */
export function ohneEinladungsMailSatz(zugang: Zugang): string {
  const was = 'Einladen geht erst, wenn der E-Mail-Versand eingerichtet ist.';
  return zugang.rolle === ROLLE_BETREUER && zugang.vorschau?.rolle !== ROLLE_DEFAULT
    ? `${was} Richten Sie ihn mit den Umgebungsvariablen SMTP_HOST und SMTP_FROM ein, dazu COCKPIT_DOMAIN für die Adresse in den Links, und starten Sie das Cockpit neu.`
    : `${was} Wenden Sie sich dafür an Ihren Betreuer.`;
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

/** Warum eine Einladung beim Einlösen nicht mehr gilt: inzwischen ist ein Betriebs-Admin aktiv, oder ihr Absender ist keine Betreuer-Person mehr. */
export type Hinfaellig = 'aktiver-admin' | 'absender';

/**
 * Darf der Absender diese Einladung nicht mehr ausstellen (Review I2, N2, N4)? Die Einladung eines gelöschten Kontos gilt nie
 * (COPI-279, auch wenn sie im selben Moment wie seine Entfernung entstand). Sonst geprüft werden Einladungen mit erhöhter Rolle und
 * jede Einladung einer Betreuer-Person (auch eine Mitarbeiter-Einladung aus der Vertretung):
 *   * eine Betreuer-Einladung verlangt den Hauptbetreuer (`betreuer_art = 'haupt'`) mit gültigem Zugang;
 *   * jede andere verlangt eine gültige Betreuer-Person (nicht gesperrt, abgelaufen, übergeben, gelöscht) oder einen Betriebs-Admin, der
 *     nicht gelöscht ist (I4: er lädt selbst Betriebs-Admins und Mitarbeiter ein).
 *   * Wer die Betreuung übergeben hat und jetzt Mitarbeiter ist (COPI-280), darf Mitarbeiter einladen: gültig ist, was nach der
 *     letzten Übergabe (Protokoll) entstand; Einladungen aus der Zeit als Betreuer bleiben, wie sie waren.
 * Eine Einladung ohne Absender (Server-Kommando) betrifft das nicht, die Mitarbeiter-Einladung eines bestehenden Betriebs-Admins auch
 * nicht.
 */
async function absenderUngueltig(db: Abfrager, einladungId: string, jetzt: Date): Promise<boolean> {
  const ergebnis = await db.query<{ gueltig: boolean }>(
    `SELECT coalesce(u.geloescht_am IS NULL AND (
              (u.rolle = $2 AND ${betreuerGueltigSql('u', 'p', '$3')} AND (e.rolle <> $2 OR u.betreuer_art = 'haupt'))
              OR (e.rolle <> $2 AND u.rolle = $4)
              OR (e.rolle = $5 AND u.rolle = $5 AND e.erstellt_am > ${letzteUebergabeSql('u.id')})
            ), false) AS gueltig
       FROM cockpit.einladung e
       LEFT JOIN cockpit."user" u ON u.id = e.eingeladen_von
       LEFT JOIN cockpit.betreuer_person p ON p.benutzer_id = u.id
      WHERE e.id = $1 AND e.eingeladen_von IS NOT NULL AND (u.geloescht_am IS NOT NULL OR e.rolle IN ($2, $4) OR u.rolle = $2 OR p.benutzer_id IS NOT NULL)`,
    [einladungId, ROLLE_BETREUER, jetzt, ROLLE_ADMIN, ROLLE_DEFAULT],
  );
  const zeile = ergebnis.rows[0];
  return zeile !== undefined && !zeile.gueltig;
}

/**
 * Gilt diese Einladung beim Einlösen nicht mehr? `absender`, wenn die Betreuung sie ausgestellt hat und die Person keine gültige
 * Betreuer-Person mehr ist; `aktiver-admin`, wenn die Betreuung eines Kunden sie für einen Betriebs-Admin ausgestellt hat und
 * inzwischen einer aktiv ist (F1N). Die Einladung bleibt dann offen (sie verfällt nach 3 Stunden) und legt nichts an.
 */
export async function einladungHinfaellig(db: Abfrager, einladungId: string, betreiberInstanz: boolean, jetzt: Date): Promise<Hinfaellig | undefined> {
  if (await absenderUngueltig(db, einladungId, jetzt)) {
    return 'absender';
  }
  // Auf der Betreiber-Instanz gilt F1N nur für eine weitere Betreuer-Person, nicht für den Hauptbetreuer (M5).
  const ergebnis = await db.query<{ betreuung: boolean }>(
    `SELECT (u.rolle = $2 AND NOT ($4 AND u.betreuer_art = 'haupt')) AS betreuung
       FROM cockpit.einladung e LEFT JOIN cockpit."user" u ON u.id = e.eingeladen_von
      WHERE e.id = $1 AND e.rolle = $3`,
    [einladungId, ROLLE_BETREUER, ROLLE_ADMIN, betreiberInstanz],
  );
  return ergebnis.rows[0]?.betreuung === true && (await aktiverAdminVorhanden(db)) ? 'aktiver-admin' : undefined;
}
