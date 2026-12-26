/**
 * Admin-Vertretung auf Zeit (COPI-259, E5): der Betriebs-Admin gibt einer Betreuer-Person für höchstens 30 Tage seine Rechte,
 * ausgenommen `betreuer_zugriff_freigeben`. Sonst könnte sich die Betreuung Fachdaten selbst freigeben; und weil die
 * vertretende Person dieses Recht nicht hat, erreicht sie weder die Seite, die Vertretung erteilt, noch die, die sie beendet:
 * eine Vertretung verlängert oder erteilt sich nicht selbst.
 *
 * Gültig ist eine Vertretung bis `bis` und solange sie nicht beendet ist; geprüft wird beim Lesen des Zugangs
 * (`eigene-rollen-speicher.ts`), es gibt keinen Takt. Die Rolle bleibt `betreuer`: die Sichtbarkeit der Fachmodule ändert sich nicht.
 */
import type pg from 'pg';
import { inTransaktion } from '../datenbank/transaktion.js';
import { RECHTE_JE_ROLLE, ROLLE_ADMIN, ROLLE_BETREUER, type Recht } from './berechtigung.js';
import { betreuerGueltig, istBetreuerArt } from './betreuer-gueltig.js';
import { protokollSchreiben, type Abfrager } from './protokoll.js';

export const VERTRETUNG_HOECHSTENS_TAGE = 30;

const TAG_MS = 24 * 60 * 60 * 1000;

/** Die Rechte des Betriebs-Admins ohne die Freigabe der Fachdaten für die Betreuung. */
export const VERTRETUNG_RECHTE: readonly Recht[] = RECHTE_JE_ROLLE[ROLLE_ADMIN].filter((recht) => recht !== 'betreuer_zugriff_freigeben');

/** Das späteste Ende einer Vertretung, die jetzt erteilt wird. */
function spaetestesEnde(jetzt: Date): Date {
  return new Date(jetzt.getTime() + VERTRETUNG_HOECHSTENS_TAGE * TAG_MS);
}

/**
 * Der späteste Tag („2027-01-14") für das Datumsfeld: der letzte, dessen Ende (`tagesendeLesen`) noch innerhalb der 30 Tage liegt.
 * Nur ein Vorschlag für `max`; abgewiesen wird im Speicher.
 */
export function hoechsterTag(jetzt: Date): string {
  return new Date(spaetestesEnde(jetzt).getTime() - TAG_MS).toISOString().slice(0, 10);
}

/** Das Ende einer gültigen Vertretung dieses Kontos, sonst nichts. */
export async function vertretungLesen(db: Abfrager, benutzerId: string, jetzt: Date): Promise<{ readonly bis: Date } | undefined> {
  const ergebnis = await db.query<{ bis: Date }>(
    'SELECT bis FROM cockpit.admin_vertretung WHERE an = $1 AND beendet_am IS NULL AND bis > $2 ORDER BY bis DESC LIMIT 1',
    [benutzerId, jetzt],
  );
  const zeile = ergebnis.rows[0];
  return zeile === undefined ? undefined : { bis: zeile.bis };
}

/** Eine laufende Vertretung für die Seite. */
export interface AktiveVertretung {
  readonly id: number;
  readonly an: string;
  readonly bis: Date;
}

/** Alle laufenden Vertretungen, nach Ende. */
export async function vertretungenAktivLesen(db: Abfrager, jetzt: Date): Promise<readonly AktiveVertretung[]> {
  const ergebnis = await db.query<{ id: string; an: string; bis: Date }>(
    'SELECT id::text AS id, an, bis FROM cockpit.admin_vertretung WHERE beendet_am IS NULL AND bis > $1 ORDER BY bis, id',
    [jetzt],
  );
  return ergebnis.rows.map((zeile) => ({ id: Number(zeile.id), an: zeile.an, bis: zeile.bis }));
}

export type VertretungErgebnis = 'erteilt' | 'kein-betreuer' | 'zu-lang' | 'schon-aktiv' | 'vergangen';

interface PersonZeile {
  readonly betreuer_art: string | null;
  readonly person: string | null;
  readonly gueltig_bis: Date | null;
  readonly gesperrt_am: Date | null;
}

/** Ist das Konto eine Betreuer-Person mit Zugang (Hauptbetreuer, oder eine weitere ohne Sperre und Ablauf)? Sperrt die Zeile des Kontos (in einer Transaktion bis zu deren Ende). */
async function gueltigeBetreuerPerson(client: Abfrager, benutzerId: string, jetzt: Date): Promise<boolean> {
  const ergebnis = await client.query<PersonZeile>(
    `SELECT u.betreuer_art, p.id::text AS person, p.gueltig_bis, p.gesperrt_am
       FROM cockpit."user" u LEFT JOIN cockpit.betreuer_person p ON p.benutzer_id = u.id
      WHERE u.id = $1 AND u.rolle = $2 AND u.geloescht_am IS NULL
        FOR UPDATE OF u`,
    [benutzerId, ROLLE_BETREUER],
  );
  const zeile = ergebnis.rows[0];
  if (zeile === undefined || !istBetreuerArt(zeile.betreuer_art) || (zeile.betreuer_art === 'weitere' && zeile.person === null)) {
    return false;
  }
  return betreuerGueltig({ art: zeile.betreuer_art, gueltigBis: zeile.gueltig_bis ?? undefined, gesperrtAm: zeile.gesperrt_am ?? undefined }, jetzt);
}

