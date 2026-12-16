/**
 * Betreuerwechsel (COPI-22).
 *
 * Es gibt höchstens einen Hauptbetreuer (partieller Unique-Index, seit Migration 0066 auf `betreuer_art = 'haupt'`; vorher
 * auf jeden Betreuer, 0008), dazu beliebig viele weitere Betreuer (COPI-259). Der aktivierte Hauptbetreuer bleibt bestehen:
 * die Datenbank lässt ihn weder löschen noch herabstufen (Trigger `user_betreuer_bleibt_bestehen`). Wechseln kann die
 * Rolle nur hier — wenn jemand anderes die Betreuung übernimmt. Das Ziel wird Hauptbetreuer, auch ein weiterer Betreuer
 * (er verliert dabei seinen Ablauf); der bisherige wird Kundenrolle oder, mit `weitere`, ein weiterer Betreuer.
 *
 * Ausgelöst wird die Übergabe **nicht in der Oberfläche**: `betreuer` ist dort
 * nicht vergebbar, sonst könnte sich der Betriebs-Admin selbst befördern
 * (Architektur-Vorschlag 13.1). Sie ist für ein Server-Kommando gedacht (COPI-24);
 * die Vertrauensgrenze ist der Serverzugang.
 *
 * Alles geschieht in **einer** Transaktion. Der bisherige Betreuer wird zuerst
 * herabgestuft und dann das Zielkonto befördert — der Index prüft sofort, und in
 * dieser Reihenfolge sind zu keinem Zeitpunkt zwei Betreuer sichtbar. Der
 * Datenbank sagt die Transaktion, dass die Änderung gewollt ist, mit der
 * transaktionslokalen Einstellung `cockpit.betreuer_aenderung`.
 */
import type pg from 'pg';
import {
  istVergebbareRolle,
  ROLLE_BETREUER,
  ROLLE_DEFAULT,
  type VergebbareRolle,
} from './berechtigung.js';
import { vertretungenBeendenFuer, type BeendeteVertretung } from './admin-vertretung.js';
import { eigeneRollenEntziehenFuerUebergabe } from './eigene-rollen-speicher.js';
import { protokollSchreiben } from './protokoll.js';

/**
 * Feste Nummer der Advisory-Lock, die Übergaben nacheinander ablaufen lässt.
 * Ohne sie sähe ein zweiter, gleichzeitiger Aufruf nach dem Warten auf die Zeile
 * (Isolationsstufe READ COMMITTED) den neuen Betreuer nicht und scheiterte an der
 * Unique-Verletzung, statt sauber hinter dem ersten zu laufen.
 */
const UEBERGABE_SPERRE = 6220220001;

export type UebergabeGrund =
  | 'ziel-unbekannt'
  | 'ziel-ist-betreuer'
  | 'ziel-gesperrt'
  | 'ziel-nicht-aktiv'
  | 'rolle-ungueltig';

/** Die Übergabe wurde abgelehnt; an den Konten hat sich nichts geändert. */
export class BetreuerUebergabeFehler extends Error {
  readonly grund: UebergabeGrund;

  constructor(grund: UebergabeGrund, meldung: string) {
    super(meldung);
    this.name = 'BetreuerUebergabeFehler';
    this.grund = grund;
  }
}

export type BisherigerWird = VergebbareRolle | 'weitere';

export function istBisherigerWird(wert: unknown): wert is BisherigerWird {
  return wert === 'weitere' || istVergebbareRolle(wert);
}

export interface UebergabeAuftrag {
  /** Konto-ID des neuen Betreuers. */
  readonly an: string;
  /**
   * Was der bisherige Hauptbetreuer danach ist: eine Kundenrolle oder `weitere` (ein weiterer Betreuer, unbefristet).
   * Default `betrieb_mitarbeiter` (kleinstes Recht).
   */
  readonly bisherigerWirdRolle?: BisherigerWird;
  /** Wer die Übergabe auslöst, fürs Protokoll. Default `konsole`: sie ist für ein Server-Kommando gedacht. */
  readonly akteur?: string;
}

export interface UebergabeErgebnis {
  /** Konto-ID des bisherigen Betreuers; `undefined`, wenn es keinen gab. */
  readonly von: string | undefined;
  readonly an: string;
  /** Die Admin-Vertretungen, die die Übergabe beendet hat: der Aufrufer meldet sie (Sicherheitsmail an beide Seiten, E5). */
  readonly vertretungenBeendet: readonly BeendeteVertretung[];
}

/** Der bisherige Hauptbetreuer wird Kundenrolle oder weiterer Betreuer (ohne Ablauf, eingeladen vom neuen Hauptbetreuer). */
async function bisherigenHerabstufen(client: pg.PoolClient, von: string, wird: BisherigerWird, neuerHaupt: string): Promise<void> {
  if (wird !== 'weitere') {
    await client.query('UPDATE cockpit."user" SET rolle = $2 WHERE id = $1', [von, wird]);
    return;
  }
  await client.query(`UPDATE cockpit."user" SET betreuer_art = 'weitere' WHERE id = $1`, [von]);
  await client.query(
    `INSERT INTO cockpit.betreuer_person (benutzer_id, eingeladen_von) VALUES ($1, $2)
     ON CONFLICT (benutzer_id) DO UPDATE SET gueltig_bis = NULL WHERE cockpit.betreuer_person.gesperrt_am IS NULL`,
    [von, neuerHaupt],
  );
}

