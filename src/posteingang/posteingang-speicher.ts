/**
 * Der Lesestand des Posteingangs in der Datenbank (COPI-112, Migration 0036) und das Lesen der Postfächer.
 *
 * **„Gelesen bis" je Konto und Quelle** (`posteingang_stand`): was davor liegt, gilt als gelesen. Fehlt der Stand, legt
 * das erste Lesen ihn mit dem aktuellen Zeitpunkt an — was dann schon da ist, zählt nicht als neu (sonst begänne jedes
 * Konto mit dem ganzen Bestand eines Postfachs als „ungelesen"). Er geht nur vorwärts.
 *
 * **Geöffnete Zeilen** (`modul_gelesen`): eine Zeile eines Postfachs ist gelesen, sobald ihre Detailseite geöffnet war.
 *
 * **Postfächer** lesen dieselbe View wie die Modulseite, mit derselben erneuten Katalogprüfung und derselben lesenden
 * Transaktion mit kurzem Timeout (`modulLesen`, `liste-detail.ts`). Bezeichner kommen nur aus dem geprüften Block und
 * immer über `escapeIdentifier`; Konto, Kennung und Zeitpunkt gehen als Parameter. Welche Zeilen schon geöffnet waren, weiß nur der Kern:
 * das fragt eine zweite Abfrage mit den gelesenen `id`s (COPI-261, `kernAbgleich`), nie ein `JOIN` mit der View.
 */
import pg from 'pg';
import type { Abfrager } from '../auth/protokoll.js';
import type { ModulPosteingang } from '../module/block.js';
import { ABGLEICH_LIMIT, abgleichBegrenzen, kernAbgleich, modulLesen, type Meldung, type ModulLeseErgebnis } from '../module/liste-detail.js';
import { kurzWert } from '../module/ansicht.js';
import { modulViewPruefen } from '../module/registry.js';
import type { LesbaresModul, ViewZugang } from '../module/view-zugang.js';
import { POSTEINGANG_HOECHSTENS } from './posteingang.js';

const { escapeIdentifier } = pg;

/** So viele Zeilen zeigt die Postfach-Seite höchstens — wie die Modulseite. */
export const POSTFACH_ZEILEN_HOECHSTENS = 200;

/** Der Stand „gelesen bis" einer Quelle; fehlt er, wird er mit `jetzt` angelegt (siehe Kopf). */
export async function standSichern(db: Abfrager, benutzerId: string, quelle: string, jetzt: Date): Promise<Date> {
  const ergebnis = await db.query<{ gelesen_bis: Date }>(
    `WITH neu AS (
       INSERT INTO cockpit.posteingang_stand (benutzer_id, quelle, gelesen_bis) VALUES ($1, $2, $3)
       ON CONFLICT (benutzer_id, quelle) DO NOTHING
       RETURNING gelesen_bis
     )
     SELECT gelesen_bis FROM neu
     UNION ALL
     SELECT gelesen_bis FROM cockpit.posteingang_stand WHERE benutzer_id = $1 AND quelle = $2
     LIMIT 1`,
    [benutzerId, quelle, jetzt],
  );
  return ergebnis.rows[0]?.gelesen_bis ?? jetzt;
}

/** Rückt den Stand einer Quelle auf `bis` vor — nie zurück. */
/** Wie `standSichern`, ohne zu schreiben (Ansicht als Rolle): der Stand, sonst `jetzt`. */
export async function standLesen(db: Abfrager, benutzerId: string, quelle: string, jetzt: Date): Promise<Date> {
  const ergebnis = await db.query<{ gelesen_bis: Date }>('SELECT gelesen_bis FROM cockpit.posteingang_stand WHERE benutzer_id = $1 AND quelle = $2', [benutzerId, quelle]);
  return ergebnis.rows[0]?.gelesen_bis ?? jetzt;
}

export async function standSetzen(db: Abfrager, benutzerId: string, quelle: string, bis: Date): Promise<void> {
  await db.query(
    `INSERT INTO cockpit.posteingang_stand (benutzer_id, quelle, gelesen_bis) VALUES ($1, $2, $3)
     ON CONFLICT (benutzer_id, quelle) DO UPDATE
        SET gelesen_bis = GREATEST(cockpit.posteingang_stand.gelesen_bis, EXCLUDED.gelesen_bis),
            aktualisiert_am = now()`,
    [benutzerId, quelle, bis],
  );
}

/** Hält fest, dass das Konto diese Zeile geöffnet hat. Einmal gelesen bleibt gelesen. */
export async function zeileGelesen(db: Abfrager, benutzerId: string, kennung: string, vorgangId: string): Promise<void> {
  await db.query(
    `INSERT INTO cockpit.modul_gelesen (benutzer_id, modul_kennung, vorgang_id) VALUES ($1, $2, $3)
     ON CONFLICT (benutzer_id, modul_kennung, vorgang_id) DO NOTHING`,
    [benutzerId, kennung, vorgangId],
  );
}

