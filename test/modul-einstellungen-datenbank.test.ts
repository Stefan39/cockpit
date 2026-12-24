/**
 * Das Datenmodell der Moduleinstellungen und Updates (COPI-261, Migration 0083): Einstellungen, Vorlagen, der Stand der Quelle
 * und die Bindung eines Tokens an Modul und Agent.
 *
 * Läuft nur mit `TEST_DATABASE_URL`.
 */
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { migrationenAnwenden, migrationZuruecknehmen } from '../src/datenbank/migrationen.js';
import { wieImBetrieb } from './hilfen.js';
import { leereDatenbankAnlegen, LEERE_DATENBANK_TIMEOUT_MS } from './leere-datenbank.js';
import { testDatenbankUrl } from './testdatenbank.js';

const SUMME = 'a'.repeat(64);
const TABELLEN = ['modul_einstellung', 'modul_vorlage', 'modul_quelle_stand'];

async function abraeumen(pool: pg.Pool): Promise<void> {
  for (const tabelle of [...TABELLEN, 'api_token']) {
    await pool.query(`DELETE FROM cockpit.${tabelle}`);
  }
}

async function einstellen(pool: pg.Pool, wert: string | null, geheimnis: Buffer | null): Promise<void> {
  await pool.query(
    `INSERT INTO cockpit.modul_einstellung (modul_kennung, einstellung, wert, geheimnis, gesetzt_von)
     VALUES ('lager', 'adresse', $1::jsonb, $2, 'konto-1')`,
    [wert, geheimnis],
  );
}

async function tokenAnlegen(pool: pg.Pool, modul: string | null, agent: string | null): Promise<number> {
  const zeile = await pool.query<{ id: number }>(
    `INSERT INTO cockpit.api_token (name, token_hash, scopes, modul_kennung, agent_kennung)
     VALUES ('helfer', $1, ARRAY['vorgang_lesen'], $2, $3) RETURNING id::int AS id`,
    [randomBytes(32).toString('hex'), modul, agent],
  );
  return zeile.rows[0]?.id ?? 0;
}

describe.skipIf(!testDatenbankUrl)('Moduleinstellungen: Datenmodell (echte Datenbank)', () => {
  let pool: pg.Pool;

  beforeAll(() => {
    pool = new pg.Pool({ connectionString: testDatenbankUrl });
  });

  beforeEach(async () => {
    await abraeumen(pool);
  });

  afterAll(async () => {
    await abraeumen(pool);
    await pool.end();
  });

  it('hängt Einstellungen nur an: kein UPDATE, kein DELETE', async () => {
    await einstellen(pool, '"https://lager.example.org"', null);
    await einstellen(pool, null, Buffer.from('verschluesselt'));
    await einstellen(pool, null, null);

    await expect(pool.query(`UPDATE cockpit.modul_einstellung SET wert = '1'`)).rejects.toThrow(/modul_ablage_nur_anhaengen/);
    await expect(wieImBetrieb(pool, 'DELETE FROM cockpit.modul_einstellung')).rejects.toThrow(/nie_loeschen/);
  });

  it('nimmt Klartext oder Geheimnis, nie beides', async () => {
    await expect(einstellen(pool, '"x"', Buffer.from('y'))).rejects.toThrow(/modul_einstellung_wert_oder_geheimnis/);
  });

  it('hält eine Vorlage unveränderlich, einmal je Inhaltssumme und Pfad', async () => {
    const anlegen = (): Promise<unknown> =>
      pool.query(`INSERT INTO cockpit.modul_vorlage (inhalt_summe, pfad, inhalt) VALUES ($1, 'agenten/helfer.n8n.json', '{}')`, [SUMME]);
    await anlegen();

    await expect(anlegen()).rejects.toThrow(/modul_vorlage_pkey/);
    await expect(pool.query(`UPDATE cockpit.modul_vorlage SET inhalt = 'anders'`)).rejects.toThrow(/modul_ablage_nur_anhaengen/);
    await expect(wieImBetrieb(pool, 'DELETE FROM cockpit.modul_vorlage')).rejects.toThrow(/nie_loeschen/);
  });

  it('führt den Stand der Quelle in einer Zeile je Modul, die sich ändert, aber bleibt', async () => {
    await pool.query(`INSERT INTO cockpit.modul_quelle_stand (modul_kennung) VALUES ('lager')`);
    await pool.query(
      `UPDATE cockpit.modul_quelle_stand
          SET neueste_version = '1.1.0', geprueft_am = now(), versucht_am = now(), fehler = 'nicht erreichbar', angefordert_am = now(), gemeldete_version = '1.1.0'`,
    );

    await expect(pool.query(`INSERT INTO cockpit.modul_quelle_stand (modul_kennung) VALUES ('lager')`)).rejects.toThrow(/modul_quelle_stand_pkey/);
    await expect(wieImBetrieb(pool, 'DELETE FROM cockpit.modul_quelle_stand')).rejects.toThrow(/nie_loeschen/);
  });

  it('bindet ein Token an Modul und Agent oder an keins von beiden', async () => {
    await tokenAnlegen(pool, null, null);
    await tokenAnlegen(pool, 'lager', 'lager.helfer_1');

    await expect(tokenAnlegen(pool, 'lager', null)).rejects.toThrow(/api_token_bindung_paarweise/);
    await expect(tokenAnlegen(pool, null, 'helfer')).rejects.toThrow(/api_token_bindung_paarweise/);
  });

  it.each([
    ['modul_kennung', 'werkstatt'],
    ['modul_kennung', null],
    ['agent_kennung', 'anderer'],
  ])('ändert die Bindung nie (%s → %s)', async (spalte, wert) => {
    const id = await tokenAnlegen(pool, 'lager', 'helfer');

    await expect(pool.query(`UPDATE cockpit.api_token SET ${spalte} = $2 WHERE id = $1`, [id, wert])).rejects.toThrow(/api_token_unveraenderlich/);
  });

  it('bindet ein bestehendes Token nicht nachträglich, merkt sich aber die letzte Nutzung', async () => {
    const id = await tokenAnlegen(pool, null, null);

    await expect(pool.query(`UPDATE cockpit.api_token SET modul_kennung = 'lager', agent_kennung = 'helfer' WHERE id = $1`, [id])).rejects.toThrow(
      /api_token_unveraenderlich/,
    );
    await pool.query('UPDATE cockpit.api_token SET zuletzt_benutzt_am = now() WHERE id = $1', [id]);
    await pool.query('UPDATE cockpit.api_token SET zuletzt_benutzt_am = now() WHERE id = $1', [id]);
  });
});

