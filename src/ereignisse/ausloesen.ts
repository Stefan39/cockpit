/**
 * Ein Ereignis auslösen und speichern (COPI-259, E8/E9): `ereignisAusloesen` prüft Schlüssel und Daten, schreibt das Ereignis
 * und legt in derselben Anweisung die Zustellungen an — Mail bei Sicherheitsereignissen (E9). Es wirft nie: eine Randnotiz darf
 * die Handlung, die sie meldet, nicht scheitern lassen. `undefined` heißt: nichts gespeichert (unbekannter Schlüssel, ungültige
 * Daten oder ein Fehler der Datenbank, den das Log nennt).
 *
 * **Daten:** nur Kennungen, Zahlen und Wahrheitswerte, nie Freitext und nie ein Geheimnis (dieselbe Regel wie im Protokoll,
 * `istKennung`). Zeitpunkte sind Epoch-Sekunden, Versionen und Digests werden als Kennung gekürzt abgelegt.
 */
import { istKennung, type Abfrager } from '../auth/protokoll.js';
import { ROLLE_ADMIN } from '../auth/berechtigung.js';
import type { EreignisArt } from '../module/manifest/registry.js';
import { mailEmpfaenger, type KernEreignis } from './kern-ereignisse.js';

export type EreignisDaten = Readonly<Record<string, string | number | boolean>>;

export interface NeuesEreignis {
  readonly schluessel: `kern.${KernEreignis}` | `${string}.${string}`;
  /** Das Konto, das es angeht. */
  readonly betrifft?: string;
  readonly daten?: EreignisDaten;
}

export interface AusloeseOptionen {
  /** Ob Mail-Zustellungen angelegt werden (Standard: ja). Ohne Mailversand (kein SMTP) `false`: dann wird nur gespeichert. */
  readonly mail?: boolean;
  readonly log?: { error(objekt: { grund: string }, nachricht: string): void; warn?(objekt: { schluessel: string; grund: string }, nachricht: string): void };
}

const DATEN_SCHLUESSEL = /^[a-z][a-z0-9_]{0,30}$/;

/** Ob `daten` nur Kennungen, Zahlen und Wahrheitswerte enthält (höchstens 20 Felder). */
export function datenGueltig(daten: EreignisDaten): boolean {
  const eintraege = Object.entries(daten);
  return (
    eintraege.length <= 20 &&
    eintraege.every(([schluessel, wert]) => {
      if (!DATEN_SCHLUESSEL.test(schluessel)) {
        return false;
      }
      return typeof wert === 'string' ? istKennung(wert) : typeof wert === 'boolean' || (typeof wert === 'number' && Number.isFinite(wert));
    })
  );
}

/** Schreibt Ereignis und Mail-Zustellungen in einer Anweisung, also ganz oder gar nicht. Gibt die Nummer des Ereignisses zurück. */
async function speichern(db: Abfrager, art: EreignisArt, ereignis: NeuesEreignis, daten: EreignisDaten, mail: boolean): Promise<number | undefined> {
  const mitMail = mail && art.schwere === 'sicherheit';
  const empfaenger = mailEmpfaenger(ereignis.schluessel, daten);
  const anBetrifft = mitMail && empfaenger.betrifft && ereignis.betrifft !== undefined;
  const anAdmins = mitMail && empfaenger.admins;
  const ergebnis = await db.query<{ id: string }>(
    `WITH e AS (
       INSERT INTO cockpit.ereignis (schluessel, schwere, betrifft, daten) VALUES ($1, $2, $3, $4::jsonb) RETURNING id
     ), ziele AS (
       SELECT u.id FROM cockpit."user" u WHERE $5::boolean AND u.id = $3 AND u.geloescht_am IS NULL
       UNION
       SELECT u.id FROM cockpit."user" u WHERE $6::boolean AND u.rolle = $7 AND u.geloescht_am IS NULL AND u.aktiviert_am IS NOT NULL
     ), z AS (
       INSERT INTO cockpit.ereignis_zustellung (ereignis_id, weg, ziel) SELECT e.id, 'mail', ziele.id FROM e CROSS JOIN ziele RETURNING 1
     )
     SELECT id FROM e`,
    [ereignis.schluessel, art.schwere, ereignis.betrifft ?? null, JSON.stringify(daten), anBetrifft, anAdmins, ROLLE_ADMIN],
  );
  const zeile = ergebnis.rows[0];
  return zeile === undefined ? undefined : Number(zeile.id);
}

const SCHLUESSEL_FORM = /^[a-z0-9-]{1,63}\.[a-z0-9-]{1,63}$/;

export async function ereignisAusloesen(db: Abfrager, ereignis: NeuesEreignis, katalog: readonly EreignisArt[], optionen: AusloeseOptionen = {}): Promise<number | undefined> {
  const art = katalog.find((kandidat) => kandidat.schluessel === ereignis.schluessel);
  const daten = ereignis.daten ?? {};
  const abgelehnt = art === undefined ? 'schluessel-unbekannt' : !datenGueltig(daten) ? 'daten-ungueltig' : ereignis.betrifft !== undefined && !istKennung(ereignis.betrifft) ? 'betrifft-ungueltig' : undefined;
  if (art === undefined || abgelehnt !== undefined) {
    // Nur Schlüssel (wenn er wie einer aussieht) und Grundcode: weder Daten noch Konto, sie könnten fremd sein.
    optionen.log?.warn?.({ schluessel: SCHLUESSEL_FORM.test(ereignis.schluessel) ? ereignis.schluessel : 'ungueltig', grund: abgelehnt ?? 'unbekannt' }, 'Ereignis abgelehnt');
    return undefined;
  }
  try {
    return await speichern(db, art, ereignis, daten, optionen.mail ?? true);
  } catch (fehler) {
    optionen.log?.error({ grund: fehler instanceof Error ? fehler.message : 'unbekannt' }, 'Ereignis nicht gespeichert');
    return undefined;
  }
}
