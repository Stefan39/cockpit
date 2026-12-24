/**
 * Der Installer als Dienst (COPI-261, `src/installer/lauf.ts`, `dienst.ts`) gegen eine echte PostgreSQL, mit den echten Rollen und
 * ohne Netz: GitHub ist nachgebaut. Läuft nur mit `TEST_DATABASE_URL`.
 */
import { spawn } from 'node:child_process';
import { setTimeout as warten } from 'node:timers/promises';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Zugang } from '../src/auth/berechtigung.js';
import { installerDienst, type DienstOptionen } from '../src/installer/dienst.js';
import type { Zugaenge } from '../src/installer/einspielen.js';
import { installerStand } from '../src/installer/installer-speicher.js';
import { laufSchritt, type LaufAbhaengigkeiten, type Log } from '../src/installer/lauf.js';
import type { Paket } from '../src/installer/paket.js';
import { pruefungAnfragen, pruefungLesen } from '../src/installer/pruefung-speicher.js';
import { viewZugangErstellen } from '../src/module/view-zugang.js';
import { zugangLesenMitPosteingang } from '../src/posteingang/lesen.js';
import { buildApp } from '../src/server/app.js';
import { eingriffLesen } from '../src/status/eingriff-speicher.js';
import { einrichtungAnlegen, githubNachbauen, grundMigration, KENNUNG, listenView, migration, paketBauen, registryLeeren, type Einrichtung } from './installer-hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

const url = testDatenbankUrl;
const QUELLE = 'https://github.com/beispiel/modul';
const STUMM: Log = { info: () => undefined, warn: () => undefined, error: () => undefined };

const spaeter = (minuten: number): Date => new Date(Date.now() + minuten * 60_000);

