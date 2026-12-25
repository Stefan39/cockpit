/**
 * `installer-sql`, `agent-zugang` und die Rechteprüfung des Installers (COPI-261) gegen eine echte PostgreSQL. Die Ausgabe von
 * `installer-sql` läuft hier als Superuser, die psql-Variablen setzt der Test ein. Läuft nur mit `TEST_DATABASE_URL`.
 */
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { befehlLesen, cliAusfuehren } from '../src/cli/befehle.js';
import { einrichtenSql } from '../src/installer/einrichten-sql.js';
import { modulInstallieren } from '../src/installer/einspielen.js';
import { installerRechtePruefen } from '../src/installer/rollen.js';
import { leserPruefen } from '../src/module/view-zugang.js';
import { adresseAls, antragAnlegen, einrichtungAnlegen, grundMigration, KENNUNG, migration, paketBauen, registryLeeren, type Einrichtung } from './installer-hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

const url = testDatenbankUrl;

describe('installer-sql: Bedienung', () => {
  const nieVerbunden = { pool: undefined as unknown as pg.Pool, basisUrl: 'http://localhost' };

  async function laufen(argumente: string[], zusatz: { installerUrl?: string; leserUrl?: string } = {}): Promise<{ code: number; stdout: string; stderr: string }> {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const code = await cliAusfuehren(argumente, { ...nieVerbunden, ...zusatz, ausgabe: (zeile) => stdout.push(zeile), fehlerausgabe: (zeile) => stderr.push(zeile) });
    return { code, stdout: stdout.join('\n'), stderr: stderr.join('\n') };
  }

  it('liest --schema mehrfach und lehnt alles andere ab', () => {
    expect(befehlLesen(['installer-sql'])).toEqual({ befehl: 'installer-sql', schemata: [] });
    expect(befehlLesen(['installer-sql', '--schema', 'tickets', '--schema', 'kunden', '--schema', 'tickets'])).toEqual({ befehl: 'installer-sql', schemata: ['tickets', 'kunden'] });
    for (const schema of ['x_modul', 'x_agent', 'x_code', 'postgres', 'cockpit_leser', 'cockpit', 'public', 'pg_x', 'information_schema', 'Gross', "a'b", 'a'.repeat(42), '']) {
      expect(befehlLesen(['installer-sql', '--schema', schema])).toHaveProperty('fehler');
    }
    expect(befehlLesen(['module-auflisten', '--schema', 'tickets'])).toHaveProperty('fehler');
    expect(befehlLesen(['installer-sql', 'tickets'])).toHaveProperty('fehler');
  });

  it('liest agent-zugang mit genau einer Kennung', () => {
    expect(befehlLesen(['agent-zugang', 'tickets'])).toEqual({ befehl: 'agent-zugang', kennung: 'tickets' });
    for (const argumente of [['agent-zugang'], ['agent-zugang', 'a', 'b'], ['agent-zugang', 'Nicht Gültig'], ['agent-zugang', 'tickets', '--name', 'x']]) {
      expect(befehlLesen(argumente)).toHaveProperty('fehler');
    }
  });

  it('gibt nur SQL aus, ohne Datenbank, mit den Rollennamen aus den Adressen und ohne Passwort', async () => {
    const ohne = await laufen(['installer-sql', '--schema', 'tickets']);
    expect(ohne).toMatchObject({ code: 0, stderr: '' });
    expect(ohne.stdout).toContain('cockpit_installer');
    expect(ohne.stdout).toContain('cockpit_leser');
    expect(ohne.stdout).toContain(":'installer_passwort'");
    expect(ohne.stdout).toContain(":'leser_passwort'");
    expect(ohne.stdout.split('\n').every((zeile) => !zeile.startsWith('\\'))).toBe(true);

    const mit = await laufen(['installer-sql'], { installerUrl: 'postgres://eigen_installer:streng@db/x', leserUrl: 'postgres://eigen_leser:geheim@db/x' });
    expect(mit.stdout).toContain('eigen_installer');
    expect(mit.stdout).toContain('eigen_leser');
    expect(mit.stdout).not.toMatch(/streng|geheim|cockpit_installer/);
  });

  it.each([
    ['gleiche Rolle für beides', { installerUrl: 'postgres://eins:x@db/x', leserUrl: 'postgres://eins:x@db/x' }],
    ['unbrauchbarer Name', { installerUrl: 'postgres://Ein%22er:x@db/x' }],
    ['keine Adresse', { installerUrl: 'quatsch:geheim' }],
  ])('lehnt ab: %s', async (_name, zusatz) => {
    const ergebnis = await laufen(['installer-sql'], zusatz);
    expect(ergebnis).toMatchObject({ code: 1, stdout: '' });
    expect(ergebnis.stderr).not.toContain('geheim');
  });
});

