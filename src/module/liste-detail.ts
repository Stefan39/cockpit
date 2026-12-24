/**
 * Die Datenabfrage der Modulseiten (COPI-78): die Liste der Zeilen einer Modul-View und eine einzelne Zeile
 * daraus. „Der Vertrag zum Fachmodul ist eine SQL-View mit festen Spaltennamen, nie Code" (ADR) — hier wird
 * dieser Vertrag genutzt, nicht mehr nur geprüft.
 *
 * **Vor jedem Lesen erneut geprüft.** Der Katalog wurde schon beim Einspielen geprüft (`registry.ts`,
 * `modul-speicher.ts`), aber eine View kann sich danach per `CREATE OR REPLACE VIEW` verändert haben — ohne
 * dass die Registry davon etwas weiß (sie speichert den Block, nicht die View selbst). Scheitert die erneute
 * Prüfung, gibt es **keine** Daten: die Seite zeigt einen neutralen Hinweis, der Grund steht nur im Log
 * (Fastifys Logger), nie auf der Seite — das Cockpit prüft nichts selbst, aber es vertraut auch nicht blind
 * auf eine einmal geprüfte View.
 *
 * **Bezeichner nur aus dem geprüften Block, immer über `escapeIdentifier`.** View- und Spaltennamen kommen
 * nie durch String-Konkatenation einer Nutzereingabe in die Abfrage — sie stehen ohnehin schon fest im Block
 * (Regex-geprüft, `block.ts`), aber `escapeIdentifier` ist die zweite, unabhängige Absicherung. Werte (die
 * gesuchte `id`) gehen ausschließlich als Parameter. Nur die Pflichtspalten und die deklarierten Spalten
 * werden selektiert, nie `*`.
 *
 * **Filter (COPI-260).** Spaltennamen kommen nur aus `block.filter`, ein Schlüssel des übergebenen Filters, den der Block
 * nicht nennt, erreicht nie das SQL. Verglichen wird der Text der Spalte, der Wert geht als Parameter. Gefiltert wird vor
 * dem Limit.
 *
 * **Eine eigene, lesende Transaktion je Abfrage** (`BEGIN READ ONLY`, `SET LOCAL statement_timeout = '2s'`):
 * eine langsame oder blockierende Fach-View soll das Cockpit nie über zwei Sekunden hinaus aufhalten.
 */
import pg from 'pg';
import type { ModulBlock } from './block.js';
import { modulViewPruefen, type KatalogErgebnis } from './registry.js';

const { escapeIdentifier } = pg;

/** Höchstens so viele Zeilen zeigt die Liste (COPI-78) — Blättern kommt, wenn es gebraucht wird. */
export const MODUL_ZEILEN_HOECHSTENS = 200;

/** Höchstlänge eines Filterwerts (COPI-260); ein längerer trifft keine Zeile. */
export const FILTER_WERT_HOECHSTENS = 200;

/** Höchstens so viele Werte je Filterspalte bietet die Auswahl an. */
export const FILTER_WERTE_HOECHSTENS = 100;

/** Die gewählten Filter je Spalte; `null` heißt „ohne Wert" (`NULL`). */
export type ListenFilter = Readonly<Record<string, string | null>>;

/** Ob ein Wert überhaupt treffen kann: nicht überlang und ohne Nullbyte (das Postgres als Fehler ablehnt). */
export function filterbarerWert(wert: string): boolean {
  return [...wert].length <= FILTER_WERT_HOECHSTENS && !wert.includes('\0');
}

/** Die `WHERE`-Klausel der Filter (mit UND) samt Parametern; ohne Filter leer. */
function filterSql(block: ModulBlock, filter: ListenFilter): { readonly where: string; readonly werte: readonly string[] } {
  const werte: string[] = [];
  const bedingungen = (block.filter ?? [])
    .filter((spalte) => Object.hasOwn(filter, spalte))
    .map((spalte) => {
      const wert = filter[spalte];
      if (wert === null || wert === undefined) {
        return `${escapeIdentifier(spalte)} IS NULL`;
      }
      if (!filterbarerWert(wert)) {
        return 'FALSE';
      }
      werte.push(wert);
      return `${escapeIdentifier(spalte)}::text = $${String(werte.length)}`;
    });
  return { where: bedingungen.length === 0 ? '' : `WHERE ${bedingungen.join(' AND ')}`, werte };
}