describe.skipIf(!url)('Installer als Dienst (echte Datenbank)', () => {
  let e: Einrichtung;
  let s: string;

  beforeAll(async () => {
    e = await einrichtungAnlegen(url ?? '');
    s = e.schema;
    await e.einrichten();
  });

  beforeEach(async () => {
    await registryLeeren(e.pool);
    await e.pool.query('DELETE FROM cockpit.installer');
    await e.schemaEntfernen();
  });

  afterAll(async () => {
    await registryLeeren(e.pool);
    await e.pool.query('DELETE FROM cockpit.installer');
    await e.abbauen();
  });

  function abhaengigkeiten(holen: typeof fetch, zugaenge: Zugaenge = e.zugaenge): LaufAbhaengigkeiten {
    return { zugaenge, holen, log: STUMM, version: '2.8.0', pausen: new Map() };
  }

  const zweiSchritte = (): Paket => paketBauen(s, { migrationen: [grundMigration(s), migration(s, 2, `ALTER TABLE ${s}.zeile ADD COLUMN zusatz text NOT NULL DEFAULT 'neu';`)], views: { v_modul_liste: listenView(s, 'zusatz') } });

  const pruefungNeu = (version = '1.0.0', quelle = QUELLE): Promise<number> => pruefungAnfragen(e.pool, { quelle, version, konto: 'konto-1' });

  async function antragNeu(pruefungId: number): Promise<number> {
    const antrag = await e.pool.query<{ id: number }>(
      `INSERT INTO cockpit.eingriff (art, modul_kennung, pruefung_id, beantragt_von) VALUES ('modul-installieren', $1, $2, 'konto-1') RETURNING id::int AS id`,
      [KENNUNG, pruefungId],
    );
    const id = antrag.rows[0]?.id ?? 0;
    await e.pool.query(`UPDATE cockpit.eingriff SET status = 'freigegeben' WHERE id = $1`, [id]);
    return id;
  }

  /** Prüft das Paket und legt den bestätigten Antrag dazu an. */
  async function bestaetigt(abh: LaufAbhaengigkeiten): Promise<number> {
    const pruefung = await pruefungNeu();
    expect(await laufSchritt(abh, new Date())).toBe('geprueft');
    return antragNeu(pruefung);
  }

  const antrag = async (id: number) => eingriffLesen(e.pool, id, new Date());
  const versionen = async (): Promise<number[]> => (await e.pool.query<{ version: number }>(`SELECT version FROM ${s}._migration ORDER BY version`)).rows.map((zeile) => zeile.version);
  const rolleOffen = async (): Promise<unknown> => (await e.pool.query('SELECT rolcanlogin FROM pg_roles WHERE rolname = $1', [e.modulRolle])).rows[0]?.rolcanlogin;

  /** Zugänge, bei denen die vierte Modulverbindung (die zweite Migration) nie zurückkommt: der Prozess ist „weg“. */
  function stirbtNachDerErstenMigration(): { zugaenge: Zugaenge; erreicht: Promise<void> } {
    let aufrufe = 0;
    let melden: () => void = () => undefined;
    const erreicht = new Promise<void>((fertig) => (melden = fertig));
    const verbindenAls: Zugaenge['verbindenAls'] = (rolle, passwort) => {
      aufrufe += 1;
      if (aufrufe === 4) {
        melden();
        return new Promise(() => undefined);
      }
      return e.zugaenge.verbindenAls(rolle, passwort);
    };
    return { zugaenge: { ...e.zugaenge, verbindenAls }, erreicht };
  }

  describe('ein Schritt', () => {
    it('hat nichts zu tun und meldet sich', async () => {
      expect(await laufSchritt(abhaengigkeiten(githubNachbauen([])), new Date())).toBe('nichts');
      expect(await installerStand(e.pool, new Date())).toBe('verbunden');
    });

    it('prüft eine offene Anfrage und hält fest, was geschehen wird, ohne etwas zu ändern', async () => {
      const id = await pruefungNeu();

      expect(await laufSchritt(abhaengigkeiten(githubNachbauen([zweiSchritte()])), new Date())).toBe('geprueft');

      expect(await pruefungLesen(e.pool, id)).toMatchObject({
        status: 'geprueft',
        commit: '1'.repeat(40),
        fremd: true,
        manifest: { kennung: KENNUNG },
        schritte: { version_vorher: null, migrationen: [`sql/${s}/0001_schritt.sql`, `sql/${s}/0002_schritt.sql`], views: ['v_modul_anzahl', 'v_modul_liste'], agentenrolle: `${s}_agent` },
      });
      expect((await e.pool.query('SELECT 1 FROM pg_namespace WHERE nspname = $1', [s])).rowCount).toBe(0);
    });

    it('installiert einen freigegebenen Antrag, und die Seite des Moduls antwortet', async () => {
      const abh = abhaengigkeiten(githubNachbauen([paketBauen(s)]));
      const id = await bestaetigt(abh);

      expect(await laufSchritt(abh, new Date())).toBe('installiert');

      expect((await antrag(id))?.status).toBe('erledigt');
      const zugang = (): Promise<Zugang> => Promise.resolve({ angemeldet: true, rolle: 'betriebs_admin', zweiterFaktorAktiv: true, benutzerId: 'konto-1' });
      const app = buildApp(
        { nodeEnv: 'test' },
        {
          pool: e.pool,
          leser: e.leser,
          sitzungLesen: () => Promise.resolve({ sitzungVorhanden: true, zweiterFaktorAktiv: true }),
          zugangLesen: zugangLesenMitPosteingang(zugang, e.pool, () => new Date(), viewZugangErstellen({ kern: e.pool, leser: e.leser })),
        },
      );
      const seite = await app.inject({ method: 'GET', url: `/module/${KENNUNG}` });
      await app.close();
      expect(seite.statusCode).toBe(200);
      expect(seite.body).toContain('Erste');
    });

    it('setzt nach einem Abbruch hinter der ersten Migration denselben Antrag fort (neuer Prozess)', async () => {
      const github = githubNachbauen([zweiSchritte()]);
      const tot = stirbtNachDerErstenMigration();
      const id = await bestaetigt(abhaengigkeiten(github, tot.zugaenge));
      void laufSchritt(abhaengigkeiten(github, tot.zugaenge), new Date());
      await tot.erreicht;
      expect(await versionen()).toEqual([1]);
      expect((await antrag(id))?.status).toBe('laeuft');
      expect(await rolleOffen()).toBe(true);

      expect(await laufSchritt(abhaengigkeiten(github), new Date())).toBe('installiert');

      expect(await versionen()).toEqual([1, 2]);
      expect((await antrag(id))?.status).toBe('erledigt');
      expect(await rolleOffen()).toBe(false);
    });

    it('gibt einen Antrag auf, der seit mehr als 30 Minuten läuft, und sperrt vorher die Rolle', async () => {
      const github = githubNachbauen([zweiSchritte()]);
      const tot = stirbtNachDerErstenMigration();
      const id = await bestaetigt(abhaengigkeiten(github, tot.zugaenge));
      void laufSchritt(abhaengigkeiten(github, tot.zugaenge), new Date());
      await tot.erreicht;

      expect(await laufSchritt(abhaengigkeiten(github), spaeter(31))).toBe('fehlgeschlagen');

      expect(await antrag(id)).toMatchObject({ status: 'fehlgeschlagen', fehlerGrund: 'abgebrochen, bitte neu beantragen' });
      expect(await rolleOffen()).toBe(false);
      expect(await versionen()).toEqual([1]);
    });

    it('installiert nichts, wenn sich das Paket seit der Prüfung geändert hat', async () => {
      const id = await bestaetigt(abhaengigkeiten(githubNachbauen([paketBauen(s)])));

      expect(await laufSchritt(abhaengigkeiten(githubNachbauen([paketBauen(s, { rechte: 'SELECT 1;' })])), new Date())).toBe('fehlgeschlagen');

      expect(await antrag(id)).toMatchObject({ status: 'fehlgeschlagen', fehlerGrund: expect.stringMatching(/seit der Prüfung geändert/) as string });
    });

    it('nennt den Grund, wenn die Installation scheitert', async () => {
      const abh = abhaengigkeiten(githubNachbauen([paketBauen(s, { migrationen: ['SELECT 1/0;'] })]));
      const id = await bestaetigt(abh);

      expect(await laufSchritt(abh, new Date())).toBe('fehlgeschlagen');

      expect(await antrag(id)).toMatchObject({ status: 'fehlgeschlagen', fehlerGrund: expect.stringMatching(/division by zero/) as string });
    });

    it('versucht es bei einer Störung von GitHub später noch einmal, höchstens 30 Minuten', async () => {
      const github = githubNachbauen([paketBauen(s)]);
      const id = await bestaetigt(abhaengigkeiten(github));
      let aufrufe = 0;
      const gestoert = abhaengigkeiten(() => {
        aufrufe += 1;
        return Promise.resolve(new Response('', { status: 503 }));
      });

      expect(await laufSchritt(gestoert, new Date())).toBe('nichts');
      expect(await laufSchritt(gestoert, new Date())).toBe('nichts');
      expect(aufrufe).toBe(1);
      expect((await antrag(id))?.status).toBe('laeuft');
      expect(await laufSchritt({ ...gestoert, holen: github }, spaeter(3))).toBe('installiert');
    });

    it('lässt den Antrag bei einer Störung der Datenbank in Arbeit und prüft inzwischen weiter', async () => {
      const github = githubNachbauen([paketBauen(s)]);
      const id = await bestaetigt(abhaengigkeiten(github));
      const weg = e.zugaenge.installer;
      const kaputt = new Proxy(weg, { get: (ziel, name) => (name === 'connect' ? () => Promise.reject(new Error('Verbindung weg')) : Reflect.get(ziel, name) as unknown) });
      const abh = abhaengigkeiten(github, { ...e.zugaenge, installer: kaputt });

      await expect(laufSchritt(abh, new Date())).rejects.toThrow('Verbindung weg');
      expect((await antrag(id))?.status).toBe('laeuft');
      const zweite = await pruefungNeu();
      expect(await laufSchritt(abh, new Date())).toBe('geprueft');
      expect((await pruefungLesen(e.pool, zweite))?.status).toBe('geprueft');
    });

    it.each<[string, string, string, () => typeof fetch, RegExp]>([
      ['falsche Adresse', 'https://example.org/x', '1.0.0', () => githubNachbauen([]), /öffentliches Repo auf github\.com/],
      ['Tag fehlt', QUELLE, '9.9.9', () => githubNachbauen([]), /nicht gefunden|gibt es im Repo/],
      ['GitHub nicht erreichbar', QUELLE, '1.0.0', () => () => Promise.reject(new TypeError('fetch failed')), /später erneut versuchen/],
      ['Paket passt nicht', QUELLE, '1.0.0', () => githubNachbauen([paketBauen('cockpit')]), /./],
      ['Zeichen, die die Datenbank nicht speichert', QUELLE, '1.0.0', () => githubNachbauen([paketBauen(s, { manifest: { name: 'a\u0000b' } })]), /./],
    ])('lehnt die Prüfung mit Grund ab und läuft weiter: %s', async (_name, quelle, version, holen, grund) => {
      const id = await pruefungNeu(version, quelle);
      const abh = abhaengigkeiten(holen());

      expect(await laufSchritt(abh, new Date())).toBe('fehlgeschlagen');

      expect(await pruefungLesen(e.pool, id)).toMatchObject({ status: 'abgelehnt', grund: expect.stringMatching(grund) as string });
      expect(await laufSchritt(abh, new Date())).toBe('nichts');
    });
  });

  describe('der Dienst', () => {
    const laufend: { stoppen: () => Promise<void> }[] = [];

    afterEach(async () => {
      await Promise.all(laufend.splice(0).map((dienst) => dienst.stoppen()));
    });

    function starten(version: string, holen: typeof fetch = githubNachbauen([paketBauen(s)]), zusatz: Partial<DienstOptionen> = {}): { stoppen: () => Promise<void> } {
      const ende = new AbortController();
      const fertig = installerDienst({
        installerUrl: e.installerUrl,
        kernUrl: url ?? '',
        leserRolle: e.leserRolle,
        holen,
        log: STUMM,
        version,
        signal: ende.signal,
        taktMs: 30,
        meldeMs: 50,
        stoppMs: 200,
        ...zusatz,
      });
      const dienst = {
        stoppen: () => {
          ende.abort();
          return fertig;
        },
      };
      laufend.push(dienst);
      return dienst;
    }

    const gemeldet = async (): Promise<unknown> => (await e.pool.query('SELECT version FROM cockpit.installer')).rows[0]?.version;

    async function bis(erwartet: () => Promise<boolean>): Promise<void> {
      await expect.poll(erwartet, { timeout: 10_000, interval: 30 }).toBe(true);
    }

    const geprueft = (id: number) => async (): Promise<boolean> => (await pruefungLesen(e.pool, id))?.status === 'geprueft';

    it('nur einer arbeitet; der zweite wartet still und übernimmt nach dem Ende des ersten', async () => {
      const erster = starten('erster');
      await bis(async () => (await gemeldet()) === 'erster');
      let aufrufeZweiter = 0;
      const github = githubNachbauen([paketBauen(s)]);
      starten('zweiter', (eingabe, init) => {
        aufrufeZweiter += 1;
        return github(eingabe, init);
      });
      const pruefung = await pruefungNeu();
      await bis(geprueft(pruefung));
      await warten(300);
      expect(await gemeldet()).toBe('erster');
      expect(aufrufeZweiter).toBe(0);

      await erster.stoppen();

      await bis(async () => (await gemeldet()) === 'zweiter');
    });

    it('verbindet neu, wenn die Datenbank seine Verbindungen beendet', async () => {
      starten('dienst');
      await bis(async () => (await gemeldet()) === 'dienst');

      await e.pool.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = $1', [e.installerRolle]);
      await e.pool.query('UPDATE cockpit.installer SET version = $1', ['alt']);

      await bis(async () => (await gemeldet()) === 'dienst');
      await bis(geprueft(await pruefungNeu()));
    });

    it('bricht bei Verlust der Sperre den laufenden Schritt ab: erst die neue Amtszeit schreibt', async () => {
      let haengen = false;
      let haengt = false;
      let freigeben: () => void = () => undefined;
      const github = githubNachbauen([paketBauen(s)]);
      starten('dienst', async (eingabe, init) => {
        if (haengen) {
          haengen = false;
          haengt = true;
          await new Promise<void>((fertig) => (freigeben = fertig));
        }
        return github(eingabe, init);
      });
      const pruefung = await pruefungNeu();
      await bis(geprueft(pruefung));
      haengen = true;
      const id = await antragNeu(pruefung);
      await bis(() => Promise.resolve(haengt));

      await e.pool.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = $1', [e.installerRolle]);

      await bis(async () => (await antrag(id))?.status === 'erledigt');
      freigeben();
      await warten(200);
      expect((await antrag(id))?.status).toBe('erledigt');
    });

    it('meldet sich auch während eines langen Schritts', async () => {
      starten('dienst', () => new Promise(() => undefined));
      await pruefungNeu();
      await bis(async () => (await gemeldet()) === 'dienst');
      await warten(200);
      const vorher = await e.pool.query<{ am: Date }>('SELECT gemeldet_am AS am FROM cockpit.installer');

      await bis(async () => ((await e.pool.query<{ am: Date }>('SELECT gemeldet_am AS am FROM cockpit.installer')).rows[0]?.am.getTime() ?? 0) > (vorher.rows[0]?.am.getTime() ?? 0));
    });

    it('endet trotz hängendem Schritt in begrenzter Zeit und gibt Sperre und Modulrolle frei', async () => {
      let haengen = false;
      let haengt = false;
      const github = githubNachbauen([zweiSchritte()]);
      const dienst = starten('dienst', (eingabe, init) => {
        if (haengen) {
          haengt = true;
          return new Promise(() => undefined);
        }
        return github(eingabe, init);
      });
      const pruefung = await pruefungNeu();
      await bis(geprueft(pruefung));
      // Eine offene Modulrolle wie nach einem Absturz, dann ein Schritt, der nicht endet.
      const id = await antragNeu(pruefung);
      await bis(async () => (await antrag(id))?.status === 'erledigt');
      await e.pool.query(`ALTER ROLE ${e.modulRolle} LOGIN`);
      haengen = true;
      await pruefungNeu();
      await bis(() => Promise.resolve(haengt));

      await dienst.stoppen();

      expect(await rolleOffen()).toBe(false);
      expect((await e.pool.query(`SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`)).rowCount).toBe(0);
    });
  });
});

