/**
 * Datenbankseite der E-Mail-Einladung (Architektur-Vorschlag Abschnitt 7).
 *
 * Gültig ist eine Einladung nur, solange beide Bedingungen halten:
 *   1. sie ist noch nicht verbraucht,
 *   2. sie ist nicht älter als 3 Stunden.
 * Die dritte Bedingung des Erststart-Tokens („es existiert noch kein
 * Benutzer") gibt es hier bewusst nicht — eingeladen wird ja gerade in eine
 * Instanz hinein, in der schon Konten existieren.
 */
import type pg from 'pg';
import { inTransaktion } from '../datenbank/transaktion.js';
import {
  istVergebbareRolle,
  ROLLE_BETREUER,
  ROLLE_DEFAULT,
  type Rolle,
  type VergebbareRolle,
} from './berechtigung.js';
import {
  istAbgelaufen,
  tokenHashVergleichen,
  tokenHashen,
} from './einmal-token.js';
import { ohneAktivenAdminSicherstellen } from './betriebs-admin-einladung.js';
import { einladungsTokenErzeugen, type EinladungsToken } from './einladung-token.js';
import { protokollSchreiben } from './protokoll.js';

/** Die Rolle einer Einladung: die vergebbaren und der weitere Betreuer (COPI-259, nur durch den Hauptbetreuer). */
export type EinladungsRolle = VergebbareRolle | typeof ROLLE_BETREUER;

interface EinladungsZeile {
  readonly id: string;
  readonly email: string;
  readonly rolle: string;
  readonly token_hash: string;
  readonly ablauf_am: Date;
  readonly gueltig_bis: Date | null;
}

export interface EinladungsPruefung {
  readonly gueltig: boolean;
  readonly id?: string;
  readonly email?: string;
  readonly rolle?: EinladungsRolle;
}

/** Was eine eingelöste Einladung festlegt: die Adresse und die Rolle des neuen Kontos. */
export interface EingeloesteEinladung {
  readonly email: string;
  readonly rolle: EinladungsRolle;
  /** Wer eingeladen hat; `undefined` bei einer Einladung vom Server-Kommando. */
  readonly eingeladenVon: string | undefined;
  /** Nur für einen weiteren Betreuer: bis wann er Zugang hat; `undefined` = unbefristet. */
  readonly gueltigBis: Date | undefined;
}

/**
 * Die Rolle einer Einladung aus der Datenbank. Die CHECK-Bedingung lässt nur
 * vergebbare Rollen zu; fällt trotzdem etwas anderes an, gilt das kleinste Recht.
 */
function einladungsRolle(wert: string): EinladungsRolle {
  if (wert === ROLLE_BETREUER) {
    return ROLLE_BETREUER;
  }
  return istVergebbareRolle(wert) ? wert : ROLLE_DEFAULT;
}

/** Zeitquelle für Tests und Akteur fürs Protokoll, wenn kein Konto einlädt (`konsole`). */
export interface EinladungsOptionen {
  readonly jetzt?: Date;
  /** Wer einlädt, wenn `eingeladenVon` fehlt: Default `system`. */
  readonly akteur?: 'system' | 'konsole';
  /** Nur mit der Rolle `betreuer`: bis wann die künftige Person Zugang hat (COPI-259). */
  readonly gueltigBis?: Date;
  /** Die Betreuung eines Kunden lädt einen Betriebs-Admin ein (F1N): unter Sperre prüfen, dass keiner aktiv ist, sonst `AktiverAdminVorhandenFehler`. */
  readonly ohneAktivenAdmin?: boolean;
}

/** Vereinheitlicht E-Mail-Adressen für Speicherung und Vergleich. */
export function emailNormalisieren(email: string): string {
  return email.trim().toLowerCase();
}

export async function kontoVorhanden(pool: pg.Pool, email: string): Promise<boolean> {
  const ergebnis = await pool.query<{ vorhanden: boolean }>(
    'SELECT EXISTS (SELECT 1 FROM cockpit."user" WHERE lower(email) = $1) AS vorhanden',
    [emailNormalisieren(email)],
  );
  return ergebnis.rows[0]?.vorhanden === true;
}

/**
 * Entwertet eine noch offene Einladung an dieselbe Adresse und legt genau
 * eine neue an — beides in einer Transaktion, damit je Adresse nie zwei
 * offene Einladungen nebeneinander existieren (der partielle Unique-Index in
 * 0004_einladung erzwingt das zusätzlich auf Datenbankebene).
 *
 * Liefert das Klartext-Token zurück; es geht ausschließlich in die
 * Einladungsmail und wird nirgends gespeichert oder protokolliert.
 */
