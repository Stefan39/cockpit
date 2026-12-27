/**
 * Ein Ereignis auslösen und speichern (COPI-259, E8/E9): `ereignisAusloesen` prüft Schlüssel und Daten, schreibt das Ereignis
 * und legt in derselben Anweisung die Zustellungen an — die feste Mail bei Sicherheitsereignissen (E9), je Regel der Instanz
 * eine an den Kanal (`weg = 'kanal'`, Ziel die Kanal-Nummer) und je eingeschaltetem persönlichen Weg eine an das Konto (`mail`,
 * `push`), soweit es das Ereignis sehen darf. Der Takt (`zustellung.ts`) stellt zu und löst nichts mehr auf. Es wirft nie: eine Randnotiz darf
 * die Handlung, die sie meldet, nicht scheitern lassen. `undefined` heißt: nichts gespeichert (unbekannter Schlüssel, ungültige
 * Daten oder ein Fehler der Datenbank, den das Log nennt).
 *
 * **Daten:** nur Kennungen, Zahlen und Wahrheitswerte, nie Freitext und nie ein Geheimnis (dieselbe Regel wie im Protokoll,
 * `istKennung`). Einzige Ausnahme: `daten.titel` eines Modul-Ereignisses (COPI-260, E6, `titelGueltig`). Zeitpunkte sind Epoch-Sekunden, Versionen und Digests werden als Kennung gekürzt abgelegt.
 */
import { istKennung, type Abfrager } from '../auth/protokoll.js';
import { ROLLE_ADMIN, type Zugang } from '../auth/berechtigung.js';
import { sichtbareModulKennungen } from '../auth/eigene-rollen.js';
import { nichtGesperrtSql } from '../auth/zweiter-faktor.js';
import { registryLesen, type EreignisArt } from '../module/manifest/registry.js';
import { freitextZeichenGueltig } from '../module/freitext.js';
import { KERN_KENNUNG } from '../module/manifest/kern.js';
import { mailEmpfaenger, mailTrotzSperre, type KernEreignis } from './kern-ereignisse.js';
import { kontoZugangLesen } from './konto-zugang.js';
import { regelnLesen, wegeLesen } from './kanal-speicher.js';
import { aktiveWege, geltendeKanaele, wegErlaubt } from './regeln.js';

export type EreignisDaten = Readonly<Record<string, string | number | boolean>>;

export interface NeuesEreignis {
  readonly schluessel: `kern.${KernEreignis}` | `${string}.${string}`;
  /** Das Konto, das es angeht. */
  readonly betrifft?: string;
  readonly daten?: EreignisDaten;
}

export interface AusloeseOptionen {
  /** Ob Mail-Zustellungen angelegt werden (Standard: ja). Ohne Mailversand (kein SMTP) `false`: dann entstehen keine Mails. */
  readonly mail?: boolean;
  /**
   * Die Instanz des Betreibers (`COCKPIT_BETREIBER_INSTANZ`) für die Rechte der persönlichen Wege; ohne Angabe: keine.
   */
  readonly betreiberInstanz?: boolean;
  readonly log?: { error(objekt: { grund: string }, nachricht: string): void; warn?(objekt: { schluessel: string; grund: string }, nachricht: string): void };
}

const DATEN_SCHLUESSEL = /^[a-z][a-z0-9_]{0,30}$/;

/** Das einzige Freitextfeld (COPI-260, E6): `daten.titel` eines Modul-Ereignisses. */
export const TITEL_FELD = 'titel';
/** Zeichen (Unicode-Codepunkte) eines Titels höchstens. */
export const TITEL_HOECHSTENS = 120;

/**
 * Ob `wert` ein gültiger Titel ist: Text ohne Leerraum am Rand, 1–120 Zeichen, eine Zeile, ohne Steuer-, Bidi- oder unsichtbare
 * Zeichen (`freitextZeichenGueltig`; U+0000 nimmt Postgres in jsonb nicht an). Gespeichert wird er unverändert; jede Ansicht
 * maskiert ihn (Glocke, Übersicht), Kanäle und Push nennen ihn nie.
 */
export function titelGueltig(wert: unknown): boolean {
  if (typeof wert !== 'string' || wert !== wert.trim() || !freitextZeichenGueltig(wert, false)) {
    return false;
  }
  const zeichen = [...wert].length;
  return zeichen >= 1 && zeichen <= TITEL_HOECHSTENS;
}

/**
 * Ob `daten` nur Kennungen, Zahlen und Wahrheitswerte enthält (höchstens 20 Felder). Mit `mitTitel` (nur Modul-Ereignisse, COPI-260)
 * darf zusätzlich `titel` Freitext sein (`titelGueltig`); die Ereignisse des Kerns senden nie einen.
 */
