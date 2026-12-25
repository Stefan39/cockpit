/**
 * Was dieser Start über den Code der Module meldet, in `cockpit.modul_code_meldung` (COPI-261, Migration 0085): nur angehängt, je Modul
 * des Stands eine Zeile und danach eine ohne Modul, sobald das Cockpit lauscht.
 */
import type { Abfrager } from '../../auth/protokoll.js';
import type { CodeErgebnis } from './laden.js';
import type { CodeStand } from './verzeichnis.js';

const GRUND_HOECHSTENS = 1000;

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
  await db.query(
    `INSERT INTO cockpit.modul_code_meldung (start_id, stand_nummer, kennung, inhalt_summe, status, grund)
     SELECT $1, $2, m.kennung, m.summe, CASE WHEN m.grund IS NULL THEN 'geladen' ELSE 'gescheitert' END, m.grund
       FROM unnest($3::text[], $4::text[], $5::text[]) AS m (kennung, summe, grund)`,
    [id, stand.nummer, stand.module.map(({ kennung }) => kennung), stand.module.map(({ inhaltSumme }) => inhaltSumme), gruende],
  );
}

export async function lauschenMelden(db: Abfrager, { id, stand }: CodeStart): Promise<void> {
  await db.query('INSERT INTO cockpit.modul_code_meldung (start_id, stand_nummer) VALUES ($1, $2)', [id, stand.nummer]);
}

export interface GemeldeterStart {
  /** `grund` nur bei einem gescheiterten. */
  readonly module: readonly { readonly kennung: string; readonly grund: string | null }[];
  readonly lauscht: boolean;
}

/** Was zu diesem Stand gemeldet ist, je Start, in der Reihenfolge der Starts. */
export async function startsLesen(db: Abfrager, nummer: string): Promise<readonly GemeldeterStart[]> {
  const ergebnis = await db.query<{ start_id: string; kennung: string | null; grund: string | null }>(
    'SELECT start_id, kennung, grund FROM cockpit.modul_code_meldung WHERE stand_nummer = $1 ORDER BY id',
    [nummer],
  );
  return [...new Set(ergebnis.rows.map((zeile) => zeile.start_id))].map((start) => {
    const zeilen = ergebnis.rows.filter((zeile) => zeile.start_id === start);
    return {
      module: zeilen.flatMap(({ kennung, grund }) => (kennung === null ? [] : [{ kennung, grund }])),
      lauscht: zeilen.some(({ kennung }) => kennung === null),
    };
  });
}
