/**
 * Die Sperre der Migrationen (COPI-261): eine Tabellensperre statt eines Advisory-Locks, den jede Datenbankrolle — auch die eines
 * Moduls — nehmen und so jede Migration aufhalten konnte.
 *
 * Läuft nur mit `TEST_DATABASE_URL`; jeder Test hat eine eigene, leere Datenbank.
 */
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrationenAnwenden, migrationenLaden, MigrationFehler } from '../src/datenbank/migrationen.js';
import { leereDatenbankAnlegen, migrationsOrdnerBauen, type LeereDatenbank, LEERE_DATENBANK_TIMEOUT_MS } from './leere-datenbank.js';
import { testDatenbankUrl } from './testdatenbank.js';

/** Länger wartet kein Lauf, den nichts aufhält. */
const HAENGT_MS = 20_000;

function hoechstens<T>(lauf: Promise<T>, ms: number): Promise<T> {
  let frist: NodeJS.Timeout | undefined;
  const zuSpaet = new Promise<never>((_ok, fehler) => {
    frist = setTimeout(() => fehler(new Error('Die Migration hängt')), ms);
  });
  return Promise.race([lauf, zuSpaet]).finally(() => clearTimeout(frist));
}

describe.skipIf(!testDatenbankUrl)('Sperre der Migrationen (echte Datenbank)', { timeout: LEERE_DATENBANK_TIMEOUT_MS }, () => {
  let datenbank: LeereDatenbank;
  let pool: pg.Pool;
  const aufraeumer: (() => Promise<void>)[] = [];

  beforeEach(async () => {
    datenbank = await leereDatenbankAnlegen(testDatenbankUrl ?? '');
    pool = datenbank.neuerPool();
  });

  afterEach(async () => {
    for (const aufraeumen of aufraeumer.splice(0).reverse()) {
      await aufraeumen();
    }
    await datenbank.aufraeumen();
  });

  async function alle(): Promise<string[]> {
    return (await migrationenLaden()).map((migration) => migration.id);
  }

  it('läuft durch, obwohl eine Rolle ohne Rechte den früheren Advisory-Lock hält', async () => {
    const rolle = `sperrt_${randomBytes(5).toString('hex')}`;
    const passwort = randomBytes(16).toString('hex');
    await pool.query(`CREATE ROLE ${rolle} LOGIN PASSWORD '${passwort}'`);
    aufraeumer.push(async () => {
      await pool.query(`DROP ROLE ${rolle}`);
    });
    const adresse = new URL(datenbank.url);
    adresse.username = rolle;
    adresse.password = passwort;
    const fremd = new pg.Client({ connectionString: adresse.toString() });
    await fremd.connect();
    aufraeumer.push(() => fremd.end());
    await fremd.query(`SELECT pg_advisory_lock(hashtext('cockpit.migrationen'))`);

    expect(await hoechstens(migrationenAnwenden(pool), HAENGT_MS)).toEqual(await alle());
  });

  it('wendet bei zwei gleichzeitigen Läufen auf leerer Datenbank jede Migration genau einmal an', async () => {
    const [eins, zwei] = await Promise.all([migrationenAnwenden(pool), migrationenAnwenden(datenbank.neuerPool())]);

    expect([...eins, ...zwei].sort()).toEqual(await alle());
    expect([eins.length, zwei.length]).toContain(0);
  });

  it('wartet, solange ein anderer die Sperrtabelle hält', async () => {
    await migrationenAnwenden(pool, { ordner: await erfunden([{ id: '0001_eins', up: 'SELECT 1', down: 'SELECT 1' }]) });
    const halter = await pool.connect();
    await halter.query('BEGIN; LOCK TABLE cockpit.migration_sperre IN EXCLUSIVE MODE');

    let fertig = false;
    const lauf = migrationenAnwenden(datenbank.neuerPool()).then((neu) => {
      fertig = true;
      return neu;
    });
    await new Promise((weiter) => setTimeout(weiter, 500));
    expect(fertig).toBe(false);

    await halter.query('COMMIT');
    halter.release();
    expect((await lauf).length).toBeGreaterThan(0);
  });

  it('kommt mit einem Pool aus einer einzigen Verbindung aus', async () => {
    const einzeln = new pg.Pool({ connectionString: datenbank.url, max: 1 });
    aufraeumer.push(() => einzeln.end());

    expect(await hoechstens(migrationenAnwenden(einzeln), HAENGT_MS)).toEqual(await alle());
  });

  it('bricht ab, statt ungeschützt weiterzumachen, wenn die Verbindung mit der Sperre stirbt', async () => {
    const ordner = await erfunden([
      {
        id: '0001_abbruch',
        up: `SELECT pg_terminate_backend(pid, 5000) FROM pg_locks
              WHERE locktype = 'relation' AND mode = 'ExclusiveLock' AND granted AND relation = 'cockpit.migration_sperre'::regclass;
             CREATE TABLE cockpit.probe_a (id int)`,
        down: 'SELECT 1',
      },
    ]);

    const lauf = migrationenAnwenden(pool, { ordner });

    await expect(lauf).rejects.toBeInstanceOf(MigrationFehler);
    await expect(lauf).rejects.toThrow(/0001_abbruch.*Sperre ist verloren/);
    expect((await pool.query(`SELECT to_regclass('cockpit.probe_a') IS NOT NULL AS da`)).rows).toEqual([{ da: false }]);
    expect((await pool.query('SELECT id FROM cockpit.schema_migrations')).rows).toEqual([]);
  });

  async function erfunden(migrationen: Parameters<typeof migrationsOrdnerBauen>[0]): Promise<string> {
    const gebaut = await migrationsOrdnerBauen(migrationen);
    aufraeumer.push(gebaut.aufraeumen);
    return gebaut.ordner;
  }
});
