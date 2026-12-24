/**
 * Der eine Weg zu den Views der Module (COPI-261). Eine Funktion in einer View läuft mit den Rechten der Rolle, die die View **liest**:
 * läse das Cockpit die View eines installierten Moduls mit seiner eigenen Rolle, könnte deren Code jede Tabelle des Cockpits lesen.
 * Deshalb gibt es zwei Wege, und nur diese Datei kennt sie:
 *
 *   - **Bestandsmodul** (`cockpit.modul.view_schema` ist `NULL`): die View liegt im Schema `cockpit`, gelesen mit dem Pool des Kerns.
 *   - **Installiertes Modul:** die View liegt im Schema des Moduls, gelesen nur mit dem Pool der Leserolle (`COCKPIT_LESER_URL`), die im
 *     Schema `cockpit` nichts darf. Ohne diesen Pool ist das Modul nicht lesbar.
 *
 * Daraus folgt: Keine Abfrage verbindet eine Modul-View mit einer Tabelle des Kerns. Wer beides braucht, liest erst die Zeilen der View
 * (`modulLesen`) und gleicht sie dann mit dem Kern ab (`kernAbgleich`, beide `liste-detail.ts`).
 */
import pg from 'pg';
import type { AktivesModul } from './modul-speicher.js';

const { escapeIdentifier } = pg;

/** Das Schema der Views aller Bestandsmodule. */
export const BESTAND_SCHEMA = 'cockpit';

/** So viele Verbindungen hält der Pool der Leserolle höchstens. */
const LESER_VERBINDUNGEN = 5;

/** So lange wartet ein Lesen höchstens auf eine Verbindung der Leserolle; danach gilt das Modul als nicht lesbar. */
const LESER_WARTEN_MS = 5000;

/** Wo die Views eines Moduls liegen. */
export type ModulOrt = Pick<AktivesModul, 'viewSchema'>;

/** Was jeder Leser vom Modul braucht. */
export type LesbaresModul = Pick<AktivesModul, 'kennung' | 'block' | 'viewSchema'>;

export interface ViewZugang {
  /** Der maskierte Name der View samt Schema, für den SQL-Text. */
  relation(modul: ModulOrt, view: string): string;
  /** Der Pool, mit dem die Views dieses Moduls gelesen werden dürfen; `undefined`: nicht lesbar (keine Leserolle eingerichtet). */
  pool(modul: ModulOrt): pg.Pool | undefined;
}

export function viewZugangErstellen(pools: { readonly kern: pg.Pool; readonly leser?: pg.Pool | undefined }): ViewZugang {
  return {
    relation: (modul, view) => `${escapeIdentifier(modul.viewSchema)}.${escapeIdentifier(view)}`,
    pool: (modul) => (istBestand(modul) ? pools.kern : pools.leser),
  };
}

export function istBestand(modul: ModulOrt): boolean {
  return modul.viewSchema === BESTAND_SCHEMA;
}

/**
 * Der Pool der Leserolle: klein und mit begrenzter Wartezeit. Bricht eine ruhende Verbindung ab, ist das eine Zeile im Log — ohne
 * `error`-Empfänger beendete `pg` den ganzen Prozess.
 */
export function leserPoolErstellen(url: string, gestoert: (grund: string) => void): pg.Pool {
  const pool = new pg.Pool({ connectionString: url, max: LESER_VERBINDUNGEN, connectionTimeoutMillis: LESER_WARTEN_MS });
  pool.on('error', (fehler) => {
    gestoert(fehler.message);
  });
  return pool;
}

/** Was der Start sagt, wenn `COCKPIT_LESER_URL` auf eine zu mächtige Rolle zeigt. */
export const LESER_ZU_VIELE_RECHTE =
  'Die Rolle in COCKPIT_LESER_URL darf Tabellen des Cockpits lesen. Code in installierten Modulen könnte das auch. Tragen Sie eine eigene Rolle ohne Rechte am Schema cockpit ein.';

export type LeserPruefung = 'ok' | 'zu_viele_rechte' | { readonly fehler: string };

/**
 * Prüft beim Start, dass die Leserolle keine Tabelle und keine View im Schema `cockpit` lesen darf, auch nicht nach einem Wechsel in
 * eine Rolle, deren Mitglied sie ist (`SET ROLE`): mit der Rolle des Cockpits oder einem Superuser in `COCKPIT_LESER_URL` wäre die
 * Trennung nur Schein. Eine nicht erreichbare Leserolle ist kein Grund, nicht zu starten.
 */
export async function leserPruefen(leser: pg.Pool): Promise<LeserPruefung> {
  try {
    const ergebnis = await leser.query<{ darf: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM pg_catalog.pg_class c
           JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
           JOIN pg_catalog.pg_roles r ON pg_catalog.pg_has_role(r.oid, 'MEMBER')
          WHERE n.nspname = $1 AND c.relkind IN ('r', 'p', 'v', 'm')
            AND pg_catalog.has_schema_privilege(r.oid, n.oid, 'USAGE') AND pg_catalog.has_any_column_privilege(r.oid, c.oid, 'SELECT')) AS darf`,
      [BESTAND_SCHEMA],
    );
    return ergebnis.rows[0]?.darf === false ? 'ok' : 'zu_viele_rechte';
  } catch (fehler) {
    return { fehler: fehler instanceof Error ? fehler.message : 'unbekannt' };
  }
}