describe.skipIf(!url)('Einrichtung des Installers (echte Datenbank)', () => {
  let e: Einrichtung;
  let s: string;

  beforeAll(async () => {
    e = await einrichtungAnlegen(url ?? '');
    s = e.schema;
    await e.einrichten();
  });

  beforeEach(async () => {
    await registryLeeren(e.pool);
    await e.schemaEntfernen();
  });

  afterAll(async () => {
    await registryLeeren(e.pool);
    await e.pool.query(`DROP SCHEMA IF EXISTS ${s}_nebenan CASCADE`);
    await e.pool.query(`DROP ROLE IF EXISTS ${s}_alt, ${s}_dienst, ${s}`);
    await e.abbauen();
  });

  it('legt beide Rollen mit genau ihren Rechten an und lässt sich wiederholen', async () => {
    await e.einrichten();

    const rollen = await e.pool.query('SELECT rolname, rolcanlogin, rolsuper, rolcreaterole, rolcreatedb, rolreplication, rolbypassrls FROM pg_roles WHERE rolname = ANY($1) ORDER BY 1', [[e.installerRolle, e.leserRolle]]);
    const keine = { rolcanlogin: true, rolsuper: false, rolcreatedb: false, rolreplication: false, rolbypassrls: false };
    expect(rollen.rows).toEqual([
      { rolname: e.installerRolle, ...keine, rolcreaterole: true },
      { rolname: e.leserRolle, ...keine, rolcreaterole: false },
    ]);
    expect(await installerRechtePruefen(e.zugaenge.installer)).toEqual([]);
    expect(await leserPruefen(e.leser)).toBe('ok');
    const rechte = await e.leser.query(`SELECT has_schema_privilege('cockpit', 'USAGE') AS kern, has_database_privilege(current_database(), 'CREATE') AS anlegen, has_database_privilege(current_database(), 'CONNECT') AS verbinden`);
    expect(rechte.rows).toEqual([{ kern: false, anlegen: false, verbinden: true }]);
  });

  it('nennt, was der Installer-Rolle fehlt oder zu viel ist', async () => {
    expect(await installerRechtePruefen(e.pool)).toEqual([expect.stringMatching(/Superuser/)]);
    expect(await installerRechtePruefen(e.leser)).toEqual([expect.stringMatching(/CREATEROLE/), expect.stringMatching(/CREATE/)]);
  });

  /** Der Superuser der Testdatenbank: lokal meist `postgres`, in der CI `cockpit`. */
  async function superuserLesen(): Promise<string> {
    return (await e.pool.query<{ wer: string }>('SELECT current_user::text AS wer')).rows[0]!.wer;
  }

  it('macht aus einem Superuser oder dem Eigentümer des Kerns keinen Installer', async () => {
    const superuser = await superuserLesen();
    for (const [installer, leser] of [[superuser, e.leserRolle], [e.installerRolle, superuser]] as const) {
      const client = await e.pool.connect();
      try {
        await expect(client.query(einrichtenSql({ installer, leser, schemata: [] }).replace(/:'\w+'/g, "'x'"))).rejects.toThrow(/Superuser/);
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
    }
    expect((await e.pool.query('SELECT rolsuper FROM pg_roles WHERE rolname = $1', [superuser])).rows).toEqual([{ rolsuper: true }]);
  });

  it('bricht bei einem unbekannten Schema ganz ab', async () => {
    await expect(e.einrichten([s])).rejects.toThrow(/gibt es nicht/);
    expect((await e.pool.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [e.modulRolle])).rowCount).toBe(0);
  });

  it('übergibt kein Schema, das wie eine Rolle heißt', async () => {
    await e.pool.query(`CREATE SCHEMA ${s}; CREATE ROLE ${s};`);
    try {
      await expect(e.einrichten([s])).rejects.toThrow(/heißt wie eine Datenbankrolle/);
    } finally {
      await e.pool.query(`DROP ROLE ${s}`);
    }
  });

  describe('Übernahme eines Schemas', () => {
    /** Wie die Module von heute: alles gehört dem Superuser, ein Teil einer eigenen Rolle; ein Dienst schreibt über Rechte. */
    async function bestandAnlegen(): Promise<void> {
      await e.pool.query(`DROP ROLE IF EXISTS ${s}_alt, ${s}_dienst; CREATE ROLE ${s}_alt; CREATE ROLE ${s}_dienst; CREATE ROLE ${e.agentRolle} LOGIN;`);
      await e.pool.query(`CREATE SCHEMA ${s}; GRANT USAGE ON SCHEMA ${s} TO ${s}_dienst, ${s}_alt;`);
      await e.pool.query(grundMigration(s));
      await e.pool.query(`
        CREATE TYPE ${s}.farbe AS ENUM ('rot');
        CREATE DOMAIN ${s}.kurz AS text CHECK (length(VALUE) < 9);
        CREATE TYPE ${s}.paar AS (a int, b int);
        CREATE SEQUENCE ${s}."Freie Folge";
        CREATE TABLE ${s}.mit_folge (id bigserial PRIMARY KEY, nr int GENERATED ALWAYS AS IDENTITY, f ${s}.farbe);
        CREATE TABLE ${s}.geteilt (id int) PARTITION BY RANGE (id);
        CREATE TABLE ${s}.geteilt_1 PARTITION OF ${s}.geteilt FOR VALUES FROM (0) TO (9);
        CREATE FUNCTION ${s}.heute(jetzt timestamptz DEFAULT now()) RETURNS date LANGUAGE sql STABLE AS 'SELECT jetzt::date';
        CREATE PROCEDURE ${s}.tun(a ${s}.farbe) LANGUAGE sql AS 'SELECT 1';
        CREATE AGGREGATE ${s}.summe(int) (sfunc = int4pl, stype = int);
        CREATE VIEW ${s}.alte_sicht AS SELECT id FROM ${s}.zeile;
        CREATE MATERIALIZED VIEW ${s}.stand AS SELECT 1 AS a;
        CREATE STATISTICS ${s}.zusammenhang ON id, titel FROM ${s}.zeile;
        GRANT SELECT, INSERT ON ${s}.zeile, ${s}.mit_folge TO ${s}_dienst;
        GRANT USAGE ON ALL SEQUENCES IN SCHEMA ${s} TO ${s}_dienst;
        CREATE TABLE ${s}.der_alten (id serial, t text);
        ALTER TABLE ${s}.der_alten OWNER TO ${s}_alt;`);
    }

    async function als(rolle: string, sql: string): Promise<void> {
      const client = await e.pool.connect();
      try {
        await client.query(`BEGIN; SET LOCAL ROLE ${rolle}; ${sql}; ROLLBACK;`);
      } catch (fehler) {
        await client.query('ROLLBACK');
        throw fehler;
      } finally {
        client.release();
      }
    }

    it('gibt Schema und alle Objekte der Modulrolle, vorhandene Rechte bleiben, auch die des alten Eigentümers', async () => {
      await bestandAnlegen();
      await e.pool.query(`CREATE SCHEMA IF NOT EXISTS ${s}_nebenan; CREATE TABLE IF NOT EXISTS ${s}_nebenan.t ();`);
      const vorher = async (): Promise<void> => {
        await als(`${s}_dienst`, `INSERT INTO ${s}.zeile (id, titel) VALUES ('n', 'n'); INSERT INTO ${s}.mit_folge (f) VALUES ('rot'); SELECT ${s}.heute()`);
        await als(`${s}_alt`, `INSERT INTO ${s}.der_alten (t) VALUES ('a'); DELETE FROM ${s}.der_alten`);
      };
      await vorher();

      await e.einrichten([s]);
      await e.einrichten([s]);

      const fremde = await e.pool.query(
        `SELECT relname AS name FROM pg_class WHERE relnamespace = $1::text::regnamespace AND relowner <> $2::text::regrole
         UNION ALL SELECT proname FROM pg_proc WHERE pronamespace = $1::text::regnamespace AND proowner <> $2::text::regrole
         UNION ALL SELECT typname FROM pg_type WHERE typnamespace = $1::text::regnamespace AND typowner <> $2::text::regrole
         UNION ALL SELECT stxname FROM pg_statistic_ext WHERE stxnamespace = $1::text::regnamespace AND stxowner <> $2::text::regrole
         UNION ALL SELECT nspname FROM pg_namespace WHERE nspname = $1::text AND nspowner <> $2::text::regrole`,
        [s, e.modulRolle],
      );
      expect(fremde.rows).toEqual([]);
      expect((await e.pool.query(`SELECT relowner::regrole::text AS wem FROM pg_class WHERE oid = '${s}_nebenan.t'::regclass`)).rows).toEqual([{ wem: await superuserLesen() }]);
      await vorher();
      await expect(als(`${s}_alt`, `SELECT * FROM ${s}.zeile`)).rejects.toThrow(/permission denied/);
    });

    it.each<[string, (x: string) => string, string]>([
      ['eine View, die außerhalb liest', (x) => `CREATE VIEW ${x}.sicht_aussen AS SELECT id FROM ${x}_nebenan.t;`, 'sicht_aussen'],
      ['eine Regel, die außerhalb schreibt', (x) => `CREATE RULE r AS ON INSERT TO ${x}.zeile DO ALSO INSERT INTO ${x}_nebenan.t VALUES (1);`, 'zeile'],
      ['eine Funktion mit SECURITY DEFINER', (x) => `CREATE FUNCTION ${x}.zaehlen() RETURNS bigint LANGUAGE sql SECURITY DEFINER AS 'SELECT count(*) FROM ${x}_nebenan.t';`, 'zaehlen()'],
    ])('bricht ab, bevor etwas die Rechte wechselt und danach scheitert: %s', async (_name, sql, genannt) => {
      await bestandAnlegen();
      await e.pool.query(`DROP SCHEMA IF EXISTS ${s}_nebenan CASCADE; CREATE SCHEMA ${s}_nebenan; CREATE TABLE ${s}_nebenan.t (id int); ${sql(s)}`);

      await expect(e.einrichten([s])).rejects.toThrow(genannt);

      expect((await e.pool.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [e.modulRolle])).rowCount).toBe(0);
      expect((await e.pool.query('SELECT pg_get_userbyid(nspowner) AS wem FROM pg_namespace WHERE nspname = $1', [s])).rows).toEqual([{ wem: await superuserLesen() }]);
    });

    it('eine View mit security_invoker und eine auf den Systemkatalog stören nicht', async () => {
      await bestandAnlegen();
      await e.pool.query(`CREATE SCHEMA IF NOT EXISTS ${s}_nebenan; CREATE TABLE IF NOT EXISTS ${s}_nebenan.t (id int);
        CREATE VIEW ${s}.a WITH (security_invoker = true) AS SELECT count(*) AS n FROM ${s}_nebenan.t; CREATE VIEW ${s}.b AS SELECT relname FROM pg_class;`);
      await e.einrichten([s]);
    });

    it('danach installiert der Installer das Paket darauf: nur die offene Migration läuft', async () => {
      await bestandAnlegen();
      const paket = paketBauen(s, { migrationen: ['SELECT 1/0;', migration(s, 2, `ALTER TABLE ${s}.zeile ADD COLUMN neu text;`)] });
      const antrag = await antragAnlegen(e.pool, paket);
      expect(await modulInstallieren(e.zugaenge, paket, antrag)).toMatchObject({ ok: false, grund: expect.stringContaining(`installer-sql --schema ${s}`) as string });

      await e.einrichten([s]);

      expect(await modulInstallieren(e.zugaenge, paket, antrag)).toEqual({ ok: true });
      expect((await e.pool.query(`SELECT version FROM ${s}._migration ORDER BY 1`)).rows).toEqual([{ version: 1 }, { version: 2 }]);
      expect((await e.leser.query(`SELECT titel FROM ${s}.v_modul_liste`)).rows).toEqual([{ titel: 'Erste' }]);
    });
  });

  describe('agent-zugang', () => {
    async function laufen(argumente: string[], installerUrl: string | undefined = e.installerUrl): Promise<{ code: number; stdout: string; stderr: string }> {
      const stdout: string[] = [];
      const stderr: string[] = [];
      const code = await cliAusfuehren(argumente, { pool: e.pool, basisUrl: 'http://localhost', ...(installerUrl === undefined ? {} : { installerUrl }), ausgabe: (zeile) => stdout.push(zeile), fehlerausgabe: (zeile) => stderr.push(zeile) });
      return { code, stdout: stdout.join('\n'), stderr: stderr.join('\n') };
    }

    async function installiert(manifest: Record<string, unknown> = {}): Promise<void> {
      const paket = paketBauen(s, { manifest, rechte: `GRANT USAGE ON SCHEMA ${s} TO PUBLIC;` });
      expect(await modulInstallieren(e.zugaenge, paket, await antragAnlegen(e.pool, paket))).toEqual({ ok: true });
    }

    it('setzt ein neues Passwort und zeigt es genau einmal; das alte gilt nicht mehr', async () => {
      await installiert();
      const passwortAus = (text: string): string => /Passwort[^\n]*\n\s*\n\s*(\S+)/.exec(text)?.[1] ?? '';
      const verbinden = async (passwort: string): Promise<unknown> => {
        const client = new pg.Client({ connectionString: adresseAls(url ?? '', e.agentRolle, passwort) });
        try {
          await client.connect();
          return (await client.query<{ wer: string }>('SELECT current_user AS wer')).rows[0]?.wer;
        } finally {
          await client.end();
        }
      };

      const erstes = await laufen(['agent-zugang', KENNUNG]);
      expect(erstes).toMatchObject({ code: 0, stderr: '' });
      const passwort = passwortAus(erstes.stdout);
      expect(passwort.length).toBeGreaterThan(30);
      expect(erstes.stdout.split(passwort)).toHaveLength(2);
      expect(await verbinden(passwort)).toBe(e.agentRolle);

      const zweites = await laufen(['agent-zugang', KENNUNG]);
      await expect(verbinden(passwort)).rejects.toThrow(/password/);
      expect(await verbinden(passwortAus(zweites.stdout))).toBe(e.agentRolle);
    });

    it('nur für ein installiertes Modul, dessen Manifest eine Datenbankrolle verlangt, und nur mit Installer-Zugang', async () => {
      expect(await laufen(['agent-zugang', KENNUNG])).toMatchObject({ code: 1, stdout: '', stderr: expect.stringMatching(/nicht als Paket installiert/) as string });
      await installiert({ agenten: [] });
      expect(await laufen(['agent-zugang', KENNUNG])).toMatchObject({ code: 1, stdout: '', stderr: expect.stringMatching(/datenbank: true/) as string });
      expect(await laufen(['agent-zugang', KENNUNG], '')).toMatchObject({ code: 1, stdout: '', stderr: expect.stringMatching(/COCKPIT_INSTALLER_URL/) as string });
    });
  });
});
