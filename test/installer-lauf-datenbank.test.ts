/**
 * Der Installer als Dienst (COPI-261, `src/installer/lauf.ts`, `dienst.ts`) gegen eine echte PostgreSQL, mit den echten Rollen und
 * ohne Netz: GitHub ist nachgebaut. Läuft nur mit `TEST_DATABASE_URL`.
 */
import { spawn } from 'node:child_process';
import { setTimeout as warten } from 'node:timers/promises';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Zugang } from '../src/auth/berechtigung.js';
import { installerDienst, verbindungenErstellen, type DienstOptionen } from '../src/installer/dienst.js';
import type { Zugaenge } from '../src/installer/einspielen.js';
import { installerStand } from '../src/installer/installer-speicher.js';
import { laufSchritt, type LaufAbhaengigkeiten, type Log } from '../src/installer/lauf.js';
import type { Paket } from '../src/installer/paket.js';
import { pruefungAnfragen, pruefungLesen } from '../src/installer/pruefung-speicher.js';
import { agentPasswortSetzen, ModulRollen, verbindenAlsErstellen } from '../src/installer/rollen.js';
import { viewZugangErstellen } from '../src/module/view-zugang.js';
import { zugangLesenMitPosteingang } from '../src/posteingang/lesen.js';
import { buildApp } from '../src/server/app.js';
import { eingriffLesen } from '../src/status/eingriff-speicher.js';
import { instanzAngaben, paketVersionLesen } from '../src/status/instanz.js';
import { codePaket } from './modul-code-hilfen.js';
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
    // Eine Selbstmeldung eines Cockpits aus einer anderen Testdatei hielte den Dienst an.
    await e.pool.query('DELETE FROM cockpit.instanz');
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

  /** Der Zeitpunkt in der Datenbank lässt sich nur ohne den Trigger der Statuskette zurücksetzen. */
  async function vor31Minuten(id: number): Promise<void> {
    const client = await e.pool.connect();
    try {
      await client.query(`SET session_replication_role = replica`);
      await client.query(`UPDATE cockpit.eingriff SET laeuft_seit = now() - interval '31 minutes' WHERE id = $1`, [id]);
    } finally {
      await client.query(`SET session_replication_role = DEFAULT`);
      client.release();
    }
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

    it('lehnt ein Modul mit Code erst nach seinen Prüfungen ab, weil die Instanz dafür nicht eingerichtet ist', async () => {
      const paket = codePaket({ schema: s });
      const pruefen = async (fremderCode: readonly string[], version: string): Promise<unknown> => {
        const id = await pruefungNeu(version);
        await laufSchritt({ ...abhaengigkeiten(githubNachbauen([paket])), fremderCode }, new Date());
        return pruefungLesen(e.pool, id);
      };

      expect(await pruefen([], '1.0.0')).toMatchObject({ status: 'abgelehnt', grund: 'Code aus fremden Quellen erlaubt nur der Server: COCKPIT_FREMDER_CODE.' });
      expect(await pruefen(['beispiel/modul'], '1.0.0')).toMatchObject({ status: 'abgelehnt', grund: expect.stringMatching(/^Dieses Cockpit ist für Module mit Code nicht eingerichtet\. Siehe Betreuer-Handbuch/) as string });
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

      await vor31Minuten(id);
      expect(await laufSchritt(abhaengigkeiten(github), new Date())).toBe('fehlgeschlagen');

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

    it('sucht für ein installiertes Paket erst danach neue Versionen, in dem Repo, aus dem es kam', async () => {
      const github = githubNachbauen([paketBauen(s)]);
      const anfragen: string[] = [];
      const abh = abhaengigkeiten((eingabe, init) => {
        anfragen.push(String(eingabe));
        return String(eingabe).includes('/matching-refs/') ? Promise.resolve(Response.json([{ ref: 'refs/tags/v1.1.0' }])) : github(eingabe, init);
      });
      await bestaetigt(abh);
      expect(await laufSchritt(abh, new Date())).toBe('installiert');

      expect(await laufSchritt(abh, new Date())).toBe('versionen');

      expect(anfragen.at(-1)).toBe('https://api.github.com/repos/beispiel/modul/git/matching-refs/tags/v');
      expect((await e.pool.query('SELECT neueste_version FROM cockpit.modul_quelle_stand WHERE modul_kennung = $1', [KENNUNG])).rows).toEqual([{ neueste_version: '1.1.0' }]);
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

    it('zählt die Pause ab dem Fehler, nicht ab dem Beginn des Schritts', async () => {
      await bestaetigt(abhaengigkeiten(githubNachbauen([paketBauen(s)])));
      let aufrufe = 0;
      const gestoert = abhaengigkeiten(() => {
        aufrufe += 1;
        return Promise.resolve(new Response('', { status: 503 }));
      });

      // Ein Schritt, der zehn Minuten vor seinem Fehler begann.
      await laufSchritt(gestoert, spaeter(-10));
      await laufSchritt(gestoert, new Date());

      expect(aufrufe).toBe(1);
    });

    it('schließt eine Prüfung, die seit mehr als 30 Minuten offen ist, ohne sie noch einmal zu versuchen', async () => {
      const alt = await e.pool.query<{ id: number }>(
        `INSERT INTO cockpit.modul_pruefung (quelle, version, angefragt_von, angefragt_am) VALUES ($1, '1.0.0', 'konto-1', now() - interval '31 minutes') RETURNING id::int AS id`,
        [QUELLE],
      );
      const neu = await pruefungNeu();
      let aufrufe = 0;
      const github = githubNachbauen([paketBauen(s)]);
      const warnungen: { felder: object; meldung: string }[] = [];
      const abh: LaufAbhaengigkeiten = {
        ...abhaengigkeiten((eingabe, init) => {
          aufrufe += 1;
          return github(eingabe, init);
        }),
        log: { ...STUMM, warn: (felder, meldung) => void warnungen.push({ felder, meldung }) },
      };

      expect(await laufSchritt(abh, new Date())).toBe('fehlgeschlagen');
      expect(warnungen).toEqual([{ felder: { pruefungen: 1 }, meldung: 'Prüfungen verfallen: länger als 30 Minuten offen' }]);

      expect(await pruefungLesen(e.pool, alt.rows[0]?.id ?? 0)).toMatchObject({ status: 'abgelehnt', grund: expect.stringMatching(/bitte erneut prüfen/) as string });
      expect(aufrufe).toBe(0);
      expect(await laufSchritt(abh, new Date())).toBe('geprueft');
      expect((await pruefungLesen(e.pool, neu))?.status).toBe('geprueft');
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

  describe('die Verbindungen einer Amtszeit', () => {
    const optionen = () => ({ installerUrl: e.installerUrl, kernUrl: url ?? '', leserRolle: e.leserRolle, log: STUMM });

    it.each(['installer', 'kern'] as const)('gekappt kommt auch eine Verbindung nicht durch, die gerade aufgebaut wird: %s', async (name) => {
      const verbindungen = verbindungenErstellen(optionen());
      const unterwegs = verbindungen.zugaenge[name].connect();
      verbindungen.kappen();

      await expect(
        unterwegs.then(async (client) => {
          try {
            return await client.query('SELECT 1');
          } finally {
            client.release(true);
          }
        }),
      ).rejects.toThrow();
    });

    it('gilt auch für die Verbindung als Modulrolle', async () => {
      const verbindungen = verbindungenErstellen(optionen());
      const passwort = new URL(e.installerUrl).password;
      const unterwegs = verbindungen.zugaenge.verbindenAls(e.installerRolle, passwort);
      verbindungen.kappen();

      await expect(unterwegs).rejects.toThrow(/Sperre abgegeben/);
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

    /** Wie viele Sitzungen dieser Datenbank die Sperre des Installers halten (`granted`) oder auf sie warten. */
    const sperren = async (gehalten: boolean): Promise<number> =>
      (
        await e.pool.query(
          `SELECT 1 FROM pg_locks WHERE locktype = 'relation' AND mode = 'ExclusiveLock' AND granted = $1 AND relation = 'cockpit.installer_sperre'::regclass
              AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`,
          [gehalten],
        )
      ).rowCount ?? 0;

    /** Beendet jede Sitzung der Installer dieser Datenbank und nennt ihre Prozesse. */
    async function verbindungenBeenden(): Promise<number[]> {
      const sitzungen = await e.pool.query<{ pid: number }>(`SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND application_name LIKE 'cockpit-installer%'`);
      const pids = sitzungen.rows.map((zeile) => zeile.pid);
      await e.pool.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE pid = ANY($1)', [pids]);
      return pids;
    }

    /** Nimmt die Sperre in einer eigenen Transaktion; wartet, wenn ein anderer sie hat. */
    const SPERRE_NEHMEN = 'BEGIN; LOCK TABLE cockpit.installer_sperre IN EXCLUSIVE MODE';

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

      await verbindungenBeenden();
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
      // Der Test stellt sich nach der Sperre an und bekommt sie vor dem Dienst: eine neue Amtszeit beginnt erst später.
      const nachfolger = await e.pool.connect();
      try {
        const erlangt = nachfolger.query(SPERRE_NEHMEN);
        await bis(async () => (await sperren(false)) === 1);
        const beendet = await verbindungenBeenden();
        await erlangt;
        // Sonst greift der alte Schritt manchmal eine sterbende Verbindung aus dem Pool und scheitert auch ohne Kappen.
        await bis(async () => (await e.pool.query('SELECT 1 FROM pg_stat_activity WHERE pid = ANY($1)', [beendet])).rowCount === 0);
        await warten(200);

        // Der alte Schritt holt jetzt sein Paket und hat noch alles zu schreiben.
        freigeben();
        await warten(1000);

        expect((await antrag(id))?.status).toBe('laeuft');
        expect((await e.pool.query('SELECT 1 FROM pg_namespace WHERE nspname = $1', [s])).rowCount).toBe(0);
      } finally {
        await nachfolger.query('ROLLBACK');
        nachfolger.release();
      }
      await bis(async () => (await antrag(id))?.status === 'erledigt');
    });

    it('lässt Modul-, Agenten- und Leserolle nicht an die Sperre: sie verzögern den Installer nicht', async () => {
      const rollen = new ModulRollen(e.zugaenge.installer, s, e.leserRolle, true, false);
      await rollen.anlegen();
      const verbinden = verbindenAlsErstellen(e.installerUrl);
      const modul = await verbinden(e.modulRolle, await rollen.oeffnen());
      const agent = await verbinden(e.agentRolle, (await agentPasswortSetzen(e.zugaenge.installer, s)).passwort);
      const leser = await e.leser.connect();
      try {
        for (const sitzung of [modul, agent, leser]) {
          await sitzung.query('BEGIN');
          await expect(sitzung.query('LOCK TABLE cockpit.installer_sperre IN ACCESS EXCLUSIVE MODE')).rejects.toThrow(/permission denied/);
        }
        // Die Transaktionen bleiben offen: was sie bekommen hätten, hielten sie noch.
        starten('dienst');

        await bis(async () => (await gemeldet()) === 'dienst');
      } finally {
        leser.release(true);
        await Promise.all([modul.end(), agent.end()]);
      }
      const rechte = await e.pool.query(
        `SELECT rolle, has_table_privilege(rolle, 'cockpit.installer_sperre', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') AS darf
           FROM unnest($1::text[]) AS rolle`,
        [[e.modulRolle, e.agentRolle, e.leserRolle, e.installerRolle]],
      );
      expect(rechte.rows.map((zeile: { darf: boolean }) => zeile.darf)).toEqual([false, false, false, false]);
      // Nicht `relacl IS NULL`: Vergibt und entzieht eine andere Testdatei Rechte an allen Tabellen, steht dort danach der Eigentümer.
      const fremde = await e.pool.query(`SELECT 1 FROM pg_class c, aclexplode(c.relacl) a WHERE c.oid = 'cockpit.installer_sperre'::regclass AND a.grantee <> c.relowner`);
      expect(fremde.rowCount).toBe(0);
    });

    it('hält die Sperre ohne Snapshot und Transaktionsnummer, auch nach der Lebenszeichen-Abfrage', async () => {
      starten('dienst');
      await bis(async () => (await gemeldet()) === 'dienst');
      const sitzung = async (): Promise<unknown[]> =>
        (
          await e.pool.query(
            `SELECT state, query, backend_xmin AS xmin, backend_xid AS xid FROM pg_stat_activity
              WHERE datname = current_database() AND application_name = 'cockpit-installer-sperre'`,
          )
        ).rows;

      await bis(async () => JSON.stringify(await sitzung()).includes('"query":"SELECT 1"'));
      await warten(100);

      expect(await sitzung()).toEqual([{ state: 'idle in transaction', query: 'SELECT 1', xmin: null, xid: null }]);
    });

    it('behält die Sperre, wo die Datenbank untätige Transaktionen beendet', async () => {
      const datenbank = (await e.pool.query<{ name: string }>('SELECT current_database() AS name')).rows[0]?.name ?? '';
      await e.pool.query(`ALTER DATABASE "${datenbank}" SET idle_in_transaction_session_timeout = '100ms'`);
      try {
        const warnungen: string[] = [];
        const merken = (_felder: object, meldung: string): void => void warnungen.push(meldung);
        starten('dienst', githubNachbauen([]), { meldeMs: 60_000, log: { info: merken, warn: merken, error: merken } });
        await bis(async () => (await sperren(true)) === 1);

        await warten(500);

        expect(await sperren(true)).toBe(1);
        expect(warnungen).toEqual(['Installer arbeitet']);
      } finally {
        await e.pool.query(`ALTER DATABASE "${datenbank}" RESET idle_in_transaction_session_timeout`);
      }
    });

    it('lässt pg_dump lesen, während er die Sperre hält', async () => {
      starten('dienst');
      await bis(async () => (await sperren(true)) === 1);
      const sicherung = await e.pool.connect();
      try {
        await sicherung.query('BEGIN; LOCK TABLE cockpit.installer_sperre IN ACCESS SHARE MODE NOWAIT');
      } finally {
        await sicherung.query('ROLLBACK');
        sicherung.release();
      }
    });

    it('wartet auf die Sperre mit genau einer Zeile im Log, die ihren Halter nennt', async () => {
      starten('erster');
      await bis(async () => (await gemeldet()) === 'erster');
      const meldungen: { felder: object; meldung: string }[] = [];
      const merken = (felder: object, meldung: string): void => void meldungen.push({ felder, meldung });
      starten('zweiter', githubNachbauen([]), { log: { info: merken, warn: merken, error: merken } });

      await warten(300);

      const kern = (await e.pool.query<{ rolle: string }>('SELECT current_user AS rolle')).rows[0]?.rolle;
      expect(meldungen).toEqual([{ felder: { halter: kern }, meldung: 'Installer wartet: ein anderer arbeitet' }]);
    });

    it.each<[string, () => Promise<unknown>, () => Promise<unknown>]>([
      [
        'das Schema neuer ist als sein Image',
        () => e.pool.query(`INSERT INTO cockpit.schema_migrations (id) VALUES ('9999_zukunft')`),
        () => e.pool.query(`DELETE FROM cockpit.schema_migrations WHERE id = '9999_zukunft'`),
      ],
      [
        'das Cockpit eine andere Version meldet',
        () => e.pool.query(`INSERT INTO cockpit.instanz (id, version) VALUES (true, '2.9.0+0123456')`),
        () => e.pool.query(`UPDATE cockpit.instanz SET version = '2.8.0+0123456'`),
      ],
    ])('nimmt keine Arbeit an, solange %s', async (_name, stoeren, beheben) => {
      const meldungen: string[] = [];
      const merken = (_felder: object, meldung: string): void => void meldungen.push(meldung);
      await stoeren();
      try {
        starten('2.8.0', githubNachbauen([paketBauen(s)]), { log: { info: merken, warn: merken, error: merken } });
        const pruefung = await pruefungNeu();
        await warten(400);

        expect((await pruefungLesen(e.pool, pruefung))?.status).toBe('offen');
        expect(await gemeldet()).toBeUndefined();
        expect(meldungen.filter((meldung) => meldung.startsWith('Installer angehalten'))).toHaveLength(1);

        await beheben();
        await bis(geprueft(pruefung));
      } finally {
        await e.pool.query(`DELETE FROM cockpit.schema_migrations WHERE id = '9999_zukunft'`);
        await e.pool.query('DELETE FROM cockpit.instanz');
      }
    });

    it('meldet sich erst, wenn die erste Prüfung ergeben hat, dass er arbeiten darf', async () => {
      await e.pool.query(`INSERT INTO cockpit.instanz (id, version) VALUES (true, '2.9.0+0123456')`);
      const bremse = await e.pool.connect();
      try {
        // Die Prüfung liest die Version des Cockpits und wartet hier, während der Takt der Meldung läuft.
        await bremse.query('BEGIN; LOCK TABLE cockpit.instanz IN ACCESS EXCLUSIVE MODE');
        starten('2.8.0');
        await bis(async () => (await e.pool.query(`SELECT 1 FROM pg_locks WHERE relation = 'cockpit.instanz'::regclass AND NOT granted`)).rowCount === 1);
        await warten(300);

        expect(await gemeldet()).toBeUndefined();
      } finally {
        await bremse.query('ROLLBACK');
        bremse.release();
        await e.pool.query('DELETE FROM cockpit.instanz');
      }
      await bis(async () => (await gemeldet()) === '2.8.0');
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
      expect(await sperren(true)).toBe(0);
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

  it.each([
    ['COCKPIT_PRIVATE_QUELLE', 'https://module.example.com', 'gehören zusammen'],
    ['COCKPIT_LIZENZSCHLUESSEL', 'kunde:probewert-nur-hier', 'gehören zusammen'],
    ['COCKPIT_PRIVATE_QUELLE', 'http://module.example.com', 'COCKPIT_PRIVATE_QUELLE ist ungültig'],
  ])('hält bei halber oder falscher Angabe an (%s=%s), ohne den Wert zu nennen', async (name, wert, grund) => {
    const { code, stdout, stderr } = await starten({ ...umgebung(), [name]: wert }).ende;
    expect(code).toBe(1);
    expect(stderr).toContain(grund);
    expect(stdout + stderr).not.toContain('probewert-nur-hier');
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

  it('hält wegen Build-Metadaten in COCKPIT_VERSION nicht an: beide melden gleich', async () => {
    const version = '9.9.9+meta';
    const cockpit = instanzAngaben({ nodeEnv: 'development', version, commit: undefined, digest: undefined }, paketVersionLesen()).version;
    await e.pool.query('DELETE FROM cockpit.installer');
    await e.pool.query('INSERT INTO cockpit.instanz (id, version) VALUES (true, $1) ON CONFLICT (id) DO UPDATE SET version = EXCLUDED.version', [cockpit]);
    try {
      const { prozess, ende } = starten({ ...umgebung(), COCKPIT_VERSION: version });
      await expect.poll(() => installerStand(e.pool, new Date()), { timeout: 10_000 }).toBe('verbunden');

      prozess.kill('SIGTERM');
      expect((await ende).stdout).not.toContain('angehalten');
    } finally {
      await e.pool.query('DELETE FROM cockpit.instanz');
      // Sonst hielte der nächste Test die Meldung dieses Prozesses für die seines eigenen.
      await e.pool.query('DELETE FROM cockpit.installer');
    }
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
