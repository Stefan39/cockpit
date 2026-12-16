/**
 * Die Rücknahme von 0074 (Erfassen, COPI-260): Ohne Zugang mit dem Recht `modul_schreiben` geht sie durch und stellt die
 * Bedingung `api_token_scopes_bekannt` von 0051 wieder her; mit einem solchen Zugang scheitert sie laut, statt ihn zu
 * verfälschen (wie 0051).
 *
 * Läuft nur mit `TEST_DATABASE_URL`, auf einer eigenen, wegwerfbaren Datenbank.
 */
import type pg from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrationenAnwenden, migrationZuruecknehmen } from '../src/datenbank/migrationen.js';
import { leereDatenbankAnlegen, type LeereDatenbank, LEERE_DATENBANK_TIMEOUT_MS } from './leere-datenbank.js';
import { testDatenbankUrl } from './testdatenbank.js';

describe.skipIf(!testDatenbankUrl)('Rücknahme von 0074', { timeout: LEERE_DATENBANK_TIMEOUT_MS }, () => {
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

  async function bis0074Zuruecknehmen(): Promise<void> {
    for (;;) {
      const id = await migrationZuruecknehmen(pool);
      if (id === undefined || id.startsWith('0074_')) {
        return;
      }
    }
  }

  async function zugang(scope: string): Promise<void> {
    await pool.query(`INSERT INTO cockpit.api_token (name, token_hash, scopes) VALUES ('agent', md5($1) || md5($1), ARRAY[$1]::text[])`, [scope]);
  }

  it('geht ohne Zugang mit modul_schreiben durch: Tabelle weg, das Recht wieder unbekannt', async () => {
    await zugang('vorgang_lesen');

    await bis0074Zuruecknehmen();

    expect((await pool.query(`SELECT to_regclass('cockpit.erfassung') AS tabelle`)).rows[0]).toEqual({ tabelle: null });
    await expect(zugang('modul_schreiben')).rejects.toMatchObject({ constraint: 'api_token_scopes_bekannt' });
  });

  it('scheitert laut, solange ein Zugang modul_schreiben trägt', async () => {
    await zugang('modul_schreiben');

    await expect(bis0074Zuruecknehmen()).rejects.toThrow(/Migration 0074_erfassung fehlgeschlagen: .*api_token_scopes_bekannt/);
    expect((await pool.query(`SELECT to_regclass('cockpit.erfassung')::text AS tabelle`)).rows[0]).toEqual({ tabelle: 'cockpit.erfassung' });
  });
});
