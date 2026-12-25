/**
 * Module mit Code installieren und zurücknehmen (COPI-261, `src/installer/code-ablage.ts`) gegen eine echte PostgreSQL und ein echtes
 * Verzeichnis. GitHub ist nachgebaut, das Cockpit auch: es meldet zu jedem neuen Stand, was der Test vorgibt.
 */
import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as warten } from 'node:timers/promises';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { aufMeldungWarten, codeAbgleichen, codeAblegen, standUmschalten, type Bezug } from '../src/installer/code-ablage.js';
import { installerDienst } from '../src/installer/dienst.js';
import { installationPruefen, modulInstallieren, type Zugaenge } from '../src/installer/einspielen.js';
import { InstallationsFehler } from '../src/installer/rollen.js';
import { laufSchritt, type LaufAbhaengigkeiten, type Log } from '../src/installer/lauf.js';
import type { Paket } from '../src/installer/paket.js';
import { pruefungAnfragen, pruefungLesen } from '../src/installer/pruefung-speicher.js';
import { codeModuleLaden, type CodeErgebnis } from '../src/module/code/laden.js';
import { lauschenMelden, moduleMelden } from '../src/module/code/meldung-speicher.js';
import { BEOBACHTEN_MS, STILLE_MS } from '../src/module/code/zeiten.js';
import type * as Signatur from '../src/module/code/signatur.js';
import { summeBilden } from '../src/module/code/signatur.js';
import { ordnerPruefen, standLesen, standSchreiben, zugaengeLesen, zugaengeSchreiben, type CodeStand } from '../src/module/code/verzeichnis.js';
import { manifestAusText, type ModulManifest } from '../src/module/manifest/schema.js';
import { eingriffLesen } from '../src/status/eingriff-speicher.js';
import { adresseAls, antragAnlegen, einrichtungAnlegen, githubNachbauen, grundMigration, KENNUNG, listenView, migration, paketBauen, registryLeeren, type Einrichtung } from './installer-hilfen.js';
import { codeModulEintragen, codeOrdnerEntfernen, codePaket, leererOrdner, mitDateien, paketAblegen, paketOhneAnsicht, schluesselPaar, unterschreiben, type CodeWunsch } from './modul-code-hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

/** Nur für diesen Test: geprüft wird gegen den hier erzeugten Schlüssel, wo keiner mitgegeben wird. */
const herausgeber = vi.hoisted(() => ({ oeffentlich: '' }));
vi.mock('../src/module/code/signatur.js', async (original) => {
  const echt = await original<typeof Signatur>();
  return {
    ...echt,
    signaturPruefenModul: (...[paket, manifest, schluessel]: Parameters<typeof echt.signaturPruefenModul>) =>
      echt.signaturPruefenModul(paket, manifest, schluessel ?? [herausgeber.oeffentlich]),
  };
});

const PAAR = schluesselPaar();
herausgeber.oeffentlich = PAAR.oeffentlich;

const url = testDatenbankUrl;
const QUELLE = 'https://github.com/beispiel/modul';
const ZWEITE_KENNUNG = 'zweitesmodul';
const ZEITEN = { fristMs: 400, beobachtenMs: 60, taktMs: 10 };

afterEach(codeOrdnerEntfernen);

describe('Code im Modulverzeichnis ablegen', () => {
  const fertig = (paket: Paket): Paket => ({ ...paket, inhaltSumme: summeBilden(paket.roh) });

  it('legt nur den Ordner des Pakets an, ersetzt Reste eines abgebrochenen Laufs und einen falschen Inhalt, und lässt den richtigen stehen', async () => {
    const ordner = leererOrdner();
    const paket = fertig(codePaket());
    const eintrag = { kennung: KENNUNG, version: paket.version, inhaltSumme: paket.inhaltSumme };
    const ziel = path.join(ordner, KENNUNG, paket.inhaltSumme);
    mkdirSync(`${ziel}.neu/code`, { recursive: true });
    writeFileSync(path.join(`${ziel}.neu`, 'rest.txt'), 'rest');
    symlinkSync('/etc', path.join(`${ziel}.neu`, 'sql'));

    await codeAblegen(ordner, paket, KENNUNG);
    expect(await ordnerPruefen(ordner, eintrag)).toBe(true);
    expect(readdirSync(ordner)).toEqual([KENNUNG]);
    expect(readdirSync(path.join(ordner, KENNUNG))).toEqual([paket.inhaltSumme]);

    writeFileSync(path.join(ziel, 'fremd.txt'), 'fremd');
    await codeAblegen(ordner, paket, KENNUNG);
    expect(await ordnerPruefen(ordner, eintrag)).toBe(true);

    // Der richtige bleibt: ohne `roh` ließe er sich nicht noch einmal schreiben.
    await codeAblegen(ordner, { ...paket, roh: new Map() }, KENNUNG);
    expect(await ordnerPruefen(ordner, eintrag)).toBe(true);
  });

  it.each([
    ['Kennung', '../aussen', 'a'.repeat(64)],
    ['Prüfsumme', KENNUNG, '../../aussen'],
  ])('baut aus einer ungültigen %s keinen Pfad', async (_name, kennung, inhaltSumme) => {
    const oben = leererOrdner();
    const ordner = path.join(oben, 'module');
    mkdirSync(ordner);

    await expect(codeAblegen(ordner, { ...codePaket(), inhaltSumme }, kennung)).rejects.toThrow(/erwartete Form/);

    expect([readdirSync(oben), readdirSync(ordner)]).toEqual([['module'], []]);
  });

  it('räumt nach einem Fehler den angefangenen Ordner weg', async () => {
    const ordner = leererOrdner();
    const paket = { ...codePaket(), roh: new Map([['a', Buffer.from('x')], ['a/b', Buffer.from('y')]]) };

    await expect(codeAblegen(ordner, paket, KENNUNG)).rejects.toThrow(/nicht beschreiben/);

    expect(readdirSync(path.join(ordner, KENNUNG))).toEqual([]);
  });

  it('rührt den Ordner des nächsten Installers nicht an, wenn die Sperre inzwischen weg ist', async () => {
    const ordner = leererOrdner();
    const paket = fertig(codePaket());
    const ziel = path.join(ordner, KENNUNG, paket.inhaltSumme);
    mkdirSync(ziel, { recursive: true });
    writeFileSync(path.join(ziel, 'vom-naechsten.txt'), '');
    let mal = 0;
    const { signal } = new AbortController();
    signal.throwIfAborted = () => {
      mal += 1;
      if (mal === 2) {
        throw new Error('Sperre weg');
      }
    };

    await expect(codeAblegen(ordner, paket, KENNUNG, signal)).rejects.toThrow('Sperre weg');

    expect(readdirSync(ziel)).toEqual(['vom-naechsten.txt']);
  });

  it('beobachtet länger, als der Aufseher braucht, um einen Hänger zu erkennen und neu zu starten', () => {
    expect(BEOBACHTEN_MS).toBe(45_000);
    expect(BEOBACHTEN_MS).toBeGreaterThanOrEqual(STILLE_MS + 15_000);
  });

  it('nennt den Fehler des Verzeichnisses ohne Pfad', async () => {
    const ordner = path.join(leererOrdner(), 'datei');
    writeFileSync(ordner, '');
    await expect(codeAblegen(ordner, fertig(codePaket()), KENNUNG)).rejects.toThrow(/^Das Modulverzeichnis ließ sich nicht beschreiben \(ENOTDIR\)\.$/);
  });

  it('gibt jedem Umschalten eine neue Nummer und baut nie auf einem beschädigten Stand auf', async () => {
    const ordner = leererOrdner();
    await expect(standUmschalten(ordner, (stand) => stand)).rejects.toThrow(/stand\.json fehlt/);
    await standSchreiben(ordner, { nummer: randomUUID(), module: [] });
    const erstes = await standUmschalten(ordner, (stand) => stand);
    const zweites = await standUmschalten(ordner, () => erstes.nachher);

    expect(zweites.vorher).toEqual(erstes.nachher);
    expect(zweites.nachher.nummer).not.toBe(erstes.nachher.nummer);
    expect(await standLesen(ordner)).toEqual(zweites.nachher);

    writeFileSync(path.join(ordner, 'stand.json'), '{');
    await expect(standUmschalten(ordner, (stand) => stand)).rejects.toThrow(/stand\.json/);
    expect(readFileSync(path.join(ordner, 'stand.json'), 'utf8')).toBe('{');
  });
});

/** `anmelden`: geladen, wenn die Anmeldung mit `zugaenge.json` gelingt, wie in `laden.ts`. */
type Verhalten = 'geladen' | 'schweigt' | 'zweimal' | 'abgelehnt' | 'anmelden' | { readonly grund: string };

