/**
 * Die Datenbankrolle `<schema>_code` für Modulcode (COPI-261, `src/installer/rollen.ts`) gegen eine echte PostgreSQL, mit den echten
 * Rollen. Hier läuft nur der Teil in der Datenbank, `datenbankEinspielen`, mit einem Vorhaben, dem der Test `code` mitgibt; die ganze
 * Installation prüft `installer-code-datenbank.test.ts`. Läuft nur mit `TEST_DATABASE_URL`.
 */
import { randomUUID } from 'node:crypto';
import { connect, createServer, type AddressInfo } from 'node:net';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { datenbankEinspielen, installationPruefen, STANDARD_GRENZEN } from '../src/installer/einspielen.js';
import { codeZugangErneuern, ModulRollen, modulRollenSperren, verbindenAlsErstellen } from '../src/installer/rollen.js';
import { codeModuleLaden, type CodeErgebnis, type LadeUmgebung } from '../src/module/code/laden.js';
import { zugaengeSchreiben } from '../src/module/code/verzeichnis.js';
import { adresseAls, einrichtungAnlegen, grundMigration, KENNUNG, listenView, paketBauen, registryLeeren, type Einrichtung, type PaketWunsch } from './installer-hilfen.js';
import { codeOrdnerEntfernen, codePaket, leererOrdner, mitDateien, paketAblegen } from './modul-code-hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

const url = testDatenbankUrl;

