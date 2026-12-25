/**
 * Was dieser Start über den Code der Module meldet, in `cockpit.modul_code_meldung` (COPI-261, Migrationen 0085 und 0086): nur angehängt, je Modul
 * des Stands eine Zeile und danach eine ohne Modul, sobald das Cockpit lauscht.
 */
import type { Abfrager } from '../../auth/protokoll.js';
import type { CodeErgebnis } from './laden.js';
import type { CodeStand } from './verzeichnis.js';

const GRUND_HOECHSTENS = 1000;
/** Der Wert von `grund_art`, wenn die Datenbank die Anmeldung des Moduls ablehnt. */
const ANMELDUNG = 'anmeldung';

/** Der Grund, wenn der Aufseher den Code nach Abstürzen abgeschaltet hat: Dann hat das Modul vorher geladen, und erst danach ging es schief. */
export const AUFSEHER_GRUND = 'Der Code ist nach drei Abstürzen in fünf Minuten abgeschaltet, bis sich die installierten Module ändern.';

export interface CodeStart {
  /** Eine UUID je Start. */
  readonly id: string;
  readonly stand: CodeStand;
}

export async function moduleMelden(db: Abfrager, { id, stand }: CodeStart, { gescheitert }: CodeErgebnis): Promise<void> {
  const gruende = stand.module.map(({ kennung }) => {
    const grund = gescheitert.find((eintrag) => eintrag.kennung === kennung)?.grund;
    // U+0000 nimmt Postgres nicht auf.
    return grund?.replaceAll('\0', '').slice(0, GRUND_HOECHSTENS) ?? null;
  });
  const arten = stand.module.map(({ kennung }) => (gescheitert.some((eintrag) => eintrag.kennung === kennung && eintrag.anmeldungAbgelehnt === true) ? ANMELDUNG : null));
  await db.query(
    `INSERT INTO cockpit.modul_code_meldung (start_id, stand_nummer, kennung, inhalt_summe, status, grund, grund_art)
     SELECT $1, $2, m.kennung, m.summe, CASE WHEN m.grund IS NULL THEN 'geladen' ELSE 'gescheitert' END, m.grund, m.art
       FROM unnest($3::text[], $4::text[], $5::text[], $6::text[]) AS m (kennung, summe, grund, art)`,
    [id, stand.nummer, stand.module.map(({ kennung }) => kennung), stand.module.map(({ inhaltSumme }) => inhaltSumme), gruende, arten],
  );
}

export async function lauschenMelden(db: Abfrager, { id, stand }: CodeStart): Promise<void> {
  await db.query('INSERT INTO cockpit.modul_code_meldung (start_id, stand_nummer) VALUES ($1, $2)', [id, stand.nummer]);
}

/** Ob ein lauschendes Cockpit diesen Stand gemeldet hat. */
export async function standGemeldet(db: Abfrager, nummer: string): Promise<boolean> {
  const ergebnis = await db.query('SELECT 1 FROM cockpit.modul_code_meldung WHERE stand_nummer = $1 AND kennung IS NULL LIMIT 1', [nummer]);
  return ergebnis.rows.length > 0;
}

export interface GemeldeterStart {
  /** `grund` nur bei einem gescheiterten. */
  readonly module: readonly { readonly kennung: string; readonly grund: string | null; readonly anmeldungAbgelehnt: boolean }[];
  readonly lauscht: boolean;
}

/** Was zu diesem Stand gemeldet ist, je Start, in der Reihenfolge der Starts. */
export async function startsLesen(db: Abfrager, nummer: string): Promise<readonly GemeldeterStart[]> {
  const ergebnis = await db.query<{ start_id: string; kennung: string | null; grund: string | null; grund_art: string | null }>(
    'SELECT start_id, kennung, grund, grund_art FROM cockpit.modul_code_meldung WHERE stand_nummer = $1 ORDER BY id',
    [nummer],
  );
  return [...new Set(ergebnis.rows.map((zeile) => zeile.start_id))].map((start) => {
    const zeilen = ergebnis.rows.filter((zeile) => zeile.start_id === start);
    return {
      module: zeilen.flatMap(({ kennung, grund, grund_art: art }) => (kennung === null ? [] : [{ kennung, grund, anmeldungAbgelehnt: art === ANMELDUNG }])),
      lauscht: zeilen.some(({ kennung }) => kennung === null),
    };
  });
}

/**
 * Ob der jüngste Start mit diesem Stand an der Anmeldung des Moduls scheiterte und ein neues Passwort helfen kann. War das letzte neue
 * eine Folge der Ablehnung unter `erneuertNach`, muss das Modul seither einmal geladen haben: sonst half es nicht.
 */
export async function zugangErneuerbar(db: Abfrager, nummer: string, kennung: string, erneuertNach: string | undefined): Promise<boolean> {
  const ergebnis = await db.query<{ erneuerbar: boolean | null }>(
    `SELECT (SELECT grund_art FROM cockpit.modul_code_meldung WHERE stand_nummer = $1 AND kennung = $2 ORDER BY id DESC LIMIT 1) = $4
        AND ($3::text IS NULL OR EXISTS (
              SELECT 1 FROM cockpit.modul_code_meldung WHERE kennung = $2 AND status = 'geladen'
                 AND id > coalesce((SELECT max(id) FROM cockpit.modul_code_meldung WHERE stand_nummer = $3 AND kennung = $2), 0))) AS erneuerbar`,
    [nummer, kennung, erneuertNach ?? null, ANMELDUNG],
  );
  return ergebnis.rows[0]?.erneuerbar === true;
}
