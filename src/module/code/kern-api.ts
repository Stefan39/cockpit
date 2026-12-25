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
import { inTransaktion } from '../../datenbank/transaktion.js';
import { ereignisAusloesen, type EreignisDaten } from '../../ereignisse/ausloesen.js';
import type { Tresor } from '../../geheimnisse/tresor.js';
import { modulEreignisArt, modulEreignisDaten } from '../../intern/ereignis.js';
import type { KernApi } from '../../modul-api.js';
import { einstellungenLesen, geheimnisseLesen } from '../einstellungen-speicher.js';
import { modulEinstellungenAnsicht, type EinstellungWert } from '../einstellungen.js';
import { ereignisArten, registryLesen } from '../manifest/registry.js';
import type { ModulManifest } from '../manifest/schema.js';

const VERBINDUNGEN_HOECHSTENS = 3;
const ABFRAGE_HOECHSTENS_MS = 10_000;

/** Der Pool eines Moduls: wenige Verbindungen, und weder eine Abfrage noch eine offene Transaktion bleibt hängen. */
export function codePoolBauen(connectionString: string): pg.Pool {
  const pool = new pg.Pool({
    connectionString,
    max: VERBINDUNGEN_HOECHSTENS,
    statement_timeout: ABFRAGE_HOECHSTENS_MS,
    idle_in_transaction_session_timeout: ABFRAGE_HOECHSTENS_MS,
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

function datenbank(pool: pg.Pool): KernApi['db'] {
  return {
    query: <T>(sql: string, werte?: readonly unknown[]) => zeilen<T>(pool, sql, werte),
    async transaktion<T>(arbeit: (db: Pick<KernApi['db'], 'query'>) => Promise<T>): Promise<T> {
      // Verpackt, weil `inTransaktion` ein `undefined` zurücknimmt, ein Modul aber nichts zurückgeben muss.
      const ergebnis = await inTransaktion(pool, async (client) => {
        let offen = true;
        const db = {
          query: <Z>(sql: string, werte?: readonly unknown[]): Promise<{ rows: Z[] }> =>
            offen ? zeilen<Z>(client, sql, werte) : Promise.reject(new KernApiFehler('Die Transaktion ist beendet.')),
        };
        try {
          return { wert: await arbeit(db) };
        } finally {
          offen = false;
        }
      });
      return (ergebnis as { wert: T }).wert;
    },
  };
}

/** Die Kern-API eines Moduls: einmal je Modul gebaut, `fuer` je Anfrage mit deren Konto. */
export function kernApiBauen(modul: { readonly manifest: ModulManifest; readonly pool: pg.Pool }, umgebung: KernApiUmgebung) {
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

  const db = datenbank(modul.pool);

  return (konto: string, log: KernApiLog): KernApi => ({
    db,
    einstellungen: () => einstellungen(log),
    ereignis: (art, daten) => ereignis(art, daten, log),
    async protokoll(text) {
      ohneSecret(String(text));
      await protokollSchreiben(umgebung.pool, { art: 'modul_meldung', akteur: konto, einzelheiten: { modul: kennung, text } });
    },
  });
}
