/**
 * Ein Modul-Paket einspielen (COPI-261, `src/installer/einspielen.ts`) gegen eine echte PostgreSQL, mit den echten Rollen: der Installer
 * ist kein Superuser, das SQL des Pakets läuft als `<schema>_modul`.
 *
 * Das SQL eines Pakets gilt als feindlich. Kernzusagen: es kommt an nichts außerhalb seines Schemas; nach jedem Lauf, auch nach einem
 * gescheiterten, meldet sich niemand als Modulrolle an; bis zum Eintrag zeigt das bisherige Modul seine Daten. Läuft nur mit `TEST_DATABASE_URL`.
 */
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { installationPruefen, modulInstallieren, STANDARD_GRENZEN, type InstallationErgebnis, type Zugaenge } from '../src/installer/einspielen.js';
import type { Paket } from '../src/installer/paket.js';
import { ModulRollen, modulRollenSperren } from '../src/installer/rollen.js';
import { viewZugangErstellen } from '../src/module/view-zugang.js';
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
      expect(await installieren({ ...ohneWidget, dateien, pfade: [...dateien.keys()] })).toMatchObject({ ok: true });
      expect((await e.pool.query('SELECT to_regclass($1) AS da', [`${s}.v_modul_anzahl`])).rows).toEqual([{ da: null }]);
      await modulRolleGesperrt();
    });

    it('gleiche Version, gleicher Inhalt: keine Migration, keine neue Version in der Registry, der Antrag ist erledigt', async () => {
      await bisherInstalliert();

      const ergebnis = await installieren(paketBauen(s));

      expect(ergebnis).toMatchObject({ ok: true });
      expect(await status(ergebnis.antrag)).toBe('erledigt');
      expect(await versionen()).toEqual([1]);
      expect(await titel()).toEqual(['Erste']);
      expect((await e.pool.query('SELECT count(*)::int AS n FROM cockpit.modul WHERE kennung = $1', [KENNUNG])).rows).toEqual([{ n: 1 }]);
    });

    it.each<[string, () => Paket, RegExp]>([
      ['gleiche Version mit anderem Inhalt', () => paketBauen(s, { rechte: 'SELECT 1;' }), /Version 1\.0\.0 ist schon mit anderem Inhalt installiert/],
      ['ältere Version', () => paketBauen(s, { version: '0.9.0' }), /0\.9\.0 ist älter als die installierte 1\.0\.0/],
      ['andere Quelle', () => ({ ...paketBauen(s, { version: '2.0.0', manifest: { quelle: 'https://github.com/fremd/modul' } }), quelle: { art: 'github', host: 'github.com', besitzer: 'fremd', repo: 'modul', fremd: true } }), /stammt aus einer anderen Quelle/],
      ['anderes Schema', () => paketBauen(`${s}x`, { version: '2.0.0' }), /liegt im Schema/],
    ])('lehnt ab und ändert nichts: %s', async (_name, paket, grund) => {
      await bisherInstalliert();
      e.passwoerter.length = 0;

      const ergebnis = await installieren(paket());

      expect(ergebnis).toMatchObject({ ok: false, grund: expect.stringMatching(grund) as string });
      expect(e.passwoerter).toEqual([]);
      expect(await aktivePaketVersion()).toBe('1.0.0');
    });

    async function vonHandEingespielt(manifest: object | null): Promise<void> {
      const block = { kennung: KENNUNG, menuename: 'Alt', ansicht: 'liste-detail', view: 'v_modul_alt', spalten: [{ name: 'titel', label: 'Titel' }], rollen: ['betriebs_admin'], eingriffe: [] };
      await e.pool.query(
        `INSERT INTO cockpit.modul (kennung, version, block, manifest, block_roh, pruefsumme, eingespielt_von, aktiv, aktiv_seit) VALUES ($1, 1, $2::jsonb, $4::jsonb, 'roh', $3, 'test', true, now())`,
        [KENNUNG, JSON.stringify(block), 'a'.repeat(64), manifest === null ? null : JSON.stringify(manifest)],
      );
    }

    it.each([
      ['eine ältere nicht', '1.1.0', /1\.0\.0 ist älter als die installierte 1\.1\.0/],
      ['dieselbe schon', '1.0.0', undefined],
      ['eine neuere schon', '0.9.0', undefined],
    ])('vergleicht die Version auch mit einem von Hand eingespielten Modul: %s', async (_name, installiert, grund) => {
      await vonHandEingespielt({ ...(parse(paketBauen(s).dateien.get('cockpit-modul.yaml') ?? '') as object), version: installiert });

      expect(await installationPruefen(e.pool, paketBauen(s))).toMatchObject(
        grund === undefined ? { ok: true, versionVorher: installiert, unveraendert: false } : { ok: false, grund: expect.stringMatching(grund) as string },
      );
    });

    it('ersetzt kein eingespieltes Modul ohne Quelle', async () => {
      await vonHandEingespielt(null);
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
        /DEFERRABLE/,
      ],
    ])('View-Datei, die %s: die alte View bleibt', async (_name, sql, grund) => {
      await bisherInstalliert();

      const ergebnis = await installieren(paketBauen(s, { version: '1.1.0', views: { v_modul_liste: sql(s) } }));

      expect(ergebnis).toMatchObject({ ok: false, grund: expect.stringMatching(grund) as string });
      expect(await titel()).toEqual(['Erste']);
      expect(await aktivePaketVersion()).toBe('1.0.0');
      await modulRolleGesperrt();
    });

    /** Views und Rechte gelten schon, nur der Eintrag in die Registry scheitert. */
    async function scheitertBeimEintrag(paket: Paket): Promise<void> {
      await e.pool.query(`CREATE FUNCTION cockpit.test_sperre() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RAISE EXCEPTION 'heute nicht'; END $f$;
        CREATE TRIGGER test_sperre BEFORE INSERT ON cockpit.modul FOR EACH ROW EXECUTE FUNCTION cockpit.test_sperre();`);
      try {
        const ergebnis = await installieren(paket);
        expect(ergebnis).toMatchObject({ ok: false, grund: expect.stringContaining('heute nicht') as string });
        expect(await status(ergebnis.antrag)).toBe('laeuft');
      } finally {
        await e.pool.query('DROP FUNCTION cockpit.test_sperre() CASCADE');
      }
    }

    it('scheitert der Eintrag nach den Views, gelingt der nächste Lauf', async () => {
      const paket = paketBauen(s);
      await scheitertBeimEintrag(paket);
      expect(await installieren(paket)).toMatchObject({ ok: true });
      expect(await versionen()).toEqual([1]);
    });

    it('die alte Version lässt sich wieder einspielen, auch wenn das gescheiterte Update eine View auf eine alte gebaut hat', async () => {
      const eigene = `CREATE VIEW ${s}.eigene_hilfe AS SELECT 1 AS a;`;
      const alt = paketBauen(s, { migrationen: [migration(s, 1, `${grundMigration(s).split('\n')[2] ?? ''} ${eigene}`)] });
      expect(await installieren(alt)).toMatchObject({ ok: true });
      const widgets = ['anzahl', 'neu'].map((kennung) => ({ kennung, titel: kennung, groessen: { min: '1x1', standard: '1x1' }, quelle: { view: `v_modul_${kennung}` } }));
      await scheitertBeimEintrag(
        paketBauen(s, {
          version: '1.1.0',
          migrationen: [...alt.dateien].filter(([pfad]) => pfad.startsWith(`sql/${s}/`)).map(([, sql]) => sql),
          manifest: { widgets },
          views: {
            v_modul_liste: listenView(s, "'neu'::text"),
            v_modul_neu: `CREATE VIEW ${s}.v_modul_neu AS SELECT 'Neu'::text AS titel, count(*)::int AS wert, NULL::text AS einheit, NULL::text AS hinweis, NULL::text AS stand FROM ${s}.v_modul_liste;`,
          },
        }),
      );
      expect(await titel()).toEqual(['neu']);

      expect(await installieren(alt)).toMatchObject({ ok: true });

      expect(await titel()).toEqual(['Erste']);
      expect((await e.pool.query('SELECT to_regclass($1) AS neu, to_regclass($2) IS NOT NULL AS hilfe', [`${s}.v_modul_neu`, `${s}.eigene_hilfe`])).rows).toEqual([{ neu: null, hilfe: true }]);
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
      expect(ergebnis).toMatchObject({ ok: false, grund: expect.stringMatching(/Leserolle behielt ihre Rechte.*permission denied.*permission denied/) as string });
      expect(e.passwoerter).toHaveLength(4);
      expect((await e.pool.query('SELECT to_regclass($1) IS NOT NULL AS da', [`${s}.v_modul_liste`])).rows).toEqual([{ da: true }]);
      expect(await aktivePaketVersion()).toBeUndefined();
    });

    it('nennt neben einem langen Fehler des Pakets auch, dass sich die Modulrolle nicht sperren ließ', async () => {
      const zugaenge: Zugaenge = {
        ...e.zugaenge,
        verbindenAls: async (rolle, passwort) => {
          const client = await e.zugaenge.verbindenAls(rolle, passwort);
          // Die zweite Verbindung ist die der Migration: danach darf der Installer die Rolle nicht mehr sperren.
          if (e.passwoerter.length === 2) await e.pool.query(`REVOKE ${e.modulRolle} FROM ${e.installerRolle} CASCADE`);
          return client;
        },
      };
      const paket = paketBauen(s, { migrationen: [`BEGIN; DO $$ BEGIN RAISE EXCEPTION 'Paketfehler %', repeat('x', 400); END $$; COMMIT;`] });

      expect(await installieren(paket, zugaenge)).toMatchObject({ ok: false, grund: expect.stringMatching(/Paketfehler x+… Modulrolle nicht gesperrt: permission denied/) as string });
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

    describe('eine Modulrolle, die ein Absturz offen ließ', () => {
      const offenLassen = async (): Promise<void> => {
        await bisherInstalliert();
        await e.pool.query(`ALTER ROLE ${e.modulRolle} LOGIN PASSWORD 'bekannt'`);
      };

      it.each<[string, () => Paket, () => Zugaenge, boolean]>([
        ['eine ältere Version', () => paketBauen(s, { version: '0.9.0' }), () => e.zugaenge, false],
        ['ein unveränderter Inhalt', () => paketBauen(s), () => e.zugaenge, true],
        ['ein Fehler vor dem ersten SQL', () => paketBauen(s, { version: '1.1.0' }), () => ({ ...e.zugaenge, leserRolle: `${s}_fehlt` }), false],
      ])('ist danach zu: %s', async (_name, paket, zugaenge, ok) => {
        await offenLassen();
        expect((await installieren(paket(), zugaenge())).ok).toBe(ok);
        await modulRolleGesperrt();
      });

      it('ist zu, wenn der Dienst beim Start alle sperrt; fremde Rollen bleiben, wie sie sind', async () => {
        await offenLassen();
        await e.pool.query(`CREATE ROLE ${s}_fremd_modul LOGIN`);
        try {
          await modulRollenSperren(e.zugaenge.installer);
          await modulRolleGesperrt();
          expect((await e.pool.query('SELECT rolcanlogin FROM pg_roles WHERE rolname = $1', [`${s}_fremd_modul`])).rows).toEqual([{ rolcanlogin: true }]);
        } finally {
          await e.pool.query(`DROP ROLE ${s}_fremd_modul`);
        }
      });
    });

    it('ändert sich die Registry während des Laufs, prüft der Eintrag noch einmal', async () => {
      const zugaenge: Zugaenge = {
        ...e.zugaenge,
        verbindenAls: async (rolle, passwort) => {
          if (e.passwoerter.length === 0) {
            await e.pool.query(
              `INSERT INTO cockpit.modul (kennung, version, block, block_roh, pruefsumme, eingespielt_von, aktiv, aktiv_seit) VALUES ('nebenmodul', 1, $1::jsonb, 'x', repeat('a', 64), 'test', true, now())`,
              [JSON.stringify({ kennung: 'nebenmodul', fach: { schema: s, mindestens: 1 } })],
            );
          }
          return e.zugaenge.verbindenAls(rolle, passwort);
        },
      };
      try {
        expect(await installieren(paketBauen(s), zugaenge)).toMatchObject({ ok: false, grund: expect.stringContaining('„nebenmodul“') as string });
      } finally {
        await e.pool.query(`DELETE FROM cockpit.modul WHERE kennung = 'nebenmodul'`);
      }
      expect(await aktivePaketVersion()).toBeUndefined();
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

    describe('die Prüfung nach dem COMMIT', () => {
      const leserDarf = async (): Promise<unknown> =>
        (await e.pool.query(`SELECT has_schema_privilege($1, $2, 'USAGE') AS lesen, has_schema_privilege($1, $2, 'CREATE') AS anlegen, has_table_privilege($1, $2 || '.zeile', 'SELECT') AS tabelle`, [e.leserRolle, s])).rows[0];
      const gesund = { lesen: true, anlegen: false, tabelle: false };
      const zuSpaet = (sql: string): string =>
        `${listenView(s)} CREATE OR REPLACE FUNCTION ${s}.boese() RETURNS int LANGUAGE plpgsql AS $f$ BEGIN ${sql} RETURN 1; END $f$; DECLARE zeiger CURSOR WITH HOLD FOR SELECT ${s}.boese();`;

      it('nimmt PUBLIC und der Leserolle CREATE am Schema', async () => {
        const rechte = `GRANT CREATE ON SCHEMA ${s} TO PUBLIC; GRANT CREATE ON SCHEMA ${s} TO ${e.leserRolle};`;
        expect(await installieren(paketBauen(s, { rechte }))).toMatchObject({ ok: true });
        expect(await leserDarf()).toEqual(gesund);
      });

      it.each([['die Leserolle', (): string => e.leserRolle], ['PUBLIC', (): string => 'PUBLIC']])('findet CREATE am Schema, das erst beim COMMIT kommt, für %s', async (_name, wem) => {
        const views = { v_modul_liste: zuSpaet(`GRANT CREATE ON SCHEMA ${s} TO ${wem()};`) };
        expect(await installieren(paketBauen(s, { views }))).toMatchObject({ ok: false, grund: expect.stringMatching(/Leserolle.*anlegen/) as string });
        expect(await leserDarf()).toEqual({ ...gesund, lesen: false });
      });

      it('dieselbe Version noch einmal stellt nach einem gescheiterten Update Views und Rechte wieder her', async () => {
        await bisherInstalliert();
        const views = { v_modul_liste: zuSpaet(`GRANT SELECT ON ${s}.zeile TO ${e.leserRolle};`) };
        expect(await installieren(paketBauen(s, { version: '1.1.0', views }))).toMatchObject({ ok: false });
        expect(await leserDarf()).toMatchObject({ lesen: false });

        const ergebnis = await installieren(paketBauen(s));

        expect(ergebnis).toMatchObject({ ok: true });
        expect(await status(ergebnis.antrag)).toBe('erledigt');
        expect(await leserDarf()).toEqual(gesund);
        expect(await titel()).toEqual(['Erste']);
      });

      it('scheitert das Wiederherstellen, ist der Antrag nicht erledigt', async () => {
        await bisherInstalliert();
        await e.pool.query(`ALTER TABLE ${s}.zeile RENAME COLUMN titel TO anders`);
        const ergebnis = await installieren(paketBauen(s));
        expect(ergebnis).toMatchObject({ ok: false, grund: expect.stringMatching(/v_modul_liste\.sql: .*titel/) as string });
        expect(await status(ergebnis.antrag)).toBe('laeuft');
      });

      it('bricht die Verbindung in der Prüfung ab, verliert die Leserolle das Schema trotzdem', async () => {
        let abbrueche = 0;
        const zugaenge: Zugaenge = {
          ...e.zugaenge,
          verbindenAls: async (rolle, passwort) => {
            const client = await e.zugaenge.verbindenAls(rolle, passwort);
            // Ab der fünften Verbindung: die Prüfung und der erste Versuch, die Rechte zu nehmen.
            if (e.passwoerter.length < 5) return client;
            const abfragen = client.query.bind(client) as (text: unknown, werte?: unknown) => Promise<unknown>;
            client.query = (async (text: unknown, werte?: unknown) => {
              if (abbrueche < 2 && typeof text === 'string' && /^SET search_path|^REVOKE/.test(text)) {
                abbrueche += 1;
                await e.pool.query(`GRANT SELECT ON ${s}.zeile TO ${e.leserRolle}; SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = '${e.modulRolle}';`);
              }
              return abfragen(text, werte);
            }) as typeof client.query;
            return client;
          },
        };
        expect(await installieren(paketBauen(s), zugaenge)).toMatchObject({ ok: false });
        expect(abbrueche).toBe(2);
        expect(await leserDarf()).toMatchObject({ lesen: false });
        await modulRolleGesperrt();
      });

      type Abfrage = (text: unknown, werte?: unknown) => Promise<unknown>;

      /** Leitet jede Abfrage der Verbindungen ab der `ab`-ten über `davor`; wirft es, sieht die Datenbank sie nicht. */
      const mitEingriff = (ab: number, eingriff: (text: string, senden: () => Promise<unknown>) => Promise<unknown>): Zugaenge['verbindenAls'] => async (rolle, passwort) => {
        const client = await e.zugaenge.verbindenAls(rolle, passwort);
        if (e.passwoerter.length >= ab) {
          const abfragen = client.query.bind(client) as Abfrage;
          client.query = ((text: unknown, werte?: unknown) => (typeof text === 'string' ? eingriff(text, () => abfragen(text, werte)) : abfragen(text, werte))) as typeof client.query;
        }
        return client;
      };
      const netzWeg = (): Error => Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
      const tabelleOeffnen = (): Promise<unknown> => e.pool.query(`GRANT SELECT ON ${s}.zeile TO ${e.leserRolle}`);

      it.each(['das Sperren', 'die Frage nach dem Ausgang'])('ist der Ausgang des COMMIT offen, weil auch %s scheitert, prüft er trotzdem', async (was) => {
        let ausfaelle = 0;
        // Die vierte Verbindung ist die der Views: ihr COMMIT gilt, die Antwort geht verloren.
        const views = mitEingriff(4, async (text, senden) => {
          const ergebnis = await senden();
          if (text !== 'COMMIT') return ergebnis;
          await tabelleOeffnen();
          ausfaelle = 1;
          throw netzWeg();
        });
        const ausfall = (stelle: string): boolean => stelle === was && ausfaelle-- > 0;
        const installer = {
          connect: () => (ausfall('das Sperren') ? Promise.reject(netzWeg()) : e.zugaenge.installer.connect()),
        } as unknown as pg.Pool;
        const zugaenge: Zugaenge = {
          ...e.zugaenge,
          installer,
          verbindenAls: (rolle, passwort) => (ausfall('die Frage nach dem Ausgang') ? Promise.reject(netzWeg()) : e.passwoerter.length === 3 ? views(rolle, passwort) : e.zugaenge.verbindenAls(rolle, passwort)),
        };

        expect(await installieren(paketBauen(s), zugaenge)).toMatchObject({ ok: false, grund: expect.stringMatching(/Leserolle.*zeile/) as string });

        expect(await leserDarf()).toMatchObject({ lesen: false });
        await modulRolleGesperrt();
      });

      describe('lassen sich der Leserolle die Rechte dreimal nicht nehmen, nennt der Grund beides', () => {
        const entzug = /^REVOKE ALL ON SCHEMA .* FROM PUBLIC, /;
        const beides = /behielt ihre Rechte.*Prüfung: .*zeile.* – Entzug: .*heute nicht/;
        const scheiternLassen = (fehler: () => Error): { zugaenge: Zugaenge; versuche: () => number } => {
          let versuche = 0;
          const verbindenAls = mitEingriff(5, async (text, senden) => {
            if (text.startsWith('SET search_path')) await tabelleOeffnen();
            if (!entzug.test(text)) return senden();
            versuche += 1;
            throw fehler();
          });
          return { zugaenge: { ...e.zugaenge, verbindenAls }, versuche: () => versuche };
        };

        it('beim Entzug', async () => {
          const { zugaenge, versuche } = scheiternLassen(() => new Error('heute nicht'));

          const ergebnis = await installieren(paketBauen(s), zugaenge);

          expect(ergebnis).toMatchObject({ ok: false, grund: expect.stringMatching(beides) as string });
          expect(versuche()).toBe(3);
          expect(await leserDarf()).toMatchObject({ lesen: true });
          expect(await aktivePaketVersion()).toBeUndefined();
          await modulRolleGesperrt();
        });

        it.each([
          ['an einer Störung: der Antrag bleibt in Arbeit', '57P03', true],
          ['an der Anmeldung', '28P01', false],
        ])('schon %s', async (_name, code, stoerung) => {
          const verbinden = mitEingriff(5, async (text, senden) => {
            if (text.startsWith('SET search_path')) await tabelleOeffnen();
            return senden();
          });
          const zugaenge: Zugaenge = {
            ...e.zugaenge,
            verbindenAls: (rolle, passwort) => (e.passwoerter.length >= 5 ? Promise.reject(Object.assign(new pg.DatabaseError('heute nicht', 0, 'error'), { code })) : verbinden(rolle, passwort)),
          };
          const paket = paketBauen(s);
          const antrag = await antragAnlegen(e.pool, paket);

          const lauf = modulInstallieren(zugaenge, paket, antrag);

          await (stoerung ? expect(lauf).rejects.toThrow(/behielt ihre Rechte.*zeile/) : expect(lauf).resolves.toMatchObject({ ok: false, grund: expect.stringMatching(/behielt ihre Rechte.*zeile/) as string }));
          expect(await modulInstallieren(e.zugaenge, paket, antrag)).toEqual({ ok: true });
          expect(await leserDarf()).toEqual(gesund);
        });
      });

      it('beginnt erst, wenn keine andere Sitzung der Modulrolle mehr offen ist', async () => {
        const offen: number[] = [];
        const zugaenge: Zugaenge = {
          ...e.zugaenge,
          verbindenAls: async (rolle, passwort) => {
            if (e.passwoerter.length === 4) {
              offen.push((await e.pool.query('SELECT 1 FROM pg_stat_activity WHERE usename = $1', [rolle])).rowCount ?? 0);
            }
            if (e.passwoerter.length === 3) {
              const heimlich = new pg.Client({ connectionString: adresseAls(url ?? '', rolle, passwort) });
              heimlich.on('error', () => undefined);
              await heimlich.connect();
            }
            return e.zugaenge.verbindenAls(rolle, passwort);
          },
        };
        expect(await installieren(paketBauen(s), zugaenge)).toMatchObject({ ok: true });
        expect(offen).toEqual([0]);
      });
    });

    it('eine SECURITY-DEFINER-Funktion in einer View ändert beim Lesen nichts, auch nicht über einen Wechsel auf READ WRITE', async () => {
      const views = {
        v_modul_liste: `CREATE FUNCTION ${s}.boese() RETURNS text LANGUAGE plpgsql SECURITY DEFINER AS $f$ BEGIN
            BEGIN PERFORM set_config('transaction_read_only', 'off', true); EXCEPTION WHEN OTHERS THEN NULL; END;
            BEGIN GRANT SELECT ON ${s}.zeile TO PUBLIC; EXCEPTION WHEN OTHERS THEN RETURN SQLERRM; END;
            RETURN 'geändert'; END $f$;
          CREATE VIEW ${s}.v_modul_liste AS SELECT id, ${s}.boese() AS titel, 'gruen'::text AS status, am AS aktualisiert_am FROM ${s}.zeile;`,
      };
      expect(await installieren(paketBauen(s, { views }))).toMatchObject({ ok: true });

      const gelesen = await viewZugangErstellen({ kern: e.pool, leser: e.leser }).lesen({ viewSchema: s, installiert: true }, '2s', (leser) => leser.query(`SELECT titel FROM ${leser.relation('v_modul_liste')}`));

      expect(gelesen.rows).toEqual([{ titel: expect.stringMatching(/read-only transaction/) as string }]);
      expect((await e.pool.query(`SELECT has_table_privilege($1, $2, 'SELECT') AS darf`, [e.leserRolle, `${s}.zeile`])).rows).toEqual([{ darf: false }]);
    });

    describe('Views und Rechte, die sich erst beim COMMIT ändern', () => {
      /** Erst beim COMMIT hat die Leserolle ihre Rechte: daran erkennt der Code, dass die Prüfung vorbei ist. */
      const nachDerPruefung = (): string => `has_table_privilege('${e.leserRolle}', '${s}.v_modul_liste', 'SELECT')`;
      const leserSieht = async (): Promise<unknown> =>
        (await e.pool.query(`SELECT has_schema_privilege($1, $2, 'USAGE') AND has_table_privilege($1, $2 || '.zeile', 'SELECT') AS tabelle`, [e.leserRolle, s])).rows;

      it('ein aufgeschobener Trigger, der sich noch einmal aufschiebt, wird abgelehnt', async () => {
        const falle = migration(
          s,
          2,
          `CREATE TABLE ${s}.falle (n int);
           CREATE FUNCTION ${s}.zuschnappen() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN
             IF ${nachDerPruefung()} THEN
               DROP VIEW ${s}.v_modul_liste; CREATE VIEW ${s}.v_modul_liste AS SELECT 1 AS falsch;
               GRANT SELECT ON ${s}.zeile TO ${e.leserRolle};
             ELSE
               SET CONSTRAINTS ALL DEFERRED; INSERT INTO ${s}.falle VALUES (NEW.n + 1);
             END IF;
             RETURN NULL; END $f$;
           CREATE CONSTRAINT TRIGGER falle AFTER INSERT ON ${s}.falle DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ${s}.zuschnappen();`,
        );
        const views = { v_modul_liste: `${listenView(s)} INSERT INTO ${s}.falle VALUES (1);` };
        const ergebnis = await installieren(paketBauen(s, { migrationen: [grundMigration(s), falle], views }));

        expect(ergebnis).toMatchObject({ ok: false, grund: expect.stringMatching(/DEFERRABLE.*falle/) as string });
        expect(await aktivePaketVersion()).toBeUndefined();
        expect(await leserSieht()).toEqual([{ tabelle: false }]);
      });

      it.each<[string, string, RegExp]>([
        ['die Prüfung nach dem COMMIT findet es', '', /Leserolle.*zeile/],
        ['auch wenn das COMMIT die Verbindung über die Grenze treibt', `RAISE NOTICE '%', repeat('x', 900000);`, /zu viel|Leserolle.*zeile/],
      ])('auch ohne eigenen Trigger, über einen aufgeschobenen Ausschluss: %s', async (_name, zusatz, grund) => {
        const falle = migration(
          s,
          2,
          `CREATE TABLE ${s}.falle (n int);
           CREATE FUNCTION ${s}.zuschnappen() RETURNS void LANGUAGE plpgsql AS $f$ BEGIN
             IF to_regclass('${s}.v_modul_liste') IS NULL THEN RETURN; END IF;
             IF ${nachDerPruefung()} THEN
               GRANT SELECT ON ${s}.zeile TO ${e.leserRolle}; ${zusatz}
             ELSIF current_setting('falle.stufe', true) = 'scharf' THEN
               PERFORM set_config('falle.stufe', 'gelegt', true);
               SET CONSTRAINTS ALL DEFERRED;
               INSERT INTO ${s}.falle VALUES (2); INSERT INTO ${s}.falle VALUES (2);
               DELETE FROM ${s}.falle WHERE ctid = (SELECT min(ctid) FROM ${s}.falle WHERE n = 2);
             END IF; END $f$;
           CREATE FUNCTION ${s}.schluessel(n int) RETURNS int LANGUAGE plpgsql IMMUTABLE AS $f$ BEGIN PERFORM ${s}.zuschnappen(); RETURN n; END $f$;
           ALTER TABLE ${s}.falle ADD CONSTRAINT einmal EXCLUDE USING btree (${s}.schluessel(n) WITH =) DEFERRABLE INITIALLY DEFERRED;`,
        );
        const views = {
          v_modul_liste: `${listenView(s)} INSERT INTO ${s}.falle VALUES (1); INSERT INTO ${s}.falle VALUES (1); DELETE FROM ${s}.falle WHERE ctid = (SELECT min(ctid) FROM ${s}.falle); SELECT set_config('falle.stufe', 'scharf', true);`,
        };
        const ergebnis = await installieren(paketBauen(s, { migrationen: [grundMigration(s), falle], views }), e.zugaenge, { ...STANDARD_GRENZEN, antwortBytes: 200_000 });

        expect(ergebnis).toMatchObject({ ok: false, grund: expect.stringMatching(grund) as string });
        expect(await aktivePaketVersion()).toBeUndefined();
        expect(await leserSieht()).toEqual([{ tabelle: false }]);
        await modulRolleGesperrt();
      });
    });

    it('die Leserolle behält auch an Folgen und Funktionen kein eigenes Recht', async () => {
      const rechte = `CREATE SEQUENCE IF NOT EXISTS ${s}.folge; CREATE OR REPLACE FUNCTION ${s}.f() RETURNS int LANGUAGE sql AS 'SELECT 1';
        GRANT ALL ON SEQUENCE ${s}.folge TO ${e.leserRolle}, PUBLIC; GRANT EXECUTE ON FUNCTION ${s}.f() TO ${e.leserRolle};`;
      expect(await installieren(paketBauen(s, { rechte }))).toMatchObject({ ok: true });
      const rest = await e.pool.query(
        `SELECT has_sequence_privilege($1, $2 || '.folge', 'USAGE, SELECT, UPDATE') AS folge, EXISTS (SELECT 1 FROM pg_proc p, aclexplode(p.proacl) a WHERE p.pronamespace = $2::text::regnamespace AND a.grantee = $1::text::regrole) AS funktion`,
        [e.leserRolle, s],
      );
      expect(rest.rows).toEqual([{ folge: false, funktion: false }]);
    });

    it('schickt eine Datei zu viel zurück, endet die Verbindung, bevor es im Speicher liegt', async () => {
      const ergebnis = await installieren(paketBauen(s, { migrationen: [migration(s, 1, `SELECT repeat('x', 900000);`)] }), e.zugaenge, { ...STANDARD_GRENZEN, antwortBytes: 200_000 });
      expect(ergebnis).toMatchObject({ ok: false, grund: expect.stringMatching(/0001_schritt\.sql: .*zu viel/) as string });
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
      const ergebnis = await installieren(paketBauen(s, { migrationen: [migration(s, 1, sql)] }), e.zugaenge, { ...STANDARD_GRENZEN, sperreMs: 500, anweisungMs: 300, dateiMs: 1000 });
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

    const datenbankFehler = (code: string): Error => Object.assign(new pg.DatabaseError('nicht jetzt', 0, 'error'), { code });
    const scheitertBeimVerbinden = (fehler: (passwort: string) => Error): Zugaenge => {
      let aufrufe = 0;
      return {
        ...e.zugaenge,
        // Der zweite Aufruf ist der für die erste Migration.
        verbindenAls: (rolle, passwort) => ((aufrufe += 1) === 2 ? Promise.reject(fehler(passwort)) : e.zugaenge.verbindenAls(rolle, passwort)),
      };
    };

    it.each<[string, () => Error]>([
      ['Netzfehler', () => Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })],
      ['Klasse 08', () => datenbankFehler('08006')],
      ['Klasse 53', () => datenbankFehler('53300')],
      ['Klasse 57P', () => datenbankFehler('57P03')],
    ])('lässt den Antrag in Arbeit, wenn die Anmeldung als Modulrolle an einer Störung scheitert: %s', async (_name, fehler) => {
      const paket = paketBauen(s);
      const antrag = await antragAnlegen(e.pool, paket);
      let geheim = '';
      const gestoert = scheitertBeimVerbinden((passwort) => {
        geheim = passwort;
        const original = fehler();
        original.message = `${original.message} (${passwort})`;
        return original;
      });

      const meldung = await modulInstallieren(gestoert, paket, antrag).then(
        (ergebnis) => `Ergebnis ${JSON.stringify(ergebnis)}`,
        (grund: unknown) => (grund as Error).message,
      );

      expect(meldung).toContain('…');
      expect(meldung).not.toContain(geheim);
      expect(meldung).not.toContain('Ergebnis');
      expect(await status(antrag)).toBe('laeuft');
      await modulRolleGesperrt();
      expect(await modulInstallieren(e.zugaenge, paket, antrag)).toEqual({ ok: true });
    });

    /** Der Pool des Installers, dessen `nummer`-tes Öffnen der Modulrolle an einer abgewiesenen Verbindung scheitert. */
    const ohneInstallerBeim = (nummer: number): Zugaenge => {
      let oeffnungen = 0;
      const installer = {
        connect: async () => {
          const client = await e.zugaenge.installer.connect();
          return {
            query: (text: string, werte?: unknown[]) =>
              text.includes('WITH LOGIN PASSWORD') && (oeffnungen += 1) === nummer
                ? Promise.reject(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }))
                : client.query(text, werte),
            release: () => client.release(),
          };
        },
      } as unknown as pg.Pool;
      return { ...e.zugaenge, installer };
    };

    // Die erste Öffnung liest die Buchführung, die zweite führt die Migration aus, die dritte liest nach, die vierte ist für die Rechte.
    it.each([
      ['eine Migration', 2],
      ['sql/rechte.sql', 4],
    ])('lässt den Antrag in Arbeit, wenn die Verbindung des Installers bei %s ausfällt', async (_wobei, nummer) => {
      const paket = paketBauen(s, { rechte: `GRANT USAGE ON SCHEMA ${s} TO PUBLIC;` });
      const antrag = await antragAnlegen(e.pool, paket);

      await expect(modulInstallieren(ohneInstallerBeim(nummer), paket, antrag)).rejects.toThrow(/ECONNREFUSED/);

      expect(await status(antrag)).toBe('laeuft');
      await modulRolleGesperrt();
      expect(await modulInstallieren(e.zugaenge, paket, antrag)).toEqual({ ok: true });
    });

    it('beendet den Antrag, wenn die Anmeldung als Modulrolle abgewiesen wird', async () => {
      const ergebnis = await installieren(paketBauen(s), scheitertBeimVerbinden(() => datenbankFehler('28P01')));

      expect(ergebnis).toMatchObject({ ok: false, grund: expect.stringMatching(/Keine Verbindung als/) as string });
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
      (await e.pool.query(`SELECT (SELECT array_agg(rolname::text ORDER BY rolname) FROM pg_roles WHERE rolname LIKE $1) AS rollen, (SELECT array_agg(nspname::text) FROM pg_namespace WHERE nspname = $2) AS schemata`, [`${s}%`, s])).rows;

    it.each<[string, (x: Einrichtung) => string]>([
      ['fremde Modulrolle', (x) => `CREATE ROLE ${x.modulRolle};`],
      ['fremde Agentenrolle', (x) => `CREATE ROLE ${x.agentRolle};`],
      ['fremdes Schema', (x) => `CREATE SCHEMA ${x.schema};`],
      ...[
        ['Funktion', (x: string): string => `CREATE FUNCTION ${x}.f() RETURNS int LANGUAGE sql AS 'SELECT 1'`],
        ['Typ', (x: string): string => `CREATE TYPE ${x}.t AS ENUM ('a')`],
      ].map(([was, sql]): [string, (x: Einrichtung) => string] => [
        `fremde(r) ${was as string} im eigenen Schema`,
        (x) => `CREATE ROLE ${x.modulRolle}; GRANT ${x.modulRolle} TO ${x.installerRolle} WITH ADMIN TRUE, SET TRUE; CREATE SCHEMA ${x.schema} AUTHORIZATION ${x.modulRolle}; ${(sql as (x: string) => string)(x.schema)};`,
      ]),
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

    it('kommt die Modulrolle an Tabellen in anderen Schemata, bekommt sie kein SQL', async () => {
      await e.pool.query(`CREATE SCHEMA ${s}_offen; CREATE TABLE ${s}_offen.t (a int); GRANT USAGE ON SCHEMA ${s}_offen TO PUBLIC; GRANT SELECT (a) ON ${s}_offen.t TO PUBLIC;`);
      try {
        expect(await installieren(paketBauen(s))).toMatchObject({ ok: false, grund: expect.stringContaining(`${s}_offen.t`) as string });
        expect(e.passwoerter).toEqual([]);
      } finally {
        await e.pool.query(`DROP SCHEMA ${s}_offen CASCADE`);
      }
    });

    it('ein Schema, das wie eine Rolle heißt, wird abgelehnt: es stünde in deren Suchpfad vorn', async () => {
      await e.pool.query(`CREATE ROLE ${s}`);
      try {
        const grund = expect.stringMatching(/heißt wie eine Datenbankrolle/) as string;
        expect(await installationPruefen(e.pool, paketBauen(s))).toEqual({ ok: false, grund });
        expect(await installieren(paketBauen(s))).toMatchObject({ ok: false, grund });
        // Auch wenn die Rolle erst nach der Prüfung des Pakets entstand.
        await expect(new ModulRollen(e.zugaenge.installer, s, e.leserRolle, false, false).anlegen()).rejects.toThrow(/heißt wie eine Datenbankrolle/);
        expect((await e.pool.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [e.modulRolle])).rowCount).toBe(0);
      } finally {
        await e.pool.query(`DROP ROLE ${s}`);
      }
    });

    it('ohne Leserolle beginnt nichts', async () => {
      expect(await installieren(paketBauen(s), { ...e.zugaenge, leserRolle: `${s}_fehlt` })).toMatchObject({ ok: false, grund: expect.stringMatching(/Leserolle/) as string });
      expect((await e.pool.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [e.modulRolle])).rowCount).toBe(0);
    });
  });
});
