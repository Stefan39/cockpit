/**
 * Die Rücknahme von 0092 (Zugänge und Rechte, COPI-279): Sie nimmt die Spalte des Ausstellers und die Protokollarten ohne Einträge
 * wieder heraus.
 *
 * Läuft nur mit `TEST_DATABASE_URL`, auf einer eigenen, wegwerfbaren Datenbank.
 */
import type pg from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrationenAnwenden, migrationZuruecknehmen } from '../src/datenbank/migrationen.js';
import { kontoOhneSitzung } from './hilfen.js';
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
    const spalte = async (): Promise<number | null> =>
      (await pool.query(`SELECT 1 FROM information_schema.columns WHERE table_schema = 'cockpit' AND table_name = 'zugang_wiederherstellung' AND column_name = 'ausgestellt_von'`)).rowCount;
    expect(await arten()).toEqual(['einladung_zurueckgezogen', 'sitzungen_beendet']);
    expect(await spalte()).toBe(1);
    await pool.query(`INSERT INTO cockpit.protokoll (art, akteur) VALUES ('einladung_zurueckgezogen', 'konto-1')`);
    await kontoOhneSitzung(pool, 'aussteller', 'betriebs_admin');
    await kontoOhneSitzung(pool, 'gesperrt', 'betrieb_mitarbeiter');
    await pool.query(
      `INSERT INTO cockpit.zugang_wiederherstellung (benutzer_id, token_hash, ablauf_am, ausgestellt_von) VALUES ('gesperrt', repeat('ab', 32), now() + interval '1 hour', 'aussteller')`,
    );
    const links = async (): Promise<unknown[]> => (await pool.query('SELECT * FROM cockpit.zugang_wiederherstellung')).rows.map((zeile: Record<string, unknown>) => [zeile.benutzer_id, zeile.ausgestellt_von]);

    for (;;) {
      const id = await migrationZuruecknehmen(pool);
      if (id === undefined || id.startsWith('0092_')) {
        break;
      }
    }

    expect(await arten()).toEqual(['einladung_zurueckgezogen']);
    expect(await spalte()).toBe(0);
    // Der Link bleibt, nur sein Aussteller ist vergessen; wieder angewendet gilt er wie einer vom Server.
    expect(await links()).toEqual([['gesperrt', undefined]]);
    await migrationenAnwenden(pool);
    expect(await arten()).toEqual(['einladung_zurueckgezogen', 'sitzungen_beendet']);
    expect(await links()).toEqual([['gesperrt', null]]);
  });
});