/** Eine Zeile der View, roh: alle abgefragten Spalten unter ihrem Namen, so wie `pg` sie liefert. */
export interface ModulZeileRoh {
  readonly werte: Readonly<Record<string, unknown>>;
}

export type ModulLeseErgebnis<T> =
  | { readonly ok: true; readonly wert: T }
  /** `grund` ist für das Log gedacht, nie für die Seite — die zeigt nur einen neutralen Hinweis. */
  | { readonly ok: false; readonly grund: string };

export interface Meldung {
  warn(objekt: { grund: string }, nachricht: string): void;
}

/**
 * Pflichtspalten, die geprüften optionalen Spalten (COPI-83: Messwert) und die deklarierten Spalten, einmal je Name
 * (eine deklarierte Pflichtspalte wird nicht doppelt selektiert). Langtexte (COPI-103) nur mit `langtext`: Liste und
 * Kacheln zeigen sie nie, und bis zu 200 Zeilen à 10.000 Zeichen soll keine Liste lesen. Die Einzelzeile der
 * Detailseite liest sie, samt der Spalte, die „gekürzt" meldet.
 */
function spaltenListe(block: ModulBlock, optionale: readonly string[], langtext = false): readonly string[] {
  const deklariert = block.spalten.flatMap((spalte) => {
    if (spalte.format !== 'langtext') {
      return [spalte.name];
    }
    if (!langtext) {
      return [];
    }
    return spalte.gekuerzt === undefined ? [spalte.name] : [spalte.name, spalte.gekuerzt.spalte];
  });
  return [...new Set(['id', 'titel', 'status', 'aktualisiert_am', ...optionale, ...deklariert])];
}

function spaltenSql(spalten: readonly string[]): string {
  return spalten.map((name) => escapeIdentifier(name)).join(', ');
}

/**
 * Prüft den Katalog erneut — die View kann sich seit dem Einspielen verändert haben (siehe Kopf). Liefert die
 * vorhandenen optionalen Spalten (COPI-83), oder `undefined`, wenn die Prüfung scheitert.
 */
async function katalogAktuell(pruefen: () => Promise<KatalogErgebnis>, kennung: string, log: Meldung | undefined): Promise<readonly string[] | undefined> {
  const ergebnis = await pruefen();
  if (!ergebnis.ok) {
    log?.warn({ grund: ergebnis.grund }, `Modul ${kennung}: Katalogprüfung fehlgeschlagen, zeige keine Daten`);
    return undefined;
  }
  return ergebnis.optionale ?? [];
}

/** Die Zeitgrenze einer Leseabfrage (siehe Kopf); nur der Download eines Anhangs (COPI-110) bekommt mehr. */
export type LeseZeit = '2s' | '10s';

/** Eine eigene, lesende Transaktion mit kurzem Timeout (siehe Kopf) — nie länger als `zeit` blockierend. */
export async function leseTransaktion<T>(pool: pg.Pool, arbeit: (client: pg.PoolClient) => Promise<T>, zeit: LeseZeit): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN READ ONLY');
    await client.query(`SET LOCAL statement_timeout = '${zeit}'`);
    const ergebnis = await arbeit(client);
    await client.query('COMMIT');
    return ergebnis;
  } catch (fehler) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw fehler;
  } finally {
    client.release();
  }
}

/**
 * Der gemeinsame Ablauf von `modulListeLesen`, `modulListeUndZeileLesen` und `modulVerlaufLesen` (`verlauf.ts`):
 * Katalog erneut prüfen (`pruefen`), dann die übergebene Abfrage in einer eigenen, lesenden Transaktion (sie bekommt
 * die geprüften optionalen Spalten, COPI-83, und selektiert nur diese mit) — beides
 * mit derselben Fehlerbehandlung (ein Fehlschlag wird geloggt und als „keine Daten" gemeldet, nie als Ausnahme
 * nach außen gereicht).
 */
