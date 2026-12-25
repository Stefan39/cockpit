/**
 * Module mit eigenem Code in der Oberfläche (COPI-261): Prüfseite, Modulliste, Menü und das Ereignis `kern.modul-code-gestoert`, gegen
 * die echte Datenbank und ohne Installer. Läuft nur mit `TEST_DATABASE_URL`.
 */
import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Rolle, Zugang } from '../src/auth/berechtigung.js';
import { modulGlockenEreignisseLesen } from '../src/ereignisse/speicher.js';
import { installerMelden } from '../src/installer/installer-speicher.js';
import { codeAbgeschaltet, type CodeErgebnis } from '../src/module/code/laden.js';
import { lauschenMelden, moduleMelden, type CodeStart } from '../src/module/code/meldung-speicher.js';
import type { CodeModul } from '../src/module/code/routen.js';
import { codeZustand, type CodeLauf } from '../src/module/code/zustand.js';
import type { ModulManifest } from '../src/module/manifest/schema.js';
import { buildApp } from '../src/server/app.js';
import { modulCodeStoerungenMelden } from '../src/status/modul-code-melden.js';
import { FORMULAR_KOPF, formular } from './hilfen.js';
import { CODE } from './modul-code-hilfen.js';
import { EIGENE_QUELLE, installationenAbraeumen, KENNUNG, manifestBeispiel, modulInstalliert, pruefungGeprueft } from './modul-installation-hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

const HOST = 'cockpit.example';
const KONTO = 'code-oberflaeche-konto';
const MODULE = '/verwaltung/system/module';
const SUMME = 'a'.repeat(64);
const ALTE_SUMME = 'b'.repeat(64);
const EIGEN = 'Dieses Modul bringt eigenen Code mit. Die Signatur ist gültig. Nach der Installation startet das Cockpit kurz neu.';
const FREMD =
  'Dieses Modul bringt eigenen Code aus einer fremden Quelle mit. Er kann alles lesen, was das Cockpit lesen kann, auch Zugangsdaten. Installieren Sie es nur, wenn Sie dem Herausgeber vertrauen.';
const VERTRAUT = 'Ich vertraue diesem Herausgeber.';

const manifest = manifestBeispiel({ code: CODE, menue: [{ kennung: 'lager', text: 'Lager-Menü', pfad: `/module/${KENNUNG}` }] });

function laufMit(ergebnis: CodeErgebnis, summe = SUMME): CodeLauf {
  return { stand: { nummer: randomUUID(), module: [{ kennung: KENNUNG, version: '1.0.0', inhaltSumme: summe }] }, ergebnis };
}

function geladen(summe = SUMME, eigenes: ModulManifest = manifest): CodeModul {
  return { manifest: eigenes, ordner: '/gibt-es-nicht', routen: [], pool: undefined as unknown as pg.Pool, summe };
}

const gescheitert = (grund: string): CodeErgebnis => ({ geladen: [], gescheitert: [{ kennung: KENNUNG, grund }] });

describe('Zustand des Modulcodes', () => {
  it('läuft nur, wenn genau das installierte Paket geladen ist', () => {
    const lauf = laufMit({ geladen: [geladen()], gescheitert: [] });

    expect(codeZustand(lauf, KENNUNG, SUMME)).toEqual({ laeuft: true, text: 'Code läuft' });
    expect(codeZustand(lauf, KENNUNG, ALTE_SUMME)).toMatchObject({ laeuft: false, text: 'Code nicht geladen: Der Installer hat diese Version noch nicht bereitgestellt.' });
  });

  it('zählt den Grund einer anderen Version nicht', () => {
    expect(codeZustand(laufMit(gescheitert('Alter Grund.'), ALTE_SUMME), KENNUNG, SUMME).text).not.toContain('Alter Grund');
  });

  it('kürzt einen Grund aus dem Modul auf eine Zeile ohne Zugangsdaten', () => {
    const { text } = codeZustand(laufMit(gescheitert(`Zeile 1\nZeile 2 postgres://rolle:geheim@db/x ${'x'.repeat(900)}`)), KENNUNG, SUMME);

    expect(text).toContain('Code nicht geladen: Zeile 1 Zeile 2 …');
    expect(text).not.toContain('geheim');
    expect(text.length).toBeLessThan(230);
  });

  it('unterscheidet von Hand abgeschaltet und nach drei Abstürzen abgeschaltet', () => {
    const { stand } = laufMit(gescheitert(''));
    const vonHand = codeZustand({ stand, ergebnis: codeAbgeschaltet(stand, 'server') }, KENNUNG, SUMME);
    const aufseher = codeZustand({ stand, ergebnis: codeAbgeschaltet(stand, 'aufseher') }, KENNUNG, SUMME);

    expect([vonHand.text, aufseher.text]).toEqual(['Code abgeschaltet', 'Code abgeschaltet']);
    expect(vonHand.hinweis).toContain('COCKPIT_CODE_AUS');
    expect(aufseher.hinweis).toContain('dreimal in fünf Minuten abgestürzt');
    expect(aufseher.hinweis).toContain('Installieren Sie eine korrigierte Version');
  });
});

