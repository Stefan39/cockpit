/** Die Meldungen zum Modulcode (COPI-261, Migration 0085): was gespeichert wird, dass es bleibt und dass keine andere Rolle es liest. */
import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrationenAnwenden } from '../src/datenbank/migrationen.js';
import { lauschenMelden, moduleMelden } from '../src/module/code/meldung-speicher.js';
import { wieImBetrieb } from './hilfen.js';
import { leereDatenbankAnlegen, LEERE_DATENBANK_TIMEOUT_MS } from './leere-datenbank.js';
import { testDatenbankUrl } from './testdatenbank.js';

describe.skipIf(!testDatenbankUrl)('modul_code_meldung (echte Datenbank)', { timeout: LEERE_DATENBANK_TIMEOUT_MS }, () => {
  let pool: pg.Pool;

  beforeAll(() => {
    pool = new pg.Pool({ connectionString: testDatenbankUrl });
  });
  afterAll(() => pool.end());

  it('speichert je Modul eine Zeile und dann, dass der Start lauscht', async () => {
    const summe = 'a'.repeat(64);
    const module = ['lager', 'werkstatt'].map((kennung) => ({ kennung, version: '1.0.0', inhaltSumme: summe }));
    const start = { id: randomUUID(), stand: { nummer: randomUUID(), module } };

    await moduleMelden(pool, start, { geladen: [], gescheitert: [{ kennung: 'werkstatt', grund: `\0${'x'.repeat(2000)}`, anmeldungAbgelehnt: true }] });
    await lauschenMelden(pool, start);

    const { rows } = await pool.query('SELECT stand_nummer, kennung, inhalt_summe, status, grund, grund_art FROM cockpit.modul_code_meldung WHERE start_id = $1 ORDER BY id', [start.id]);
    const zeile = { stand_nummer: start.stand.nummer, inhalt_summe: summe };
    expect(rows).toEqual([
      { ...zeile, kennung: 'lager', status: 'geladen', grund: null, grund_art: null },
      { ...zeile, kennung: 'werkstatt', status: 'gescheitert', grund: 'x'.repeat(1000), grund_art: 'anmeldung' },
      { ...zeile, kennung: null, inhalt_summe: null, status: null, grund: null, grund_art: null },
    ]);
  });

  it('nimmt keine halben Zeilen an und ändert oder löscht keine', async () => {
    const einfuegen = (spalten: string, werte: string) => pool.query(`INSERT INTO cockpit.modul_code_meldung (start_id, stand_nummer${spalten}) VALUES (gen_random_uuid(), ''${werte})`);
    await einfuegen('', '');

    await expect(einfuegen(', kennung', `, 'lager'`)).rejects.toThrow(/modul_code_meldung_modul_ganz/);
    await expect(einfuegen(', kennung, inhalt_summe, status', `, 'lager', repeat('a', 64), 'gescheitert'`)).rejects.toThrow(/grund_nur_gescheitert/);
    await expect(einfuegen(', grund_art', `, 'anmeldung'`)).rejects.toThrow(/grund_art_nur_gescheitert/);
    await expect(pool.query(`UPDATE cockpit.modul_code_meldung SET stand_nummer = 'x'`)).rejects.toThrow(/modul_ablage_nur_anhaengen/);
    await expect(wieImBetrieb(pool, 'DELETE FROM cockpit.modul_code_meldung')).rejects.toThrow(/nie_loeschen/);
  });

  it('gibt niemandem ein Recht, auch nicht über voreingestellte Rechte', async () => {
    const datenbank = await leereDatenbankAnlegen(testDatenbankUrl ?? '');
    const leer = datenbank.neuerPool();
    const rolle = `voreingestellt_${randomBytes(5).toString('hex')}`;
    await leer.query(`CREATE ROLE ${rolle}`);
    try {
      await leer.query(`CREATE SCHEMA cockpit; ALTER DEFAULT PRIVILEGES IN SCHEMA cockpit GRANT ALL ON TABLES TO ${rolle}, PUBLIC;`);
      await migrationenAnwenden(leer);

      const { rows } = await leer.query(`SELECT has_table_privilege($1, 'cockpit.modul_code_meldung', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') AS darf`, [rolle]);
      expect(rows).toEqual([{ darf: false }]);
    } finally {
      await leer.query(`DROP OWNED BY ${rolle}; DROP ROLE ${rolle};`);
      await datenbank.aufraeumen();
    }
  });
});
