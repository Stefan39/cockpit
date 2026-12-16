/**
 * Weitere Betreuer-Personen (COPI-259, E4): der Hauptbetreuer lädt sie ein, sie haben die Rolle `betreuer` mit der Art
 * `weitere`, einen optionalen Ablauf und können gesperrt werden. Ablauf und Sperre stehen in `cockpit.betreuer_person`
 * und werden beim Lesen des Zugangs geprüft (`berechtigung.ts`, `betreuer-gueltig.ts`): es gibt keinen Takt, ein
 * abgelaufener oder gesperrter Betreuer hat mit der nächsten Anfrage keinen Zugang mehr — als wäre er nicht angemeldet.
 * Die Sitzung bleibt bestehen, sie öffnet nur nichts mehr.
 *
 * Eingeladen wird nur vom Hauptbetreuer (auch an der Datenbank geprüft, nicht nur an der Seite); gesperrt wird nur ein weiterer
 * Betreuer, nie der Hauptbetreuer und nie man selbst. Der Hauptbetreuer wechselt nur über die Übergabe (`betreuer.ts`).
 */
import type pg from 'pg';
import { vertretungenBeendenFuer, type BeendeteVertretung } from './admin-vertretung.js';
import { betreuerGueltig, istBetreuerArt, type BetreuerArt } from './betreuer-gueltig.js';
import { ROLLE_BETREUER } from './berechtigung.js';
import { einladungAnlegen, emailNormalisieren } from './einladung-speicher.js';
import type { EinladungsToken } from './einladung-token.js';
import { protokollSchreiben, type Abfrager } from './protokoll.js';
import { inTransaktion } from '../datenbank/transaktion.js';

export { betreuerGueltig, istBetreuerArt, type BetreuerArt } from './betreuer-gueltig.js';

/** Eine Einladung kommt nicht vom Hauptbetreuer oder hat einen Ablauf, der schon vorbei ist. */
export class BetreuerEinladungFehler extends Error {
  readonly grund: 'nicht-hauptbetreuer' | 'ablauf-vergangen';

  constructor(grund: 'nicht-hauptbetreuer' | 'ablauf-vergangen', meldung: string) {
    super(meldung);
    this.name = 'BetreuerEinladungFehler';
    this.grund = grund;
  }
}

export interface BetreuerEinladung {
  readonly email: string;
  /** Bis wann die Person Zugang hat; `undefined` = unbefristet. */
  readonly gueltigBis: Date | undefined;
  /** Der einladende Hauptbetreuer. */
  readonly von: string;
}

/** Lädt eine weitere Betreuer-Person ein. Nur ein aktiver Hauptbetreuer darf; der Ablauf liegt in der Zukunft. */
export async function betreuerEinladen(pool: pg.Pool, eingabe: BetreuerEinladung, jetzt: Date): Promise<EinladungsToken> {
  if (eingabe.gueltigBis !== undefined && eingabe.gueltigBis.getTime() <= jetzt.getTime()) {
    throw new BetreuerEinladungFehler('ablauf-vergangen', 'Der Ablauf muss in der Zukunft liegen.');
  }
  const haupt = await pool.query(
    `SELECT 1 FROM cockpit."user" WHERE id = $1 AND rolle = $2 AND betreuer_art = 'haupt' AND geloescht_am IS NULL`,
    [eingabe.von, ROLLE_BETREUER],
  );
  if (haupt.rowCount !== 1) {
    throw new BetreuerEinladungFehler('nicht-hauptbetreuer', 'Nur der Hauptbetreuer lädt weitere Betreuer ein.');
  }
  return einladungAnlegen(pool, emailNormalisieren(eingabe.email), eingabe.von, ROLLE_BETREUER, {
    jetzt,
    ...(eingabe.gueltigBis ? { gueltigBis: eingabe.gueltigBis } : {}),
  });
}

/**
 * Macht ein frisch angelegtes Konto zum weiteren Betreuer: Rolle, Art und `betreuer_person` in einer Transaktion. Das Konto
 * kommt aus einer eingelösten Betreuer-Einladung; ohne zweiten Faktor hat es auch jetzt keine Rechte.
 */
export async function weitererBetreuerAnlegen(
  pool: pg.Pool,
  benutzerId: string,
  daten: { readonly eingeladenVon: string; readonly gueltigBis: Date | undefined },
): Promise<void> {
  await inTransaktion(pool, async (client) => {
    await client.query(`UPDATE cockpit."user" SET rolle = $2, betreuer_art = 'weitere' WHERE id = $1`, [benutzerId, ROLLE_BETREUER]);
    await client.query(`INSERT INTO cockpit.betreuer_person (benutzer_id, eingeladen_von, gueltig_bis) VALUES ($1, $2, $3)`, [
      benutzerId,
      daten.eingeladenVon,
      daten.gueltigBis ?? null,
    ]);
    return true;
  });
}

export type SperrErgebnis = 'gesperrt' | 'unbekannt' | 'schon-gesperrt';

/** Das Ergebnis einer Sperre samt den Vertretungen, die sie beendet hat (für die Meldungen nach der Transaktion). */
export interface SperrFolgen {
  readonly ergebnis: SperrErgebnis;
  readonly vertretungen: readonly BeendeteVertretung[];
}

const NICHTS_GESPERRT = (ergebnis: SperrErgebnis): SperrFolgen => ({ ergebnis, vertretungen: [] });