export async function modulLesen<T>(
  pool: pg.Pool,
  kennung: string,
  pruefen: () => Promise<KatalogErgebnis>,
  log: Meldung | undefined,
  fehlerText: string,
  abfrage: (client: pg.PoolClient, optionale: readonly string[]) => Promise<T>,
  zeit: LeseZeit = '2s',
): Promise<ModulLeseErgebnis<T>> {
  const optionale = await katalogAktuell(pruefen, kennung, log);
  if (optionale === undefined) {
    return { ok: false, grund: 'katalog' };
  }
  try {
    return { ok: true, wert: await leseTransaktion(pool, (client) => abfrage(client, optionale), zeit) };
  } catch (fehler) {
    log?.warn({ grund: fehler instanceof Error ? fehler.message : 'unbekannt' }, `Modul ${kennung}: ${fehlerText}`);
    return { ok: false, grund: 'lesefehler' };
  }
}

/**
 * Die Liste, sortiert nach Status (zuerst rot, dann gelb, dann grün, ein unbekannter Wert zuletzt), darin das zuletzt
 * Geänderte zuerst (COPI-131), bei gleicher Zeit nach Titel.
 */
async function zeilenAbfragen(client: pg.PoolClient, block: ModulBlock, optionale: readonly string[], filter: ListenFilter): Promise<readonly ModulZeileRoh[]> {
  const { where, werte } = filterSql(block, filter);
  const ergebnis = await client.query<Record<string, unknown>>(
    `SELECT ${spaltenSql(spaltenListe(block, optionale))} FROM cockpit.${escapeIdentifier(block.view)}
      ${where}
      ORDER BY (CASE status WHEN 'rot' THEN 0 WHEN 'gelb' THEN 1 WHEN 'gruen' THEN 2 ELSE 3 END), aktualisiert_am DESC NULLS LAST, titel
      LIMIT ${String(MODUL_ZEILEN_HOECHSTENS)}`,
    [...werte],
  );
  return ergebnis.rows.map((zeile) => ({ werte: zeile }));
}

/** Eine Zeile über ihre `id` — `undefined`, wenn es sie nicht (mehr) gibt. */
async function zeileAbfragen(client: pg.PoolClient, view: string, spalten: string, id: string): Promise<ModulZeileRoh | undefined> {
  const ergebnis = await client.query<Record<string, unknown>>(`SELECT ${spalten} FROM cockpit.${view} WHERE id = $1 LIMIT 1`, [id]);
  return ergebnis.rows[0] ? { werte: ergebnis.rows[0] } : undefined;
}

/**
 * Die Liste der Zeilen einer Modul-View — höchstens `MODUL_ZEILEN_HOECHSTENS`, für `GET /module/:kennung`.
 */
export async function modulListeLesen(
  pool: pg.Pool,
  kennung: string,
  block: ModulBlock,
  log?: Meldung,
  filter: ListenFilter = {},
): Promise<ModulLeseErgebnis<readonly ModulZeileRoh[]>> {
  return modulLesen(pool, kennung, () => modulViewPruefen(pool, block), log, 'Liste konnte nicht gelesen werden', (client, optionale) =>
    zeilenAbfragen(client, block, optionale, filter),
  );
}

/**
 * Die Werte je Filterspalte für die Auswahlfelder (COPI-260): aus der ganzen View, alphabetisch, „ohne Wert" (`null`)
 * zuerst, damit es nie dem Limit zum Opfer fällt. Was sich nicht filtern lässt (leer, „-", überlang), fehlt.
 */
