/**
 * Der eine Weg zu den Views der Module (COPI-261). Eine Funktion in einer View läuft mit den Rechten der Rolle, die die View **liest**:
 * läse das Cockpit die View eines installierten Moduls mit seiner eigenen Rolle, könnte deren Code jede Tabelle des Cockpits lesen.
 * Deshalb gibt es zwei Wege, und nur diese Datei kennt sie:
 *
 *   - **Bestandsmodul** (`cockpit.modul.paket_version` ist `NULL`): die View liegt im Schema `cockpit`, gelesen mit dem Pool des Kerns.
 *   - **Installiertes Modul** (`paket_version` gesetzt, gleich welches `view_schema`): gelesen nur mit dem Pool der Leserolle (`COCKPIT_LESER_URL`), die im
 *     Schema `cockpit` nichts darf. Ohne diesen Pool ist das Modul nicht lesbar.
 *
 * **Name und Verbindung gehören zusammen.** Den Namen einer View gibt es nur vom `ViewLeser`, und den nur innerhalb von
 * `ViewZugang.lesen`, zusammen mit der Verbindung, die sie lesen darf. Keine Abfrage verbindet also eine Modul-View mit einer Tabelle des
 * Kerns. Wer beides braucht, liest erst die View (`modulLesen`) und gleicht dann mit dem Kern ab (`kernAbgleich`, beide `liste-detail.ts`).
 *
 * **Der Code eines Moduls gilt als feindlich.** Eine Funktion kann den Abbruch durch `statement_timeout` abfangen; deshalb hat jede
 * Abfrage der Leserolle auch hier eine Zeitgrenze, danach wird die Verbindung verworfen und in der Datenbank beendet.
 */
import pg from 'pg';
import type { Abfrager } from '../auth/protokoll.js';
import type { AktivesModul, ModulMitAnsicht } from './modul-speicher.js';

const { escapeIdentifier } = pg;

/** Das Schema der Views aller Bestandsmodule. */
export const BESTAND_SCHEMA = 'cockpit';

/** So viele Verbindungen hält der Pool der Leserolle höchstens. */
const LESER_VERBINDUNGEN = 5;

/** So lange wartet ein Lesen höchstens auf eine Verbindung der Leserolle; danach gilt das Modul als nicht lesbar. */
const LESER_WARTEN_MS = 2000;

/** So lange liest nach einem Fehlschlag der Verbindung oder der Rechteprüfung niemand, damit sich Wartezeiten nicht addieren. */
const LESER_PAUSE_MS = 5000;

/** So viel länger als `statement_timeout` wartet das Cockpit auf eine Antwort der Leserolle, bevor es die Verbindung verwirft. */
const LESER_ZUGABE_MS = 500;

/** So meldet `pg-pool`, dass alle Verbindungen belegt blieben: keine Störung, nur dieses Lesen scheitert. */
const POOL_VOLL = 'timeout exceeded when trying to connect';

/** Die Zeitgrenze je Abfrage (`statement_timeout`); nur der Download eines Anhangs (COPI-110) bekommt mehr. */
export type LeseZeit = '2s' | '10s';

const ZEIT_MS: Readonly<Record<LeseZeit, number>> = { '2s': 2000, '10s': 10_000 };

/** Der Grund im Log, wenn ein installiertes Modul ohne Leserolle gelesen werden soll. */
const LESER_FEHLT = 'keine Leserolle eingerichtet (COCKPIT_LESER_URL)';

/** Wo die Views eines Moduls liegen und ob es als Paket installiert ist: das entscheidet, wer sie liest, nicht der Name des Schemas. */
export type ModulOrt = Pick<AktivesModul, 'viewSchema' | 'installiert'>;

/**
 * Der Ort aus `cockpit.modul.view_schema` und `paket_version`. Als Paket installiert ist, was eine `paket_version` hat: ein Modul ohne
 * `ansicht` hat kein Schema (COPI-261, H5). Die Datenbank verlangt zu jedem Schema eine `paket_version` (Migration 0091).
 */
export function modulOrt(viewSchema: string | null, paketVersion: string | null): ModulOrt {
  return { viewSchema: viewSchema ?? BESTAND_SCHEMA, installiert: paketVersion !== null };
}

/** Was jeder Leser vom Modul braucht. */
export type LesbaresModul = Pick<ModulMitAnsicht, 'kennung' | 'block'> & ModulOrt;