export function datenGueltig(daten: EreignisDaten, mitTitel = false): boolean {
  const eintraege = Object.entries(daten);
  return (
    eintraege.length <= 20 &&
    eintraege.every(([schluessel, wert]) => {
      if (!DATEN_SCHLUESSEL.test(schluessel)) {
        return false;
      }
      if (mitTitel && schluessel === TITEL_FELD) {
        return titelGueltig(wert);
      }
      return typeof wert === 'string' ? istKennung(wert) : typeof wert === 'boolean' || (typeof wert === 'number' && Number.isFinite(wert));
    })
  );
}

/** Eine Zustellung, die mit dem Ereignis angelegt wird: der Weg und sein Ziel (Konto-ID bei `mail` und `push`, Kanal-Nummer bei `kanal`). */
interface Ziel {
  readonly weg: 'mail' | 'push' | 'kanal';
  readonly ziel: string;
}

const WEG_REIHENFOLGE: readonly Ziel['weg'][] = ['mail', 'push', 'kanal'];

/** Die Kanäle der Instanz, die diese Ereignisart bekommen: je Kanal die jüngste Regel, der Kanal nicht entfernt (Mail-Kanäle nur mit Mailversand). */
async function kanalZiele(db: Abfrager, schluessel: string, mail: boolean): Promise<Ziel[]> {
  const gelten = geltendeKanaele(await regelnLesen(db, schluessel), schluessel);
  if (gelten.length === 0) {
    return [];
  }
  const ergebnis = await db.query<{ id: string }>('SELECT id FROM cockpit.ereignis_kanal WHERE geloescht_am IS NULL AND id = ANY($1::bigint[]) AND ($2::boolean OR art <> $3) ORDER BY id', [gelten, mail, 'mail']);
  return ergebnis.rows.map((zeile) => ({ weg: 'kanal', ziel: zeile.id }));
}

/** Die persönlichen Wege: wer sie eingeschaltet hat und das Ereignis sehen darf (Sicherheitsereignisse nur das eigene, nur Push). */
async function wegZiele(db: Abfrager, art: EreignisArt, ereignis: NeuesEreignis, optionen: AusloeseOptionen): Promise<Ziel[]> {
  // Ein Sicherheitsereignis, das sich nicht an das betroffene Konto richtet (etwa die eigenen Aktionen einer Vertretung), geht
  // auch nicht per Push an dieses: sonst bekäme die vertretende Person für jede eigene Aktion „Admin-Vertretung“ (Review M4).
  if (art.schwere === 'sicherheit' && !mailEmpfaenger(ereignis.schluessel, ereignis.daten ?? {}).betrifft) {
    return [];
  }
  const kandidaten = aktiveWege(await wegeLesen(db, { schluessel: ereignis.schluessel }), ereignis.schluessel).filter((kandidat) => optionen.mail !== false || kandidat.weg !== 'mail');
  if (kandidaten.length === 0) {
    return [];
  }
  const stand = await registryLesen(db);
  const zugaenge = new Map<string, Promise<Zugang>>();
  const ziele: Ziel[] = [];
  for (const { benutzerId, weg } of kandidaten) {
    const zugang = await (zugaenge.get(benutzerId) ?? zugaenge.set(benutzerId, kontoZugangLesen(db, benutzerId, optionen.betreiberInstanz === true, new Date(), stand)).get(benutzerId));
    if (zugang !== undefined && wegErlaubt(art, weg, zugang, sichtbareModulKennungen(stand, zugang), ereignis.betrifft)) {
      ziele.push({ weg, ziel: benutzerId });
    }
  }
  return ziele;
}

/**
 * Die Zustellungen über Regeln und persönliche Wege. Scheitert das Lesen, wird das Ereignis trotzdem gespeichert (mit den festen
 * Sicherheitsmails): eine Randnotiz darf die Handlung nicht kosten.
 */
async function weitereZiele(db: Abfrager, art: EreignisArt, ereignis: NeuesEreignis, optionen: AusloeseOptionen): Promise<Ziel[]> {
  try {
    const alle = [...(await kanalZiele(db, ereignis.schluessel, optionen.mail !== false)), ...(await wegZiele(db, art, ereignis, optionen))];
    return alle.sort((a, b) => WEG_REIHENFOLGE.indexOf(a.weg) - WEG_REIHENFOLGE.indexOf(b.weg) || a.ziel.localeCompare(b.ziel, 'en', { numeric: true }));
  } catch (fehler) {
    optionen.log?.error({ grund: fehler instanceof Error ? fehler.message : 'unbekannt' }, 'Ereignis: Regeln und Wege nicht gelesen');
    return [];
  }
}