describe.skipIf(!testDatenbankUrl)('Migration 0083: Rechte und Rückweg', { timeout: LEERE_DATENBANK_TIMEOUT_MS }, () => {
  it('gibt Einstellungen, Vorlagen, Quellenstand und Migrationssperre niemandem, auch nicht über voreingestellte Rechte', async () => {
    const datenbank = await leereDatenbankAnlegen(testDatenbankUrl ?? '');
    const pool = datenbank.neuerPool();
    // Steht für die Leserolle und die Rolle eines Moduls; Rollen gelten serverweit, deshalb je Lauf ein eigener Name.
    const rolle = `voreingestellt_${randomBytes(5).toString('hex')}`;
    await pool.query(`CREATE ROLE ${rolle}`);
    try {
      await pool.query(`CREATE SCHEMA cockpit;
        GRANT USAGE ON SCHEMA cockpit TO ${rolle};
        ALTER DEFAULT PRIVILEGES IN SCHEMA cockpit GRANT ALL ON TABLES TO ${rolle} WITH GRANT OPTION;
        ALTER DEFAULT PRIVILEGES IN SCHEMA cockpit GRANT SELECT ON TABLES TO PUBLIC;`);
      await migrationenAnwenden(pool);

      const lesen = async (tabelle: string): Promise<void> => {
        const client = await pool.connect();
        try {
          await client.query(`BEGIN; SET LOCAL ROLE ${rolle}`);
          await client.query(`SELECT * FROM cockpit.${tabelle}`);
        } finally {
          await client.query('ROLLBACK');
          client.release();
        }
      };
      // Die Voreinstellung wirkt: eine Nachbartabelle kann die Rolle lesen.
      await lesen('modul_pruefung');
      for (const tabelle of [...TABELLEN, 'migration_sperre']) {
        await expect(lesen(tabelle), tabelle).rejects.toThrow(/permission denied/);
        const fremde = await pool.query('SELECT 1 FROM pg_class c, aclexplode(c.relacl) a WHERE c.oid = $1::regclass AND a.grantee <> c.relowner', [`cockpit.${tabelle}`]);
        expect(fremde.rowCount, tabelle).toBe(0);
      }
    } finally {
      await pool.query(`DROP OWNED BY ${rolle}; DROP ROLE ${rolle};`);
      await datenbank.aufraeumen();
    }
  });

  it('widerruft beim Zurücknehmen gebundene Token, statt sie für alle Module gelten zu lassen, und geht wieder vorwärts', async () => {
    const datenbank = await leereDatenbankAnlegen(testDatenbankUrl ?? '');
    const pool = datenbank.neuerPool();
    try {
      await migrationenAnwenden(pool);
      const frei = await tokenAnlegen(pool, null, null);
      const gebunden = await tokenAnlegen(pool, 'lager', 'helfer');

      let zurueck: string | undefined;
      do {
        zurueck = await migrationZuruecknehmen(pool);
      } while (zurueck !== undefined && !zurueck.startsWith('0083_'));

      const stand = await pool.query<{ id: number; widerrufen: boolean }>('SELECT id::int AS id, widerrufen_am IS NOT NULL AS widerrufen FROM cockpit.api_token ORDER BY id');
      expect(stand.rows).toEqual([
        { id: frei, widerrufen: false },
        { id: gebunden, widerrufen: true },
      ]);
      expect((await migrationenAnwenden(pool))[0]).toBe('0083_modul_einstellungen');
    } finally {
      await datenbank.aufraeumen();
    }
  });
});
