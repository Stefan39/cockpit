/**
 * Die Rücknahme von 0092 (Zugänge und Rechte, COPI-279): Sie nimmt nur die Protokollarten heraus, zu denen es keine Einträge gibt.
 *
 * Läuft nur mit `TEST_DATABASE_URL`, auf einer eigenen, wegwerfbaren Datenbank.
 */
import type pg from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrationenAnwenden, migrationZuruecknehmen } from '../src/datenbank/migrationen.js';
import { leereDatenbankAnlegen, type LeereDatenbank, LEERE_DATENBANK_TIMEOUT_MS } from './leere-datenbank.js';
import { testDatenbankUrl } from './testdatenbank.js';

describe.skipIf(!testDatenbankUrl)('Migration 0092', { timeout: LEERE_DATENBANK_TIMEOUT_MS }, () => {
  let datenbank: LeereDatenbank;
  let pool: pg.Pool;

  beforeEach(async () => {
    datenbank = await leereDatenbankAnlegen(testDatenbankUrl ?? '');
    pool = datenbank.neuerPool();
    await migrationenAnwenden(pool);
  });

  afterEach(async () => {
    await datenbank.aufraeumen();
  });

  it('behält beim Zurücknehmen die genutzte Art und lässt sich wieder anwenden', async () => {
    const arten = async (): Promise<string[]> =>
      (await pool.query<{ art: string }>(`SELECT art FROM cockpit.protokoll_art WHERE art IN ('einladung_zurueckgezogen', 'sitzungen_beendet') ORDER BY art`)).rows.map((zeile) => zeile.art);
    expect(await arten()).toEqual(['einladung_zurueckgezogen', 'sitzungen_beendet']);
    await pool.query(`INSERT INTO cockpit.protokoll (art, akteur) VALUES ('einladung_zurueckgezogen', 'konto-1')`);

    for (;;) {
      const id = await migrationZuruecknehmen(pool);
      if (id === undefined || id.startsWith('0092_')) {
        break;
      }
    }

    expect(await arten()).toEqual(['einladung_zurueckgezogen']);
    await migrationenAnwenden(pool);
    expect(await arten()).toEqual(['einladung_zurueckgezogen', 'sitzungen_beendet']);
  });
});