/** Eine Verbindung, die die Views genau eines Moduls lesen darf, und deren Namen. Gilt nur innerhalb von `ViewZugang.lesen`. */
export interface ViewLeser extends Abfrager {
  /** Der maskierte Name der View samt Schema, für den SQL-Text einer Abfrage an diesen Leser. */
  relation(view: string): string;
}

export interface ViewZugang {
  /** Liest Views des Moduls in einer eigenen, lesenden Transaktion. Wirft, wenn das Modul nicht lesbar ist. */
  lesen<T>(modul: ModulOrt, zeit: LeseZeit, arbeit: (leser: ViewLeser) => Promise<T>): Promise<T>;
}

export function viewZugangErstellen(pools: { readonly kern: pg.Pool; readonly leser?: pg.Pool | undefined }): ViewZugang {
  const leserolle = pools.leser === undefined ? undefined : leserolleErstellen(pools.leser);
  return {
    lesen: async (modul, zeit, arbeit) => {
      const mitNamen = (db: Abfrager): ViewLeser => ({
        query: db.query.bind(db) as Abfrager['query'],
        relation: (view) => `${escapeIdentifier(modul.viewSchema)}.${escapeIdentifier(view)}`,
      });
      if (!modul.installiert) {
        return leseTransaktion(pools.kern, (client) => arbeit(mitNamen(client)), zeit);
      }
      if (leserolle === undefined) {
        throw new Error(LESER_FEHLT);
      }
      return leserolle.lesen(zeit, (db) => arbeit(mitNamen(db)));
    },
  };
}

/**
 * Führt `arbeit` in einer lesenden Transaktion aus; keine Abfrage darin läuft länger als `zeit`. `READ ONLY` ist eine Sicherheitsgrenze:
 * nur sie hindert eine `SECURITY DEFINER`-Funktion in der View eines installierten Moduls, beim Lesen Rechte oder Daten zu ändern.
 */
async function lesend<T>(db: Abfrager, zeit: LeseZeit, arbeit: () => Promise<T>): Promise<T> {
  try {
    await db.query('BEGIN READ ONLY');
    await db.query(`SET LOCAL statement_timeout = '${zeit}'`);
    const ergebnis = await arbeit();
    await db.query('COMMIT');
    return ergebnis;
  } catch (fehler) {
    await db.query('ROLLBACK').catch(() => undefined);
    throw fehler;
  }
}

/** Eine eigene, lesende Transaktion mit der Rolle des Cockpits. */
export async function leseTransaktion<T>(kern: pg.Pool, arbeit: (client: pg.PoolClient) => Promise<T>, zeit: LeseZeit): Promise<T> {
  const client = await kern.connect();
  try {
    return await lesend(client, zeit, () => arbeit(client));
  } finally {
    client.release();
  }
}

/**
 * Eine Verbindung der Leserolle für `arbeit`. Antwortet eine Abfrage nicht binnen `grenzeMs`, wird die Verbindung verworfen und ihr
 * Prozess in der Datenbank beendet: der läuft sonst weiter, denn `pg` schließt nur die Leitung.
 */
async function mitLeserVerbindung<T>(leser: pg.Pool, client: pg.PoolClient, grenzeMs: number, arbeit: (db: Abfrager) => Promise<T>): Promise<T> {
  // Beendet Modul-Code seine eigene Verbindung, meldet `pg` das als `error`; ohne Empfänger endete das Cockpit.
  const abgebrochen = (): void => undefined;
  client.on('error', abgebrochen);
  let abgelaufen = false;
  const freigeben = (weg: boolean): void => {
    client.release(weg);
    client.off('error', abgebrochen);
  };
  const ablaufen = (): void => {
    if (abgelaufen) {
      return;
    }
    abgelaufen = true;
    const { processID } = client as pg.PoolClient & { readonly processID?: number | null };
    freigeben(true);
    if (typeof processID === 'number') {
      leser.query('SELECT pg_catalog.pg_terminate_backend($1)', [processID]).catch(() => undefined);
    }
  };
  const abfragen = async (text: string, werte?: unknown[]): Promise<pg.QueryResult> => {
    const uhr = setTimeout(ablaufen, grenzeMs);
    try {
      return await client.query(text, werte);
    } catch (fehler) {
      throw abgelaufen ? new Error('keine Antwort in der Zeitgrenze, Verbindung verworfen', { cause: fehler }) : fehler;
    } finally {
      clearTimeout(uhr);
    }
  };
  const db: Abfrager = { query: abfragen as Abfrager['query'] };
  try {
    return await arbeit(db);
  } finally {
    // Modul-Code kann Einstellungen der Sitzung ändern (etwa `search_path`); sie gälten sonst beim nächsten Modul noch.
    // Verworfen wird sie auch, wenn die Zeitgrenze erst dabei abläuft; dann ist sie schon freigegeben.
    const frisch = await db.query('DISCARD ALL').then(
      () => true,
      () => false,
    );
    if (!abgelaufen) {
      freigeben(!frisch);
    }
  }
}

