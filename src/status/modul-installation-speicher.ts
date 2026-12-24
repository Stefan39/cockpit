/** Die Anträge `modul-installieren` samt ihrer Prüfung, wie die Oberfläche sie liest (COPI-261). */
import type { Abfrager } from '../auth/protokoll.js';
import { INSTALLATION_ART, OFFENE_STATUS, type EingriffStatus } from './eingriff.js';
import type { AntragModus } from './freigabe-modus.js';

export interface Installation {
  readonly id: number;
  readonly status: EingriffStatus;
  readonly kennung: string;
  readonly freigabeModus: AntragModus;
  readonly grund: string | undefined;
  readonly pruefungId: number;
  /** Aus dem Manifest, also Fremdtext. */
  readonly name: string;
  readonly version: string;
  readonly quelle: string;
}

interface Zeile {
  readonly id: number;
  readonly status: EingriffStatus;
  readonly modul_kennung: string;
  readonly freigabe_modus: AntragModus;
  readonly fehler_grund: string | null;
  readonly pruefung_id: number;
  readonly name: string | null;
  readonly version: string;
  readonly quelle: string;
}

const SPALTEN = `e.id::int AS id, e.status, e.modul_kennung, e.freigabe_modus, e.fehler_grund, e.pruefung_id::int AS pruefung_id,
                 p.manifest->>'name' AS name, p.version, p.quelle`;
const VON = `FROM cockpit.eingriff e JOIN cockpit.modul_pruefung p ON p.id = e.pruefung_id`;

function lesen(zeile: Zeile): Installation {
  return {
    id: zeile.id,
    status: zeile.status,
    kennung: zeile.modul_kennung,
    freigabeModus: zeile.freigabe_modus,
    grund: zeile.fehler_grund ?? undefined,
    pruefungId: zeile.pruefung_id,
    name: zeile.name ?? zeile.modul_kennung,
    version: zeile.version,
    quelle: zeile.quelle,
  };
}

/** Je Modul der jüngste Antrag, nach Kennung. */
export async function installationenLesen(db: Abfrager): Promise<Installation[]> {
  const ergebnis = await db.query<Zeile>(`SELECT DISTINCT ON (e.modul_kennung) ${SPALTEN} ${VON} WHERE e.art = $1 ORDER BY e.modul_kennung, e.id DESC`, [INSTALLATION_ART]);
  return ergebnis.rows.map(lesen);
}

export function istOffen(installation: Installation): boolean {
  return OFFENE_STATUS.includes(installation.status);
}

/** Der Antrag auf genau diese Prüfung; es gibt höchstens einen, denn jede wird nur einmal benutzt. */
export async function installationZurPruefung(db: Abfrager, pruefungId: number): Promise<Installation | undefined> {
  const ergebnis = await db.query<Zeile>(`SELECT ${SPALTEN} ${VON} WHERE e.pruefung_id = $1 ORDER BY e.id DESC LIMIT 1`, [pruefungId]);
  const zeile = ergebnis.rows[0];
  return zeile === undefined ? undefined : lesen(zeile);
}

/** Die Nummer einer jüngeren geprüften Prüfung desselben Moduls: dann gilt die ältere nicht mehr. */
export async function neuerePruefung(db: Abfrager, pruefungId: number, kennung: string): Promise<number | undefined> {
  const ergebnis = await db.query<{ id: number }>(
    `SELECT id::int AS id FROM cockpit.modul_pruefung WHERE id > $1 AND status = 'geprueft' AND manifest->>'kennung' = $2 ORDER BY id DESC LIMIT 1`,
    [pruefungId, kennung],
  );
  return ergebnis.rows[0]?.id;
}

/** Die Herkunft je aktivem Modul, das nicht als Paket kam. */
export async function herkunftJeModul(db: Abfrager): Promise<ReadonlyMap<string, string>> {
  const ergebnis = await db.query<{ kennung: string; herkunft: string }>('SELECT kennung, herkunft FROM cockpit.modul WHERE aktiv AND herkunft IS NOT NULL');
  return new Map(ergebnis.rows.map((zeile) => [zeile.kennung, zeile.herkunft]));
}

/** Die Inhaltssumme der aktiven Version, wenn sie als Paket installiert ist. */
export async function aktiveInhaltSumme(db: Abfrager, kennung: string): Promise<string | undefined> {
  const ergebnis = await db.query<{ inhalt_summe: string | null }>('SELECT inhalt_summe FROM cockpit.modul WHERE kennung = $1 AND aktiv', [kennung]);
  return ergebnis.rows[0]?.inhalt_summe ?? undefined;
}
