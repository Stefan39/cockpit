/**
 * Die Rücknahme von 0089 (Lizenzen, COPI-261): Ihre Tabellen verschwinden, der Teilindex der Glocke steht wieder wie in 0088.
 * Die Sperre gegen DELETE prüft `nie-loeschen-datenbank.test.ts`.
 *
 * Läuft nur mit `TEST_DATABASE_URL`, auf einer eigenen, wegwerfbaren Datenbank.
 */
import type pg from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrationenAnwenden, migrationZuruecknehmen } from '../src/datenbank/migrationen.js';
import { leereDatenbankAnlegen, type LeereDatenbank, LEERE_DATENBANK_TIMEOUT_MS } from './leere-datenbank.js';
import { testDatenbankUrl } from './testdatenbank.js';

describe.skipIf(!testDatenbankUrl)('Migration 0089', { timeout: LEERE_DATENBANK_TIMEOUT_MS }, () => {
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

  const index = async (): Promise<string> => (await pool.query<{ indexdef: string }>(`SELECT indexdef FROM pg_indexes WHERE indexname = 'ereignis_glocke_modul'`)).rows[0]?.indexdef ?? '';

  it('nimmt bei Kauf kein Ende an', async () => {
    await expect(pool.query(`INSERT INTO cockpit.modul_lizenz (modul_kennung, art, bis) VALUES ('kasse', 'kauf', '2027-03-31')`)).rejects.toMatchObject({
      constraint: 'modul_lizenz_kauf_ohne_ende',
    });
  });

  it('nimmt Tabellen und Ereignis der Glocke wieder heraus', async () => {
    expect(await index()).toContain('kern.modul-miete');

    for (;;) {
      const id = await migrationZuruecknehmen(pool);
      if (id === undefined || id.startsWith('0089_')) {
        break;
      }
    }

    expect((await pool.query(`SELECT to_regclass('cockpit.modul_lizenz') AS a, to_regclass('cockpit.lizenz_pruefung') AS b, to_regclass('cockpit.modul_lizenz_meldung') AS c`)).rows[0]).toEqual({ a: null, b: null, c: null });
    expect(await index()).toContain('kern.update-fehlgeschlagen');
    expect(await index()).not.toContain('kern.modul-miete');
    expect((await pool.query(`SELECT 1 FROM cockpit.protokoll_art WHERE art = 'modul_lizenz_angefordert'`)).rowCount).toBe(0);
  });
});
