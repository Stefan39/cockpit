/**
 * Lesen und Fortschreiben der Ereignisse (COPI-259): das jüngste Ereignis einer Art (für „nur beim Wechsel"), die Sicherheits-
 * ereignisse eines Kontos (für die Glocke) und die Zustellungen. Geschrieben wird ein Ereignis nur über `ereignisAusloesen`.
 *
 * **Beanspruchung:** eine Zustellung wird nur zugestellt, wer sie vorher beansprucht hat (`zustellungenBeanspruchen`): in einer
 * Anweisung (`FOR UPDATE SKIP LOCKED`) zählt sie den Versuch hoch und setzt `naechster_versuch_am` auf das Ende der Frist. Zwei
 * Läufer — der sofortige Versuch nach dem Auslösen, der Takt, ein zweiter Prozess — bekommen so nie dieselbe Zeile. Den
 * Ausgang hält `zustellStandSetzen` fest, und nur für eine noch offene Zeile mit dem Versuch, den man beansprucht hat.
 */
import type { Abfrager } from '../auth/protokoll.js';
import { AUFSEHER_GRUND } from '../module/code/meldung-speicher.js';
import type { EreignisDaten } from './ausloesen.js';
import { GLOCKE_SCHLUESSEL } from './kern-ereignisse.js';

export interface GespeichertesEreignis {
  readonly id: number;
  readonly schluessel: string;
  readonly betrifft: string | undefined;
  readonly daten: EreignisDaten;
  readonly ausgeloestAm: Date;
}

interface EreignisZeile {
  id: string;
  schluessel: string;
  betrifft: string | null;
  daten: EreignisDaten;
  ausgeloest_am: Date;
}

const SPALTEN = 'e.id, e.schluessel, e.betrifft, e.daten, e.ausgeloest_am';

function ereignisAus(zeile: EreignisZeile): GespeichertesEreignis {
  return { id: Number(zeile.id), schluessel: zeile.schluessel, betrifft: zeile.betrifft ?? undefined, daten: zeile.daten, ausgeloestAm: zeile.ausgeloest_am };
}

/** Das jüngste Ereignis dieser Art, oder `undefined`, wenn es noch keines gibt. */
export async function juengstesEreignisLesen(db: Abfrager, schluessel: string): Promise<GespeichertesEreignis | undefined> {
  const ergebnis = await db.query<EreignisZeile>(`SELECT ${SPALTEN} FROM cockpit.ereignis e WHERE e.schluessel = $1 ORDER BY e.id DESC LIMIT 1`, [schluessel]);
  const zeile = ergebnis.rows[0];
  return zeile === undefined ? undefined : ereignisAus(zeile);
}

/**
 * Die jüngsten Ereignisse für die Glocke dieses Kontos (`GLOCKE_SCHLUESSEL`), neueste zuerst: nur die, die das Konto selbst
 * betreffen. Von der Vertretung zählt nur das, was ihr Konto selbst angeht (erteilt, beendet), nicht ihre Aktionen.
 */
export async function glockenEreignisseLesen(db: Abfrager, benutzerId: string, hoechstens: number): Promise<GespeichertesEreignis[]> {
  const ergebnis = await db.query<EreignisZeile>(
    `SELECT ${SPALTEN} FROM cockpit.ereignis e
      WHERE e.betrifft = $1 AND e.schluessel = ANY($2::text[])
        AND (e.schluessel <> 'kern.admin-vertretung' OR e.daten->>'aktion' IN ('erteilt', 'beendet'))
      ORDER BY e.id DESC LIMIT $3`,
    [benutzerId, [...GLOCKE_SCHLUESSEL], hoechstens],
  );
  return ergebnis.rows.map(ereignisAus);
}

/**
 * Die Modul-Ereignisse für die Glocke dieses Kontos (COPI-260, E6), dazu die Ereignisse des Kerns aus `GLOCKE_RECHT_ZIELE` (COPI-261), neueste zuerst: Schwere `achtung` oder `stoerung`, ausgelöst
 * seit `seit`, und entweder an dieses Konto (`betrifft`) oder an niemanden Bestimmten. Ob das Konto sie sehen darf (Modul sichtbar,
 * Recht der Ereignisart), prüft der Aufrufer mit dem Zugang (`glocke.ts`); hier nur die Vorauswahl, begrenzt auf `hoechstens`
 * (Teilindex `ereignis_glocke_modul`, Migration 0088; die Bedingung steht darum wörtlich wie dort, nicht als Parameter).
 * `info` geht nur an Kanäle und Wege. Gestörter Modulcode steht dort nur, solange das gemeldete Paket aktiv ist, dessen jüngste
 * Meldung denselben Grund nennt und es nicht dazwischen geladen hat; für das Laden vor Abstürzen gilt dieselbe Ausnahme wie in
 * `status/modul-code-melden.ts`.
 */
