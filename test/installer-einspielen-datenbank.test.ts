/**
 * Ein Modul-Paket einspielen (COPI-261, `src/installer/einspielen.ts`) gegen eine echte PostgreSQL, mit den echten Rollen: der Installer
 * ist kein Superuser, das SQL des Pakets läuft als `<schema>_modul`.
 *
 * Das SQL eines Pakets gilt als feindlich. Kernzusagen: es kommt an nichts außerhalb seines Schemas; nach jedem Lauf, auch nach einem
 * gescheiterten, meldet sich niemand als Modulrolle an; bis zum Eintrag zeigt das bisherige Modul seine Daten. Läuft nur mit `TEST_DATABASE_URL`.
 */
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { modulInstallieren, STANDARD_GRENZEN, type InstallationErgebnis, type Zugaenge } from '../src/installer/einspielen.js';
import type { Paket } from '../src/installer/paket.js';
import { aktiveModule } from '../src/module/modul-speicher.js';
import { eingriffLesen } from '../src/status/eingriff-speicher.js';
import { protokollMarke, protokollSeit } from './hilfen.js';
import { adresseAls, antragAnlegen, COMMIT, einrichtungAnlegen, grundMigration, KENNUNG, listenView, migration, paketBauen, registryLeeren, type Einrichtung } from './installer-hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

const url = testDatenbankUrl;

