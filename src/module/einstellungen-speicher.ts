/**
 * Der Speicher der Moduleinstellungen (COPI-261, Migration 0083): nur angehängt, je Modul und Einstellung gilt die jüngste
 * Zeile. Der Inhalt eines Secrets wird nie gelesen, nur dass es eines gibt.
 */
import type pg from 'pg';
import { protokollSchreiben, type Abfrager } from '../auth/protokoll.js';
import { inTransaktion } from '../datenbank/transaktion.js';
import type { EinstellungWert, GespeicherterWert } from './einstellungen.js';

export type { GespeicherterWert };

/** Ein neuer Wert, ein verschlüsseltes Geheimnis oder mit `wert: null` zurückgesetzt. */
export type Aenderung =
  | { readonly einstellung: string; readonly wert: EinstellungWert | null }
  | { readonly einstellung: string; readonly geheimnis: Buffer };

export async function einstellungenLesen(db: Abfrager, modul: string): Promise<ReadonlyMap<string, GespeicherterWert>> {
  const ergebnis = await db.query<{ einstellung: string; wert: EinstellungWert | null; geheim: boolean }>(
    `SELECT DISTINCT ON (einstellung) einstellung, wert, geheimnis IS NOT NULL AS geheim
       FROM cockpit.modul_einstellung
      WHERE modul_kennung = $1
      ORDER BY einstellung, id DESC`,
    [modul],
  );
  return new Map(
    ergebnis.rows.flatMap(({ einstellung, wert, geheim }): [string, GespeicherterWert][] => {
      if (geheim) {
        return [[einstellung, { geheim: true }]];
      }
      return wert === null ? [] : [[einstellung, { wert }]];
    }),
  );
}

/**
 * Die Fassung eines Formulars: die jüngste Zeile des Moduls (0 ohne) und seine aktive Version. Jede Änderung eines Werts und
 * jedes Update des Moduls ergibt einen anderen Stand.
 */
export async function einstellungenStand(db: Abfrager, modul: string): Promise<string> {
  const ergebnis = await db.query<{ stand: string }>(
    `SELECT concat(coalesce((SELECT max(id) FROM cockpit.modul_einstellung WHERE modul_kennung = $1), 0), '.',
                   (SELECT version FROM cockpit.modul WHERE kennung = $1 AND aktiv)) AS stand`,
    [modul],
  );
  return ergebnis.rows[0]?.stand ?? '';
}

export interface Speichern {
  readonly modul: string;
  readonly konto: string;
  /** Der Stand (`einstellungenStand`), auf dem die Änderungen beruhen. */
  readonly stand: string;
  readonly aenderungen: readonly Aenderung[];
}

/**
 * Alle Änderungen samt Protokoll in einer Transaktion: alles oder nichts. Im Protokoll steht nie ein Wert. `false`, wenn der
 * Stand nicht mehr gilt; dann ist nichts gespeichert. Die Sperre auf der aktiven Zeile des Moduls stellt gleichzeitige
 * Speichern hintereinander, sodass der zweite den neuen Stand sieht.
 */
export async function einstellungenSpeichern(pool: pg.Pool, eingabe: Speichern): Promise<boolean> {
  const { modul, konto, stand, aenderungen } = eingabe;
  const gespeichert = await inTransaktion(pool, async (client) => {
    const aktiv = await client.query('SELECT 1 FROM cockpit.modul WHERE kennung = $1 AND aktiv FOR UPDATE', [modul]);
    if (aktiv.rowCount !== 1 || (await einstellungenStand(client, modul)) !== stand) {
      return undefined;
    }
    for (const aenderung of aenderungen) {
      const geheimnis = 'geheimnis' in aenderung ? aenderung.geheimnis : null;
      const wert = 'wert' in aenderung && aenderung.wert !== null ? JSON.stringify(aenderung.wert) : null;
      await client.query(
        `INSERT INTO cockpit.modul_einstellung (modul_kennung, einstellung, wert, geheimnis, gesetzt_von)
         VALUES ($1, $2, $3::jsonb, $4, $5)`,
        [modul, aenderung.einstellung, wert, geheimnis, konto],
      );
      await protokollSchreiben(client, { art: 'modul_einstellung_geaendert', akteur: konto, einzelheiten: { modul, einstellung: aenderung.einstellung } });
    }
    return true;
  });
  return gespeichert === true;
}