describe.skipIf(!testDatenbankUrl)('Module mit Code in der Oberfläche (echte Datenbank)', () => {
  let pool: pg.Pool;
  let app: FastifyInstance;
  let rolle: Rolle;

  const pruefseite = (id: number): string => `${MODULE}/pruefung/${String(id)}`;
  const get = async (url: string): Promise<string> => (await app.inject({ method: 'GET', url })).body;

  async function starten(codeLauf?: CodeLauf): Promise<void> {
    await app?.close();
    const zugang = (): Promise<Zugang> => Promise.resolve({ angemeldet: true, rolle, zweiterFaktorAktiv: true, benutzerId: KONTO, angemeldetSeit: new Date() });
    app = buildApp(
      { nodeEnv: 'test' },
      {
        pool,
        sitzungLesen: () => Promise.resolve({ sitzungVorhanden: true, zweiterFaktorAktiv: true }),
        zugangLesen: zugang,
        logStrom: new Writable({ write: (_t, _k, fertig) => fertig() }),
        ...(codeLauf === undefined ? {} : { codeLauf, codeModule: codeLauf.ergebnis.geladen }),
      },
    );
    await app.ready();
  }

  async function installieren(id: number, felder: Record<string, string>): Promise<LightMyRequestResponse> {
    const inhalt = /<form[^>]*\/installieren"[^]*?<\/form>/.exec(await get(pruefseite(id)))?.[0] ?? '';
    const versteckt = Object.fromEntries([...inhalt.matchAll(/<input type="hidden" name="([a-z]+)" value="([^"]*)"/g)].map((treffer) => [treffer[1] ?? '', treffer[2] ?? '']));
    return app.inject({
      method: 'POST',
      url: `${pruefseite(id)}/installieren`,
      headers: { ...FORMULAR_KOPF, host: HOST, origin: `https://${HOST}` },
      payload: formular({ ...versteckt, ...felder }),
    });
  }

  const antraege = async (): Promise<number> => (await pool.query(`SELECT 1 FROM cockpit.eingriff WHERE art = 'modul-installieren'`)).rowCount ?? 0;

  async function abraeumen(): Promise<void> {
    await installationenAbraeumen(pool);
    await pool.query(`DELETE FROM cockpit.ereignis_zustellung WHERE ereignis_id IN (SELECT id FROM cockpit.ereignis WHERE schluessel = 'kern.modul-code-gestoert')`);
    await pool.query(`DELETE FROM cockpit.ereignis WHERE schluessel = 'kern.modul-code-gestoert'`);
  }

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: testDatenbankUrl });
    await pool.query(
      `INSERT INTO cockpit."user" (id, name, email, "emailVerified", rolle) VALUES ($1, 'Code Test', $2, true, 'betriebs_admin') ON CONFLICT (id) DO NOTHING`,
      [KONTO, `${KONTO}@example.org`],
    );
  });

  afterAll(async () => {
    await abraeumen();
    await pool.query('DELETE FROM cockpit."user" WHERE id = $1', [KONTO]);
    await pool.end();
  });

  beforeEach(async () => {
    await abraeumen();
    await installerMelden(pool, '2.8.0');
    rolle = 'betriebs_admin';
    await starten();
  });

  afterEach(async () => {
    await app.close();
  });

  describe('Prüfseite', () => {
    it('nennt bei eigener Quelle die gültige Signatur und den Neustart, ohne Häkchen', async () => {
      const id = await pruefungGeprueft(pool, { fremd: false, quelle: EIGENE_QUELLE, manifest, signatur: 'gueltig' });
      const seite = await get(pruefseite(id));

      expect(seite).toContain(EIGEN);
      expect(seite).not.toContain(FREMD);
      expect(seite).not.toContain('name="vertraut"');
      expect((await installieren(id, {})).statusCode).toBe(303);
      expect(await get(pruefseite(id))).not.toContain(EIGEN);
    });

    it('warnt bei fremder Quelle und stellt ohne Häkchen keinen Antrag, auch nicht bei einem Update', async () => {
      await modulInstalliert(pool, manifest);
      const id = await pruefungGeprueft(pool, { manifest, signatur: 'keine', versionVorher: '0.9.0' });
      const seite = await get(pruefseite(id));
      expect(seite).toContain(FREMD);
      expect(seite.split('wenn Sie dem Herausgeber vertrauen')).toHaveLength(2);
      expect(seite).toContain(VERTRAUT);
      expect(seite).not.toContain('Signatur ist gültig');
      // Das gälte nur für ein Modul ohne Code.
      expect(seite).not.toContain('kann es nicht lesen');

      const ohne = await installieren(id, {});

      expect(ohne.statusCode).toBe(400);
      expect(ohne.body).toContain('Bitte setzen Sie das Häkchen „Ich vertraue diesem Herausgeber.“');
      expect(ohne.body).toContain('name="vertraut"');
      expect(await antraege()).toBe(0);

      expect((await installieren(id, { vertraut: 'ja' })).statusCode).toBe(303);
      expect(await antraege()).toBe(1);
    });

    it('glaubt der Herkunft aus der Prüfung, nicht dem Formular', async () => {
      const id = await pruefungGeprueft(pool, { manifest, signatur: 'gueltig' });

      expect(await get(pruefseite(id))).toContain(FREMD);
      expect((await installieren(id, { fremd: 'nein', signatur: 'gueltig' })).statusCode).toBe(400);
      expect(await antraege()).toBe(0);
    });

    it('warnt, wenn das Manifest Code nennt, der Befund aber nicht, und wenn die Signatur nicht gilt', async () => {
      const ohneBefund = await pruefungGeprueft(pool, { fremd: false, quelle: EIGENE_QUELLE, manifest });
      expect(await get(pruefseite(ohneBefund))).toContain(FREMD);

      const ohneSignatur = await pruefungGeprueft(pool, { fremd: false, quelle: EIGENE_QUELLE, manifest, signatur: 'keine' });
      expect(await get(pruefseite(ohneSignatur))).toContain(FREMD);
    });

    it('sagt, wenn ein Update keinen Code mehr mitbringt; bei fremder Quelle bleibt das Häkchen Pflicht', async () => {
      await modulInstalliert(pool, manifest);
      const id = await pruefungGeprueft(pool, { versionVorher: '0.9.0' });
      const seite = await get(pruefseite(id));

      expect(seite).toContain('Die installierte Version bringt eigenen Code mit, diese nicht mehr. Nach der Installation startet das Cockpit kurz neu.');
      expect(seite).toContain('Installieren Sie es nur, wenn Sie dem Herausgeber vertrauen.');
      expect((await installieren(id, {})).statusCode).toBe(400);
      expect(await antraege()).toBe(0);
      expect((await installieren(id, { vertraut: 'ja' })).statusCode).toBe(303);
    });

    it('sagt bei einem Modul ohne Code nichts davon', async () => {
      const seite = await get(pruefseite(await pruefungGeprueft(pool)));

      expect(seite).not.toContain('eigenen Code');
      expect(seite).toContain('Ich vertraue dieser Quelle und will das Modul installieren.');
    });
  });

  describe('Modulliste und Menü', () => {
    beforeEach(() => modulInstalliert(pool, manifest, '1.0.0', SUMME));

    it('zeigt „Code läuft“ und den Menüeintrag', async () => {
      await starten(laufMit({ geladen: [geladen()], gescheitert: [] }));
      const seite = await get(MODULE);

      expect(seite).toContain('Code läuft');
      expect(seite).toContain('Lager-Menü');
    });

    it.each<[string, CodeErgebnis | undefined, string]>([
      ['gescheitert', gescheitert('<b>kaputt</b>'), 'Code nicht geladen: &lt;b&gt;kaputt&lt;/b&gt;'],
      ['abgeschaltet', { ...gescheitert('Aus.'), abgeschaltet: 'aufseher' }, 'Code abgeschaltet'],
      ['eine andere Version geladen', { geladen: [geladen(ALTE_SUMME)], gescheitert: [] }, 'Code nicht geladen: '],
      ['kein Modulverzeichnis', undefined, 'Code nicht geladen: Auf dem Server ist kein Modulverzeichnis eingerichtet.'],
    ])('nennt den Zustand und lässt den Menüeintrag weg: %s', async (_name, ergebnis, text) => {
      await starten(ergebnis === undefined ? undefined : laufMit(ergebnis));
      const seite = await get(MODULE);

      expect(seite).toContain(text);
      expect(seite).not.toContain('Code läuft');
      expect(seite).not.toContain('Lager-Menü');
    });

    it('zeigt den Zustand des Verzeichnisses nur der Technik', async () => {
      const lauf = laufMit(gescheitert('Aus.'));
      await starten(lauf);
      expect(await get(MODULE)).not.toContain('Module mit Code:');

      rolle = 'betreuer';
      expect(await get(MODULE)).toContain('Module mit Code: nicht eingerichtet');
      await lauschenMelden(pool, { id: randomUUID(), stand: lauf.stand });
      expect(await get(MODULE)).toContain('Module mit Code: bereit');

      await starten();
      expect(await get(MODULE)).toContain('Abschnitt „Volume für Module mit Code“');
      await starten({ stand: { nummer: '', module: [] }, ergebnis: { geladen: [], gescheitert: [] } });
      expect(await get(MODULE)).toContain('Module mit Code: nicht eingerichtet');
    });
  });

  describe('Ereignis kern.modul-code-gestoert', () => {
    const umgebung = () => ({ pool, versand: undefined, jetzt: new Date(), log: { error: () => undefined }, betreiberInstanz: false });

    /** Ein Start, der das Modul mit diesem Ergebnis meldet, und der Takt danach. */
    async function start(ergebnis: CodeErgebnis, summe = SUMME, stand = laufMit(ergebnis, summe).stand): Promise<void> {
      const eigener: CodeStart = { id: randomUUID(), stand };
      await moduleMelden(pool, eigener, ergebnis);
      await modulCodeStoerungenMelden(umgebung(), eigener);
      await modulCodeStoerungenMelden(umgebung(), eigener);
    }

    const laeuft: CodeErgebnis = { geladen: [geladen()], gescheitert: [] };
    const ereignisse = async (): Promise<unknown[]> => (await pool.query<{ modul: string }>(`SELECT schwere, daten->>'modul' AS modul FROM cockpit.ereignis WHERE schluessel = 'kern.modul-code-gestoert' ORDER BY id`)).rows;
    const inGlocke = async (): Promise<number> =>
      (await modulGlockenEreignisseLesen(pool, KONTO, new Date(Date.now() - 60_000), 50)).filter((ereignis) => ereignis.schluessel === 'kern.modul-code-gestoert').length;

    beforeEach(async () => {
      await modulInstalliert(pool, manifest, '1.0.0', SUMME);
      // Die Meldungen bleiben für immer: nach diesem Start beginnt jeder Test bei null.
      await start(laeuft);
    });

    it('meldet einen Grund einmal, auch über Neustarts, und einen anderen neu', async () => {
      await start(gescheitert('Kein Einstieg.'));
      await start(gescheitert('Kein Einstieg.'));
      expect(await ereignisse()).toEqual([{ schwere: 'stoerung', modul: KENNUNG }]);

      await start({ ...gescheitert('Abgeschaltet.'), abgeschaltet: 'aufseher' });
      expect(await ereignisse()).toHaveLength(2);
    });

    it('verschwindet aus der Glocke, sobald der Code wieder läuft, und meldet danach denselben Grund neu', async () => {
      await start(gescheitert('Kein Einstieg.'));
      expect(await inGlocke()).toBe(1);

      await start(laeuft);
      expect(await inGlocke()).toBe(0);

      await start(gescheitert('Kein Einstieg.'));
      expect(await inGlocke()).toBe(1);
      expect(await ereignisse()).toHaveLength(2);
    });

    it('meldet Abstürze nach dem Laden je Stand einmal, auch wenn der Container dazwischen neu startet', async () => {
      const { stand } = laufMit(laeuft);
      const abgestuerzt = codeAbgeschaltet(stand, 'aufseher');
      await start(laeuft, SUMME, stand);
      await start(abgestuerzt, SUMME, stand);
      expect(await inGlocke()).toBe(1);

      await start(laeuft, SUMME, stand);
      expect(await inGlocke()).toBe(0);
      await start(abgestuerzt, SUMME, stand);
      expect(await ereignisse()).toHaveLength(1);
      expect(await inGlocke()).toBe(1);

      await start(laeuft);
      await start(abgestuerzt);
      expect(await ereignisse()).toHaveLength(2);
    });

    it('verschwindet aus der Glocke, wenn das Modul abgeschaltet wird oder ein Update keinen Code mehr hat', async () => {
      await start(gescheitert('Kein Einstieg.'));
      expect(await inGlocke()).toBe(1);

      await pool.query('UPDATE cockpit.modul SET aktiv = false, aktiv_seit = NULL WHERE kennung = $1', [KENNUNG]);
      expect(await inGlocke()).toBe(0);

      await pool.query(
        `INSERT INTO cockpit.modul (kennung, version, block, manifest, block_roh, pruefsumme, eingespielt_von, aktiv, aktiv_seit, paket_version, inhalt_summe, view_schema)
         SELECT kennung, 2, block, manifest - 'code', block_roh, pruefsumme, eingespielt_von, true, now(), '1.1.0', $2, view_schema FROM cockpit.modul WHERE kennung = $1`,
        [KENNUNG, ALTE_SUMME],
      );
      expect(await inGlocke()).toBe(0);
    });

    it('meldet nichts, wenn eine neue Version während ihrer Installation scheitert', async () => {
      await start(gescheitert('Kein Einstieg.'), ALTE_SUMME);

      expect(await ereignisse()).toEqual([]);
    });
  });
});
