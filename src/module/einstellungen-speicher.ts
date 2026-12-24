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

/** Alle Änderungen samt Protokoll in einer Transaktion: alles oder nichts. Im Protokoll steht nie ein Wert. */
export async function einstellungenSpeichern(pool: pg.Pool, eingabe: { readonly modul: string; readonly konto: string; readonly aenderungen: readonly Aenderung[] }): Promise<void> {
  const { modul, konto, aenderungen } = eingabe;
  await inTransaktion(pool, async (client) => {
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
}