/** Eine Zeile eines Postfachs. */
export interface PostfachZeile {
  readonly id: string;
  readonly titel: string;
  readonly status: string;
  readonly anriss: string;
  readonly zeit: Date | undefined;
  readonly ungelesen: boolean;
}

/** Die ungelesenen Zeilen eines Postfachs: die jüngsten und wie viele insgesamt. */
export interface PostfachUngelesen {
  readonly zeilen: readonly PostfachZeile[];
  readonly anzahl: number;
}

interface RohZeile {
  readonly id: unknown;
  readonly titel: unknown;
  readonly status: unknown;
  readonly anriss: unknown;
  readonly zeit: Date | null;
  /** Jünger als der Lesestand; verglichen in der Datenbank, denn `zeit` verliert hier ihre Mikrosekunden. */
  readonly neu: boolean;
  readonly anzahl?: number;
}

function zeileLesen(zeile: RohZeile, geoeffnet: ReadonlySet<string>, jetzt: Date): PostfachZeile {
  const id = String(zeile.id);
  return {
    id,
    titel: zeile.titel === null || zeile.titel === undefined ? '' : String(zeile.titel),
    status: zeile.status === null || zeile.status === undefined ? '' : String(zeile.status),
    anriss: kurzWert(zeile.anriss, jetzt),
    zeit: zeile.zeit ?? undefined,
    ungelesen: zeile.neu && !geoeffnet.has(id),
  };
}

/** Wessen Lesestand gilt, bis wann. */
export interface Lesestand {
  readonly benutzerId: string;
  readonly gelesenBis: Date;
  /** „Jetzt" der Anfrage, für die Darstellung des Anrisses. */
  readonly jetzt: Date;
}

/** Zeit und Spalten für eine View mit `posteingang:`; `$1` ist „gelesen bis". */
function bausteine(posteingang: ModulPosteingang) {
  const zeit = `v.${escapeIdentifier(posteingang.zeit)}`;
  return {
    zeit,
    spalten: `v.id, v.titel, v.status, v.${escapeIdentifier(posteingang.anriss)} AS anriss, ${zeit} AS zeit, COALESCE(${zeit} > $1, false) AS neu`,
  };
}

/** Welche der `ids` dieses Konto schon geöffnet hat; das weiß nur der Kern. */
async function geoeffnetLesen(kern: Abfrager, benutzerId: string, kennung: string, ids: readonly string[]): Promise<ReadonlySet<string>> {
  const ergebnis = await kern.query<{ vorgang_id: string }>(
    `SELECT g.vorgang_id FROM cockpit.modul_gelesen g
      WHERE g.benutzer_id = $1 AND g.modul_kennung = $2 AND g.vorgang_id IN (SELECT jsonb_array_elements_text($3::jsonb))`,
    [benutzerId, kennung, JSON.stringify(ids)],
  );
  return new Set(ergebnis.rows.map((zeile) => zeile.vorgang_id));
}

/** Die gelesenen Zeilen mit „ungelesen". */
function mitUngelesen(
  kern: pg.Pool,
  modul: LesbaresModul,
  { benutzerId, jetzt }: Lesestand,
  gelesen: ModulLeseErgebnis<readonly RohZeile[]>,
  log: Meldung | undefined,
  fehlerText: string,
): Promise<ModulLeseErgebnis<readonly PostfachZeile[]>> {
  return kernAbgleich(kern, modul, gelesen, log, fehlerText, async (client, zeilen) => {
    const neue = zeilen.filter((zeile) => zeile.neu).map((zeile) => String(zeile.id));
    const geoeffnet = await geoeffnetLesen(client, benutzerId, modul.kennung, neue);
    return zeilen.map((zeile) => zeileLesen(zeile, geoeffnet, jetzt));
  });
}

/**
 * Die ungelesenen Zeilen eines Postfachs für den Posteingang: neuer als `gelesenBis` und nie geöffnet, die jüngsten
 * `POSTEINGANG_HOECHSTENS` samt Gesamtzahl (gezählt unter den jüngsten `ABGLEICH_ZEILEN_HOECHSTENS` neuen Zeilen). Die View liefert
 * zuerst nur die Kennungen; ganze Zeilen werden erst nach dem Abgleich gelesen, und nur die gezeigten.
 */