/**
 * Sperrt einen weiteren Betreuer, einmal und dauerhaft (eine neue Einladung legt ein neues Konto an). `unbekannt` ist alles,
 * was sich nicht sperren lässt, ohne zu verraten, warum: ein unbekanntes Konto, der Hauptbetreuer, ein Nicht-Betreuer und das
 * eigene Konto. Protokoll in derselben Transaktion; eine laufende Admin-Vertretung der Person endet mit. Offene Einladungen der
 * Person gelten ab jetzt nicht mehr (geprüft beim Einlösen, `einladungAbsenderUngueltig`).
 */
export async function betreuerSperrenMitFolgen(pool: pg.Pool, eingabe: { readonly benutzerId: string; readonly von: string }): Promise<SperrFolgen> {
  if (eingabe.benutzerId === eingabe.von) {
    return NICHTS_GESPERRT('unbekannt');
  }
  const ergebnis = await inTransaktion<SperrFolgen>(pool, async (client) => {
    const zeile = await client.query<{ gesperrt_am: Date | null }>(
      `SELECT p.gesperrt_am
         FROM cockpit.betreuer_person p JOIN cockpit."user" u ON u.id = p.benutzer_id
        WHERE p.benutzer_id = $1 AND u.rolle = $2 AND u.betreuer_art = 'weitere' AND u.geloescht_am IS NULL
          FOR UPDATE OF p`,
      [eingabe.benutzerId, ROLLE_BETREUER],
    );
    if (zeile.rowCount !== 1) {
      return NICHTS_GESPERRT('unbekannt');
    }
    if (zeile.rows[0]?.gesperrt_am) {
      return NICHTS_GESPERRT('schon-gesperrt');
    }
    await client.query(`UPDATE cockpit.betreuer_person SET gesperrt_am = now(), gesperrt_von = $2 WHERE benutzer_id = $1`, [
      eingabe.benutzerId,
      eingabe.von,
    ]);
    await protokollSchreiben(client, { art: 'betreuer_gesperrt', akteur: eingabe.von, ziel: eingabe.benutzerId });
    return { ergebnis: 'gesperrt', vertretungen: await vertretungenBeendenFuer(client, eingabe.benutzerId, eingabe.von, eingabe.von) };
  });
  return ergebnis ?? NICHTS_GESPERRT('unbekannt');
}

/** `betreuerSperrenMitFolgen` ohne die Folgen: nur das Ergebnis. */
export async function betreuerSperren(pool: pg.Pool, eingabe: { readonly benutzerId: string; readonly von: string }): Promise<SperrErgebnis> {
  return (await betreuerSperrenMitFolgen(pool, eingabe)).ergebnis;
}

/** Eine Betreuer-Person mit ihrem Stand, für die Seiten. */
export interface BetreuerPerson {
  readonly benutzerId: string;
  readonly name: string;
  readonly email: string;
  readonly art: BetreuerArt;
  readonly gueltigBis: Date | undefined;
  readonly gesperrtAm: Date | undefined;
  readonly angelegtAm: Date;
}

interface PersonenZeile {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly betreuer_art: string;
  readonly gueltig_bis: Date | null;
  readonly gesperrt_am: Date | null;
  readonly angelegt_am: Date;
}

/** Alle Betreuer-Personen der Instanz: der Hauptbetreuer zuerst, dann die weiteren nach Anlage. Gelöschte Konten fehlen. */
export async function betreuerPersonenLesen(db: Abfrager): Promise<readonly BetreuerPerson[]> {
  const ergebnis = await db.query<PersonenZeile>(
    `SELECT u.id, u.name, u.email, u.betreuer_art, p.gueltig_bis, p.gesperrt_am, coalesce(p.angelegt_am, u."createdAt") AS angelegt_am
       FROM cockpit."user" u LEFT JOIN cockpit.betreuer_person p ON p.benutzer_id = u.id
      WHERE u.rolle = $1 AND u.geloescht_am IS NULL
      ORDER BY (u.betreuer_art = 'haupt') DESC, coalesce(p.angelegt_am, u."createdAt"), u.id`,
    [ROLLE_BETREUER],
  );
  return ergebnis.rows.flatMap((zeile) =>
    istBetreuerArt(zeile.betreuer_art)
      ? [
          {
            benutzerId: zeile.id,
            name: zeile.name,
            email: zeile.email,
            art: zeile.betreuer_art,
            // Wer Hauptbetreuer ist, hat keinen Ablauf (er verliert ihn mit der Übergabe).
            gueltigBis: zeile.betreuer_art === 'haupt' ? undefined : (zeile.gueltig_bis ?? undefined),
            gesperrtAm: zeile.betreuer_art === 'haupt' ? undefined : (zeile.gesperrt_am ?? undefined),
            angelegtAm: zeile.angelegt_am,
          },
        ]
      : [],
  );
}

/** Der Stand einer Person in einem Wort, für Plakette und Test. */
export type PersonenStand = 'aktiv' | 'abgelaufen' | 'gesperrt';

export function personenStand(person: BetreuerPerson, jetzt: Date): PersonenStand {
  if (person.gesperrtAm !== undefined) {
    return 'gesperrt';
  }
  return betreuerGueltig(person, jetzt) ? 'aktiv' : 'abgelaufen';
}
