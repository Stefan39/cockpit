/**
 * Die Kern-API, die der Code eines Moduls bekommt (COPI-261, Typen in `modul-api.ts`). Sie gibt weder den Pool des Kerns noch
 * Sitzung, Umgebung oder die Anwendung heraus: `db` läuft auf dem Pool des Moduls (Rolle `<schema>_code`), alles andere sind
 * einzelne Funktionen, deren Modul und Konto der Kern festlegt.
 *
 * Ein Secret, das `einstellungen()` herausgegeben hat, nimmt `ereignis` und `protokoll` nicht mehr an; das Protokoll ließe sich
 * nicht berichtigen.
 */
import pg from 'pg';
import { protokollSchreiben } from '../../auth/protokoll.js';
import { ereignisAusloesen, type EreignisDaten } from '../../ereignisse/ausloesen.js';
import type { Tresor } from '../../geheimnisse/tresor.js';
import { modulEreignisArt, modulEreignisDaten } from '../../intern/ereignis.js';
import type { KernApi } from '../../modul-api.js';
import { einstellungenLesen, geheimnisseLesen } from '../einstellungen-speicher.js';
import { modulEinstellungenAnsicht, type EinstellungWert } from '../einstellungen.js';
import { ereignisArten, registryLesen } from '../manifest/registry.js';
import type { ModulManifest } from '../manifest/schema.js';
import { ModulCodeFehler } from './ansichten.js';

const VERBINDUNGEN_HOECHSTENS = 3;
const HOECHSTENS_MS = 10_000;

/**
 * Wirft `ModulCodeFehler`, wenn die Verbindung nicht die Rolle hat, die in der Adresse steht: Mit den Rechten einer anderen, etwa der des
 * Kerns, läuft kein Modul. Jeder andere Fehler heißt nur, dass die Datenbank nicht antwortet.
 */
export async function rollePruefen(client: pg.ClientBase, adresse: string): Promise<void> {
  const rolle = decodeURIComponent(new URL(adresse).username);
  const antwort = await client.query<{ richtig: boolean }>('SELECT session_user = $1 AND current_user = $1 AS richtig', [rolle]);
  if (antwort.rows[0]?.richtig !== true) {
    throw new ModulCodeFehler(`Die Datenbank meldet das Modul nicht als Rolle ${rolle} an. Prüfen Sie DATABASE_URL.`);
  }
}

/**
 * Der Pool eines Moduls: wenige Verbindungen, und weder das Warten auf eine noch eine Abfrage oder offene Transaktion hängt. Eine Verbindung
 * mit einer anderen Rolle als der in der Adresse gibt er nie heraus.
 */
export function codePoolBauen(connectionString: string, hoechstensMs = HOECHSTENS_MS): pg.Pool {
  const pool = new pg.Pool({
    connectionString,
    max: VERBINDUNGEN_HOECHSTENS,
    connectionTimeoutMillis: hoechstensMs,
    statement_timeout: hoechstensMs,
    // Antwortet der Server gar nicht mehr, gibt der Treiber selbst auf; knapp danach, damit sonst der Server abbricht.
    query_timeout: hoechstensMs + 1_000,
    idle_in_transaction_session_timeout: hoechstensMs,
    // Läuft einmal je neuer Verbindung; der Pool wartet darauf und schließt sie, wenn es wirft.
    onConnect: (client) => rollePruefen(client, connectionString),
  });
  // Eine abgebrochene freie Verbindung darf den Prozess nicht beenden; die nächste Abfrage meldet den Fehler.
  pool.on('error', () => undefined);
  return pool;
}

export class KernApiFehler extends Error {}

export interface KernApiUmgebung {
  /** Der Pool des Kerns; er erreicht den Modulcode nie. */
  readonly pool: pg.Pool;
  readonly tresor: Tresor | undefined;
  /** Ob es einen Mailversand gibt, wie bei `POST /intern/ereignis`. */
  readonly mail: boolean;
  readonly betreiberInstanz: boolean;
}

export interface KernApiLog {
  warn(objekt: object, nachricht: string): void;
  error(objekt: { grund: string }, nachricht: string): void;
}