export async function postfachUngelesenLesen(
  kern: pg.Pool,
  views: ViewZugang,
  modul: LesbaresModul,
  posteingang: ModulPosteingang,
  { benutzerId, gelesenBis, jetzt }: Lesestand,
  log?: Meldung,
): Promise<ModulLeseErgebnis<PostfachUngelesen>> {
  const fehlerText = 'Posteingang konnte nicht gelesen werden';
  const b = bausteine(posteingang);
  const neue = await modulLesen(views, modul, modulViewPruefen, log, fehlerText, async (leser) => {
    const ergebnis = await leser.query<{ id: string }>(
      `SELECT v.id FROM ${leser.relation(modul.block.view)} v WHERE ${b.zeit} > $1 ORDER BY ${b.zeit} DESC LIMIT ${String(ABGLEICH_LIMIT)}`,
      [gelesenBis],
    );
    return abgleichBegrenzen(ergebnis.rows, modul, log).map((zeile) => zeile.id);
  });
  if (neue.ok && neue.wert.length === 0) {
    return { ok: true, wert: { zeilen: [], anzahl: 0 } };
  }
  const ungelesen = await kernAbgleich(kern, modul, neue, log, fehlerText, async (client, ids) => {
    const geoeffnet = await geoeffnetLesen(client, benutzerId, modul.kennung, ids);
    return ids.filter((id) => !geoeffnet.has(id));
  });
  if (!ungelesen.ok || ungelesen.wert.length === 0) {
    return ungelesen.ok ? { ok: true, wert: { zeilen: [], anzahl: 0 } } : ungelesen;
  }
  const gezeigt = ungelesen.wert.slice(0, POSTEINGANG_HOECHSTENS);
  return modulLesen(views, modul, modulViewPruefen, log, fehlerText, async (leser) => {
    const ergebnis = await leser.query<RohZeile>(
      `SELECT ${b.spalten} FROM ${leser.relation(modul.block.view)} v WHERE v.id = ANY($2::text[]) AND ${b.zeit} > $1 ORDER BY array_position($2::text[], v.id)`,
      [gelesenBis, gezeigt],
    );
    return { zeilen: ergebnis.rows.map((zeile) => zeileLesen(zeile, new Set(), jetzt)), anzahl: ungelesen.wert.length };
  });
}

/** Alle Zeilen eines Postfachs für seine Seite, jüngste zuerst, jede mit „ungelesen". */
export async function postfachLesen(
  kern: pg.Pool,
  views: ViewZugang,
  modul: LesbaresModul,
  posteingang: ModulPosteingang,
  stand: Lesestand,
  log?: Meldung,
): Promise<ModulLeseErgebnis<readonly PostfachZeile[]>> {
  const { gelesenBis } = stand;
  const fehlerText = 'Postfach konnte nicht gelesen werden';
  const b = bausteine(posteingang);
  const gelesen = await modulLesen(views, modul, modulViewPruefen, log, fehlerText, async (leser) => {
    const ergebnis = await leser.query<RohZeile>(
      `SELECT ${b.spalten} FROM ${leser.relation(modul.block.view)} v ORDER BY ${b.zeit} DESC NULLS LAST, v.titel LIMIT ${String(POSTFACH_ZEILEN_HOECHSTENS)}`,
      [gelesenBis],
    );
    return ergebnis.rows;
  });
  return mitUngelesen(kern, modul, stand, gelesen, log, fehlerText);
}

/** Die offenen Zeilen eines angehefteten Moduls (COPI-122) und wie viele es insgesamt sind. */
export interface OffeneZeilen {
  readonly zeilen: readonly PostfachZeile[];
  readonly offen: number;
}

/**
 * Die jüngsten offenen Zeilen (Status `rot` oder `gelb`) eines Moduls mit `posteingang:` für die Reihe „Zu tun" des
 * Dashboards (COPI-122), jede mit „ungelesen" wie im Postfach, dazu die Zahl aller offenen Zeilen.
 */
export async function offeneZeilenLesen(
  kern: pg.Pool,
  views: ViewZugang,
  modul: LesbaresModul,
  posteingang: ModulPosteingang,
  stand: Lesestand,
  anzahl: number,
  log?: Meldung,
): Promise<ModulLeseErgebnis<OffeneZeilen>> {
  const { gelesenBis } = stand;
  const fehlerText = 'Offene Zeilen konnten nicht gelesen werden';
  const b = bausteine(posteingang);
  const gelesen = await modulLesen(views, modul, modulViewPruefen, log, fehlerText, async (leser) => {
    const ergebnis = await leser.query<RohZeile>(
      `SELECT ${b.spalten}, count(*) OVER ()::int AS anzahl FROM ${leser.relation(modul.block.view)} v
        WHERE v.status IN ('rot', 'gelb')
        ORDER BY ${b.zeit} DESC NULLS LAST, v.titel
        LIMIT $2`,
      [gelesenBis, anzahl],
    );
    return ergebnis.rows;
  });
  if (!gelesen.ok) {
    return gelesen;
  }
  const zeilen = await mitUngelesen(kern, modul, stand, gelesen, log, fehlerText);
  return zeilen.ok ? { ok: true, wert: { zeilen: zeilen.wert, offen: gelesen.wert[0]?.anzahl ?? 0 } } : zeilen;
}