export async function einladungAnlegen(
  pool: pg.Pool,
  email: string,
  eingeladenVon: string | undefined,
  rolle: EinladungsRolle = ROLLE_DEFAULT,
  optionen: EinladungsOptionen = {},
): Promise<EinladungsToken> {
  const ziel = emailNormalisieren(email);
  const token = einladungsTokenErzeugen(optionen.jetzt ?? new Date());
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (optionen.ohneAktivenAdmin === true) {
      await ohneAktivenAdminSicherstellen(client);
    }
    await client.query(
      'UPDATE cockpit.einladung SET verbraucht_am = now() WHERE email = $1 AND verbraucht_am IS NULL',
      [ziel],
    );
    const angelegt = await client.query<{ id: string }>(
      `INSERT INTO cockpit.einladung (email, token_hash, eingeladen_von, ablauf_am, rolle, gueltig_bis)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id::text AS id`,
      [ziel, token.hash, eingeladenVon ?? null, token.ablaufAm, rolle, rolle === ROLLE_BETREUER ? (optionen.gueltigBis ?? null) : null],
    );
    // Der Eintrag gehört zur Transaktion (COPI-23): keine Einladung ohne Eintrag.
    // Die Adresse steht nicht darin, nur wer eingeladen hat und mit welcher Rolle.
    await protokollSchreiben(client, {
      art: 'einladung_erzeugt',
      akteur: eingeladenVon ?? optionen.akteur ?? 'system',
      einzelheiten: { rolle, einladung_id: Number(angelegt.rows[0]?.id) },
    });
    if (rolle === ROLLE_BETREUER) {
      // Der Ablauf als Zahl (Epoch-Sekunden): ein String wäre keine Kennung (`protokoll.ts`).
      await protokollSchreiben(client, {
        art: 'betreuer_eingeladen',
        akteur: eingeladenVon ?? optionen.akteur ?? 'system',
        einzelheiten: {
          einladung_id: Number(angelegt.rows[0]?.id),
          ...(optionen.gueltigBis ? { bis: Math.floor(optionen.gueltigBis.getTime() / 1000) } : {}),
        },
      });
    }
    await client.query('COMMIT');
  } catch (fehler) {
    await client.query('ROLLBACK');
    throw fehler;
  } finally {
    client.release();
  }
  return token;
}

/**
 * Prüft ein vorgelegtes Token, ohne es zu entwerten (für die Anzeige des
 * Formulars).
 *
 * Gesucht wird über den Hash-Wert, nicht über das Klartext-Token — der Hash
 * ist indiziert, und aus der Laufzeit eines Index-Treffers lässt sich das
 * Urbild eines SHA-256-Wertes nicht ableiten. Der anschließende Vergleich
 * läuft trotzdem laufzeitkonstant: er kostet nichts und hält das Verfahren
 * identisch zum Erststart-Token, falls die Suche später einmal anders
 * aufgebaut wird.
 */
export async function einladungPruefen(
  pool: pg.Pool,
  token: string,
  jetzt: Date = new Date(),
): Promise<EinladungsPruefung> {
  const hash = tokenHashen(token);
  const ergebnis = await pool.query<EinladungsZeile>(
    `SELECT id::text AS id, email, rolle, token_hash, ablauf_am, gueltig_bis
       FROM cockpit.einladung
      WHERE token_hash = $1
        AND verbraucht_am IS NULL
      LIMIT 1`,
    [hash],
  );
  const zeile = ergebnis.rows[0];
  if (!zeile) {
    return { gueltig: false };
  }
  if (!tokenHashVergleichen(hash, zeile.token_hash)) {
    return { gueltig: false };
  }
  if (istAbgelaufen(zeile.ablauf_am, jetzt)) {
    return { gueltig: false };
  }
  return { gueltig: true, id: zeile.id, email: zeile.email, rolle: einladungsRolle(zeile.rolle) };
}

/**
 * Entwertet die Einladung endgültig und liefert Zieladresse und Rolle aus der
 * Datenbank zurück — maßgeblich sind sie, nicht irgendein Formularfeld.
 *
 * Eine einzelne bedingte UPDATE-Anweisung: dadurch kann dieselbe Einladung
 * auch bei gleichzeitigen Anfragen höchstens einmal eingelöst werden
 * (`rowCount === 1` gewinnt, alle anderen bekommen 0). Gleiches Muster wie
 * `tokenEinloesen` beim Erststart, nur ohne dessen Bedingung „es existiert
 * noch kein Benutzer".
 */