type Abfragen = Pick<pg.Pool, 'query'>;

async function zeilen<T>(db: Abfragen, sql: string, werte?: readonly unknown[]): Promise<{ rows: T[] }> {
  const ergebnis = await db.query(sql, werte === undefined ? undefined : [...werte]);
  return { rows: ergebnis.rows as T[] };
}

/**
 * Wer ein `await` vergisst, soll nicht den Prozess beenden: die Ablehnung gilt als gehört, der Aufrufer bekommt dasselbe
 * Versprechen.
 */
function gehoert<T>(versprechen: Promise<T>): Promise<T> {
  versprechen.catch(() => undefined);
  return versprechen;
}

/**
 * Eine Transaktion auf dem Pool des Moduls. Sie endet spätestens nach `hoechstensMs` oder mit dem Verlust der Verbindung; der
 * Pool verwirft dann die Verbindung. Solange sie ausgeliehen ist, hört nur dieser Teil auf ihre Fehler: ohne ihn beendete ein
 * solcher Fehler den Prozess.
 */
async function inModulTransaktion<T>(pool: pg.Pool, hoechstensMs: number, arbeit: (db: Pick<KernApi['db'], 'query'>) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let offen = true;
  let defekt: Error | undefined;
  let abbrechen: (fehler: Error) => void = () => undefined;
  const abbruch = gehoert(new Promise<never>((_erfuellen, ablehnen) => (abbrechen = ablehnen)));
  const verwerfen = (fehler: Error): void => {
    offen = false;
    defekt ??= fehler;
    abbrechen(fehler);
  };
  client.on('error', verwerfen);
  const db = {
    query: <Z>(sql: string, werte?: readonly unknown[]): Promise<{ rows: Z[] }> =>
      gehoert(offen ? zeilen<Z>(client, sql, werte) : Promise.reject(new KernApiFehler('Die Transaktion ist beendet.'))),
  };
  const uhr = setTimeout(() => verwerfen(new KernApiFehler('Die Transaktion hat zu lange gedauert.')), hoechstensMs);
  // Die Frist gilt auch für BEGIN, COMMIT und ROLLBACK: Sie warten hinter allem, was der Code nicht abgewartet hat.
  const mitAbbruch = <W>(versprechen: Promise<W>): Promise<W> => Promise.race([versprechen, abbruch]);
  const abschliessen = async (): Promise<pg.QueryResult> => {
    try {
      return await mitAbbruch(client.query('COMMIT'));
    } catch (fehler) {
      // Eine Antwort des Servers (mit `severity`) heißt: nicht gespeichert. Ohne sie weiß es niemand.
      if (defekt === undefined && (fehler as { severity?: string }).severity !== undefined) {
        throw fehler;
      }
      defekt ??= fehler as Error;
      throw new KernApiFehler('Das Speichern wurde abgebrochen; ob die Transaktion gespeichert wurde, ist nicht bekannt.', { cause: fehler });
    }
  };
  try {
    await mitAbbruch(client.query('BEGIN'));
    const wert = await mitAbbruch(Promise.resolve().then(() => arbeit(db)));
    offen = false;
    if ((await abschliessen()).command === 'ROLLBACK') {
      throw new KernApiFehler('Die Transaktion wurde zurückgenommen: eine Abfrage darin ist gescheitert und der Code hat den Fehler abgefangen.');
    }
    return wert;
  } catch (fehler) {
    offen = false;
    if (defekt === undefined) {
      await mitAbbruch(client.query('ROLLBACK')).catch((grund: Error) => (defekt ??= grund));
    }
    throw fehler;
  } finally {
    clearTimeout(uhr);
    // Eine verworfene Verbindung behält den Listener: sie kann noch einmal einen Fehler melden.
    if (defekt === undefined) {
      client.off('error', verwerfen);
    }
    client.release(defekt);
  }
}