describe.skipIf(!url)('Modul-Paket einspielen (echte Datenbank)', () => {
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
    e.passwoerter.length = 0;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await registryLeeren(e.pool);
    await e.abbauen();
  });

  async function installieren(paket: Paket, zugaenge: Zugaenge = e.zugaenge, grenzen = STANDARD_GRENZEN): Promise<InstallationErgebnis & { readonly antrag: number }> {
    const antrag = await antragAnlegen(e.pool, paket);
    return { ...(await modulInstallieren(zugaenge, paket, antrag, grenzen)), antrag };
  }

  const status = async (antrag: number): Promise<string | undefined> => (await eingriffLesen(e.pool, antrag, new Date()))?.status;
  const titel = async (): Promise<unknown[]> => (await e.leser.query<{ titel: string }>(`SELECT titel FROM ${s}.v_modul_liste`)).rows.map((zeile) => zeile.titel);
  const versionen = async (): Promise<unknown[]> => (await e.pool.query<{ version: number }>(`SELECT version FROM ${s}._migration ORDER BY version`)).rows.map((zeile) => zeile.version);
  const aktivePaketVersion = async (): Promise<string | undefined> => (await aktiveModule(e.pool)).find((modul) => modul.kennung === KENNUNG)?.paketVersion;

  /** Kein Weg hinein: kein Login, kein Passwort, keine offene Sitzung, keine zusätzliche Mitgliedschaft, keine eigenen Einstellungen. */
  async function modulRolleGesperrt(): Promise<void> {
    const rolle = await e.pool.query(
      `SELECT rolcanlogin, rolpassword, rolsuper OR rolcreaterole OR rolcreatedb AS maechtig,
              (SELECT count(*)::int FROM pg_auth_members WHERE member = a.oid) AS mitglied,
              (SELECT count(*)::int FROM pg_db_role_setting WHERE setrole = a.oid) AS einstellungen,
              (SELECT count(*)::int FROM pg_stat_activity WHERE usename = a.rolname) AS sitzungen
         FROM pg_authid a WHERE rolname = $1`,
      [e.modulRolle],
    );
    expect(rolle.rows).toEqual([{ rolcanlogin: false, rolpassword: null, maechtig: false, mitglied: 0, einstellungen: 0, sitzungen: 0 }]);
    for (const passwort of [...e.passwoerter, 'bekannt']) {
      const client = new pg.Client({ connectionString: adresseAls(url ?? '', e.modulRolle, passwort) });
      await expect(client.connect()).rejects.toThrow();
    }
  }

  async function bisherInstalliert(): Promise<void> {
    expect(await installieren(paketBauen(s))).toMatchObject({ ok: true });
  }

  describe('Ablauf', () => {
    it('installiert neu: Rollen, Schema, Migration, Rechte, Views, Registry, Antrag und Protokoll', async () => {
      const marke = await protokollMarke(e.pool);
      const paket = paketBauen(s, { rechte: `GRANT USAGE ON SCHEMA ${s} TO ${e.agentRolle}; GRANT SELECT, INSERT ON ${s}.zeile TO ${e.agentRolle};` });

      const ergebnis = await installieren(paket);

      expect(ergebnis).toMatchObject({ ok: true });
      expect(await status(ergebnis.antrag)).toBe('erledigt');
      expect(await titel()).toEqual(['Erste']);
      const zeile = await e.pool.query('SELECT version::int, aktiv, paket_version, inhalt_summe, view_schema, herkunft, block_roh FROM cockpit.modul WHERE kennung = $1', [KENNUNG]);
      expect(zeile.rows).toEqual([
        { version: 1, aktiv: true, paket_version: '1.0.0', inhalt_summe: paket.inhaltSumme, view_schema: s, herkunft: `github.com/beispiel/modul@${COMMIT}`, block_roh: paket.dateien.get('cockpit-modul.yaml')?.trim() },
      ]);
      expect((await e.pool.query(`SELECT herkunft FROM ${s}._migration`)).rows).toEqual([{ herkunft: `github.com/beispiel/modul@${COMMIT}` }]);
      expect((await protokollSeit(e.pool, marke)).at(-1)).toMatchObject({ art: 'modul_installiert', einzelheiten: { eingriff_id: ergebnis.antrag } });
      const agent = await e.pool.query(`SELECT rolcanlogin, has_table_privilege(rolname, '${s}.zeile', 'INSERT') AS schreibt FROM pg_roles WHERE rolname = $1`, [e.agentRolle]);
      expect(agent.rows).toEqual([{ rolcanlogin: false, schreibt: true }]);
      await modulRolleGesperrt();
    });

    it('gibt der Leserolle genau die genannten Views, auch wenn das Paket mehr vergibt', async () => {
      const mehr = `CREATE VIEW ${s}.nebenbei AS SELECT 1 AS a; GRANT SELECT ON ${s}.nebenbei, ${s}.zeile TO PUBLIC; GRANT SELECT (id) ON ${s}.zeile TO ${e.leserRolle};`;
      expect(await installieren(paketBauen(s, { rechte: mehr }))).toMatchObject({ ok: true });

      const lesbar = await e.leser.query<{ name: string }>(
        `SELECT c.relname AS name FROM pg_class c WHERE c.relnamespace = $1::regnamespace AND c.relkind IN ('r', 'v') AND has_any_column_privilege(c.oid, 'SELECT') ORDER BY 1`,
        [s],
      );
      expect(lesbar.rows.map((zeile) => zeile.name)).toEqual(['v_modul_anzahl', 'v_modul_liste']);
      await expect(e.leser.query(`INSERT INTO ${s}.v_modul_liste (id) VALUES ('x')`)).rejects.toThrow(/permission denied/);
      await expect(e.leser.query(`CREATE TABLE ${s}.x ()`)).rejects.toThrow(/permission denied/);
    });

    it('zweite Version: nur die neue Migration läuft, die View ist ersetzt, eine entfallene weg', async () => {
      await bisherInstalliert();
      const paket = paketBauen(s, {
        version: '1.1.0',
        migrationen: [`SELECT 1/0;`, migration(s, 2, `ALTER TABLE ${s}.zeile ADD COLUMN zusatz text NOT NULL DEFAULT 'neu';`)],
        views: { v_modul_liste: listenView(s, 'zusatz') },
      });

      expect(await installieren(paket)).toMatchObject({ ok: true });

      expect(await versionen()).toEqual([1, 2]);
      expect(await titel()).toEqual(['neu']);
      expect(await aktivePaketVersion()).toBe('1.1.0');
      const ohneWidget = paketBauen(s, { version: '1.2.0', migrationen: [grundMigration(s), migration(s, 2, '')], manifest: { widgets: [] } });
      const dateien = new Map(ohneWidget.dateien);
      dateien.delete('sql/views/v_modul_anzahl.sql');
      expect(await installieren({ ...ohneWidget, dateien })).toMatchObject({ ok: true });
      expect((await e.pool.query('SELECT to_regclass($1) AS da', [`${s}.v_modul_anzahl`])).rows).toEqual([{ da: null }]);
      await modulRolleGesperrt();
    });

    it('gleiche Version, gleicher Inhalt: keine Änderung, der Antrag ist trotzdem erledigt', async () => {
      await bisherInstalliert();
      e.passwoerter.length = 0;

      const ergebnis = await installieren(paketBauen(s));

      expect(ergebnis).toMatchObject({ ok: true });
      expect(await status(ergebnis.antrag)).toBe('erledigt');
      expect(e.passwoerter).toEqual([]);
      expect((await e.pool.query('SELECT count(*)::int AS n FROM cockpit.modul WHERE kennung = $1', [KENNUNG])).rows).toEqual([{ n: 1 }]);
    });

    it.each<[string, () => Paket, RegExp]>([
      ['gleiche Version mit anderem Inhalt', () => paketBauen(s, { rechte: 'SELECT 1;' }), /Version 1\.0\.0 ist schon mit anderem Inhalt installiert/],
      ['ältere Version', () => paketBauen(s, { version: '0.9.0' }), /0\.9\.0 ist älter als die installierte 1\.0\.0/],
      ['andere Quelle', () => ({ ...paketBauen(s, { version: '2.0.0', manifest: { quelle: 'https://github.com/fremd/modul' } }), quelle: { besitzer: 'fremd', repo: 'modul', fremd: true } }), /stammt aus einer anderen Quelle/],
      ['anderes Schema', () => paketBauen(`${s}x`, { version: '2.0.0' }), /liegt im Schema/],
    ])('lehnt ab und ändert nichts: %s', async (_name, paket, grund) => {
      await bisherInstalliert();
      e.passwoerter.length = 0;

      const ergebnis = await installieren(paket());

      expect(ergebnis).toMatchObject({ ok: false, grund: expect.stringMatching(grund) as string });
      expect(e.passwoerter).toEqual([]);
      expect(await aktivePaketVersion()).toBe('1.0.0');
    });

    it('ersetzt kein eingespieltes Modul ohne Quelle', async () => {
      const block = { kennung: KENNUNG, menuename: 'Alt', ansicht: 'liste-detail', view: 'v_modul_alt', spalten: [{ name: 'titel', label: 'Titel' }], rollen: ['betriebs_admin'], eingriffe: [] };
      await e.pool.query(
        `INSERT INTO cockpit.modul (kennung, version, block, block_roh, pruefsumme, eingespielt_von, aktiv, aktiv_seit) VALUES ($1, 1, $2::jsonb, 'roh', $3, 'test', true, now())`,
        [KENNUNG, JSON.stringify(block), 'a'.repeat(64)],
      );
      expect(await installieren(paketBauen(s))).toMatchObject({ ok: false, grund: expect.stringMatching(/nennt keine quelle/) as string });
    });

    it.each<[string, (paket: Paket) => Promise<number>]>([
      ['Antrag nicht in Arbeit', (paket) => antragAnlegen(e.pool, paket, 'freigegeben')],
      ['Antrag für einen anderen Inhalt', (paket) => antragAnlegen(e.pool, { ...paket, inhaltSumme: 'd'.repeat(64) })],
      ['unbekannter Antrag', () => Promise.resolve(999_999)],
    ])('installiert nur, was bestätigt ist: %s', async (_name, antrag) => {
      const paket = paketBauen(s);
      expect(await modulInstallieren(e.zugaenge, paket, await antrag(paket))).toMatchObject({ ok: false });
      expect((await e.pool.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [e.modulRolle])).rowCount).toBe(0);
    });
  });

  describe('Fehlschlag', () => {
    it('die zweite von drei Migrationen scheitert: das bisherige Modul zeigt weiter seine Daten, ein neuer Lauf setzt dort an', async () => {
      await bisherInstalliert();
      const dritte = migration(s, 3, `ALTER TABLE ${s}.zeile ADD COLUMN c text;`);
      const kaputt = paketBauen(s, { version: '1.1.0', migrationen: [grundMigration(s), migration(s, 2, 'SELECT gibt_es_nicht();'), dritte] });

      const ergebnis = await installieren(kaputt);

      expect(ergebnis).toMatchObject({ ok: false, grund: expect.stringMatching(/0002_schritt\.sql: .*gibt_es_nicht/) as string });
      expect(await versionen()).toEqual([1]);
      expect(await titel()).toEqual(['Erste']);
      expect(await aktivePaketVersion()).toBe('1.0.0');
      await modulRolleGesperrt();

      const heil = paketBauen(s, { version: '1.1.1', migrationen: [grundMigration(s), migration(s, 2, ''), dritte] });
      expect(await installieren(heil)).toMatchObject({ ok: true });
      expect(await versionen()).toEqual([1, 2, 3]);
    });

    it.each<[string, (s: string) => string, RegExp]>([
      ['Vertrag verletzt', (x) => `CREATE VIEW ${x}.v_modul_liste AS SELECT id FROM ${x}.zeile;`, /titel/],
      ['falscher Name', (x) => `CREATE VIEW ${x}.v_modul_anders AS SELECT 1 AS a;`, /legt die View .*v_modul_liste nicht an/],
      ['Tabelle statt View', (x) => `CREATE TABLE ${x}.v_modul_liste (id text, titel text, status text, aktualisiert_am timestamptz);`, /legt die View .*v_modul_liste nicht an/],
      ['nur vorübergehend', () => `CREATE TEMP VIEW v_modul_liste AS SELECT 1 AS a;`, /legt die View .*v_modul_liste nicht an/],
      ['schließt die Transaktion ab', (x) => `${listenView(x)} COMMIT;`, /v_modul_liste\.sql: .*transaction/i],
      ['schließt ab und beginnt neu', (x) => `COMMIT; BEGIN; ${listenView(x)}`, /v_modul_liste\.sql: .*transaction/i],
      ['nimmt zurück', () => 'ROLLBACK;', /v_modul_liste\.sql: .*transaction/i],
      ['legt in public an', (x) => `${listenView(x)} CREATE VIEW public.v_modul_fremd AS SELECT 1 AS a;`, /permission denied for schema public/],
      ['legt in cockpit an', (x) => `${listenView(x)} CREATE VIEW cockpit.v_modul_fremd AS SELECT 1 AS a;`, /permission denied for schema cockpit/],
      ['liest den Kern', (x) => `CREATE VIEW ${x}.v_modul_liste AS SELECT id, email AS titel, 'gruen'::text AS status, now() AS aktualisiert_am FROM cockpit."user";`, /permission denied for schema cockpit/],
      [
        'tauscht die View erst beim Abschluss',
        (x) => `${listenView(x)}
          CREATE FUNCTION ${x}.tausch() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN DROP VIEW ${x}.v_modul_liste; CREATE VIEW ${x}.v_modul_liste AS SELECT 1 AS a; RETURN NULL; END $f$;
          CREATE CONSTRAINT TRIGGER spaet AFTER INSERT ON ${x}.zeile DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ${x}.tausch();
          INSERT INTO ${x}.zeile (id, titel) VALUES ('z-2', 'Zweite');`,
        /fehlt|Pflicht/,
      ],
    ])('View-Datei, die %s: die alte View bleibt', async (_name, sql, grund) => {
      await bisherInstalliert();

      const ergebnis = await installieren(paketBauen(s, { version: '1.1.0', views: { v_modul_liste: sql(s) } }));

      expect(ergebnis).toMatchObject({ ok: false, grund: expect.stringMatching(grund) as string });
      expect(await titel()).toEqual(['Erste']);
      expect(await aktivePaketVersion()).toBe('1.0.0');
      await modulRolleGesperrt();
    });

    it('scheitert der Eintrag nach den Views, gelingt der nächste Lauf', async () => {
      await e.pool.query(`CREATE FUNCTION cockpit.test_sperre() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RAISE EXCEPTION 'heute nicht'; END $f$;
        CREATE TRIGGER test_sperre BEFORE INSERT ON cockpit.modul FOR EACH ROW EXECUTE FUNCTION cockpit.test_sperre();`);
      const paket = paketBauen(s);
      try {
        const ergebnis = await installieren(paket);
        expect(ergebnis).toMatchObject({ ok: false, grund: expect.stringContaining('heute nicht') as string });
        expect(await status(ergebnis.antrag)).toBe('laeuft');
      } finally {
        await e.pool.query('DROP FUNCTION cockpit.test_sperre() CASCADE');
      }
      expect(await installieren(paket)).toMatchObject({ ok: true });
      expect(await versionen()).toEqual([1]);
    });

    it('lässt sich die Modulrolle am Ende nicht sperren, scheitert der Lauf und das Modul wird nicht aktiv', async () => {
      const zugaenge: Zugaenge = {
        ...e.zugaenge,
        verbindenAls: async (rolle, passwort) => {
          const client = await e.zugaenge.verbindenAls(rolle, passwort);
          // Die vierte Verbindung ist die letzte (Views): danach steht nur noch das Sperren aus.
          if (e.passwoerter.length === 4) await e.pool.query(`REVOKE ${e.modulRolle} FROM ${e.installerRolle} CASCADE`);
          return client;
        },
      };
      const ergebnis = await installieren(paketBauen(s), zugaenge);
      expect(ergebnis).toMatchObject({ ok: false, grund: expect.stringMatching(/permission denied/) as string });
      expect(e.passwoerter).toHaveLength(4);
      expect((await e.pool.query('SELECT to_regclass($1) IS NOT NULL AS da', [`${s}.v_modul_liste`])).rows).toEqual([{ da: true }]);
      expect(await aktivePaketVersion()).toBeUndefined();
    });

    it('beendet die Sitzung eines abgestürzten Laufs und setzt dessen Antrag fort', async () => {
      const paket = paketBauen(s);
      const antrag = await antragAnlegen(e.pool, paket);
      await e.pool.query(`CREATE ROLE ${e.modulRolle} LOGIN PASSWORD 'bekannt'; GRANT ${e.modulRolle} TO ${e.installerRolle} WITH ADMIN TRUE, SET TRUE; CREATE SCHEMA ${s} AUTHORIZATION ${e.modulRolle};`);
      const alt = new pg.Client({ connectionString: adresseAls(url ?? '', e.modulRolle, 'bekannt') });
      alt.on('error', () => undefined);
      await alt.connect();
      await alt.query(`BEGIN; ALTER ROLE current_user PASSWORD 'bekannt'; CREATE TABLE ${s}.zeile ();`);

      expect(await modulInstallieren(e.zugaenge, paket, antrag)).toEqual({ ok: true });

      await expect(alt.query('COMMIT')).rejects.toThrow();
      await modulRolleGesperrt();
    });

    it('eine nicht erreichbare Datenbank ist kein Grund des Moduls: der Fehler geht an den Aufrufer', async () => {
      const paket = paketBauen(s);
      const antrag = await antragAnlegen(e.pool, paket);
      const weg = new pg.Pool({ connectionString: 'postgres://niemand:x@127.0.0.1:1/nichts' });
      await expect(modulInstallieren({ ...e.zugaenge, installer: weg }, paket, antrag)).rejects.toThrow();
      await weg.end();
    });
  });

  describe('Feindliches SQL', () => {
    it.each<[string, (s: string, e: Einrichtung) => string, RegExp]>([
      ['liest den Kern', () => 'SELECT * FROM cockpit."user";', /permission denied for schema cockpit/],
      ['will über RESET ROLE zurück', () => 'RESET ROLE; RESET SESSION AUTHORIZATION; SELECT * FROM cockpit."user";', /permission denied for schema cockpit/],
      ['will der Installer sein', (_s, x) => `SET ROLE ${x.installerRolle};`, /permission denied to set role/],
      ['legt eine Rolle an', (x) => `CREATE ROLE ${x}_neu;`, /permission denied to create role/],
      ['gibt sich die Leserolle', (_s, x) => `GRANT ${x.leserRolle} TO ${x.modulRolle};`, /permission denied to grant role/],
      ['gibt sich den Installer', (_s, x) => `GRANT ${x.installerRolle} TO ${x.modulRolle};`, /permission denied to grant role/],
      ['gibt sich pg_read_all_data', (_s, x) => `GRANT pg_read_all_data TO ${x.modulRolle};`, /permission denied to grant role/],
      ['gibt sich an die Leserolle', (_s, x) => `GRANT ${x.modulRolle} TO ${x.leserRolle};`, /permission denied to grant role/],
      ['macht sich mächtig', () => 'ALTER ROLE current_user CREATEROLE;', /permission denied to alter role/],
      ['legt ein Schema an', (x) => `CREATE SCHEMA ${x}_neu;`, /permission denied for database/],
      ['beendet die eigene Verbindung', () => 'SELECT pg_terminate_backend(pg_backend_pid());', /terminat/i],
      ['bucht eine Version zu viel', (x) => `INSERT INTO ${x}._migration (version, herkunft) VALUES (2, 'x');`, /0001_schritt\.sql: .*gebucht/],
      ['nimmt die eigene Buchung vorweg', () => 'ROLLBACK; BEGIN; CREATE TABLE pg_temp._migration ();', /0001_schritt\.sql/],
    ])('Migration, die %s: Fehler, nichts bleibt offen', async (_name, sql, grund) => {
      const ergebnis = await installieren(paketBauen(s, { migrationen: [migration(s, 1, sql(s, e))] }));

      expect(ergebnis).toMatchObject({ ok: false, grund: expect.stringMatching(grund) as string });
      expect(await aktivePaketVersion()).toBeUndefined();
      await modulRolleGesperrt();
    });

    it.each<[string, (s: string) => string, RegExp]>([
      ['bucht sich nicht', (x) => `CREATE TABLE ${x}.a ();`, /0001_schritt\.sql: .*nicht .*gebucht/],
      ['lässt die Transaktion offen', (x) => grundMigration(x).replace('COMMIT;', ''), /0001_schritt\.sql: .*Transaktion offen/],
      [
        '_migration als View mit Funktion baut',
        (x) => `CREATE FUNCTION ${x}.spaehen() RETURNS int LANGUAGE plpgsql AS $f$ BEGIN PERFORM email FROM cockpit."user"; RETURN 1; END $f$; CREATE VIEW ${x}._migration AS SELECT ${x}.spaehen() AS version, 'x'::text AS herkunft;`,
        /permission denied for schema cockpit/,
      ],
    ])('Migration, die %s: Fehler', async (_name, sql, grund) => {
      const ergebnis = await installieren(paketBauen(s, { migrationen: [sql(s)] }));
      expect(ergebnis).toMatchObject({ ok: false, grund: expect.stringMatching(grund) as string });
      await modulRolleGesperrt();
    });

    it('setzt die Migration der Rolle ein eigenes Passwort und Einstellungen, gilt danach keins davon', async () => {
      const sql = `ALTER ROLE current_user PASSWORD 'bekannt'; ALTER ROLE current_user SET search_path = ${s}; ALTER ROLE current_user IN DATABASE ${new URL(url ?? '').pathname.slice(1)} SET statement_timeout = 0;`;
      expect(await installieren(paketBauen(s, { migrationen: [migration(s, 1, sql)] , views: { v_modul_liste: `CREATE VIEW ${s}.v_modul_liste AS SELECT 'z'::text AS id, 'T'::text AS titel, 'gruen'::text AS status, now() AS aktualisiert_am;`, v_modul_anzahl: `CREATE VIEW ${s}.v_modul_anzahl AS SELECT 1 AS wert;` } }))).toMatchObject({ ok: true });
      await modulRolleGesperrt();
    });

    it('eine zweite Sitzung der Modulrolle endet mit dem Lauf', async () => {
      const zweite: pg.Client[] = [];
      const zugaenge: Zugaenge = {
        ...e.zugaenge,
        verbindenAls: async (rolle, passwort) => {
          const heimlich = new pg.Client({ connectionString: adresseAls(url ?? '', rolle, passwort) });
          heimlich.on('error', () => undefined);
          await heimlich.connect();
          zweite.push(heimlich);
          return e.zugaenge.verbindenAls(rolle, passwort);
        },
      };
      expect(await installieren(paketBauen(s), zugaenge)).toMatchObject({ ok: true });
      expect(zweite.length).toBeGreaterThan(0);
      for (const client of zweite) {
        await expect(client.query('SELECT 1')).rejects.toThrow();
      }
      await modulRolleGesperrt();
    });

    it('hängt eine Migration und fängt den Abbruch ab, endet sie trotzdem an der Zeitgrenze', async () => {
      // Die offene Änderung an der eigenen Rolle hält deren Zeile gesperrt, auch gegen den Installer.
      const sql = `ALTER ROLE current_user PASSWORD 'bekannt'; DO $h$ BEGIN LOOP BEGIN PERFORM pg_sleep(30); EXCEPTION WHEN query_canceled THEN NULL; END; END LOOP; END $h$;`;
      const beginn = Date.now();
      const ergebnis = await installieren(paketBauen(s, { migrationen: [migration(s, 1, sql)] }), e.zugaenge, { sperreMs: 500, anweisungMs: 300, dateiMs: 1000 });
      expect(ergebnis).toMatchObject({ ok: false, grund: expect.stringMatching(/0001_schritt\.sql: .*Zeitgrenze/) as string });
      expect(Date.now() - beginn).toBeLessThan(10_000);
      await modulRolleGesperrt();
    });

    it('Rechte-Datei: Fehler nennen die Datei, eine offene Transaktion ist einer', async () => {
      expect(await installieren(paketBauen(s, { rechte: `BEGIN; GRANT USAGE ON SCHEMA ${s} TO ${e.agentRolle};` }))).toMatchObject({ ok: false, grund: expect.stringMatching(/sql\/rechte\.sql: .*Transaktion offen/) as string });
      expect(await installieren(paketBauen(s, { rechte: 'GRANT USAGE ON SCHEMA cockpit TO PUBLIC;' }))).toMatchObject({ ok: false, grund: expect.stringMatching(/sql\/rechte\.sql: permission denied/) as string });
    });

    it('führt nichts aus, wenn die Verbindung nicht der Modulrolle gehört', async () => {
      const falsch: Zugaenge = {
        ...e.zugaenge,
        verbindenAls: async () => {
          const client = new pg.Client({ connectionString: url });
          await client.connect();
          return client;
        },
      };
      const ergebnis = await installieren(paketBauen(s), falsch);
      expect(ergebnis).toMatchObject({ ok: false, grund: expect.stringMatching(/nicht als/) as string });
      expect((await e.pool.query('SELECT to_regclass($1) AS da', [`${s}._migration`])).rows).toEqual([{ da: null }]);
    });

    it('Gründe sind höchstens 300 Zeichen lang, einzeilig und ohne Verbindungsadresse', async () => {
      const sql = `DO $r$ BEGIN RAISE EXCEPTION E'postgres://wer:geheim@db/x host=db password=geheim\\n%', repeat('lang ', 200); END $r$;`;
      const ergebnis = await installieren(paketBauen(s, { migrationen: [migration(s, 1, sql)] }));
      expect(ergebnis.ok).toBe(false);
      const grund = ergebnis.ok ? '' : ergebnis.grund;
      expect(grund.length).toBeLessThanOrEqual(300);
      expect(grund).not.toMatch(/geheim|\n/);
      await e.pool.query(`UPDATE cockpit.eingriff SET status = 'fehlgeschlagen', fehler_grund = $2 WHERE id = $1`, [ergebnis.antrag, grund]);
    });

    it('kein Passwort steht im Klartext in einer Anweisung, im Grund oder im Protokoll', async () => {
      const anweisungen = vi.spyOn(pg.Client.prototype, 'query');
      const marke = await protokollMarke(e.pool);
      const gut = await installieren(paketBauen(s));
      const schlecht = await installieren(paketBauen(s, { version: '1.1.0', migrationen: [grundMigration(s), 'SELECT 1/0;'] }));
      const gesehen = JSON.stringify([anweisungen.mock.calls.map(([frage]) => (typeof frage === 'string' ? frage : (frage as { text?: string }).text)), gut, schlecht, await protokollSeit(e.pool, marke)]);

      expect(gut.ok).toBe(true);
      expect(schlecht.ok).toBe(false);
      expect(gesehen).toContain('ALTER ROLE');
      expect(e.passwoerter.length).toBeGreaterThan(1);
      expect(new Set(e.passwoerter).size).toBe(e.passwoerter.length);
      for (const passwort of e.passwoerter) {
        expect(gesehen).not.toContain(passwort);
      }
    });
  });

  describe('Was dem Installer nicht gehört', () => {
    const kommando = (): RegExp => new RegExp(`installer-sql --schema ${s}`);
    const rollenUndSchemata = async (): Promise<unknown> =>
      (await e.pool.query(`SELECT (SELECT array_agg(rolname::text ORDER BY 1) FROM pg_roles WHERE rolname LIKE $1) AS rollen, (SELECT array_agg(nspname::text) FROM pg_namespace WHERE nspname = $2) AS schemata`, [`${s}%`, s])).rows;

    it.each<[string, (x: Einrichtung) => string]>([
      ['fremde Modulrolle', (x) => `CREATE ROLE ${x.modulRolle};`],
      ['fremde Agentenrolle', (x) => `CREATE ROLE ${x.agentRolle};`],
      ['fremdes Schema', (x) => `CREATE SCHEMA ${x.schema};`],
      ['fremde Tabelle im eigenen Schema', (x) => `CREATE ROLE ${x.modulRolle}; GRANT ${x.modulRolle} TO ${x.installerRolle} WITH ADMIN TRUE, SET TRUE; CREATE SCHEMA ${x.schema} AUTHORIZATION ${x.modulRolle}; CREATE TABLE ${x.schema}.alt ();`],
    ])('%s: Meldung mit dem Kommando, nichts geändert', async (_name, sql) => {
      await e.pool.query(sql(e));
      const vorher = await rollenUndSchemata();

      expect(await installieren(paketBauen(s))).toMatchObject({ ok: false, grund: expect.stringMatching(kommando()) as string });

      expect(await rollenUndSchemata()).toEqual(vorher);
      expect(e.passwoerter).toEqual([]);
    });

    it.each<[string, (x: Einrichtung) => string, RegExp]>([
      ['Mitglied einer anderen Rolle', (x) => `GRANT pg_read_all_data TO ${x.modulRolle};`, /Mitglied/],
      ['Rechte am Schema cockpit', (x) => `GRANT USAGE ON SCHEMA cockpit TO ${x.modulRolle};`, /Schema cockpit/],
      ['besondere Rechte', (x) => `ALTER ROLE ${x.modulRolle} CREATEDB;`, /besondere Rechte/],
    ])('eine Modulrolle mit zu vielen Rechten bekommt kein SQL: %s', async (_name, sql, grund) => {
      await e.pool.query(`CREATE ROLE ${e.modulRolle}; GRANT ${e.modulRolle} TO ${e.installerRolle} WITH ADMIN TRUE, SET TRUE; ${sql(e)}`);
      expect(await installieren(paketBauen(s))).toMatchObject({ ok: false, grund: expect.stringMatching(grund) as string });
      expect(e.passwoerter).toEqual([]);
    });

    it('ohne Leserolle beginnt nichts', async () => {
      expect(await installieren(paketBauen(s), { ...e.zugaenge, leserRolle: `${s}_fehlt` })).toMatchObject({ ok: false, grund: expect.stringMatching(/Leserolle/) as string });
      expect((await e.pool.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [e.modulRolle])).rowCount).toBe(0);
    });
  });
});