export async function einladungEinloesen(
  pool: pg.Pool,
  id: string,
): Promise<EingeloesteEinladung | undefined> {
  const client = await pool.connect();
  try {
    // Entwerten und Eintrag in einer Transaktion (COPI-23): wer die Einladung
    // einlöst, hinterlässt genau einen Eintrag — wer sie nicht einlöst, keinen.
    await client.query('BEGIN');
    const ergebnis = await client.query<{ email: string; rolle: string; eingeladen_von: string | null; gueltig_bis: Date | null }>(
      `UPDATE cockpit.einladung
          SET verbraucht_am = now()
        WHERE id = $1
          AND verbraucht_am IS NULL
          AND ablauf_am > now()
        RETURNING email, rolle, eingeladen_von, gueltig_bis`,
      [id],
    );
    const zeile = ergebnis.rowCount === 1 ? ergebnis.rows[0] : undefined;
    const eingeloest: EingeloesteEinladung | undefined = zeile
      ? { email: zeile.email, rolle: einladungsRolle(zeile.rolle), eingeladenVon: zeile.eingeladen_von ?? undefined, gueltigBis: zeile.gueltig_bis ?? undefined }
      : undefined;
    if (eingeloest) {
      await protokollSchreiben(client, {
        art: 'einladung_eingeloest',
        akteur: 'einladung',
        einzelheiten: { einladung_id: Number(id), rolle: eingeloest.rolle },
      });
    }
    await client.query('COMMIT');
    return eingeloest;
  } catch (fehler) {
    await client.query('ROLLBACK');
    throw fehler;
  } finally {
    client.release();
  }
}

/**
 * Entwertet die offenen (nicht verbrauchten, nicht abgelaufenen) Einladungen, die `bedingung` trifft, in der Transaktion des
 * Aufrufers, mit einem Protokolleintrag je Einladung. Liefert, wie viele es waren. Eine einzige bedingte Anweisung: gegen
 * ein gleichzeitiges Einlösen gewinnt genau eines. `bedingung` ist fester Text mit den Platzhaltern für `werte`.
 */
async function offeneZurueckziehen(client: pg.PoolClient, bedingung: string, werte: readonly unknown[], akteur: string): Promise<number> {
  const verfallen = await client.query<{ id: string; rolle: string }>(
    `UPDATE cockpit.einladung SET verbraucht_am = now()
      WHERE ${bedingung} AND verbraucht_am IS NULL AND ablauf_am > now()
      RETURNING id::text AS id, rolle`,
    [...werte],
  );
  for (const einladung of verfallen.rows) {
    await protokollSchreiben(client, {
      art: 'einladung_zurueckgezogen',
      akteur,
      einzelheiten: { einladung_id: Number(einladung.id), rolle: einladung.rolle },
    });
  }
  return verfallen.rows.length;
}

/**
 * Lässt alle offenen Einladungen verfallen, die dieses Konto verschickt hat (COPI-279, K3), in der Transaktion des
 * Aufrufers. Liefert, wie viele es waren.
 */
export async function offeneEinladungenVerfallen(client: pg.PoolClient, kontoId: string, akteur: string): Promise<number> {
  return offeneZurueckziehen(client, 'eingeladen_von = $1', [kontoId], akteur);
}

/**
 * Zieht eine offene Einladung zurück (COPI-279, K4). `rollen` sind die Rollen, deren Einladungen der Akteur zurückziehen
 * darf: eine andere antwortet wie eine unbekannte Nummer mit `nicht-offen`.
 */
export async function einladungZurueckziehen(
  pool: pg.Pool,
  id: number,
  akteur: string,
  rollen: readonly EinladungsRolle[],
): Promise<'zurueckgezogen' | 'nicht-offen'> {
  const anzahl = await inTransaktion(pool, (client) => offeneZurueckziehen(client, 'id = $1 AND rolle = ANY($2)', [id, rollen], akteur));
  return anzahl === 1 ? 'zurueckgezogen' : 'nicht-offen';
}

/** Setzt die Rolle eines frisch angelegten Kontos ausdrücklich. */
export async function rolleSetzen(
  pool: pg.Pool,
  benutzerId: string,
  rolle: Rolle,
): Promise<void> {
  await pool.query('UPDATE cockpit."user" SET rolle = $2 WHERE id = $1', [
    benutzerId,
    rolle,
  ]);
}