/** `db` der Kern-API auf dem Pool eines Moduls. */
export function modulDatenbank(pool: pg.Pool, transaktionHoechstensMs = HOECHSTENS_MS): KernApi['db'] {
  return {
    query: <T>(sql: string, werte?: readonly unknown[]) => gehoert(zeilen<T>(pool, sql, werte)),
    transaktion: (arbeit) => gehoert(inModulTransaktion(pool, transaktionHoechstensMs, arbeit)),
  };
}

/** Die Kern-API eines Moduls: einmal je Modul gebaut, `fuer` je Anfrage mit deren Konto. */
export function kernApiBauen(modul: { readonly manifest: ModulManifest; readonly pool?: pg.Pool | undefined }, umgebung: KernApiUmgebung) {
  const { manifest } = modul;
  const { kennung } = manifest;
  // Jedes Secret, das dieser Prozess dem Modul gegeben hat: der Code kann es über die Anfrage hinaus behalten.
  const herausgegeben = new Set<string>();

  function ohneSecret(text: string): void {
    if ([...herausgegeben].some((secret) => text.includes(secret))) {
      throw new KernApiFehler('Der Text enthält ein Secret des Moduls.');
    }
  }

  async function einstellungen(log: KernApiLog): Promise<Record<string, EinstellungWert>> {
    const { pool, tresor } = umgebung;
    const ansicht = modulEinstellungenAnsicht(manifest, await einstellungenLesen(pool, kennung));
    const geheim = tresor === undefined ? new Map<string, Buffer>() : await geheimnisseLesen(pool, kennung);
    const werte: [string, EinstellungWert][] = [];
    for (const { feld, wert } of ansicht) {
      if (wert !== undefined) {
        werte.push([feld.kennung, wert]);
        continue;
      }
      const verschluesselt = feld.typ === 'secret' ? geheim.get(feld.kennung) : undefined;
      if (verschluesselt === undefined || tresor === undefined) {
        continue;
      }
      try {
        const klartext = tresor.entschluesseln(verschluesselt);
        herausgegeben.add(klartext);
        werte.push([feld.kennung, klartext]);
      } catch {
        log.warn({ modul: kennung, einstellung: feld.kennung }, 'Modulcode: Secret nicht lesbar');
      }
    }
    return Object.fromEntries(werte);
  }

  async function ereignis(art: string, daten: EreignisDaten, log: KernApiLog): Promise<void> {
    const katalog = ereignisArten(await registryLesen(umgebung.pool));
    const pruefung = modulEreignisArt(`${kennung}.${art}`, katalog);
    const geprueft = modulEreignisDaten(daten);
    if (!pruefung.ok || geprueft === undefined) {
      throw new KernApiFehler('Ereignis abgewiesen: die Art steht nicht im Manifest oder die Daten sind ungültig.');
    }
    Object.values(geprueft).forEach((wert) => ohneSecret(String(wert)));
    const id = await ereignisAusloesen(
      umgebung.pool,
      { schluessel: pruefung.art.schluessel as `${string}.${string}`, daten: geprueft },
      katalog,
      { mail: umgebung.mail, betreiberInstanz: umgebung.betreiberInstanz, log },
    );
    if (id === undefined) {
      throw new KernApiFehler('Ereignis nicht gespeichert.');
    }
  }

  // Ohne Pool fehlt `db` ganz, nicht einmal als Funktion, die beim Aufruf wirft.
  const db = modul.pool === undefined ? {} : { db: modulDatenbank(modul.pool) };

  async function protokoll(konto: string, text: string): Promise<void> {
    ohneSecret(String(text));
    await protokollSchreiben(umgebung.pool, { art: 'modul_meldung', akteur: konto, einzelheiten: { modul: kennung, text } });
  }

  return (konto: string, log: KernApiLog): KernApi => ({
    // Der Typ nennt `db` fest, damit Module mit ansicht nicht jeden Aufruf prüfen müssen (`api: 1`).
    ...(db as { db: KernApi['db'] }),
    einstellungen: () => gehoert(einstellungen(log)),
    ereignis: (art, daten) => gehoert(ereignis(art, daten, log)),
    protokoll: (text) => gehoert(protokoll(konto, text)),
  });
}