describe.skipIf(!url)('Module mit Code installieren (echte Datenbank)', () => {
  let e: Einrichtung;
  let s: string;
  let ordner: string;
  let verhalten: (stand: CodeStand) => Verhalten;
  let zeilen: string[];
  let simulation: AbortController;
  let cockpit: Promise<void>;

  beforeAll(async () => {
    e = await einrichtungAnlegen(url ?? '');
    s = e.schema;
    await e.einrichten();
  });

  beforeEach(async () => {
    await registryLeeren(e.pool);
    await e.pool.query('DELETE FROM cockpit.modul WHERE kennung = $1', [ZWEITE_KENNUNG]);
    await e.pool.query('DELETE FROM cockpit.instanz');
    await e.schemaEntfernen();
    ordner = leererOrdner();
    verhalten = () => 'geladen';
    zeilen = [];
    simulation = new AbortController();
    cockpit = cockpitNachbauen(ordner, simulation.signal);
  });

  afterEach(async () => {
    simulation.abort();
    await cockpit;
  });

  afterAll(async () => {
    await registryLeeren(e.pool);
    await e.pool.query('DELETE FROM cockpit.modul WHERE kennung = $1', [ZWEITE_KENNUNG]);
    await e.pool.query('DELETE FROM cockpit.installer');
    await e.abbauen();
  });

  async function starten(stand: CodeStand, wie: Verhalten): Promise<void> {
    const start = { id: randomUUID(), stand };
    // Wie `laden.ts`: ein Eintrag mit Grund lädt nicht.
    const abgelehnt = wie === 'abgelehnt' || (wie === 'anmelden' && !(await anmeldungGelingt()));
    const gescheitert = stand.module.flatMap(({ kennung, grund }) => {
      const eigenes = kennung === KENNUNG;
      const warum = grund ?? (eigenes && typeof wie === 'object' ? wie.grund : eigenes && abgelehnt ? 'Anmeldung abgelehnt.' : undefined);
      return warum === undefined ? [] : [{ kennung, grund: warum, ...(grund === undefined && abgelehnt ? { anmeldungAbgelehnt: true as const } : {}) }];
    });
    await moduleMelden(e.pool, start, { geladen: [], gescheitert });
    await lauschenMelden(e.pool, start);
  }

  async function cockpitNachbauen(verzeichnis: string, signal: AbortSignal): Promise<void> {
    let nummer = '';
    while (!signal.aborted) {
      const stand = await standLesen(verzeichnis);
      if (stand.nummer !== nummer) {
        nummer = stand.nummer;
        const wie = verhalten(stand);
        for (let start = 0; start < (wie === 'schweigt' ? 0 : wie === 'zweimal' ? 2 : 1); start += 1) {
          await starten(stand, wie);
        }
      }
      await warten(5);
    }
  }

  /** Bis das nachgebaute Cockpit den Stand gemeldet hat, der jetzt gilt; danach meldet es von selbst nichts mehr. */
  async function gemeldet(): Promise<CodeStand> {
    const jetzt = await standLesen(ordner);
    await expect.poll(async () => (await e.pool.query('SELECT 1 FROM cockpit.modul_code_meldung WHERE stand_nummer = $1 AND kennung IS NULL', [jetzt.nummer])).rowCount).toBeGreaterThan(0);
    return jetzt;
  }

  /** Ein weiterer Start ohne neuen Stand. Er zählt als der jüngste, deshalb erst nach der Meldung des nachgebauten Cockpits. */
  async function nochmalStarten(wie: Verhalten): Promise<void> {
    await starten(await gemeldet(), wie);
  }

  const protokollieren = (felder: object, meldung: string): void => void zeilen.push(`${meldung} ${JSON.stringify(felder)}`);
  const log: Log = { info: protokollieren, warn: protokollieren, error: protokollieren };

  function abhaengigkeiten(pakete: readonly Paket[], zusatz: { zugaenge?: Zugaenge; abbruch?: AbortSignal; ordner?: string } = {}): LaufAbhaengigkeiten {
    const { zugaenge = e.zugaenge, abbruch } = zusatz;
    return {
      zugaenge,
      holen: githubNachbauen(pakete),
      log,
      version: '2.8.0',
      pausen: new Map(),
      fremderCode: ['beispiel/modul'],
      code: { ordner: zusatz.ordner ?? ordner, log, zeiten: ZEITEN, ...(abbruch === undefined ? {} : { abbruch }) },
    };
  }

  const ZWEITE = (): string => migration(s, 2, `ALTER TABLE ${s}.zeile ADD COLUMN zusatz text NOT NULL DEFAULT 'neu';`);
  const eins = (wunsch: CodeWunsch = {}): Paket => codePaket({ schema: s, ...wunsch });
  const zwei = (wunsch: CodeWunsch = {}): Paket =>
    codePaket({ schema: s, version: '1.1.0', migrationen: [grundMigration(s), ZWEITE()], views: { v_modul_liste: listenView(s, 'zusatz') }, ...wunsch });

  async function beantragen(abh: LaufAbhaengigkeiten, version: string): Promise<number> {
    const pruefung = await pruefungAnfragen(e.pool, { quelle: QUELLE, version, konto: 'konto-1' });
    expect(await laufSchritt(abh, new Date())).toBe('geprueft');
    const angelegt = await e.pool.query<{ id: number }>(
      `INSERT INTO cockpit.eingriff (art, modul_kennung, pruefung_id, beantragt_von) VALUES ('modul-installieren', $1, $2, 'konto-1') RETURNING id::int AS id`,
      [KENNUNG, pruefung],
    );
    const id = angelegt.rows[0]?.id ?? 0;
    await e.pool.query(`UPDATE cockpit.eingriff SET status = 'freigegeben' WHERE id = $1`, [id]);
    return id;
  }

  /**
   * Bricht beim n-ten Mal ab, wenn der Lauf sein Signal prüft: vor dem Ablegen, vor dem Umbenennen, vor einem neuen Zugang (steht das Modul
   * schon im Stand, vorher noch vor dem Vermerk dort) und vor dem Umschalten.
   */
  function abbruchBei(n: number): AbortSignal {
    const { signal } = new AbortController();
    let mal = 0;
    signal.throwIfAborted = () => {
      mal += 1;
      if (mal === n) {
        throw new Error('Prozess weg');
      }
    };
    return signal;
  }

  async function installieren(pakete: readonly Paket[], version: string): Promise<{ ergebnis: string; id: number }> {
    const abh = abhaengigkeiten(pakete);
    const id = await beantragen(abh, version);
    return { ergebnis: await laufSchritt(abh, new Date()), id };
  }

  const antrag = async (id: number) => eingriffLesen(e.pool, id, new Date());
  const aktiv = async (): Promise<unknown> => (await e.pool.query('SELECT paket_version FROM cockpit.modul WHERE kennung = $1 AND aktiv', [KENNUNG])).rows[0]?.paket_version;
  const versionen = async (): Promise<number[]> => (await e.pool.query<{ version: number }>(`SELECT version FROM ${s}._migration ORDER BY version`)).rows.map((zeile) => zeile.version);
  const titel = async (): Promise<unknown> => (await e.leser.query(`SELECT titel FROM ${s}.v_modul_liste`)).rows[0]?.titel;
  const eintragZu = (paket: Paket) => ({ kennung: KENNUNG, version: paket.version, inhaltSumme: summeBilden(paket.roh) });
  const stand = async (): Promise<CodeStand['module']> => (await standLesen(ordner)).module;
  const zugang = async () => (await zugaengeLesen(ordner)).get(KENNUNG);
  const codeRolle = async (): Promise<unknown> => (await e.pool.query('SELECT rolcanlogin AS offen, rolpassword IS NOT NULL AS passwort FROM pg_authid WHERE rolname = $1', [e.codeRolle])).rows[0];

  /** Ein weiteres Modul mit Code: in der Registry, mit Ordner und Zugang, aber noch nicht im Stand. */
  async function zweitesModul(): Promise<void> {
    await e.pool.query(
      `INSERT INTO cockpit.modul (kennung, version, block, manifest, block_roh, pruefsumme, herkunft, eingespielt_von, aktiv, aktiv_seit, paket_version, inhalt_summe, view_schema)
       SELECT $2, version, block, manifest, block_roh, pruefsumme, herkunft, eingespielt_von, aktiv, aktiv_seit, paket_version, inhalt_summe, $3 FROM cockpit.modul WHERE kennung = $1 AND aktiv`,
      [KENNUNG, ZWEITE_KENNUNG, `${s}_zwei`],
    );
    paketAblegen(ordner, eins(), ZWEITE_KENNUNG);
    await zugaengeSchreiben(ordner, new Map([...(await zugaengeLesen(ordner)), [ZWEITE_KENNUNG, { rolle: `${s}_zwei_code`, passwort: 'x' }]]));
  }

  async function alsCode(): Promise<pg.Client> {
    const { rolle, passwort } = (await zugang()) ?? { rolle: '', passwort: '' };
    const client = new pg.Client({ connectionString: adresseAls(url ?? '', rolle, passwort) });
    client.on('error', () => undefined);
    await client.connect();
    return client;
  }

  const anmeldungGelingt = () => anmeldungGilt().then(
    () => true,
    () => false,
  );

  async function anmeldungGilt(): Promise<void> {
    const client = await alsCode();
    await client.end();
  }

  describe('Module ohne ansicht (COPI-261, H5)', () => {
    // Nur die dieses Moduls: andere Testdateien legen gleichzeitig Rollen an.
    const rollen = async (): Promise<string[]> =>
      (await e.pool.query<{ name: string }>('SELECT rolname AS name FROM pg_roles WHERE starts_with(rolname, $1) ORDER BY 1', [s])).rows.map((zeile) => zeile.name);
    const zeile = async (): Promise<unknown> =>
      (await e.pool.query('SELECT block, block_roh IS NOT NULL AS roh, view_schema, paket_version FROM cockpit.modul WHERE kennung = $1 AND aktiv', [KENNUNG])).rows[0];
    const schema = async (): Promise<boolean> => ((await e.pool.query('SELECT 1 FROM pg_namespace WHERE nspname = $1', [s])).rowCount ?? 0) > 0;
    const laden = async (): Promise<CodeErgebnis> =>
      codeModuleLaden(ordner, await standLesen(ordner), { databaseUrl: url ?? '', fremderCode: ['beispiel/modul'], kern: '2.8.0', anmelden: () => Promise.reject(new Error('Ein Modul ohne ansicht meldet sich nicht an.')) });
    const neu = (): Paket => paketOhneAnsicht({ version: '1.1.0' });

    it('installiert, aktualisiert und rollt zurück ohne Rolle, Schema, Zugang und Datenbankanmeldung', async () => {
      const vorher = await rollen();

      const erste = await installieren([paketOhneAnsicht()], '1.0.0');
      expect(await antrag(erste.id)).toMatchObject({ status: 'erledigt' });
      expect(await zeile()).toEqual({ block: null, roh: true, view_schema: null, paket_version: '1.0.0' });
      expect(await rollen()).toEqual(vorher);
      expect([await schema(), await zugang()]).toEqual([false, undefined]);
      const erstes = await laden();
      expect(erstes.gescheitert.map((modul) => modul.grund)).toEqual([]);
      expect(erstes.geladen.map((modul) => [modul.manifest.kennung, modul.pool])).toEqual([[KENNUNG, undefined]]);

      const zweite = await installieren([paketOhneAnsicht(), neu()], '1.1.0');
      expect(await antrag(zweite.id)).toMatchObject({ status: 'erledigt' });
      expect(await stand()).toEqual([eintragZu(neu())]);

      verhalten = (jetzt) => (jetzt.module.some((modul) => modul.version === '1.2.0') ? { grund: 'Kein Einstieg.' } : 'geladen');
      const dritte = paketOhneAnsicht({ version: '1.2.0' });
      const { id } = await installieren([paketOhneAnsicht(), neu(), dritte], '1.2.0');
      expect(await antrag(id)).toMatchObject({ status: 'fehlgeschlagen', fehlerGrund: 'Der Code des Moduls ließ sich nicht laden: Kein Einstieg. Der vorige Stand gilt wieder.' });
      expect([await aktiv(), await stand()]).toEqual(['1.1.0', [eintragZu(neu())]]);
      expect([await rollen(), await zugang(), await schema()]).toEqual([vorher, undefined, false]);
    });

    it('behält den Code über zwei Abgleiche und stellt ihn aus der Datenbank wieder her', async () => {
      const paket = unterschreiben(paketOhneAnsicht(), PAAR.privat);
      await installieren([paket], '1.0.0');
      const vorher = await standLesen(ordner);
      const rollenVorher = await rollen();
      const bezug: Bezug = { holen: githubNachbauen([]), fremderCode: ['beispiel/modul'], ruht: () => false, ruhenLassen: () => undefined, geprueft: () => false, geprueftMerken: () => undefined };
      const umgebung = { ordner, log, zeiten: ZEITEN };

      await codeAbgleichen(e.zugaenge, umgebung, bezug);
      await codeAbgleichen(e.zugaenge, umgebung, bezug);
      expect(await standLesen(ordner)).toEqual(vorher);

      rmSync(path.join(ordner, KENNUNG), { recursive: true });
      await codeAbgleichen(e.zugaenge, umgebung, bezug);
      expect(await ordnerPruefen(ordner, { kennung: KENNUNG, version: '1.0.0', inhaltSumme: summeBilden(paket.roh) })).toBe(true);
      expect((await stand()).map((eintrag) => eintrag.grund)).toEqual([undefined]);
      expect([await rollen(), await zugang()]).toEqual([rollenVorher, undefined]);
    });

    it('lehnt ein Update ab, das die ansicht hinzufügt oder entfernt', async () => {
      await installieren([paketOhneAnsicht()], '1.0.0');
      expect(await installationPruefen(e.pool, zwei(), ['beispiel/modul'], ordner)).toEqual({
        ok: false,
        grund: expect.stringMatching(/hat keine ansicht.*Ein Update kann eine ansicht weder hinzufügen noch entfernen/) as unknown,
      });

      await registryLeeren(e.pool);
      await installieren([eins()], '1.0.0');
      expect(await installationPruefen(e.pool, neu(), ['beispiel/modul'], ordner)).toEqual({
        ok: false,
        grund: expect.stringMatching(/hat eine ansicht.*Ein Update kann eine ansicht weder hinzufügen noch entfernen/) as unknown,
      });
    });

    it.each(['sql/views/v_modul_x.sql', 'sql/rechte.sql', 'sql/lager/0001_a.sql'])('lehnt %s ab, denn es gibt kein Schema', async (datei) => {
      const paket = paketOhneAnsicht({ dateien: { [datei]: 'SELECT 1;' } });
      expect(await installationPruefen(e.pool, paket, ['beispiel/modul'], ordner)).toEqual({ ok: false, grund: expect.stringContaining(datei) as unknown });
    });
  });

  describe('Reihenfolge und Erfolg', () => {
    it('erledigt den Antrag erst nach der Meldung und zeigt bis dahin die alten Views', async () => {
      await installieren([eins()], '1.0.0');
      const abh = abhaengigkeiten([eins(), zwei()]);
      const id = await beantragen(abh, '1.1.0');
      verhalten = () => 'schweigt';
      const lauf = laufSchritt(abh, new Date());
      await expect.poll(stand).toEqual([eintragZu(zwei())]);
      const beimLaden = { status: (await antrag(id))?.status, titel: await titel(), aktiv: await aktiv(), versionen: await versionen() };
      await starten(await standLesen(ordner), 'geladen');

      expect(await lauf).toBe('installiert');
      expect(beimLaden).toEqual({ status: 'laeuft', titel: 'Erste', aktiv: '1.0.0', versionen: [1, 2] });
      expect((await antrag(id))?.status).toBe('erledigt');
      expect([await titel(), await aktiv()]).toEqual(['neu', '1.1.0']);
    });

    it('legt den Zugang einmal an, behält ihn beim Update und lässt den vorigen Ordner liegen', async () => {
      expect((await installieren([eins()], '1.0.0')).ergebnis).toBe('installiert');
      const erster = await zugang();
      await anmeldungGilt();

      expect((await installieren([eins(), zwei()], '1.1.0')).ergebnis).toBe('installiert');

      expect(await zugang()).toEqual(erster);
      expect(readdirSync(path.join(ordner, KENNUNG)).sort()).toEqual([eins(), zwei()].map((paket) => summeBilden(paket.roh)).sort());
      expect(readdirSync(ordner).sort()).toEqual([KENNUNG, 'stand.json', 'zugaenge.json']);
      const gespeichert = await e.pool.query('SELECT to_jsonb(x)::text AS zeile FROM cockpit.eingriff x UNION ALL SELECT to_jsonb(p)::text FROM cockpit.protokoll p');
      expect(erster?.passwort).toMatch(/^.{40,}$/);
      expect(JSON.stringify([zeilen, gespeichert.rows])).not.toContain(erster?.passwort);
    });

    describe('alte Ordner', () => {
      const drei = (): Paket => zwei({ version: '1.2.0' });
      const ordnerVon = () => readdirSync(path.join(ordner, KENNUNG)).sort();
      const summe = (paket: Paket) => summeBilden(paket.roh);

      it('bleiben nur vom geltenden und vom vorigen Paket; gelöscht wird nur, was wie eine Prüfsumme heißt', async () => {
        await installieren([eins()], '1.0.0');
        await installieren([eins(), zwei()], '1.1.0');
        const draussen = leererOrdner();
        writeFileSync(path.join(draussen, 'bleibt.txt'), '');
        const oben = path.join(ordner, KENNUNG);
        symlinkSync(draussen, path.join(oben, 'b'.repeat(64)));
        mkdirSync(path.join(oben, `${'c'.repeat(64)}.neu`));
        mkdirSync(path.join(oben, 'notizen'));
        mkdirSync(path.join(ordner, ZWEITE_KENNUNG, 'd'.repeat(64)), { recursive: true });

        expect((await installieren([zwei(), drei()], '1.2.0')).ergebnis).toBe('installiert');

        expect(ordnerVon()).toEqual([summe(zwei()), summe(drei()), 'b'.repeat(64), 'notizen'].sort());
        expect(readdirSync(draussen)).toEqual(['bleibt.txt']);
        expect(readdirSync(path.join(ordner, ZWEITE_KENNUNG))).toEqual(['d'.repeat(64)]);
      });

      it('bleiben nach einem gescheiterten Update und nach einer Wiederholung derselben Version', async () => {
        await installieren([eins()], '1.0.0');
        await installieren([eins(), zwei()], '1.1.0');
        verhalten = (neu) => (neu.module[0]?.version === '1.2.0' ? { grund: 'kaputt' } : 'geladen');
        await installieren([zwei(), drei()], '1.2.0');
        expect(ordnerVon()).toEqual([eins(), zwei(), drei()].map(summe).sort());

        expect((await installieren([zwei()], '1.1.0')).ergebnis).toBe('installiert');
        expect(ordnerVon()).toEqual([eins(), zwei(), drei()].map(summe).sort());
      });

      it('lassen sie sich nicht löschen, gelingt die Installation trotzdem, und das Log sagt es', async () => {
        await installieren([eins()], '1.0.0');
        await installieren([eins(), zwei()], '1.1.0');
        const alt = path.join(ordner, KENNUNG, summe(eins()));
        chmodSync(alt, 0o500);
        try {
          expect((await installieren([zwei(), drei()], '1.2.0')).ergebnis).toBe('installiert');
          expect(zeilen.join('\n')).toContain('Alte Ordner des Moduls nicht entfernt');
        } finally {
          chmodSync(alt, 0o700);
        }
      });
    });

    it('lässt Stand und Cockpit bei einem deklarativen Modul in Ruhe', async () => {
      const abh = abhaengigkeiten([paketBauen(s)]);
      const id = await beantragen(abh, '1.0.0');
      const vorher = await standLesen(ordner);
      verhalten = () => 'schweigt';

      expect(await laufSchritt(abh, new Date())).toBe('installiert');

      expect((await antrag(id))?.status).toBe('erledigt');
      expect(await standLesen(ordner)).toEqual(vorher);
    });

    it('nimmt einem Modul, das keinen Code mehr hat, Eintrag, Zugang und Anmeldung, aber erst nach der Bestätigung', async () => {
      await installieren([eins()], '1.0.0');
      const sitzung = await alsCode();
      const beendet = new Promise((fertig) => sitzung.once('end', fertig));
      verhalten = () => 'schweigt';
      const abh = abhaengigkeiten([eins(), paketBauen(s, { version: '1.1.0' })]);
      await beantragen(abh, '1.1.0');
      const lauf = laufSchritt(abh, new Date());
      await expect.poll(stand).toEqual([]);
      const waehrenddessen = await codeRolle();
      await starten(await standLesen(ordner), 'geladen');

      expect(await lauf).toBe('installiert');
      expect(waehrenddessen).toEqual({ offen: true, passwort: true });
      await beendet;
      expect(await codeRolle()).toEqual({ offen: false, passwort: false });
      expect(await zugang()).toBeUndefined();
    });

    it('lehnt ohne beschreibbares Verzeichnis schon bei der Prüfung ab und nennt das Handbuch', async () => {
      const pruefung = await pruefungAnfragen(e.pool, { quelle: QUELLE, version: '1.0.0', konto: 'konto-1' });
      await laufSchritt(abhaengigkeiten([eins()], { ordner: path.join(ordner, 'fehlt') }), new Date());

      expect(await pruefungLesen(e.pool, pruefung)).toMatchObject({ status: 'abgelehnt', grund: expect.stringMatching(/nicht eingerichtet.*Handbuch.*Volume für Module mit Code/) as string });
    });
  });

  it('ein eigenes Modul mit Code verliert ihn nicht durch ein Paket ohne Signatur, weder bei der Prüfung noch bei der Installation', async () => {
    const quelle = { art: 'github', host: 'github.com', besitzer: 'Stefan39', repo: 'modul', fremd: false } as const;
    const manifest = manifestAusText(codePaket({ schema: s, quelle }).dateien.get('cockpit-modul.yaml') ?? '');
    await codeModulEintragen(e.pool, manifest.ok ? manifest.manifest : ({} as ModulManifest), 'a'.repeat(64), s);
    const ohneCode = codePaket({ schema: s, quelle, version: '1.1.0', manifest: { code: undefined } });
    const grund = expect.stringContaining('Auch ein Update ohne Code braucht') as string;

    expect(await installationPruefen(e.pool, ohneCode)).toEqual({ ok: false, grund });
    // Ein Antrag, dessen Prüfung noch ohne Code davor lief.
    const id = await antragAnlegen(e.pool, ohneCode);
    expect(await modulInstallieren(e.zugaenge, ohneCode, id)).toEqual({ ok: false, grund });
    expect(await aktiv()).toBe('1.0.0');
  });

  describe('Rücknahme', () => {
    it.each<[string, Verhalten, RegExp]>([
      ['meldet gescheitert', { grund: 'Der Einstieg exportiert nichts.' }, /Der Einstieg exportiert nichts\./],
      ['meldet nichts', 'schweigt', /nicht gemeldet/],
      ['startet zweimal', 'zweimal', /mehr als einmal/],
    ])('das Modul %s: der vorige Stand gilt wieder', async (_name, wie, grund) => {
      await installieren([eins()], '1.0.0');
      const vorher = { stand: await standLesen(ordner), zugang: await zugang() };
      verhalten = (neu) => (neu.module[0]?.version === '1.1.0' ? wie : 'geladen');

      const { ergebnis, id } = await installieren([eins(), zwei()], '1.1.0');

      expect(ergebnis).toBe('fehlgeschlagen');
      const { fehlerGrund } = (await antrag(id)) ?? {};
      expect(fehlerGrund).toMatch(grund);
      expect(fehlerGrund).toMatch(/Der vorige Stand gilt wieder; die Migrationen bleiben eingespielt\.$/);
      const danach = await standLesen(ordner);
      expect(danach.module).toEqual([eintragZu(eins())]);
      expect(danach.nummer).not.toBe(vorher.stand.nummer);
      expect(await zugang()).toEqual(vorher.zugang);
      await anmeldungGilt();
      expect([await titel(), await aktiv(), await versionen()]).toEqual(['Erste', '1.0.0', [1, 2]]);
      expect(zeilen.join('\n')).not.toContain('vorige Stand meldet sich nicht');
    });

    it('auch wenn erst die neuen Views scheitern', async () => {
      await installieren([eins()], '1.0.0');

      const { id } = await installieren([eins(), zwei({ views: { v_modul_liste: listenView(s, 'gibtesnicht') } })], '1.1.0');

      expect((await antrag(id))?.fehlerGrund).toMatch(/gibtesnicht.*Der vorige Stand gilt wieder/);
      expect(await stand()).toEqual([eintragZu(eins())]);
    });

    it('hält einen langen Grund in der Grenze des Antrags und behält den Hinweis auf die Migrationen', async () => {
      verhalten = () => ({ grund: 'x'.repeat(900) });
      const { id } = await installieren([eins()], '1.0.0');
      expect((await antrag(id))?.fehlerGrund).toMatch(/^.*x….*bleiben eingespielt\.$/);
    });

    it('scheitert die Erstinstallation, bleibt kein Eintrag, und der nächste Schritt schließt den Zugang', async () => {
      verhalten = () => ({ grund: 'kaputt' });
      const abh = abhaengigkeiten([eins()]);
      await beantragen(abh, '1.0.0');
      expect(await laufSchritt(abh, new Date())).toBe('fehlgeschlagen');
      expect(await stand()).toEqual([]);

      await laufSchritt(abh, new Date());

      expect(await zugang()).toBeUndefined();
      expect(await codeRolle()).toEqual({ offen: false, passwort: false });
    });

    it('scheitert erst das Eintragen, sagt der Antrag, dass die Views schon die neuen sind', async () => {
      await installieren([eins()], '1.0.0');
      let neueViews = false;
      // Einmal: Den Antrag muss der Lauf danach noch schließen können.
      const kern = new Proxy(e.pool, {
        get: (ziel, name) => {
          if (name === 'connect' && neueViews) {
            neueViews = false;
            return () => Promise.reject(new InstallationsFehler('Eintragen gescheitert.'));
          }
          const wert = Reflect.get(ziel, name) as unknown;
          return typeof wert === 'function' ? (wert.bind(ziel) as unknown) : wert;
        },
      });
      let mal = 0;
      const verbindenAls: Zugaenge['verbindenAls'] = (rolle, passwort) => {
        mal += 1;
        // Rechte zurück, Buchführung, Migration, Buchführung, Views, Nachprüfung.
        neueViews = mal === 6;
        return e.zugaenge.verbindenAls(rolle, passwort);
      };
      const abh = abhaengigkeiten([eins(), zwei()], { zugaenge: { ...e.zugaenge, kern, verbindenAls } });
      const id = await beantragen(abh, '1.1.0');

      expect(await laufSchritt(abh, new Date())).toBe('fehlgeschlagen');

      expect((await antrag(id))?.fehlerGrund).toBe(
        'Eintragen gescheitert. Der vorige Code gilt wieder. Die Migrationen bleiben eingespielt, und die Views sind schon die neuen; bitte die vorige Version neu installieren.',
      );
      expect(await stand()).toEqual([eintragZu(eins())]);
      expect([await titel(), await aktiv()]).toEqual(['neu', '1.0.0']);

      // Ein neuer Antrag, der schon beim Laden scheitert, weiß es auch.
      verhalten = (neu) => (neu.module[0]?.version === '1.1.0' ? { grund: 'kaputt' } : 'geladen');
      const zweiter = await installieren([eins(), zwei()], '1.1.0');
      expect((await antrag(zweiter.id))?.fehlerGrund).toMatch(/kaputt Der vorige Code gilt wieder\. .*Views sind schon die neuen/);

      expect((await installieren([eins(), zwei()], '1.0.0')).ergebnis).toBe('installiert');
      expect(await titel()).toBe('Erste');
      const dritter = await installieren([eins(), zwei()], '1.1.0');
      expect((await antrag(dritter.id))?.fehlerGrund).toMatch(/Der vorige Stand gilt wieder;/);
    });

    it('meldet sich auch der vorige Stand nicht, sagen es Antrag und Log', async () => {
      await installieren([eins()], '1.0.0');
      verhalten = () => 'schweigt';

      const { ergebnis, id } = await installieren([eins(), zwei()], '1.1.0');

      expect(ergebnis).toBe('fehlgeschlagen');
      expect((await antrag(id))?.fehlerGrund).toMatch(/Der vorige Stand ist wieder eingestellt, aber vom Cockpit nicht bestätigt; die Migrationen bleiben eingespielt\.$/);
      expect(zeilen.join('\n')).toContain('Der vorige Stand meldet sich nicht');
    });
  });

  describe('Pakete aufheben', () => {
    const DREI = (): string => migration(s, 3, `ALTER TABLE ${s}.zeile ADD COLUMN mehr text;`);
    const signiert = (paket: Paket): Paket => unterschreiben(paket, PAAR.privat);
    const pakete = (): Paket[] => [
      signiert(eins()),
      signiert(zwei()),
      signiert(zwei({ version: '1.2.0', migrationen: [grundMigration(s), ZWEITE(), DREI()] })),
    ];
    const aufgehoben = async (): Promise<string[]> =>
      (await e.pool.query<{ platz: string; version: string }>('SELECT platz, version FROM cockpit.modul_paket WHERE kennung = $1 ORDER BY platz', [KENNUNG])).rows.map(
        (zeile) => `${zeile.platz}:${zeile.version}`,
      );

    beforeEach(async () => {
      await e.pool.query('TRUNCATE cockpit.modul_paket');
    });

    it('nach zwei Updates liegen genau zwei Pakete, und aus ihnen kommt der Code ohne die Quelle zurück', async () => {
      for (const version of ['1.0.0', '1.1.0', '1.2.0']) {
        expect((await installieren(pakete(), version)).ergebnis).toBe('installiert');
      }
      expect(await aufgehoben()).toEqual(['aktiv:1.2.0', 'voriger:1.1.0']);

      rmSync(path.join(ordner, KENNUNG), { recursive: true });
      await laufSchritt(abhaengigkeiten([]), new Date());

      expect(await ordnerPruefen(ordner, eintragZu(pakete()[2] ?? eins()))).toBe(true);
    });

    it('ein gescheitertes Nachtragen hält die Erneuerung eines abgelehnten Zugangs nicht auf', async () => {
      await installieren(pakete(), '1.0.0');
      await e.pool.query('TRUNCATE cockpit.modul_paket');
      const vorher = await zugang();
      await nochmalStarten('abgelehnt');

      await laufSchritt(abhaengigkeiten([]), new Date());

      expect((await zugang())?.passwort).not.toBe(vorher?.passwort);
      expect((await stand())[0]?.grund).toBeUndefined();
      expect(await aufgehoben()).toEqual([]);
    });

    it('nach einer Rücknahme ist der aktive Stand der alte', async () => {
      await installieren(pakete(), '1.0.0');
      verhalten = (neu) => (neu.module[0]?.version === '1.1.0' ? { grund: 'kaputt' } : 'geladen');

      expect((await installieren(pakete(), '1.1.0')).ergebnis).toBe('fehlgeschlagen');

      expect(await aufgehoben()).toEqual(['aktiv:1.0.0']);
    });

    it('speichert im selben Schritt wie den Eintrag: scheitert der, bleibt der alte Stand', async () => {
      await installieren(pakete(), '1.0.0');
      await e.pool.query(`CREATE FUNCTION public.paket_test_abbruch() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Antrag gesperrt'; END $$`);
      await e.pool.query(`CREATE TRIGGER paket_test_abbruch BEFORE UPDATE ON cockpit.eingriff FOR EACH ROW WHEN (NEW.status = 'erledigt') EXECUTE FUNCTION public.paket_test_abbruch()`);
      try {
        expect((await installieren(pakete(), '1.1.0')).ergebnis).toBe('fehlgeschlagen');
      } finally {
        await e.pool.query('DROP TRIGGER paket_test_abbruch ON cockpit.eingriff; DROP FUNCTION public.paket_test_abbruch()');
      }

      expect([await aktiv(), await aufgehoben()]).toEqual(['1.0.0', ['aktiv:1.0.0']]);
    });
  });

  describe('Abbruch und Fortsetzung', () => {
    /** Die n-te Verbindung als Modulrolle kommt nicht zustande; ab der `kernAb`-ten auch keine Transaktion des Kerns mehr. */
    function verbindungWeg(n: number, kernAb = Infinity): Zugaenge {
      let mal = 0;
      const kern = new Proxy(e.pool, {
        get: (ziel, name) => {
          if (name === 'connect' && mal >= kernAb) {
            return () => Promise.reject(new Error('Prozess weg'));
          }
          const wert = Reflect.get(ziel, name) as unknown;
          return typeof wert === 'function' ? (wert.bind(ziel) as unknown) : wert;
        },
      });
      return {
        ...e.zugaenge,
        kern,
        verbindenAls: (rolle, passwort) => {
          mal += 1;
          return mal === n ? Promise.reject(new Error('Prozess weg')) : e.zugaenge.verbindenAls(rolle, passwort);
        },
      };
    }

    /** Bricht ab, sobald das Cockpit den neuen Stand sieht. */
    let beimWarten: AbortController;
    beforeEach(() => {
      beimWarten = new AbortController();
    });

    // Verbindungen als Modulrolle beim Update: Rechte zurück, Buchführung, Migration 2, Buchführung, rechte.sql, Views, Nachprüfung.
    it.each<[string, () => { zugaenge?: Zugaenge; abbruch?: AbortSignal }, string]>([
      ['vor der Migration', () => ({ zugaenge: verbindungWeg(3) }), '1.0.0'],
      ['nach der Migration', () => ({ zugaenge: verbindungWeg(4) }), '1.0.0'],
      ['vor den Rechten', () => ({ zugaenge: verbindungWeg(5) }), '1.0.0'],
      ['vor dem Ablegen', () => ({ abbruch: abbruchBei(1) }), '1.0.0'],
      ['vor dem Umbenennen', () => ({ abbruch: abbruchBei(2) }), '1.0.0'],
      ['vor dem Umschalten', () => ({ abbruch: abbruchBei(3) }), '1.0.0'],
      ['beim Warten', () => ({ abbruch: beimWarten.signal }), '1.1.0'],
      ['vor den Views', () => ({ zugaenge: verbindungWeg(6) }), '1.1.0'],
      ['nach den Views', () => ({ zugaenge: verbindungWeg(7) }), '1.1.0'],
      ['vor dem Eintragen', () => ({ zugaenge: verbindungWeg(Infinity, 7) }), '1.1.0'],
    ])('%s: der nächste Installer setzt fort, jede Migration läuft einmal', async (name, stoerung, version) => {
      const pakete = [eins(), zwei({ rechte: 'SELECT 1;' })];
      await installieren(pakete, '1.0.0');
      const erster = await zugang();
      const id = await beantragen(abhaengigkeiten(pakete), '1.1.0');
      verhalten = () => {
        beimWarten.abort();
        return name === 'beim Warten' ? 'schweigt' : 'geladen';
      };

      await expect(laufSchritt(abhaengigkeiten(pakete, stoerung()), new Date())).rejects.toThrow();
      expect((await antrag(id))?.status).toBe('laeuft');
      expect((await stand())[0]?.version).toBe(version);
      const abgebrochen = await standLesen(ordner);
      verhalten = () => 'geladen';

      expect(await laufSchritt(abhaengigkeiten(pakete), new Date())).toBe('installiert');

      expect((await antrag(id))?.status).toBe('erledigt');
      expect([await versionen(), await aktiv(), await titel()]).toEqual([[1, 2], '1.1.0', 'neu']);
      expect(await stand()).toEqual([eintragZu(zwei({ rechte: 'SELECT 1;' }))]);
      expect((await standLesen(ordner)).nummer).not.toBe(abgebrochen.nummer);
      expect(await zugang()).toEqual(erster);
    });

    it.each([
      ['vor dem Ablegen', 1],
      ['vor dem Umbenennen', 2],
      ['vor dem Zugang', 3],
      ['vor dem Umschalten', 4],
    ])('Erstinstallation %s: der nächste Installer setzt fort', async (_name, n) => {
      const id = await beantragen(abhaengigkeiten([eins()]), '1.0.0');
      await expect(laufSchritt(abhaengigkeiten([eins()], { abbruch: abbruchBei(n) }), new Date())).rejects.toThrow('Prozess weg');
      expect([(await antrag(id))?.status, await stand(), (await zugang()) !== undefined]).toEqual(['laeuft', [], n === 4]);

      expect(await laufSchritt(abhaengigkeiten([eins()]), new Date())).toBe('installiert');

      expect([await versionen(), await stand()]).toEqual([[1], [eintragZu(eins())]]);
      await anmeldungGilt();
    });

    it('ein neuer Zugang bekommt seinen Neustart auch, wenn der Lauf vor dem Umschalten endet und nicht mehr zurückkommt', async () => {
      const pakete = [eins(), zwei()];
      await installieren(pakete, '1.0.0');
      const erster = await zugang();
      const id = await beantragen(abhaengigkeiten(pakete), '1.1.0');
      const vorher = await standLesen(ordner);
      await zugaengeSchreiben(ordner, new Map());
      const ohneAbgleich = { ...abhaengigkeiten(pakete, { abbruch: abbruchBei(5) }), pausen: new Map([['code-abgleich', Date.now() + 60_000]]) };
      await expect(laufSchritt(ohneAbgleich, new Date())).rejects.toThrow('Prozess weg');
      const neuer = await zugang();
      expect(neuer?.passwort).not.toBe(erster?.passwort);
      expect((await standLesen(ordner)).nummer).toBe(vorher.nummer);

      await e.pool.query(`UPDATE cockpit.eingriff SET status = 'fehlgeschlagen' WHERE id = $1`, [id]);
      await laufSchritt(abhaengigkeiten(pakete), new Date());

      expect((await standLesen(ordner)).nummer).not.toBe(vorher.nummer);
      expect([await stand(), await zugang()]).toEqual([[eintragZu(eins())], neuer]);
    });

    it('scheitert die Fortsetzung, bevor sie umschaltet, stellt der nächste Schritt den vorigen Stand wieder her', async () => {
      const pakete = [eins(), zwei()];
      await installieren(pakete, '1.0.0');
      const id = await beantragen(abhaengigkeiten(pakete), '1.1.0');
      await expect(laufSchritt(abhaengigkeiten(pakete, { zugaenge: verbindungWeg(5) }), new Date())).rejects.toThrow();
      expect((await stand())[0]?.version).toBe('1.1.0');

      // Der Tag zeigt inzwischen auf etwas anderes.
      const abh = abhaengigkeiten([eins(), mitDateien(zwei(), { 'neu.txt': 'x' })]);
      expect(await laufSchritt(abh, new Date())).toBe('fehlgeschlagen');
      expect((await antrag(id))?.status).toBe('fehlgeschlagen');
      await laufSchritt(abh, new Date());

      expect(await stand()).toEqual([eintragZu(eins())]);
    });
  });

  describe('Abgelehnte Anmeldung', () => {
    const passwortAendern = () => e.pool.query(`ALTER ROLE ${e.codeRolle} PASSWORD 'vom-modul-geaendert'`);

    it('eine Installation erneuert den Zugang einmal und schaltet noch einmal um', async () => {
      await installieren([eins()], '1.0.0');
      const erster = await zugang();
      await passwortAendern();
      verhalten = () => 'anmelden';

      expect((await installieren([eins(), zwei()], '1.1.0')).ergebnis).toBe('installiert');

      expect((await zugang())?.passwort).not.toBe(erster?.passwort);
      expect(await stand()).toEqual([eintragZu(zwei())]);
      await anmeldungGilt();
    });

    it('hilft das nicht, scheitert die Installation nach genau einem neuen Passwort mit klarem Grund', async () => {
      await installieren([eins()], '1.0.0');
      const staende: string[] = [];
      verhalten = (neu) => {
        staende.push(neu.module[0]?.version ?? '');
        return neu.module[0]?.version === '1.1.0' ? 'abgelehnt' : 'geladen';
      };

      const { ergebnis, id } = await installieren([eins(), zwei()], '1.1.0');

      expect(ergebnis).toBe('fehlgeschlagen');
      expect((await antrag(id))?.fehlerGrund).toMatch(/Anmeldung abgelehnt\. Auch ein neues Passwort half nicht\. Der vorige Stand gilt wieder/);
      expect(staende.filter((version) => version === '1.1.0')).toHaveLength(2);
      await anmeldungGilt();
    });

    /** Ein neuer Start des Cockpits ohne neuen Stand, danach ein Abgleich. */
    async function neuStarten(wie: Verhalten): Promise<{ nummer: string; passwort: string | undefined }> {
      await nochmalStarten(wie);
      return abgleichen();
    }

    /** Ein Abgleich; danach hat das Cockpit den Stand gemeldet, der jetzt gilt. */
    async function abgleichen(): Promise<{ nummer: string; passwort: string | undefined }> {
      await laufSchritt(abhaengigkeiten([]), new Date());
      const { nummer } = await gemeldet();
      return { nummer, passwort: (await zugang())?.passwort };
    }

    it('der Abgleich erneuert ihn und schaltet um; nach einem geladenen Start auch beim nächsten Mal', async () => {
      await installieren([eins()], '1.0.0');
      verhalten = () => 'anmelden';
      const erster = await abgleichen();
      await passwortAendern();

      const zweiter = await neuStarten('anmelden');
      expect(zweiter.nummer).not.toBe(erster.nummer);
      expect(zweiter.passwort).not.toBe(erster.passwort);
      await anmeldungGilt();
      expect(await abgleichen()).toEqual(zweiter);

      await passwortAendern();
      expect((await neuStarten('anmelden')).passwort).not.toBe(zweiter.passwort);
      await anmeldungGilt();
    });

    describe('lässt sich das Verzeichnis nicht beschreiben', () => {
      const MINUTE = 60_000;
      const neuePasswoerter = () => zeilen.filter((zeile) => zeile.includes('sein Zugang ist erneuert')).length;
      const pruefwert = async (): Promise<unknown> => (await e.pool.query('SELECT rolpassword FROM pg_authid WHERE rolname = $1', [e.codeRolle])).rows[0];
      const gescheitert = () => zeilen.filter((zeile) => zeile.includes('Zugang nicht erneuert'));

      afterEach(() => chmodSync(ordner, 0o700));

      async function abgelehnt(): Promise<{ stand: CodeStand; pruefwert: unknown }> {
        await installieren([eins()], '1.0.0');
        await laufSchritt(abhaengigkeiten([]), new Date());
        await nochmalStarten('abgelehnt');
        return { stand: await standLesen(ordner), pruefwert: await pruefwert() };
      }

      it('vergibt er kein neues Passwort, ändert nichts und versucht es erst nach einer Pause wieder', async () => {
        const vorher = await abgelehnt();
        const abh = abhaengigkeiten([]);
        const beginn = Date.now();
        chmodSync(ordner, 0o500);

        await laufSchritt(abh, new Date(beginn));
        await laufSchritt(abh, new Date(beginn + 6 * MINUTE));

        expect({ stand: await standLesen(ordner), pruefwert: await pruefwert() }).toEqual(vorher);
        expect(gescheitert()).toHaveLength(1);
        expect(zeilen.join('\n')).not.toContain('Abgleich des Modulverzeichnisses gescheitert');
        chmodSync(ordner, 0o700);
        await laufSchritt(abh, new Date(beginn + 18 * MINUTE));
        expect(neuePasswoerter()).toBe(1);
        await anmeldungGilt();
      });

      it('und fällt das erst nach dem neuen Passwort auf, hält es kein anderes Modul auf', async () => {
        const vorher = await abgelehnt();
        await zweitesModul();
        const { signal } = new AbortController();
        let mal = 0;
        signal.throwIfAborted = () => {
          mal += 1;
          if (mal === 2) {
            // Der Vermerk steht, das Passwort kommt als Nächstes.
            chmodSync(ordner, 0o500);
          }
        };
        const abh = abhaengigkeiten([], { abbruch: signal });
        const melden = abh.log.error.bind(abh.log);
        const code = { ordner, zeiten: ZEITEN, abbruch: signal, log: { ...abh.log, error: (felder: object, meldung: string) => {
          chmodSync(ordner, 0o700);
          melden(felder, meldung);
        } } };
        const beginn = Date.now();

        await laufSchritt({ ...abh, code }, new Date(beginn));

        expect(await pruefwert()).not.toEqual(vorher.pruefwert);
        expect(gescheitert()).toHaveLength(1);
        expect((await stand()).map(({ kennung }) => kennung)).toEqual([KENNUNG, ZWEITE_KENNUNG]);

        const danach = await pruefwert();
        await nochmalStarten('abgelehnt');
        await laufSchritt({ ...abh, code }, new Date(beginn + 6 * MINUTE));
        expect(await pruefwert()).toEqual(danach);

        // Der Vermerk ist weg, das Cockpit neu gestartet und wieder abgelehnt; nach der Pause hilft ein neues Passwort.
        expect((await stand())[0]).not.toHaveProperty('grund');
        await nochmalStarten('abgelehnt');
        await laufSchritt({ ...abh, code }, new Date(beginn + 18 * MINUTE));
        expect(neuePasswoerter()).toBe(1);
        await anmeldungGilt();
      });
    });

    it('hilft das nicht, erneuert er nicht noch einmal, auch nicht nach einem weiteren Start', async () => {
      await installieren([eins()], '1.0.0');
      verhalten = () => 'abgelehnt';
      const erster = await neuStarten('abgelehnt');

      expect(await abgleichen()).toEqual(erster);
      expect(await neuStarten('abgelehnt')).toEqual(erster);
    });

    it('fehlt die Rolle, startet er nichts neu, sagt es im Log, und eine neue Installation legt sie an', async () => {
      await installieren([eins()], '1.0.0');
      const vorher = await standLesen(ordner);
      await e.pool.query(`DROP OWNED BY ${e.codeRolle}; DROP ROLE ${e.codeRolle}`);
      verhalten = () => 'anmelden';

      expect((await neuStarten('anmelden')).nummer).toBe(vorher.nummer);
      expect((await abgleichen()).nummer).toBe(vorher.nummer);
      expect((await stand())[0]).not.toHaveProperty('grund');
      expect(zeilen.filter((zeile) => zeile.includes('gibt es nicht'))).toHaveLength(1);

      expect((await installieren([eins()], '1.0.0')).ergebnis).toBe('installiert');
      await anmeldungGilt();
    });
  });

  describe('auf die Meldung warten', () => {
    const melden = async (...starts: Verhalten[]): Promise<string> => {
      const neu = { nummer: randomUUID(), module: [{ kennung: KENNUNG, version: '1.0.0', inhaltSumme: 'a'.repeat(64) }, { kennung: 'anderes', version: '1.0.0', inhaltSumme: 'b'.repeat(64), grund: 'schon länger kaputt' }] };
      for (const wie of starts) {
        await starten(neu, wie);
      }
      return neu.nummer;
    };

    it('zählt nur das eigene Modul und nur Meldungen zu dieser Nummer', async () => {
      await melden({ grund: 'gehört zu einem anderen Stand' });
      const nummer = await melden('geladen');

      expect(await aufMeldungWarten(e.pool, nummer, { ...ZEITEN, kennung: KENNUNG })).toEqual({ ok: true });
      expect(await aufMeldungWarten(e.pool, nummer, { ...ZEITEN, kennung: 'anderes' })).toEqual({ ok: false, grund: expect.stringContaining('schon länger kaputt') as string });
      expect(await aufMeldungWarten(e.pool, nummer, { ...ZEITEN, kennung: 'fehlt' })).toMatchObject({ ok: false });
    });

    it('sieht einen zweiten Start noch am Ende der Beobachtungszeit', async () => {
      const nummer = await melden('geladen');
      const ergebnis = aufMeldungWarten(e.pool, nummer, { fristMs: 400, beobachtenMs: 300, taktMs: 10, kennung: KENNUNG });
      await warten(150);
      await starten({ nummer, module: [] }, 'geladen');
      expect(await ergebnis).toMatchObject({ ok: false, grund: expect.stringContaining('mehr als einmal') as string });
    });

    it('ein geladenes Modul reicht nicht, solange das Cockpit nicht lauscht', async () => {
      const neu = { nummer: randomUUID(), module: [{ kennung: KENNUNG, version: '1.0.0', inhaltSumme: 'a'.repeat(64) }] };
      await moduleMelden(e.pool, { id: randomUUID(), stand: neu }, { geladen: [], gescheitert: [] });
      expect(await aufMeldungWarten(e.pool, neu.nummer, { ...ZEITEN, fristMs: 60, kennung: KENNUNG })).toMatchObject({ ok: false });
    });
  });

  describe('Abgleich', () => {
    /** Ein Schritt eines neu gestarteten Installers ohne andere Arbeit. */
    const abgleichen = (pakete: readonly Paket[]) => laufSchritt(abhaengigkeiten(pakete), new Date());

    it('schreibt ohne Module mit Code einen leeren Stand, und nur einmal', async () => {
      await abgleichen([]);
      const erster = await standLesen(ordner);
      expect(erster).toEqual({ nummer: expect.stringMatching(/^[0-9a-f-]{36}$/) as string, module: [] });

      await abgleichen([]);
      expect(await standLesen(ordner)).toEqual(erster);
    });

    it('füllt ein leeres Verzeichnis aus der Quelle und legt einen neuen Zugang an', async () => {
      await installieren([eins()], '1.0.0');
      for (const name of readdirSync(ordner)) {
        rmSync(path.join(ordner, name), { recursive: true });
      }

      await abgleichen([eins()]);

      expect(await stand()).toEqual([eintragZu(eins())]);
      expect(await ordnerPruefen(ordner, eintragZu(eins()))).toBe(true);
      await anmeldungGilt();
    });

    it.each<[string, () => { pakete: Paket[]; fremderCode?: string[] }, RegExp]>([
      ['die Summe weicht ab', () => ({ pakete: [mitDateien(eins(), { 'neu.txt': 'x' })] }), /nicht mehr der installierte/],
      ['die Quelle ist weg', () => ({ pakete: [] }), /nicht gefunden/],
      ['der Server erlaubt sie nicht mehr', () => ({ pakete: [eins()], fremderCode: [] }), /COCKPIT_FREMDER_CODE/],
    ])('legt nichts ab und nennt im Stand den Grund, einmal: %s', async (_name, quelle, grund) => {
      await installieren([eins()], '1.0.0');
      rmSync(path.join(ordner, KENNUNG), { recursive: true });
      const { pakete, fremderCode = ['beispiel/modul'] } = quelle();
      const schritt = () => laufSchritt({ ...abhaengigkeiten(pakete), fremderCode }, new Date());

      await schritt();
      const erster = await standLesen(ordner);
      expect(erster.module).toEqual([{ ...eintragZu(eins()), grund: expect.stringMatching(grund) as string }]);
      expect(existsSync(path.join(ordner, KENNUNG))).toBe(false);
      await schritt();
      expect(await standLesen(ordner)).toEqual(erster);

      await abgleichen([eins()]);
      expect(await stand()).toEqual([eintragZu(eins())]);
    });

    it('kürzt einen Grund, der einen Namen aus dem Ordner nennt', async () => {
      await installieren([eins()], '1.0.0');
      symlinkSync('/etc', path.join(ordner, KENNUNG, eintragZu(eins()).inhaltSumme, `a\n${'x'.repeat(200)}`));
      const abh = abhaengigkeiten([]);
      const ruhend = { ...abh, pausen: new Map([[`code:${KENNUNG}`, Date.now() + 60_000]]) };

      await laufSchritt(ruhend, new Date());

      expect((await stand())[0]?.grund).toMatch(/^Der Ordner des Pakets enthält .*: a x+\.$/);
    });

    describe('passt die Registry nicht zum Paket', () => {
      const BEZUG = (pakete: readonly Paket[]): Bezug => ({ holen: githubNachbauen(pakete), fremderCode: ['beispiel/modul'], ruht: () => false, ruhenLassen: () => undefined, geprueft: () => false, geprueftMerken: () => undefined });
      /** Die Registry selbst lässt manche dieser Zeilen nicht zu; hier kommen sie trotzdem. */
      const kernMit = (zeile: object): pg.Pool =>
        ({
          query: async (sql: string, werte: unknown[]) => {
            const ergebnis = await e.pool.query<Record<string, unknown>>(sql, werte);
            return sql.includes("manifest ? 'code'") ? { rows: ergebnis.rows.map((alt) => ({ ...alt, ...zeile })) } : ergebnis;
          },
        }) as unknown as pg.Pool;

      it.each([
        ['Kennung', { kennung: '../aussen' }],
        ['Prüfsumme', { inhaltSumme: '../aussen' }],
      ])('eine ungültige %s schreibt nichts nach draußen und startet das Cockpit nicht immer wieder neu', async (_name, zeile) => {
        await installieren([eins()], '1.0.0');
        const oben = readdirSync(path.dirname(ordner)).filter((name) => name.includes('aussen'));
        const abgleich = () => codeAbgleichen({ installer: e.zugaenge.installer, kern: kernMit(zeile) }, { ordner, log }, BEZUG([eins()]));

        await abgleich();
        const erster = await standLesen(ordner);
        await abgleich();

        expect(await standLesen(ordner)).toEqual(erster);
        expect(erster.module).toEqual([]);
        expect(readdirSync(path.dirname(ordner)).filter((name) => name.includes('aussen'))).toEqual(oben);
        expect(zeilen.join('\n')).toContain('Ungültiger Eintrag in der Registry');
      });

      it.each([
        ['Kennung', { kennung: 'anderes' }],
        ['Version', { version: '1.0.1' }],
        ['Quelle', { quelle: 'github.com/beispiel/umgezogen' }],
      ])('eine andere %s im Manifest wird abgelehnt', async (_name, zeile) => {
        await installieren([eins()], '1.0.0');
        rmSync(path.join(ordner, KENNUNG), { recursive: true });
        const { version = '1.0.0', quelle = QUELLE } = zeile as { version?: string; quelle?: string };
        // GitHub liefert unter der Angabe der Registry das installierte Paket.
        const geliefert = { ...eins(), version, quelle: { ...eins().quelle, repo: quelle.split('/').at(-1) ?? '' } };

        await codeAbgleichen({ installer: e.zugaenge.installer, kern: kernMit(zeile) }, { ordner, log }, { ...BEZUG([geliefert]), fremderCode: ['beispiel/modul', 'beispiel/umgezogen'] });

        expect((await stand())[0]?.grund).toMatch(/passt nicht zum installierten Modul/);
        expect(readdirSync(ordner).sort()).toEqual(['stand.json', 'zugaenge.json']);
      });
    });

    it('ein anderer Grund ändert den Stand ohne neue Nummer: kein Neustart', async () => {
      await installieren([eins()], '1.0.0');
      rmSync(path.join(ordner, KENNUNG), { recursive: true });
      await abgleichen([]);
      const erster = await standLesen(ordner);

      await abgleichen([mitDateien(eins(), { 'neu.txt': 'x' })]);

      const zweiter = await standLesen(ordner);
      expect(zweiter.nummer).toBe(erster.nummer);
      expect(zweiter.module[0]?.grund).toMatch(/nicht mehr der installierte/);
    });

    it.each(['{', '{"nummer":"x","module":[]}'])('baut einen beschädigten Stand aus der Registry wieder auf: %s', async (inhalt) => {
      await installieren([eins()], '1.0.0');
      const erster = await zugang();
      writeFileSync(path.join(ordner, 'stand.json'), inhalt);

      await abgleichen([]);

      expect(await stand()).toEqual([eintragZu(eins())]);
      expect(await zugang()).toEqual(erster);
    });

    it('ersetzt beschädigte Zugänge und startet das Cockpit damit neu', async () => {
      await installieren([eins()], '1.0.0');
      const vorher = await standLesen(ordner);
      writeFileSync(path.join(ordner, 'zugaenge.json'), '{"x": "geheimer-rest');

      await abgleichen([]);

      await anmeldungGilt();
      expect((await standLesen(ordner)).nummer).not.toBe(vorher.nummer);
      expect(zeilen.join('\n')).not.toContain('geheimer-rest');
    });

    it('holt den Neustart nach, wenn er zwischen neuem Zugang und Stand abbricht, ohne noch einmal zu erneuern', async () => {
      await installieren([eins()], '1.0.0');
      const vorher = await standLesen(ordner);
      writeFileSync(path.join(ordner, 'zugaenge.json'), '{');
      // Leere Datei, Vermerk im Stand, Passwort, Umschalten.
      await laufSchritt(abhaengigkeiten([], { abbruch: abbruchBei(4) }), new Date());
      const neuer = await zugang();
      expect(neuer).toBeDefined();
      expect((await standLesen(ordner)).nummer).toBe(vorher.nummer);

      await abgleichen([]);

      expect((await standLesen(ordner)).nummer).not.toBe(vorher.nummer);
      expect([await stand(), await zugang()]).toEqual([[eintragZu(eins())], neuer]);
    });

    describe('eine gescheiterte Beschaffung ruht je Modul', () => {
      const MINUTE = 60_000;

      async function ohneOrdner(pakete: readonly Paket[], zusatz: Partial<LaufAbhaengigkeiten> = {}) {
        await installieren([eins()], '1.0.0');
        rmSync(path.join(ordner, KENNUNG), { recursive: true });
        let anfragen = 0;
        const echt = githubNachbauen(pakete);
        const basis = abhaengigkeiten(pakete);
        const abh = {
          ...basis,
          holen: ((...werte: Parameters<typeof fetch>) => {
            anfragen += String(werte[0]).includes('matching-refs') ? 0 : 1;
            return (zusatz.holen ?? echt)(...werte);
          }) as typeof fetch,
          ...(zusatz.fremderCode === undefined ? {} : { fremderCode: zusatz.fremderCode }),
        };
        const beginn = Date.now();
        return {
          abh,
          /** Anfragen, die der Schritt nach so vielen Minuten stellt. */
          nach: async (minuten: number): Promise<number> => {
            const vorher = anfragen;
            await laufSchritt(abh, new Date(beginn + minuten * MINUTE));
            return anfragen - vorher;
          },
        };
      }

      it('kurz, wenn GitHub gerade nicht antwortet', async () => {
        const { nach } = await ohneOrdner([], { holen: () => Promise.resolve(new Response('', { status: 503 })) });
        expect(await nach(0)).toBeGreaterThan(0);
        const grund = (await stand())[0]?.grund;
        expect([await nach(6), await nach(12)]).toEqual([0, 0]);
        expect((await stand())[0]?.grund).toBe(grund);
        expect(await nach(18)).toBeGreaterThan(0);
      });

      it('Stunden, wenn der Inhalt ein anderer ist; ein neuer Antrag hebt das auf', async () => {
        const { abh, nach } = await ohneOrdner([mitDateien(eins(), { 'neu.txt': 'x' })]);
        expect(await nach(0)).toBeGreaterThan(0);
        expect([await nach(18), await nach(300)]).toEqual([0, 0]);
        expect(await nach(370)).toBeGreaterThan(0);
        expect(abh.pausen.has(`code:${KENNUNG}`)).toBe(true);

        // Er scheitert schon an der Prüfung des Pakets; der Abgleich danach versucht es wieder.
        const pruefung = await e.pool.query<{ id: number }>(`SELECT max(id)::int AS id FROM cockpit.modul_pruefung WHERE status = 'geprueft'`);
        const neu = await e.pool.query<{ id: number }>(
          `INSERT INTO cockpit.eingriff (art, modul_kennung, pruefung_id, beantragt_von) VALUES ('modul-installieren', $1, $2, 'konto-1') RETURNING id::int AS id`,
          [KENNUNG, pruefung.rows[0]?.id],
        );
        await e.pool.query(`UPDATE cockpit.eingriff SET status = 'freigegeben' WHERE id = $1`, [neu.rows[0]?.id]);
        await laufSchritt(abh, new Date());
        expect(abh.pausen.has(`code:${KENNUNG}`)).toBe(false);
      });

      it('fragt GitHub gar nicht, wenn der Server die Quelle nicht erlaubt', async () => {
        const { nach } = await ohneOrdner([eins()], { fremderCode: [] });
        expect(await nach(0)).toBe(0);
        expect((await stand())[0]?.grund).toMatch(/COCKPIT_FREMDER_CODE/);
      });
    });

    it('setzt einen Stand ohne Eintrag in der Registry zurück und schließt dessen Zugang, aber nicht während eines Antrags', async () => {
      const pruefung = await pruefungAnfragen(e.pool, { quelle: QUELLE, version: '1.0.0', konto: 'konto-1' });
      await abgleichen([eins()]);
      const fremd = { kennung: KENNUNG, version: '1.0.0', inhaltSumme: 'a'.repeat(64) };
      await standSchreiben(ordner, { nummer: randomUUID(), module: [fremd] });
      await e.pool.query(`CREATE ROLE ${e.codeRolle} LOGIN PASSWORD 'x'; GRANT ${e.codeRolle} TO ${e.installerRolle} WITH ADMIN OPTION`);
      await zugaengeSchreiben(ordner, new Map([[KENNUNG, { rolle: e.codeRolle, passwort: 'x' }]]));
      const laufend = await e.pool.query<{ id: number }>(
        `INSERT INTO cockpit.eingriff (art, modul_kennung, pruefung_id, beantragt_von) VALUES ('modul-installieren', $1, $2, 'konto-1') RETURNING id::int AS id`,
        [KENNUNG, pruefung],
      );
      const id = laufend.rows[0]?.id ?? 0;
      await e.pool.query(`UPDATE cockpit.eingriff SET status = 'freigegeben' WHERE id = $1`, [id]);
      await e.pool.query(`UPDATE cockpit.eingriff SET status = 'laeuft' WHERE id = $1`, [id]);
      const ruhend = { ...abhaengigkeiten([]), pausen: new Map([[`antrag:${String(id)}`, Date.now() + 60_000]]) };

      await laufSchritt(ruhend, new Date());
      expect([await stand(), await codeRolle()]).toEqual([[fremd], { offen: true, passwort: true }]);

      await e.pool.query(`UPDATE cockpit.eingriff SET status = 'fehlgeschlagen' WHERE id = $1`, [id]);
      await abgleichen([]);
      expect([await stand(), await codeRolle(), await zugang()]).toEqual([[], { offen: false, passwort: false }, undefined]);
    });

    it('läuft zu Beginn und dann erst nach fünf Minuten wieder', async () => {
      const abh = abhaengigkeiten([]);
      const jetzt = Date.now();
      await laufSchritt(abh, new Date(jetzt));
      rmSync(path.join(ordner, 'stand.json'));

      await laufSchritt(abh, new Date(jetzt + 4 * 60_000));
      expect(existsSync(path.join(ordner, 'stand.json'))).toBe(false);
      await laufSchritt(abh, new Date(jetzt + 6 * 60_000));
      expect(existsSync(path.join(ordner, 'stand.json'))).toBe(true);
    });

    it('fehlt der Stand, wenn eine Installation beginnt, läuft er vorher: kein anderes Modul fällt heraus', async () => {
      await installieren([eins()], '1.0.0');
      await zweitesModul();
      const anderes = { ...eintragZu(eins()), kennung: ZWEITE_KENNUNG };
      const abh = abhaengigkeiten([eins(), zwei()]);
      await beantragen(abh, '1.1.0');
      await gemeldet();
      const gesehen: string[] = [];
      verhalten = (neu) => {
        gesehen.push(neu.module.map(({ kennung, version }) => `${kennung} ${version}`).sort().join());
        return 'geladen';
      };
      rmSync(path.join(ordner, 'stand.json'));

      expect(await laufSchritt(abh, new Date())).toBe('installiert');

      expect(gesehen.filter((module) => module !== '')).toEqual([`${KENNUNG} 1.0.0,${ZWEITE_KENNUNG} 1.0.0`, `${KENNUNG} 1.1.0,${ZWEITE_KENNUNG} 1.0.0`]);
      expect(await stand()).toEqual([anderes, eintragZu(zwei())]);
    });

    it('scheitert er, geht die übrige Arbeit weiter', async () => {
      const abh = abhaengigkeiten([paketBauen(s)], { ordner: path.join(ordner, 'fehlt') });
      await pruefungAnfragen(e.pool, { quelle: QUELLE, version: '1.0.0', konto: 'konto-1' });
      expect(await laufSchritt(abh, new Date())).toBe('geprueft');
      expect(zeilen.join('\n')).toContain('Abgleich des Modulverzeichnisses gescheitert');
    });
  });

  it('der Dienst gleicht das Verzeichnis zu Beginn seiner Amtszeit ab', async () => {
    const ende = new AbortController();
    const dienst = installerDienst({
      installerUrl: e.installerUrl,
      kernUrl: url ?? '',
      leserRolle: e.leserRolle,
      holen: githubNachbauen([]),
      log,
      version: 'dienst',
      signal: ende.signal,
      taktMs: 20,
      stoppMs: 200,
      modulverzeichnis: ordner,
    });
    try {
      await expect.poll(async () => (await standLesen(ordner)).nummer, { timeout: 5_000 }).not.toBe('');
    } finally {
      ende.abort();
      await dienst;
    }
  });
});
