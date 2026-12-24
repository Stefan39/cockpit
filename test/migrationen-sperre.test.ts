/**
 * Die Sperre der Migrationen (COPI-261): eine Tabellensperre statt eines Advisory-Locks, den jede Datenbankrolle — auch die eines
 * Moduls — nehmen und so jede Migration aufhalten konnte.
 *
 * Läuft nur mit `TEST_DATABASE_URL`; jeder Test hat eine eigene, leere Datenbank.
 */
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import net from 'node:net';
import pg from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrationenAnwenden, migrationenLaden, MigrationFehler, migrationZuruecknehmen } from '../src/datenbank/migrationen.js';
import { leereDatenbankAnlegen, migrationsOrdnerBauen, type LeereDatenbank, LEERE_DATENBANK_TIMEOUT_MS } from './leere-datenbank.js';
import { testDatenbankUrl } from './testdatenbank.js';

/** Länger wartet kein Lauf, den nichts aufhält. */
const HAENGT_MS = 20_000;

/** Eine Zwischenstelle vor Postgres, um eine einzelne Verbindung abzuschneiden. Die erste ist die der Sperre, die zweite die des Laufs. */
interface Zwischenstelle {
  readonly url: string;
  abbrechen(nummer: number): void;
  schliessen(): Promise<void>;
}

