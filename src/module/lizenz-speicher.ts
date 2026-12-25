/**
 * Was das Cockpit über die Lizenzen liest (COPI-261, G7, Migration 0089). Geschrieben werden die Stände nur vom Installer
 * (`installer/lizenz.ts`); das Cockpit schreibt allein den Wunsch „Jetzt prüfen“.
 */
import type pg from 'pg';
import { protokollSchreiben, type Abfrager } from '../auth/protokoll.js';
import { inTransaktion } from '../datenbank/transaktion.js';
import { HERKUNFT_PAKET_MUSTER } from '../installer/quelle.js';
import { UHR_TOLERANZ_MS, type LizenzArt, type ModulLizenz } from './lizenz.js';

/** Ein Paket, das nicht von GitHub kam, stammt aus der privaten Quelle: die Herkunft ist `<host>/<besitzer>/<repo>@<commit>`. */
const privat = (zeile: string): string =>
  `${zeile}.paket_version IS NOT NULL AND ${zeile}.herkunft ~ '${HERKUNFT_PAKET_MUSTER}' AND ${zeile}.herkunft NOT LIKE 'github.com/%'`;

/**
 * Die Spalte `lizenz` zur Modulzeile `m`: `NULL` für Module aus GitHub und Bestandsmodule, für die nichts weiter gelesen wird.
 * Ohne Zeile in `modul_lizenz` gilt Miete ohne Ende, gezählt ab der ersten Installation aus der privaten Quelle.
 */
export const LIZENZ_SPALTE = `CASE WHEN ${privat('m')} THEN
         (SELECT json_build_object('art', coalesce(l.art, 'miete'), 'bis', l.bis, 'gelesenAm', l.gelesen_am,
                   'installiertAm', (SELECT min(v.eingespielt_am) FROM cockpit.modul v WHERE v.kennung = m.kennung AND ${privat('v')}),
                   'quelleGelesenAm', (SELECT gelesen_am FROM cockpit.lizenz_pruefung))
            FROM (SELECT) AS eine LEFT JOIN cockpit.modul_lizenz l ON l.modul_kennung = m.kennung)
       END AS lizenz`;

export interface LizenzZeile {
  readonly art: LizenzArt;
  readonly bis: string | null;
  readonly gelesenAm: string | null;
  readonly installiertAm: string;
  readonly quelleGelesenAm: string | null;
}

const zeit = (wert: string | null): Date | undefined => (wert === null ? undefined : new Date(wert));

/** Für die Felder eines Moduls: `{ lizenz }` nur bei einem Modul aus der privaten Quelle. */
export function lizenzFeld(zeile: LizenzZeile | null | undefined): { readonly lizenz?: ModulLizenz } {
  if (zeile === null || zeile === undefined) {
    return {};
  }
  const { art, bis, gelesenAm, installiertAm, quelleGelesenAm } = zeile;
  return { lizenz: { art, bis: bis ?? undefined, gelesenAm: zeit(gelesenAm), installiertAm: new Date(installiertAm), quelleGelesenAm: zeit(quelleGelesenAm) } };
}

export interface LizenzPruefung {
  readonly versuchtAm: Date | undefined;
  readonly gelesenAm: Date | undefined;
  /** Die Kennungen der zuletzt gelesenen Datei. */
  readonly genannt: readonly string[];
  /** Ein fester Satz, ohne Schlüssel, Kunde und Antworttext. */
  readonly fehler: string | undefined;
  /** „Jetzt prüfen“ ist vorgemerkt und noch nicht ausgeführt. */
  readonly offen: boolean;
}

export async function lizenzPruefungLesen(db: Abfrager): Promise<LizenzPruefung> {
  const ergebnis = await db.query<{ versucht_am: Date | null; gelesen_am: Date | null; genannt: string[]; fehler: string | null; offen: boolean }>(
    `SELECT versucht_am, gelesen_am, genannt, fehler, coalesce(angefordert_am > coalesce(versucht_am, '-infinity'), false) AS offen FROM cockpit.lizenz_pruefung`,
  );
  const zeile = ergebnis.rows[0];
  return { versuchtAm: zeile?.versucht_am ?? undefined, gelesenAm: zeile?.gelesen_am ?? undefined, genannt: zeile?.genannt ?? [], fehler: zeile?.fehler ?? undefined, offen: zeile?.offen ?? false };
}

/**
 * „Jetzt prüfen“: höchstens eine Abfrage je Minute, und keine zweite, solange eine vorgemerkt ist; Zeitpunkte in der Zukunft
 * (die Uhr ging vor) sperren nichts. `true`, wenn neu vorgemerkt;
 * dann steht `konto` damit im Protokoll, in derselben Transaktion.
 */
export async function lizenzAnfordern(pool: pg.Pool, konto: string): Promise<boolean> {
  const vorgemerkt = await inTransaktion(pool, async (client) => {
    const ergebnis = await client.query(
      `INSERT INTO cockpit.lizenz_pruefung AS p (angefordert_am) VALUES (clock_timestamp())
       ON CONFLICT (id) DO UPDATE SET angefordert_am = EXCLUDED.angefordert_am
         WHERE (p.versucht_am IS NULL OR p.versucht_am <= now() - interval '1 minute' OR p.versucht_am > now() + $1 * interval '1 millisecond')
           AND (p.angefordert_am IS NULL OR p.angefordert_am <= coalesce(p.versucht_am, '-infinity') OR p.angefordert_am > now() + $1 * interval '1 millisecond')`,
      [UHR_TOLERANZ_MS],
    );
    if (ergebnis.rowCount !== 1) {
      return false;
    }
    await protokollSchreiben(client, { art: 'modul_lizenz_angefordert', akteur: konto, einzelheiten: {} });
    return true;
  });
  return vorgemerkt ?? false;
}