/**
 * Schreibt Ereignis und Zustellungen in einer Anweisung, also ganz oder gar nicht: die feste Mail der Sicherheitsereignisse
 * (E9), die Kanäle der Regeln und die persönlichen Wege. Gibt die Nummer des Ereignisses zurück.
 */
async function speichern(db: Abfrager, art: EreignisArt, ereignis: NeuesEreignis, daten: EreignisDaten, optionen: AusloeseOptionen): Promise<number | undefined> {
  const mail = optionen.mail ?? true;
  const mitMail = mail && art.schwere === 'sicherheit';
  const empfaenger = mailEmpfaenger(ereignis.schluessel, daten);
  const anBetrifft = mitMail && empfaenger.betrifft && ereignis.betrifft !== undefined;
  const anAdmins = mitMail && empfaenger.admins;
  const trotzSperre = ereignis.betrifft !== undefined && mailTrotzSperre(ereignis.schluessel, daten, ereignis.betrifft, ereignis.betrifft);
  const weitere = await weitereZiele(db, art, ereignis, optionen);
  const ergebnis = await db.query<{ id: string }>(
    `WITH e AS (
       INSERT INTO cockpit.ereignis (schluessel, schwere, betrifft, daten) VALUES ($1, $2, $3, $4::jsonb) RETURNING id
     ), ziele AS (
       SELECT u.id FROM cockpit."user" u WHERE $5::boolean AND u.id = $3 AND u.geloescht_am IS NULL AND ($10::boolean OR ${nichtGesperrtSql('u')})
       UNION
       SELECT u.id FROM cockpit."user" u WHERE $6::boolean AND u.rolle = $7 AND u.geloescht_am IS NULL AND u.aktiviert_am IS NOT NULL AND ${nichtGesperrtSql('u')}
     ), z AS (
       INSERT INTO cockpit.ereignis_zustellung (ereignis_id, weg, ziel)
       SELECT e.id, a.weg, a.ziel
         FROM e CROSS JOIN (
           SELECT 0 AS reihenfolge, 'mail'::text AS weg, ziele.id AS ziel FROM ziele
           UNION ALL
           SELECT 1, w.weg, w.ziel FROM unnest($8::text[], $9::text[]) AS w(weg, ziel)
         ) a
        ORDER BY a.reihenfolge
       ON CONFLICT (ereignis_id, weg, ziel) DO NOTHING RETURNING 1
     )
     SELECT id FROM e`,
    [ereignis.schluessel, art.schwere, ereignis.betrifft ?? null, JSON.stringify(daten), anBetrifft, anAdmins, ROLLE_ADMIN, weitere.map((ziel) => ziel.weg), weitere.map((ziel) => ziel.ziel), trotzSperre],
  );
  const zeile = ergebnis.rows[0];
  return zeile === undefined ? undefined : Number(zeile.id);
}

const SCHLUESSEL_FORM = /^[a-z0-9-]{1,63}\.[a-z0-9-]{1,63}$/;

export async function ereignisAusloesen(db: Abfrager, ereignis: NeuesEreignis, katalog: readonly EreignisArt[], optionen: AusloeseOptionen = {}): Promise<number | undefined> {
  const art = katalog.find((kandidat) => kandidat.schluessel === ereignis.schluessel);
  const daten = ereignis.daten ?? {};
  const abgelehnt = art === undefined ? 'schluessel-unbekannt' : !datenGueltig(daten, art.modul !== KERN_KENNUNG) ? 'daten-ungueltig' : ereignis.betrifft !== undefined && !istKennung(ereignis.betrifft) ? 'betrifft-ungueltig' : undefined;
  if (art === undefined || abgelehnt !== undefined) {
    // Nur Schlüssel (wenn er wie einer aussieht) und Grundcode: weder Daten noch Konto, sie könnten fremd sein.
    optionen.log?.warn?.({ schluessel: SCHLUESSEL_FORM.test(ereignis.schluessel) ? ereignis.schluessel : 'ungueltig', grund: abgelehnt ?? 'unbekannt' }, 'Ereignis abgelehnt');
    return undefined;
  }
  try {
    return await speichern(db, art, ereignis, daten, optionen);
  } catch (fehler) {
    optionen.log?.error({ grund: fehler instanceof Error ? fehler.message : 'unbekannt' }, 'Ereignis nicht gespeichert');
    return undefined;
  }
}