/** `beimPing` läuft, wenn die Sperre vor dem `COMMIT` geprüft wird; bei `false` kommt die Frage nie an. */
async function zwischenstelle(datenbankUrl: string, beimPing: (stelle: Zwischenstelle) => Promise<boolean>): Promise<Zwischenstelle> {
  const ziel = new URL(datenbankUrl);
  const paare: net.Socket[][] = [];
  const server = net.createServer((eingang) => {
    const ausgang = net.connect(Number(ziel.port || 5432), ziel.hostname);
    paare.push([eingang, ausgang]);
    ausgang.pipe(eingang);
    eingang.on('data', (daten: Buffer) => {
      const weiter = daten.includes('SELECT 1\0') ? beimPing(stelle) : Promise.resolve(true);
      void weiter.then((durch) => (durch ? ausgang.write(daten) : undefined));
    });
    for (const seite of [eingang, ausgang]) {
      seite.on('error', () => undefined);
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const adresse = new URL(datenbankUrl);
  adresse.hostname = '127.0.0.1';
  adresse.port = String((server.address() as net.AddressInfo).port);
  const stelle: Zwischenstelle = {
    url: adresse.toString(),
    abbrechen: (nummer) => paare[nummer]?.forEach((seite) => seite.destroy()),
    async schliessen() {
      paare.flat().forEach((seite) => seite.destroy());
      server.close();
      await once(server, 'close');
    },
  };
  return stelle;
}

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

  it('schaltet für die Sperre die Zeitgrenze für untätige Transaktionen ab', async () => {
    await pool.query(`ALTER DATABASE "${datenbank.name}" SET idle_in_transaction_session_timeout = 300`);
    const ordner = await erfunden([{ id: '0001_lang', up: 'SELECT pg_sleep(1.5)', down: 'SELECT 1' }]);

    expect(await migrationenAnwenden(datenbank.neuerPool(), { ordner })).toEqual(['0001_lang']);
  });

  it('übersteht eine Zeitgrenze für untätige Sitzungen, während es auf die Sperre wartet', async () => {
    const ordner = await erfunden([{ id: '0001_eins', up: 'SELECT 1', down: 'SELECT 1' }]);
    await migrationenAnwenden(pool, { ordner });
    await pool.query(`ALTER DATABASE "${datenbank.name}" SET idle_session_timeout = 200`);
    const halter = new pg.Client({ connectionString: datenbank.url });
    await halter.connect();
    await halter.query('SET idle_session_timeout = 0');
    await halter.query('BEGIN; LOCK TABLE cockpit.migration_sperre IN EXCLUSIVE MODE');
    const wartend = eigenerPool(datenbank.url);

    const lauf = migrationenAnwenden(wartend, { ordner });
    await new Promise((weiter) => setTimeout(weiter, 800));
    await halter.query('COMMIT');
    await halter.end();

    expect(await lauf).toEqual([]);
  });

  it('wertet eine Sperrverbindung, die nicht mehr antwortet, als verlorene Sperre', async () => {
    const stelle = await abgeschnitten(() => Promise.resolve(false));
    const ordner = await erfunden([{ id: '0001_stumm', up: 'CREATE TABLE cockpit.probe_a (id int)', down: 'SELECT 1' }]);

    const lauf = migrationenAnwenden(eigenerPool(stelle.url), { ordner });

    await expect(hoechstens(lauf, HAENGT_MS)).rejects.toThrow(/0001_stumm.*Sperre ist verloren/);
    expect((await pool.query(`SELECT to_regclass('cockpit.probe_a') IS NOT NULL AS da`)).rows).toEqual([{ da: false }]);
  });

  it('hängt auch beim Zurücknehmen der ersten Migration nicht, wenn die Sperrverbindung nicht mehr antwortet', async () => {
    // Nicht `SELECT 1`: daran erkennt die Zwischenstelle die Prüfung der Sperre.
    const ordner = await erfunden([{ id: '0001_eins', up: 'SELECT 2', down: 'SELECT 2' }]);
    await migrationenAnwenden(pool, { ordner });
    const stelle = await abgeschnitten(() => Promise.resolve(false));

    const lauf = migrationZuruecknehmen(eigenerPool(stelle.url), { ordner });

    await expect(hoechstens(lauf, HAENGT_MS)).rejects.toThrow(/0001_eins.*Sperre ist verloren/);
  });

  it('meldet den Abbruch der Verbindung des Laufs als gescheiterte Migration', async () => {
    const stelle = await abgeschnitten(async (selbst) => {
      selbst.abbrechen(1);
      await new Promise((weiter) => setTimeout(weiter, 200));
      return true;
    });
    const ordner = await erfunden([{ id: '0001_weg', up: 'CREATE TABLE cockpit.probe_a (id int)', down: 'SELECT 1' }]);

    await expect(migrationenAnwenden(eigenerPool(stelle.url), { ordner })).rejects.toBeInstanceOf(MigrationFehler);
    expect((await pool.query('SELECT id FROM cockpit.schema_migrations')).rows).toEqual([]);
  });

  /** Ein Pool, dessen ruhende Verbindungen nach dem Lauf sterben dürfen. */
  it('übersteht beim Zurücknehmen einen Fehler der Verbindung, die vor der Sperre nachsieht', async () => {
    const ordner = await erfunden([{ id: '0001_eins', up: 'SELECT 1', down: 'SELECT 1' }]);
    const eigener = eigenerPool(datenbank.url);
    await migrationenAnwenden(eigener, { ordner });
    // Ein `error` ohne Zuhörer wirft; im Betrieb beendete er den Prozess.
    eigener.once('acquire', (client) => {
      const abfragen = client.query.bind(client);
      client.query = ((...argumente: Parameters<typeof abfragen>) => {
        client.query = abfragen;
        client.emit('error', new Error('Verbindung abgebrochen'));
        return abfragen(...argumente);
      }) as typeof client.query;
    });

    await expect(migrationZuruecknehmen(eigener, { ordner })).resolves.toBe('0001_eins');
  });

  function eigenerPool(url: string): pg.Pool {
    const eigener = new pg.Pool({ connectionString: url });
    eigener.on('error', () => undefined);
    aufraeumer.push(() => eigener.end());
    return eigener;
  }

  async function abgeschnitten(beimPing: Parameters<typeof zwischenstelle>[1]): Promise<Zwischenstelle> {
    const stelle = await zwischenstelle(datenbank.url, beimPing);
    aufraeumer.push(() => stelle.schliessen());
    return stelle;
  }

  async function erfunden(migrationen: Parameters<typeof migrationsOrdnerBauen>[0]): Promise<string> {
    const gebaut = await migrationsOrdnerBauen(migrationen);
    aufraeumer.push(gebaut.aufraeumen);
    return gebaut.ordner;
  }
});