export interface VertretungEingabe {
  readonly an: string;
  readonly bis: Date;
  readonly von: string;
}

/**
 * Warum diese Vertretung nicht erteilt würde, oder `undefined`. Nur an eine Person mit Zugang und nie an sich selbst; höchstens
 * 30 Tage; eine aktive je Person. Schreibt nichts; `vertretungErteilen` prüft damit noch einmal in seiner Transaktion.
 */
export async function vertretungHindernis(db: Abfrager, eingabe: VertretungEingabe, jetzt: Date): Promise<Exclude<VertretungErgebnis, 'erteilt'> | undefined> {
  if (eingabe.an === eingabe.von) {
    return 'kein-betreuer';
  }
  if (eingabe.bis.getTime() <= jetzt.getTime()) {
    return 'vergangen';
  }
  if (eingabe.bis.getTime() > spaetestesEnde(jetzt).getTime()) {
    return 'zu-lang';
  }
  if (!(await gueltigeBetreuerPerson(db, eingabe.an, jetzt))) {
    return 'kein-betreuer';
  }
  return (await vertretungLesen(db, eingabe.an, jetzt)) === undefined ? undefined : 'schon-aktiv';
}

/**
 * Erteilt einer Betreuer-Person eine Vertretung bis `bis` (Beginn des Folgetags, siehe `tagesendeLesen`), wenn nichts entgegensteht
 * (`vertretungHindernis`). Die Zeile des Kontos ist gesperrt, damit zwei gleichzeitige Erteilungen nicht beide gelten. Protokoll
 * in derselben Transaktion.
 */
export async function vertretungErteilen(pool: pg.Pool, eingabe: VertretungEingabe, jetzt: Date): Promise<VertretungErgebnis> {
  const ergebnis = await inTransaktion<VertretungErgebnis>(pool, async (client) => {
    const hindernis = await vertretungHindernis(client, eingabe, jetzt);
    if (hindernis !== undefined) {
      return hindernis;
    }
    // `erteilt_am` ist die Uhr der Anwendung, damit die Grenze der Datenbank (30 Tage) dieselbe ist wie die hier geprüfte.
    await client.query('INSERT INTO cockpit.admin_vertretung (an, erteilt_von, bis, erteilt_am) VALUES ($1, $2, $3, $4)', [eingabe.an, eingabe.von, eingabe.bis, jetzt]);
    await protokollSchreiben(client, { art: 'admin_vertretung_erteilt', akteur: eingabe.von, ziel: eingabe.an, einzelheiten: { bis: Math.floor(eingabe.bis.getTime() / 1000) } });
    return 'erteilt';
  });
  return ergebnis ?? 'kein-betreuer';
}

/** Beendet eine laufende Vertretung vorzeitig, einmal. `false`: es gibt sie nicht, sie ist schon beendet oder abgelaufen. */
export async function vertretungBeenden(pool: pg.Pool, eingabe: { readonly id: number; readonly von: string }): Promise<boolean> {
  const beendet = await inTransaktion(pool, async (client) => {
    const ergebnis = await client.query<{ an: string }>(
      'UPDATE cockpit.admin_vertretung SET beendet_am = now(), beendet_von = $2 WHERE id = $1 AND beendet_am IS NULL AND bis > now() RETURNING an',
      [eingabe.id, eingabe.von],
    );
    const zeile = ergebnis.rows[0];
    if (zeile === undefined) {
      return undefined;
    }
    await protokollSchreiben(client, { art: 'admin_vertretung_beendet', akteur: eingabe.von, ziel: zeile.an });
    return true;
  });
  return beendet === true;
}

/** Eine Vertretung, die eine Sperre oder Übergabe vorzeitig beendet hat: wer sie hatte und bis wann sie gegolten hätte. */
export interface BeendeteVertretung {
  readonly an: string;
  readonly bis: Date;
}

/**
 * Beendet alle laufenden Vertretungen einer Person in der Transaktion des Aufrufers (Sperre, Übergabe): eine Vertretung
 * überlebt weder das eine noch das andere und lebt auch nicht wieder auf, wenn die Person später wieder Zugang hat.
 * `beendetVon` muss ein Konto sein (Fremdschlüssel), `akteur` ist der Handelnde im Protokoll (auch `konsole`). Gibt die beendeten
 * zurück: der Aufrufer meldet sie nach der Transaktion (Sicherheitsmail an beide Seiten, E5).
 */
export async function vertretungenBeendenFuer(client: Abfrager, benutzerId: string, akteur: string, beendetVon: string): Promise<readonly BeendeteVertretung[]> {
  const beendet = await client.query<{ an: string; bis: Date }>(
    'UPDATE cockpit.admin_vertretung SET beendet_am = now(), beendet_von = $2 WHERE an = $1 AND beendet_am IS NULL AND bis > now() RETURNING an, bis',
    [benutzerId, beendetVon],
  );
  for (let i = 0; i < beendet.rows.length; i += 1) {
    await protokollSchreiben(client, { art: 'admin_vertretung_beendet', akteur, ziel: benutzerId });
  }
  return beendet.rows.map((zeile) => ({ an: zeile.an, bis: zeile.bis }));
}