/**
 * Macht das Zielkonto zum Hauptbetreuer und stuft den bisherigen herab.
 *
 * Das Zielkonto muss existieren, darf nicht schon Betreuer sein und muss einen
 * aktiven zweiten Faktor haben (aktiviert): ein Konto mit vollständigen Rechten
 * ohne zweiten Faktor wäre ein Rückschritt. Ohne bisherigen Betreuer ernennt die
 * Funktion das Zielkonto (Wiederherstellung, etwa nach einem abgebrochenen
 * Erststart).
 *
 * „Zweiter Faktor aktiv" kommt wie überall aus `cockpit.zweiter_faktor_aktiv`
 * (COPI-25): ein Passkey zählt damit mit, sobald die Funktion ihn kennt.
 */
export async function betreuerUebergeben(
  pool: pg.Pool,
  auftrag: UebergabeAuftrag,
): Promise<UebergabeErgebnis> {
  const rolleDesBisherigen = auftrag.bisherigerWirdRolle ?? ROLLE_DEFAULT;
  if (!istBisherigerWird(rolleDesBisherigen)) {
    throw new BetreuerUebergabeFehler(
      'rolle-ungueltig',
      'Der bisherige Betreuer kann nur Betriebs-Admin, Mitarbeiter oder weiterer Betreuer werden.',
    );
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1)', [UEBERGABE_SPERRE]);
    await client.query("SELECT set_config('cockpit.betreuer_aenderung', 'ja', true)");

    const bisheriger = await client.query<{ id: string }>(
      `SELECT id FROM cockpit."user" WHERE rolle = $1 AND betreuer_art = 'haupt' FOR UPDATE`,
      [ROLLE_BETREUER],
    );
    const von = bisheriger.rows[0]?.id;

    const ziel = await client.query<{ rolle: string; betreuer_art: string | null; gesperrt: boolean; aktiv: boolean }>(
      `SELECT u.rolle, u.betreuer_art, (p.gesperrt_am IS NOT NULL) AS gesperrt,
              (cockpit.zweiter_faktor_aktiv(u) AND u.aktiviert_am IS NOT NULL) AS aktiv
         FROM cockpit."user" u LEFT JOIN cockpit.betreuer_person p ON p.benutzer_id = u.id
        WHERE u.id = $1 AND u.geloescht_am IS NULL FOR UPDATE OF u`,
      [auftrag.an],
    );
    const zielzeile = ziel.rows[0];
    if (!zielzeile) {
      throw new BetreuerUebergabeFehler('ziel-unbekannt', 'Das Zielkonto gibt es nicht.');
    }
    if (zielzeile.betreuer_art === 'haupt') {
      throw new BetreuerUebergabeFehler('ziel-ist-betreuer', 'Das Zielkonto ist schon der Betreuer.');
    }
    if (zielzeile.gesperrt) {
      throw new BetreuerUebergabeFehler('ziel-gesperrt', 'Das Zielkonto ist als Betreuer gesperrt.');
    }
    if (!zielzeile.aktiv) {
      throw new BetreuerUebergabeFehler(
        'ziel-nicht-aktiv',
        'Das Zielkonto braucht einen aktiven zweiten Faktor, bevor es Betreuer werden kann.',
      );
    }

    // Ein Betreuer hat nie eine eigene Rolle (COPI-259): offene Vergaben des Zielkontos werden vorher entzogen.
    await eigeneRollenEntziehenFuerUebergabe(client, auftrag.an, auftrag.akteur ?? 'konsole', von ?? auftrag.an);

    // Eine Vertretung (COPI-259, E5) endet mit der Übergabe, für das Ziel wie für den bisherigen Betreuer.
    const vertretungenBeendet: BeendeteVertretung[] = [];
    for (const person of [auftrag.an, ...(von === undefined ? [] : [von])]) {
      vertretungenBeendet.push(...(await vertretungenBeendenFuer(client, person, auftrag.akteur ?? 'konsole', von ?? auftrag.an)));
    }

    // Erst herabstufen, dann befördern: der Index prüft sofort.
    if (von !== undefined) {
      await bisherigenHerabstufen(client, von, rolleDesBisherigen, auftrag.an);
    }
    await client.query(`UPDATE cockpit."user" SET rolle = $2, betreuer_art = 'haupt' WHERE id = $1`, [auftrag.an, ROLLE_BETREUER]);
    // Wer als weiterer Betreuer kam, verliert seinen Ablauf (die Zeile bleibt: nie löschen).
    await client.query('UPDATE cockpit.betreuer_person SET gueltig_bis = NULL WHERE benutzer_id = $1 AND gesperrt_am IS NULL', [auftrag.an]);
    // Der Eintrag gehört zur Transaktion (COPI-23): keine Übergabe ohne Eintrag.
    await protokollSchreiben(client, {
      art: 'betreuer_uebergeben',
      akteur: auftrag.akteur ?? 'konsole',
      ziel: auftrag.an,
      einzelheiten:
        von === undefined
          ? { an: auftrag.an }
          : { von, an: auftrag.an, bisherige_rolle: rolleDesBisherigen },
    });
    await client.query('COMMIT');
    return { von, an: auftrag.an, vertretungenBeendet };
  } catch (fehler) {
    await client.query('ROLLBACK');
    throw fehler;
  } finally {
    client.release();
  }
}