interface Leserolle {
  lesen<T>(zeit: LeseZeit, arbeit: (db: Abfrager) => Promise<T>): Promise<T>;
}

/**
 * Der Pool der Leserolle hinter seiner Rechteprüfung: gelesen wird erst, wenn `leserPruefen` einmal „ok" ergab. Bis dahin prüft das
 * nächste Lesen erneut, höchstens einmal je `LESER_PAUSE_MS`; dieselbe Pause gilt, wenn später keine Verbindung zustande kommt.
 */
function leserolleErstellen(leser: pg.Pool): Leserolle {
  let geprueft = false;
  let pruefung: Promise<void> | undefined;
  let pause = { bis: 0, grund: '' };

  const sperren = (grund: string): Error => {
    pause = { bis: Date.now() + LESER_PAUSE_MS, grund };
    return new Error(grund);
  };
  const pruefen = async (): Promise<void> => {
    const ergebnis = await leserPruefen(leser);
    if (ergebnis !== 'ok') {
      throw sperren(ergebnis === 'zu_viele_rechte' ? LESER_ZU_VIELE_RECHTE : ergebnis.fehler);
    }
    geprueft = true;
  };
  const verbinden = async (): Promise<pg.PoolClient> => {
    try {
      return await leser.connect();
    } catch (fehler) {
      const grund = grundAus(fehler);
      throw grund === POOL_VOLL ? fehler : sperren(grund);
    }
  };

  return {
    lesen: async (zeit, arbeit) => {
      if (Date.now() < pause.bis) {
        throw new Error(pause.grund);
      }
      if (!geprueft) {
        pruefung ??= pruefen().finally(() => {
          pruefung = undefined;
        });
        await pruefung;
      }
      return mitLeserVerbindung(leser, await verbinden(), ZEIT_MS[zeit] + LESER_ZUGABE_MS, (db) => lesend(db, zeit, () => arbeit(db)));
    },
  };
}

function grundAus(fehler: unknown): string {
  return fehler instanceof Error ? fehler.message : 'unbekannt';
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
 * Prüft beim Start und vor dem ersten Lesen, dass die Leserolle keine Tabelle und keine View im Schema `cockpit` lesen darf, auch nicht
 * nach einem Wechsel in eine Rolle, deren Mitglied sie ist (`SET ROLE`): mit der Rolle des Cockpits oder einem Superuser in
 * `COCKPIT_LESER_URL` wäre die Trennung nur Schein. Eine nicht erreichbare Leserolle ist kein Grund, nicht zu starten.
 */
export async function leserPruefen(leser: pg.Pool): Promise<LeserPruefung> {
  try {
    const ergebnis = await mitLeserVerbindung(leser, await leser.connect(), LESER_WARTEN_MS, (db) =>
      db.query<{ darf: boolean }>(
        `SELECT EXISTS (
           SELECT 1 FROM pg_catalog.pg_class c
             JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
             JOIN pg_catalog.pg_roles r ON pg_catalog.pg_has_role(r.oid, 'MEMBER')
            WHERE n.nspname = $1 AND c.relkind IN ('r', 'p', 'v', 'm')
              AND pg_catalog.has_schema_privilege(r.oid, n.oid, 'USAGE') AND pg_catalog.has_any_column_privilege(r.oid, c.oid, 'SELECT')) AS darf`,
        [BESTAND_SCHEMA],
      ),
    );
    return ergebnis.rows[0]?.darf === false ? 'ok' : 'zu_viele_rechte';
  } catch (fehler) {
    return { fehler: grundAus(fehler) };
  }
}