export async function modulGlockenEreignisseLesen(db: Abfrager, benutzerId: string, seit: Date, hoechstens: number): Promise<GespeichertesEreignis[]> {
  const ergebnis = await db.query<EreignisZeile>(
    `SELECT ${SPALTEN} FROM cockpit.ereignis e
      WHERE (e.schluessel NOT LIKE 'kern.%' OR e.schluessel IN ('kern.modul-update', 'kern.modul-code-gestoert', 'kern.update-fehlgeschlagen', 'kern.modul-miete')) AND e.schwere IN ('achtung', 'stoerung')
        AND e.ausgeloest_am >= $2 AND (e.betrifft = $1 OR e.betrifft IS NULL)
        AND CASE WHEN e.schluessel = 'kern.modul-code-gestoert' THEN EXISTS (
              SELECT 1 FROM cockpit.modul_code_meldung m
                JOIN cockpit.modul a ON a.kennung = m.kennung AND a.aktiv AND a.inhalt_summe = m.inhalt_summe
                JOIN LATERAL (SELECT grund, stand_nummer FROM cockpit.modul_code_meldung WHERE kennung = m.kennung AND inhalt_summe = m.inhalt_summe
                               ORDER BY id DESC LIMIT 1) l ON l.grund = m.grund
               WHERE m.id = (e.daten->>'meldung')::bigint
                 AND ((m.grund = $4 AND l.stand_nummer = m.stand_nummer)
                      OR NOT EXISTS (SELECT 1 FROM cockpit.modul_code_meldung g WHERE g.kennung = m.kennung AND g.id > m.id AND g.status = 'geladen')))
            ELSE true END
      ORDER BY e.ausgeloest_am DESC, e.id DESC LIMIT $3`,
    [benutzerId, seit, hoechstens, AUFSEHER_GRUND],
  );
  return ergebnis.rows.map(ereignisAus);
}

export type ZustellZustand = 'offen' | 'zugestellt' | 'fehlgeschlagen';

/** Wie viele Mails zu diesem Ereignis angelegt und wie viele davon zugestellt sind: für das Server-Kommando. */
export async function mailZustellungenZaehlen(db: Abfrager, ereignisId: number): Promise<{ readonly angelegt: number; readonly zugestellt: number }> {
  const ergebnis = await db.query<{ angelegt: number; zugestellt: number }>(
    `SELECT count(*)::int AS angelegt, count(*) FILTER (WHERE zustand = 'zugestellt')::int AS zugestellt
       FROM cockpit.ereignis_zustellung WHERE ereignis_id = $1 AND weg = 'mail'`,
    [ereignisId],
  );
  return ergebnis.rows[0] ?? { angelegt: 0, zugestellt: 0 };
}

export interface Zustellung {
  readonly id: number;
  readonly weg: string;
  readonly ziel: string;
  /** Die Nummer dieses Versuchs (1 beim ersten), schon hochgezählt. */
  readonly versuche: number;
  readonly ereignis: GespeichertesEreignis;
}

interface ZustellungZeile extends EreignisZeile {
  zustellung_id: string;
  weg: string;
  ziel: string;
  versuche: number;
}

export interface Beanspruchung {
  readonly jetzt: Date;
  /** Eine Zeile mit so vielen Versuchen wird nicht mehr beansprucht. */
  readonly versucheHoechstens: number;
  /** So lange gehört die Zeile dem, der sie beansprucht hat; danach darf sie ein anderer nehmen. */
  readonly fristSekunden: number;
  readonly hoechstens: number;
  /** Nur die Mail-Zustellungen der Sicherheitsereignisse dieses Ereignisses (der sofortige Versuch). */
  readonly nurSicherheitsMailZu?: number;
}

/**
 * Beansprucht die fälligen offenen Zustellungen: `offen`, noch nicht zu oft versucht, und ohne Frist oder mit abgelaufener Frist.
 * Gibt sie mit dem hochgezählten Versuch zurück, ältere zuerst. Ein Absturz während des Versuchs lässt die Frist ablaufen; die
 * Zeile wird dann noch einmal versucht (höchstens so oft, wie `versucheHoechstens` erlaubt).
 */
