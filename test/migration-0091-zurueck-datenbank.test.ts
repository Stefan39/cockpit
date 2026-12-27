/**
 * Migration 0091 (Module ohne `ansicht`, COPI-261): das Schema gibt es nur mit `paket_version`, und die Rücknahme stellt `block` wieder
 * auf NOT NULL. Läuft nur mit `TEST_DATABASE_URL`, auf einer eigenen, wegwerfbaren Datenbank.
 */
import type pg from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrationenAnwenden, migrationZuruecknehmen } from '../src/datenbank/migrationen.js';
import { leereDatenbankAnlegen, type LeereDatenbank, LEERE_DATENBANK_TIMEOUT_MS } from './leere-datenbank.js';
import { testDatenbankUrl } from './testdatenbank.js';

describe.skipIf(!testDatenbankUrl)('Migration 0091', { timeout: LEERE_DATENBANK_TIMEOUT_MS }, () => {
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

  const blockPflicht = async (): Promise<unknown> =>
    (await pool.query(`SELECT is_nullable FROM information_schema.columns WHERE table_schema = 'cockpit' AND table_name = 'modul' AND column_name = 'block'`)).rows[0];

  it('nimmt kein View-Schema ohne paket_version an', async () => {
    await expect(
      pool.query(`INSERT INTO cockpit.modul (kennung, version, block, block_roh, pruefsumme, eingespielt_von, view_schema) VALUES ('wissen', 1, '{}', 'x', $1, 'konsole', 'wissen')`, ['a'.repeat(64)]),
    ).rejects.toMatchObject({ constraint: 'modul_view_schema_nur_paket' });
  });

  const zeile = (block: string | null, viewSchema: string | null, manifest: object): Promise<unknown> =>
    pool.query(
      `INSERT INTO cockpit.modul (kennung, version, block, manifest, block_roh, pruefsumme, eingespielt_von, paket_version, inhalt_summe, view_schema)
       VALUES ('seiten', 1, $1, $2, 'x', $4, 'konsole', '1.0.0', $4, $3)`,
      [block, manifest, viewSchema, 'a'.repeat(64)],
    );

  it('nimmt kein Paket mit Block, aber ohne View-Schema an', async () => {
    await expect(zeile('{}', null, { code: {}, ansicht: {} })).rejects.toMatchObject({ constraint: 'modul_paket_mit_block_hat_schema' });
  });

  it('lässt sich nicht zurücknehmen, solange eine Zeile ohne Block da ist', async () => {
    await zeile(null, null, { code: {} });
    // Erst die jüngere Migration, dann ist 0091 an der Reihe.
    expect(await migrationZuruecknehmen(pool)).toBe('0092_zugaenge');

    await expect(migrationZuruecknehmen(pool)).rejects.toThrow(/block/);
    expect(await blockPflicht()).toEqual({ is_nullable: 'YES' });
    await expect(zeile('{}', null, { code: {}, ansicht: {} })).rejects.toMatchObject({ constraint: 'modul_paket_mit_block_hat_schema' });
  });

  it('nimmt die Lockerung wieder zurück', async () => {
    expect(await blockPflicht()).toEqual({ is_nullable: 'YES' });
    for (;;) {
      const id = await migrationZuruecknehmen(pool);
      if (id === undefined || id.startsWith('0091_')) {
        break;
      }
    }
    expect(await blockPflicht()).toEqual({ is_nullable: 'NO' });
  });
});