export async function filterWerteLesen(
  pool: pg.Pool,
  kennung: string,
  block: ModulBlock,
  log?: Meldung,
): Promise<ModulLeseErgebnis<Readonly<Record<string, readonly (string | null)[]>>>> {
  const view = escapeIdentifier(block.view);
  return modulLesen(pool, kennung, () => modulViewPruefen(pool, block), log, 'Filterwerte konnten nicht gelesen werden', async (client) => {
    const jeSpalte: [string, readonly (string | null)[]][] = [];
    for (const spalte of block.filter ?? []) {
      const ergebnis = await client.query<{ wert: string | null }>(
        `SELECT DISTINCT ${escapeIdentifier(spalte)}::text AS wert FROM cockpit.${view}
          WHERE ${escapeIdentifier(spalte)} IS NULL
             OR (${escapeIdentifier(spalte)}::text NOT IN ('', '-') AND length(${escapeIdentifier(spalte)}::text) <= ${String(FILTER_WERT_HOECHSTENS)})
          ORDER BY wert NULLS FIRST
          LIMIT ${String(FILTER_WERTE_HOECHSTENS)}`,
      );
      jeSpalte.push([spalte, ergebnis.rows.map((zeile) => zeile.wert)]);
    }
    return Object.fromEntries(jeSpalte);
  });
}

/** Liste und eine einzelne Zeile daraus, für die Detailseite (COPI-78 Nacharbeit): Desktop zeigt links dieselbe Liste. */
export interface ModulListeUndZeile {
  readonly zeilen: readonly ModulZeileRoh[];
  /** `undefined`, wenn es die `id` nicht (mehr) gibt. */
  readonly zeile: ModulZeileRoh | undefined;
}

/**
 * Liste und Einzelzeile in einem Aufwasch: **eine** Katalogprüfung, **eine** Transaktion, statt die Prüfung für
 * dieselbe View zweimal laufen zu lassen. Für `GET /module/:kennung/:id`, die am Desktop links dieselbe Liste
 * zeigt wie `GET /module/:kennung` (markiert die gewählte Zeile) und rechts das Detail.
 */
export async function modulListeUndZeileLesen(
  pool: pg.Pool,
  kennung: string,
  block: ModulBlock,
  id: string,
  log?: Meldung,
  filter: ListenFilter = {},
): Promise<ModulLeseErgebnis<ModulListeUndZeile>> {
  const view = escapeIdentifier(block.view);
  return modulLesen(pool, kennung, () => modulViewPruefen(pool, block), log, 'Liste/Zeile konnten nicht gelesen werden', async (client, optionale) => {
    return {
      zeilen: await zeilenAbfragen(client, block, optionale, filter),
      zeile: await zeileAbfragen(client, view, spaltenSql(spaltenListe(block, optionale, true)), id),
    };
  });
}

/** Eine Zeile mit allen deklarierten Spalten samt Langtext, frisch aus der View (COPI-260) — `undefined`, wenn es sie nicht gibt. */
export async function modulZeileLesen(pool: pg.Pool, kennung: string, block: ModulBlock, id: string, log?: Meldung): Promise<ModulLeseErgebnis<ModulZeileRoh | undefined>> {
  return modulLesen(pool, kennung, () => modulViewPruefen(pool, block), log, 'Zeile konnte nicht gelesen werden', (client, optionale) =>
    zeileAbfragen(client, escapeIdentifier(block.view), spaltenSql(spaltenListe(block, optionale, true)), id),
  );
}

/**
 * Gibt es die Zeile `id` in der View (COPI-85)? Ein Vorgang ist eine Zeile — übernehmen und zurückgeben gibt es nur für
 * eine, die es gibt. Dieselbe Katalogprüfung und dieselbe lesende Transaktion wie jedes andere Lesen.
 */
export async function modulZeileVorhanden(
  pool: pg.Pool,
  kennung: string,
  block: ModulBlock,
  id: string,
  log?: Meldung,
): Promise<ModulLeseErgebnis<boolean>> {
  const view = escapeIdentifier(block.view);
  return modulLesen(pool, kennung, () => modulViewPruefen(pool, block), log, 'Zeile konnte nicht gelesen werden', async (client) => {
    const ergebnis = await client.query(`SELECT 1 FROM cockpit.${view} WHERE id = $1 LIMIT 1`, [id]);
    return (ergebnis.rowCount ?? 0) > 0;
  });
}