export async function zustellungenBeanspruchen(db: Abfrager, beanspruchung: Beanspruchung): Promise<Zustellung[]> {
  const werte: unknown[] = [beanspruchung.jetzt, beanspruchung.versucheHoechstens, beanspruchung.fristSekunden, beanspruchung.hoechstens];
  let nur = '';
  if (beanspruchung.nurSicherheitsMailZu !== undefined) {
    werte.push(beanspruchung.nurSicherheitsMailZu);
    nur = `AND z2.ereignis_id = $5 AND z2.weg = 'mail' AND e2.schwere = 'sicherheit'`;
  }
  // Die Auswahl steht für sich (`MATERIALIZED`) und läuft so genau einmal. Als Unterabfrage im `WHERE` wertet ein Nested Loop sie
  // je Zeile neu aus, überspringt dabei die schon geänderten und beansprucht mehr als `hoechstens`.
  const ergebnis = await db.query<ZustellungZeile>(
    `WITH auswahl AS MATERIALIZED (
       SELECT z2.id FROM cockpit.ereignis_zustellung z2 JOIN cockpit.ereignis e2 ON e2.id = z2.ereignis_id
        WHERE z2.zustand = 'offen' AND z2.versuche < $2::int
          AND (z2.naechster_versuch_am IS NULL OR z2.naechster_versuch_am <= $1::timestamptz) ${nur}
        ORDER BY z2.id LIMIT $4::int FOR UPDATE OF z2 SKIP LOCKED
     ), geholt AS (
       UPDATE cockpit.ereignis_zustellung z
          SET versuche = z.versuche + 1, naechster_versuch_am = $1::timestamptz + make_interval(secs => $3::int)
         FROM auswahl a
        WHERE z.id = a.id
        RETURNING z.id, z.ereignis_id, z.weg, z.ziel, z.versuche
     )
     SELECT ${SPALTEN}, g.id AS zustellung_id, g.weg, g.ziel, g.versuche
       FROM geholt g JOIN cockpit.ereignis e ON e.id = g.ereignis_id ORDER BY g.id`,
    werte,
  );
  return ergebnis.rows.map((zeile) => ({ id: Number(zeile.zustellung_id), weg: zeile.weg, ziel: zeile.ziel, versuche: zeile.versuche, ereignis: ereignisAus(zeile) }));
}

/**
 * Vermerkt Zeilen als `fehlgeschlagen` (`abgebrochen`), deren letzter erlaubter Versuch begonnen, aber nie festgehalten wurde und
 * deren Frist abgelaufen ist (ein Absturz mitten im Versuch). Liefert die Zahl.
 */
export async function zustellungenAbbrechen(db: Abfrager, jetzt: Date, versucheHoechstens: number): Promise<number> {
  const ergebnis = await db.query(
    `UPDATE cockpit.ereignis_zustellung SET zustand = 'fehlgeschlagen', letzter_fehler = 'abgebrochen'
      WHERE zustand = 'offen' AND versuche >= $2::int AND naechster_versuch_am <= $1::timestamptz`,
    [jetzt, versucheHoechstens],
  );
  return ergebnis.rowCount ?? 0;
}

export interface ZustellStand {
  readonly zustand: ZustellZustand;
  /** Kurzer Code (`kein-ziel`, `slack-500`), nie ein Text des Transports und nie eine Adresse. */
  readonly fehler?: string;
  readonly naechsterVersuch?: Date;
}

/**
 * Hält den Ausgang eines Versuchs fest, aber nur für eine noch offene Zeile, deren Versuchszahl `versuche` ist (der Versuch,
 * den man beansprucht hat). Liefert, ob die Zeile geändert wurde: `false` heißt, ein anderer war schneller.
 */
export async function zustellStandSetzen(db: Abfrager, zustellungId: number, versuche: number, stand: ZustellStand): Promise<boolean> {
  const ergebnis = await db.query(
    `UPDATE cockpit.ereignis_zustellung
        SET zustand = $3, letzter_fehler = $4, naechster_versuch_am = $5
      WHERE id = $1 AND zustand = 'offen' AND versuche = $2`,
    [zustellungId, versuche, stand.zustand, stand.fehler ?? null, stand.naechsterVersuch ?? null],
  );
  return ergebnis.rowCount === 1;
}
