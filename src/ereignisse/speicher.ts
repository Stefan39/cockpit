/**
 * Lesen und Fortschreiben der Ereignisse (COPI-259): das jüngste Ereignis einer Art (für „nur beim Wechsel"), die Sicherheits-
 * ereignisse eines Kontos (für die Glocke) und der Stand der Zustellungen. Geschrieben wird ein Ereignis nur über `ereignisAusloesen`.
 */
import type { Abfrager } from '../auth/protokoll.js';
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

export type ZustellZustand = 'offen' | 'zugestellt' | 'fehlgeschlagen';

export interface Zustellung {
  readonly id: number;
  readonly weg: string;
  readonly ziel: string;
  readonly versuche: number;
  readonly ereignis: GespeichertesEreignis;
}

interface ZustellungZeile extends EreignisZeile {
  zustellung_id: string;
  weg: string;
  ziel: string;
  versuche: number;
}

/** Die offenen Zustellungen eines Wegs zu einem Ereignis, ältere zuerst. */
export async function offeneZustellungenLesen(db: Abfrager, ereignisId: number, weg: string): Promise<Zustellung[]> {
  const ergebnis = await db.query<ZustellungZeile>(
    `SELECT ${SPALTEN}, z.id AS zustellung_id, z.weg, z.ziel, z.versuche
       FROM cockpit.ereignis_zustellung z JOIN cockpit.ereignis e ON e.id = z.ereignis_id
      WHERE z.ereignis_id = $1 AND z.weg = $2 AND z.zustand = 'offen' ORDER BY z.id`,
    [ereignisId, weg],
  );
  return ergebnis.rows.map((zeile) => ({ id: Number(zeile.zustellung_id), weg: zeile.weg, ziel: zeile.ziel, versuche: zeile.versuche, ereignis: ereignisAus(zeile) }));
}

export interface ZustellStand {
  readonly zustand: ZustellZustand;
  /** Kurzer Code (`kein-ziel`, `versand-fehler`), nie ein Text des Transports und nie eine Adresse. */
  readonly fehler?: string;
  readonly naechsterVersuch?: Date;
}

/** Hält den Ausgang eines Versuchs fest: ein Versuch mehr, Zustand, Code und nächster Versuch. */
export async function zustellStandSetzen(db: Abfrager, zustellungId: number, stand: ZustellStand): Promise<void> {
  await db.query(
    `UPDATE cockpit.ereignis_zustellung
        SET zustand = $2, versuche = versuche + 1, letzter_fehler = $3, naechster_versuch_am = $4
      WHERE id = $1`,
    [zustellungId, stand.zustand, stand.fehler ?? null, stand.naechsterVersuch ?? null],
  );
}