describe.skipIf(!url)('Installer als Prozess (echte Datenbank)', () => {
  let e: Einrichtung;

  beforeAll(async () => {
    e = await einrichtungAnlegen(url ?? '');
    await e.einrichten();
  });

  afterAll(async () => {
    await e.pool.query('DELETE FROM cockpit.installer');
    await e.abbauen();
  });

  const umgebung = (): Record<string, string> => ({ COCKPIT_INSTALLER_URL: e.installerUrl, DATABASE_URL: url ?? '', COCKPIT_LESER_URL: e.leserUrl });

  function starten(werte: Record<string, string>) {
    const prozess = spawn(process.execPath, ['--import', 'tsx', 'src/installer/index.ts'], { env: { PATH: process.env.PATH, ...werte } });
    let stdout = '';
    let stderr = '';
    prozess.stdout.on('data', (teil: Buffer) => (stdout += teil.toString()));
    prozess.stderr.on('data', (teil: Buffer) => (stderr += teil.toString()));
    const ende = new Promise<{ code: number | null; stdout: string; stderr: string }>((fertig) => prozess.on('close', (code) => fertig({ code, stdout, stderr })));
    return { prozess, ende };
  }

  it.each(['COCKPIT_INSTALLER_URL', 'DATABASE_URL', 'COCKPIT_LESER_URL'])('nennt das fehlende %s und endet mit 1', async (name) => {
    const { code, stderr } = await starten({ ...umgebung(), [name]: '' }).ende;
    expect(code).toBe(1);
    expect(stderr).toContain(`${name} ist nicht gesetzt`);
  });

  it('endet mit 3, wenn das Schema cockpit nicht auf dem Stand ist', async () => {
    const leer = new URL(url ?? '');
    leer.pathname = '/postgres';
    const { code, stderr } = await starten({ ...umgebung(), DATABASE_URL: leer.toString() }).ende;
    expect(code).toBe(3);
    expect(stderr).toContain('migrieren');
  });

  it('startet nicht mit einem Superuser als Installer', async () => {
    const { code, stderr } = await starten({ ...umgebung(), COCKPIT_INSTALLER_URL: url ?? '' }).ende;
    expect(code).toBe(1);
    expect(stderr).toContain('Superuser');
  });

  it('meldet sich, schreibt JSON-Zeilen ohne Passwörter und endet bei SIGTERM mit 0', async () => {
    const { prozess, ende } = starten(umgebung());
    await expect.poll(() => installerStand(e.pool, new Date()), { timeout: 10_000 }).toBe('verbunden');

    prozess.kill('SIGTERM');
    const { code, stdout } = await ende;

    expect(code).toBe(0);
    const zeilen = stdout.trim().split('\n').map((text) => JSON.parse(text) as { msg: string });
    expect(zeilen.map((zeile) => zeile.msg)).toEqual(['Installer arbeitet', 'Installer beendet']);
    expect(stdout).not.toContain(new URL(e.installerUrl).password);
  });
});