describe.skipIf(!url)('Datenbankrolle für Modulcode (echte Datenbank)', () => {
  let e: Einrichtung;
  let s: string;
  let rechte: string;

  beforeAll(async () => {
    e = await einrichtungAnlegen(url ?? '');
    s = e.schema;
    rechte = `GRANT USAGE ON SCHEMA ${s} TO ${e.codeRolle}; GRANT SELECT, INSERT ON ${s}.zeile TO ${e.codeRolle};`;
    await e.einrichten();
  });

  beforeEach(async () => {
    await registryLeeren(e.pool);
    await e.pool.query(`DROP SCHEMA IF EXISTS ${s}_zwei CASCADE`);
    await e.schemaEntfernen();
  });

  afterAll(async () => {
    await e.pool.query(`DROP SCHEMA IF EXISTS ${s}_zwei CASCADE`);
    await e.abbauen();
  });

  /** Wie die Installation, ohne den Code umzuschalten. */
  async function einspielen(wunsch: PaketWunsch = {}, mitCode = true): Promise<void> {
    const paket = paketBauen(s, { rechte, ...wunsch });
    const vorhaben = await installationPruefen(e.pool, paket);
    if (!vorhaben.ok) {
      throw new Error(vorhaben.grund);
    }
    const inhalt = mitCode ? { ...vorhaben.inhalt, code: { signatur: 'keine' as const } } : vorhaben.inhalt;
    await datenbankEinspielen(e.zugaenge, paket, { ...vorhaben, inhalt }, STANDARD_GRENZEN);
  }

  const rollen = (): ModulRollen => new ModulRollen(e.zugaenge.installer, s, e.leserRolle, false, true);

  async function codeRolle(): Promise<unknown> {
    const ergebnis = await e.pool.query('SELECT rolcanlogin, rolpassword IS NOT NULL AS passwort FROM pg_authid WHERE rolname = $1', [e.codeRolle]);
    return ergebnis.rows[0];
  }

  async function alsCode<T>(passwort: string, arbeit: (client: pg.Client) => Promise<T>): Promise<T> {
    const client = new pg.Client({ connectionString: adresseAls(url ?? '', e.codeRolle, passwort) });
    await client.connect();
    try {
      return await arbeit(client);
    } finally {
      await client.end();
    }
  }

  const wer = (passwort: string): Promise<unknown> => alsCode(passwort, async (client) => (await client.query<{ wer: string }>('SELECT current_user AS wer')).rows[0]?.wer);

  it('legt die Rolle ohne Anmeldung an, und nur für ein Modul mit code', async () => {
    await einspielen({ rechte: 'SELECT 1;' }, false);
    expect(await codeRolle()).toBeUndefined();

    await einspielen();

    expect(await codeRolle()).toEqual({ rolcanlogin: false, passwort: false });
  });

  it('die Rolle liest und schreibt, was rechte.sql freigibt, und kommt an nichts sonst', async () => {
    await einspielen();
    await e.pool.query(`CREATE SCHEMA ${s}_zwei; CREATE TABLE ${s}_zwei.zeile (id text);`);

    const { rolle, passwort } = await codeZugangErneuern(e.zugaenge.installer, s);

    expect(rolle).toBe(e.codeRolle);
    await alsCode(passwort, async (client) => {
      await client.query(`INSERT INTO ${s}.zeile (id, titel) VALUES ('c', 'Vom Code')`);
      expect((await client.query(`SELECT titel FROM ${s}.zeile ORDER BY id`)).rows).toEqual([{ titel: 'Vom Code' }, { titel: 'Erste' }]);
      for (const sql of [`CREATE TABLE ${s}.eigen (a int)`, 'SELECT * FROM cockpit.modul', `SELECT * FROM ${s}_zwei.zeile`]) {
        await expect(client.query(sql)).rejects.toThrow(/permission denied/);
      }
      await expect(client.query(`ALTER TABLE ${s}.zeile ADD COLUMN neu text`)).rejects.toThrow(/must be owner/);
    });
  });

  it('ein neues Passwort ersetzt das alte', async () => {
    await einspielen();
    const erstes = (await codeZugangErneuern(e.zugaenge.installer, s)).passwort;
    expect(await wer(erstes)).toBe(e.codeRolle);

    const zweites = (await codeZugangErneuern(e.zugaenge.installer, s)).passwort;

    await expect(wer(erstes)).rejects.toThrow(/password/);
    expect(await wer(zweites)).toBe(e.codeRolle);
  });

  it('Update und Sperren der Modulrollen lassen Anmeldung und Passwort der laufenden Rolle stehen', async () => {
    await einspielen();
    const { passwort } = await codeZugangErneuern(e.zugaenge.installer, s);

    await alsCode(passwort, async (client) => {
      await einspielen({ version: '1.1.0' });
      await modulRollenSperren(e.zugaenge.installer);

      expect((await client.query(`SELECT titel FROM ${s}.zeile`)).rows).toEqual([{ titel: 'Erste' }]);
    });
    expect(await wer(passwort)).toBe(e.codeRolle);
  });

  it('erneuerter Zugang beginnt ohne die Einstellungen, die die Rolle sich selbst gab', async () => {
    await einspielen();
    const { passwort } = await codeZugangErneuern(e.zugaenge.installer, s);
    const datenbank = (await e.pool.query<{ name: string }>('SELECT current_database() AS name')).rows[0]?.name ?? '';
    await alsCode(passwort, async (client) => {
      await client.query(`ALTER ROLE ${e.codeRolle} SET search_path = ${s}; ALTER ROLE ${e.codeRolle} IN DATABASE "${datenbank}" SET statement_timeout = 1;`);
    });

    await codeZugangErneuern(e.zugaenge.installer, s);

    const einstellungen = await e.pool.query('SELECT 1 FROM pg_db_role_setting d JOIN pg_roles r ON r.oid = d.setrole WHERE r.rolname = $1', [e.codeRolle]);
    expect(einstellungen.rowCount).toBe(0);
  });

  it('ein gescheitertes Update lässt keine Rechte zurück, die die bisherige Version aufhalten', async () => {
    await einspielen();
    const { passwort } = await codeZugangErneuern(e.zugaenge.installer, s);
    const zuViel = `${rechte} GRANT CREATE ON SCHEMA ${s} TO ${e.codeRolle}; GRANT TRIGGER ON ${s}.zeile TO ${e.codeRolle};`;
    await expect(einspielen({ version: '1.1.0', rechte: zuViel })).rejects.toThrow(/darf zu viel/);

    await alsCode(passwort, async (client) => {
      await einspielen();

      expect((await client.query(`SELECT titel FROM ${s}.zeile`)).rows).toEqual([{ titel: 'Erste' }]);
    });
  });

  it('eine Tabelle, die der Modulrolle nicht gehört, hält das Zurücknehmen der Rechte nicht auf', async () => {
    await einspielen();
    // Wie die Tabelle einer Erweiterung: sie gehört dem Superuser, und die Modulrolle hat kein Recht an ihr.
    await e.pool.query(`CREATE TABLE ${s}.fremd (a int); ALTER EXTENSION plpgsql ADD TABLE ${s}.fremd; ALTER EXTENSION plpgsql ADD TYPE ${s}.fremd`);
    try {
      // Die Migration danach ist erreicht; sie bricht ab, damit nur dieser Schritt geprüft ist.
      await expect(einspielen({ version: '1.1.0', migrationen: [grundMigration(s), 'SELECT 1/0;'] })).rejects.toThrow(/0002_schritt\.sql: division by zero/);
    } finally {
      await e.pool.query(`ALTER EXTENSION plpgsql DROP TYPE ${s}.fremd; ALTER EXTENSION plpgsql DROP TABLE ${s}.fremd; DROP TABLE ${s}.fremd`);
    }
  });

  it.each<[string, () => PaketWunsch, RegExp]>([
    ['rechte.sql gibt ihr mit GRANT ALL auch TRIGGER', () => ({ rechte: `${rechte} GRANT ALL ON ALL TABLES IN SCHEMA ${s} TO ${e.codeRolle};` }), /sie hat TRIGGER auf .*zeile/],
    ['rechte.sql macht sie zum Mitglied der Modulrolle', () => ({ rechte: `${rechte} GRANT ${e.modulRolle} TO ${e.codeRolle};` }), /rechte\.sql/],
    ['rechte.sql lässt sie im Schema anlegen', () => ({ rechte: `${rechte} GRANT CREATE ON SCHEMA ${s} TO ${e.codeRolle};` }), /darf im Schema .* anlegen/],
  ])('die Installation scheitert: %s', async (_name, wunsch, grund) => {
    await expect(einspielen(wunsch())).rejects.toThrow(grund);
  });

  it('erst eine View-Datei lässt sie anlegen: nach dem COMMIT liest niemand mehr aus dem Schema, die Modulrolle ist zu', async () => {
    const views = { v_modul_liste: `${listenView(s)} GRANT CREATE ON SCHEMA ${s} TO ${e.codeRolle};` };

    await expect(einspielen({ views })).rejects.toThrow(/darf im Schema .* anlegen/);

    const leser = await e.pool.query('SELECT has_schema_privilege($1, $2, $3) AS darf', [e.leserRolle, s, 'USAGE']);
    expect(leser.rows).toEqual([{ darf: false }]);
    const modul = await e.pool.query('SELECT rolcanlogin, rolpassword FROM pg_authid WHERE rolname = $1', [e.modulRolle]);
    expect(modul.rows).toEqual([{ rolcanlogin: false, rolpassword: null }]);
  });

  it.each<[string, () => string, () => string, RegExp]>([
    ['Mitglied der Modulrolle', () => `GRANT ${e.modulRolle} TO ${e.codeRolle}`, () => `REVOKE ${e.modulRolle} FROM ${e.codeRolle}`, /Mitglied einer anderen Rolle/],
    ['Eigentum', () => `ALTER TABLE ${s}.zeile OWNER TO ${e.codeRolle}`, () => `ALTER TABLE ${s}.zeile OWNER TO ${e.modulRolle}`, /ihr gehören Objekte \(.*\.zeile/],
    ['TRIGGER auf einer Tabelle', () => `GRANT TRIGGER ON ${s}.zeile TO ${e.codeRolle}`, () => `REVOKE TRIGGER ON ${s}.zeile FROM ${e.codeRolle}`, /sie hat TRIGGER auf .*\.zeile/],
    [
      'eine Tabelle, die PUBLIC lesen darf',
      () => `CREATE SCHEMA ${s}_zwei; CREATE TABLE ${s}_zwei.offen (a int); GRANT USAGE ON SCHEMA ${s}_zwei TO PUBLIC; GRANT SELECT ON ${s}_zwei.offen TO PUBLIC`,
      () => `DROP SCHEMA ${s}_zwei CASCADE`,
      /_zwei\.offen/,
    ],
  ])('die Prüfung findet: %s', async (_name, herbeifuehren, zuruecknehmen, grund) => {
    await einspielen();
    await expect(rollen().codeRechtePruefen()).resolves.toBeUndefined();
    await e.pool.query(herbeifuehren());
    try {
      await expect(rollen().codeRechtePruefen()).rejects.toThrow(grund);
    } finally {
      await e.pool.query(zuruecknehmen());
    }
  });

  describe('Modulcode läuft nie mit einer anderen Rolle', () => {
    async function laden(databaseUrl: string, passwort?: string, zusatz: Partial<LadeUmgebung> = {}): Promise<CodeErgebnis> {
      const { rolle, passwort: echt } = await codeZugangErneuern(e.zugaenge.installer, s);
      const ordner = leererOrdner();
      await zugaengeSchreiben(ordner, new Map([[KENNUNG, { rolle, passwort: passwort ?? echt }]]));
      const paket = mitDateien(codePaket({ schema: s }), { 'code/index.mjs': "export default { routen: [{ methode: 'GET', pfad: '/', bearbeiten: async () => ({ art: 'nicht-gefunden' }) }] };" });
      const stand = { nummer: randomUUID(), module: [paketAblegen(ordner, paket)] };
      return codeModuleLaden(ordner, stand, { databaseUrl, fremderCode: ['beispiel/modul'], kern: '2.10.0', ...zusatz });
    }

    /** Rolle und Passwort des Kerns als Parameter: der Treiber zieht sie der Angabe davor vor. */
    const alsKern = (): string => {
      const { username, password } = new URL(url ?? '');
      return `${url ?? ''}?user=${username}&password=${password}`;
    };

    /** Die Datenbank meldet jede Verbindung als Leserolle. */
    async function alsLeser<T>(arbeit: (databaseUrl: string) => Promise<T>): Promise<T> {
      await e.pool.query(`GRANT ${e.leserRolle} TO ${e.codeRolle}`);
      return arbeit(`${url ?? ''}?options=${encodeURIComponent(`-c role=${e.leserRolle}`)}`).finally(() => e.pool.query(`REVOKE ${e.leserRolle} FROM ${e.codeRolle}`));
    }

    beforeEach(async () => {
      await einspielen();
    });

    afterEach(codeOrdnerEntfernen);

    it('auch wenn DATABASE_URL Rolle und Passwort als Parameter nennt', async () => {
      const { geladen, gescheitert } = await laden(alsKern());
      try {
        expect(gescheitert).toEqual([]);
        expect((await geladen[0]?.pool!.query('SELECT session_user AS sitzung, current_user AS wer'))?.rows).toEqual([{ sitzung: e.codeRolle, wer: e.codeRolle }]);
      } finally {
        await geladen[0]?.pool!.end();
      }

      expect(await laden(alsKern(), 'falsch')).toMatchObject({ geladen: [], gescheitert: [{ kennung: KENNUNG, anmeldungAbgelehnt: true }] });
    });

    it('meldet die Datenbank eine andere Rolle, lädt es nicht, und ein neues Passwort gälte nicht als Abhilfe', async () => {
      const ergebnis = await alsLeser((databaseUrl) => laden(databaseUrl));

      expect(ergebnis.geladen).toEqual([]);
      expect(ergebnis.gescheitert).toEqual([{ kennung: KENNUNG, grund: `Die Datenbank meldet das Modul nicht als Rolle ${e.codeRolle} an. Prüfen Sie DATABASE_URL.` }]);
    });

    it('auch nicht, wenn die Datenbank beim Laden nicht erreichbar war: jede neue Verbindung des Pools wird geprüft', async () => {
      await alsLeser(async (databaseUrl) => {
        const { geladen } = await laden(databaseUrl, undefined, { anmelden: () => Promise.reject(new Error('nicht erreichbar')) });
        const pool = geladen[0]?.pool;
        try {
          for (let mal = 0; mal < 4; mal += 1) {
            await expect(pool?.query('SELECT 1')).rejects.toThrow(`nicht als Rolle ${e.codeRolle} an`);
          }
          await expect(pool?.connect()).rejects.toThrow(`nicht als Rolle ${e.codeRolle} an`);
          expect(pool?.totalCount).toBe(0);
        } finally {
          await pool?.end();
        }
      });
    });

    it('bricht die Verbindung zwischen Anmeldung und Prüfung ab, gilt die Datenbank als nicht erreichbar, und das Modul lädt', async () => {
      const ziel = new URL(url ?? '');
      const { hostname, port } = ziel;
      let abgebrochen = 0;
      const weiche = createServer((von) => {
        const nach = connect(Number(port || 5432), hostname);
        von.on('data', (daten) => {
          if (daten.includes('session_user')) {
            abgebrochen += 1;
            von.destroy();
            nach.destroy();
          } else {
            nach.write(daten);
          }
        });
        nach.pipe(von);
        von.on('error', () => undefined);
        nach.on('error', () => undefined);
      });
      await new Promise<void>((los) => weiche.listen(0, '127.0.0.1', los));
      ziel.hostname = '127.0.0.1';
      ziel.port = String((weiche.address() as AddressInfo).port);
      try {
        const { geladen, gescheitert } = await laden(ziel.toString());
        expect([geladen.length, gescheitert, abgebrochen]).toEqual([1, [], 1]);

        // Auch im Pool ist das ein Fehler der einen Abfrage, nicht das Ende des Prozesses.
        await expect(geladen[0]?.pool!.query('SELECT 1')).rejects.toThrow();
        expect([geladen[0]?.pool!.totalCount, abgebrochen]).toEqual([0, 2]);
        await geladen[0]?.pool!.end();
      } finally {
        weiche.close();
      }
    });

    it('und der Installer meldet sich als Modulrolle an, auch wenn seine Adresse eine andere nennt', async () => {
      const passwort = await rollen().oeffnen();
      const { username, password } = new URL(e.installerUrl);
      const client = await verbindenAlsErstellen(`${e.installerUrl}?user=${username}&password=${password}`)(e.modulRolle, passwort);
      try {
        expect((await client.query('SELECT session_user AS wer')).rows).toEqual([{ wer: e.modulRolle }]);
      } finally {
        await client.end();
        await rollen().sperren();
      }
    });
  });

  it('temporäre Tabellen des laufenden Codes halten ein Update nicht auf', async () => {
    await einspielen();
    const { passwort } = await codeZugangErneuern(e.zugaenge.installer, s);

    await alsCode(passwort, async (client) => {
      await client.query('CREATE TEMPORARY TABLE zwischen (a int)');

      await expect(einspielen({ version: '1.1.0' })).resolves.toBeUndefined();
    });
  });

  it('übernimmt eine vorhandene Rolle erst, wenn installer-sql sie dem Installer gegeben hat, und lässt ihre Anmeldung', async () => {
    await e.pool.query(`CREATE ROLE ${e.codeRolle} LOGIN; CREATE SCHEMA ${s};`);
    await expect(rollen().anlegen()).rejects.toThrow(new RegExp(`${e.codeRolle}.*gehört nicht dem Installer`));

    await e.einrichten([s]);
    await rollen().anlegen();

    expect(await codeRolle()).toEqual({ rolcanlogin: true, passwort: false });
  });

  it('ohne Rolle gibt es keinen Zugang', async () => {
    await expect(codeZugangErneuern(e.zugaenge.installer, s)).rejects.toThrow(/gibt es nicht/);
  });
});
