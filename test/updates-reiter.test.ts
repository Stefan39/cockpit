/**
 * Verwaltung → System → Updates mit den Reitern System, Module und Agenten (COPI-261) gegen die echte Datenbank, ohne
 * Installer und Netz: seine Ergebnisse schreibt der Test. Läuft nur mit `TEST_DATABASE_URL`.
 */
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { Writable } from 'node:stream';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Recht, Rolle, Zugang } from '../src/auth/berechtigung.js';
import { installerMelden } from '../src/installer/installer-speicher.js';
import { faelligesModulLesen } from '../src/installer/quelle-stand-speicher.js';
import { buildApp } from '../src/server/app.js';
import { navigationFuerZugang } from '../src/server/navigation.js';
import { inventarErsetzen } from '../src/status/agenten-speicher.js';
import { freigabeModusSetzen } from '../src/status/freigabe-modus.js';
import { updateInstallierbarLesen } from '../src/status/update-hinweis.js';
import { FORMULAR_KOPF, formular, protokollMarke, protokollSeit } from './hilfen.js';
import { installationenAbraeumen, KENNUNG, manifestBeispiel, modulInstalliert, pruefungGeprueft } from './modul-installation-hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

const HOST = 'cockpit.example';
const EIGENE_HERKUNFT = { host: HOST, origin: `https://${HOST}` };
const KONTO = 'updates-reiter-konto';
const SYSTEM = '/verwaltung/system/updates';
const MODULE = `${SYSTEM}/module`;
const AGENTEN = `${SYSTEM}/agenten`;
const PRUEFEN = `${MODULE}/${KENNUNG}/pruefen`;
const SUCHEN = `${MODULE}/suchen`;
const QUELLE = 'github.com/beispiel/modul';

describe.skipIf(!testDatenbankUrl)('Updates-Seite mit drei Reitern (echte Datenbank)', () => {
  let pool: pg.Pool;
  let app: FastifyInstance;
  let rolle: Rolle;
  /** Gesetzt: genau diese Rechte statt der Rechte der Rolle. */
  let nur: Recht[] | undefined;

  const zugang = (): Promise<Zugang> =>
    Promise.resolve({ angemeldet: true, rolle, zweiterFaktorAktiv: true, benutzerId: KONTO, ...(nur ? { rechte: new Set(nur) } : {}), angemeldetSeit: new Date() });
  const get = (url: string): Promise<LightMyRequestResponse> => app.inject({ method: 'GET', url });
  const post = (url: string, felder: Record<string, string> = {}, kopf: Record<string, string> = EIGENE_HERKUNFT): Promise<LightMyRequestResponse> =>
    app.inject({ method: 'POST', url, headers: { ...FORMULAR_KOPF, ...kopf }, payload: formular(felder) });
  /** Die Leiste der Reiter als Liste ihrer Adressen. */
  const reiter = (html: string): string[] => [...(/<nav class="seiten-reiter"[^]*?<\/nav>/.exec(html)?.[0] ?? '').matchAll(/href="([^"]+)"/g)].map((treffer) => treffer[1] ?? '');
  const pruefungen = async (): Promise<{ quelle: string; version: string }[]> => (await pool.query<{ quelle: string; version: string }>(`SELECT quelle, version FROM cockpit.modul_pruefung WHERE status = 'offen' ORDER BY id`)).rows;

  /** Das Paket in Version `installiert` samt Herkunft. */
  async function paket(installiert = '0.9.0', manifest = manifestBeispiel(), quelle = QUELLE): Promise<void> {
    await modulInstalliert(pool, manifest, installiert, undefined, `${quelle}@${'a'.repeat(40)}`);
  }

  /** Was der Installer gefunden hat. Nie gelöscht wird: je Test neu beschrieben. */
  async function stand(werte: { neueste?: string | null; quelle?: string; fehler?: string | null; versuchtVor?: string } = {}): Promise<void> {
    await pool.query(
      `INSERT INTO cockpit.modul_quelle_stand AS s (modul_kennung, quelle, neueste_version, geprueft_am, versucht_am, fehler)
       VALUES ($1, $2, $3, now() - $5::interval, now() - $5::interval, $4)
       ON CONFLICT (modul_kennung) DO UPDATE SET quelle = EXCLUDED.quelle, neueste_version = EXCLUDED.neueste_version,
         geprueft_am = EXCLUDED.geprueft_am, versucht_am = EXCLUDED.versucht_am, fehler = EXCLUDED.fehler, angefordert_am = NULL`,
      [KENNUNG, werte.quelle ?? QUELLE, werte.neueste === undefined ? '1.0.0' : werte.neueste, werte.fehler ?? null, werte.versuchtVor ?? '2 hours'],
    );
  }

  const antragOffen = async (): Promise<void> => {
    await pool.query(`INSERT INTO cockpit.eingriff (art, modul_kennung, ziel_commit, herkunft_vorher, beantragt_von) VALUES ('modul', $1, 'c0ffee1', 'h', $2)`, [KENNUNG, KONTO]);
  };

  async function abraeumen(): Promise<void> {
    await installationenAbraeumen(pool);
    await pool.query('DELETE FROM cockpit.update_freigabemodus');
    await pool.query('DELETE FROM cockpit.instanz');
  }

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: testDatenbankUrl });
    await pool.query(
      `INSERT INTO cockpit."user" (id, name, email, "emailVerified", rolle) VALUES ($1, 'Updates Reiter', $2, true, 'betriebs_admin') ON CONFLICT (id) DO NOTHING`,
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
    // Der Stand lässt sich nicht löschen: ein leerer gilt als nie geprüft.
    await pool.query('UPDATE cockpit.modul_quelle_stand SET neueste_version = NULL, geprueft_am = NULL, versucht_am = NULL, angefordert_am = NULL, fehler = NULL, gemeldete_version = NULL');
    await installerMelden(pool, '2.9.0');
    rolle = 'betriebs_admin';
    nur = undefined;
    app = buildApp({ nodeEnv: 'test' }, { pool, sitzungLesen: () => Promise.resolve({ sitzungVorhanden: true, zweiterFaktorAktiv: true }), zugangLesen: zugang, logStrom: new Writable({ write: (_t, _k, fertig) => fertig() }) });
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  describe('Reiter und Rechte', () => {
    it.each<[Rolle, number[], string[]]>([
      ['betreuer', [200, 200, 200], [SYSTEM, MODULE, AGENTEN]],
      ['betriebs_admin', [200, 200, 403], [SYSTEM, MODULE]],
    ])('zeigt dem %s seine Reiter', async (r, codes, leiste) => {
      rolle = r;

      const antworten = [await get(SYSTEM), await get(MODULE), await get(AGENTEN)];

      expect(antworten.map((antwort) => antwort.statusCode)).toEqual(codes);
      expect(reiter(antworten[0]?.body ?? '')).toEqual(leiste);
      expect(antworten.every((antwort) => antwort.headers['cache-control'] === 'no-store')).toBe(true);
    });

    it('gibt es für ein Konto ohne jeden Reiter nicht (neutrale 404)', async () => {
      rolle = 'betrieb_mitarbeiter';

      expect((await Promise.all([SYSTEM, MODULE, AGENTEN].map(get))).map((antwort) => antwort.statusCode)).toEqual([404, 404, 404]);
    });

    it.each<[Recht, string]>([
      ['module_installieren', MODULE],
      ['technik_sehen', MODULE],
      ['erscheinungsbild_aendern', SYSTEM],
    ])('führt ein Konto nur mit %s aus der Verwaltung auf seinen Reiter', async (recht, ziel) => {
      rolle = 'betrieb_mitarbeiter';
      nur = [recht];

      const verwaltung = await get('/verwaltung');

      expect(verwaltung.statusCode).toBe(200);
      expect(verwaltung.body).toContain(`href="${ziel}" class="liste-zeile"`);
      expect((await get(ziel)).statusCode).toBe(200);
    });

    it('lässt einem Konto nur für Module nur diesen Reiter', async () => {
      rolle = 'betrieb_mitarbeiter';
      nur = ['module_installieren'];

      expect((await get(SYSTEM)).statusCode).toBe(403);
      expect((await get(AGENTEN)).statusCode).toBe(403);
      expect(reiter((await get(MODULE)).body)).toEqual([MODULE]);
    });
  });

  describe('Reiter Module', () => {
    it('zeigt je Paket installierte und neueste Version, die letzte Prüfung und den Knopf', async () => {
      await paket();
      await stand();

      const seite = (await get(MODULE)).body;

      for (const text of ['Lagerliste', '0.9.0', '1.0.0', 'vor 2 Stunden', QUELLE, 'Neue Hauptversion', 'Fremde Quelle', `action="${PRUEFEN}"`, `action="${SUCHEN}"`]) {
        expect(seite, text).toContain(text);
      }
    });

    it('nennt weder Hauptversion noch fremde Quelle, wo es keine sind', async () => {
      await paket('0.9.0', manifestBeispiel(), 'github.com/Stefan39/modul');
      await stand({ quelle: 'github.com/stefan39/modul', neueste: '0.10.0' });

      const seite = (await get(MODULE)).body;

      expect(seite).toContain('0.10.0');
      expect(seite).not.toContain('Hauptversion');
      expect(seite).not.toContain('Fremde Quelle');
    });

    it('behält die letzte bekannte Version, wenn die Prüfung scheitert, und nennt den Grund maskiert', async () => {
      await paket();
      await stand({ fehler: 'GitHub ist <nicht> erreichbar.' });

      const seite = (await get(MODULE)).body;

      expect(seite).toContain('1.0.0');
      expect(seite).toContain('GitHub ist &lt;nicht&gt; erreichbar.');
      expect(seite).toContain('vor 2 Stunden');
    });

    it.each<[string, { neueste?: string; quelle?: string }]>([
      ['aus einer anderen Quelle stammt', { quelle: 'github.com/anders/modul', neueste: '3.0.0' }],
      ['schon installiert ist', { neueste: '0.9.0' }],
      ['älter ist', { neueste: '0.8.0' }],
    ])('bietet keine Version an, die %s', async (_name, werte) => {
      await paket();
      await stand(werte);

      const seite = (await get(MODULE)).body;

      expect(seite).not.toContain(`action="${PRUEFEN}"`);
      expect(seite).not.toContain('3.0.0');
    });

    it('maskiert den Namen aus dem Paket', async () => {
      await paket('0.9.0', manifestBeispiel({ name: '<b>Lager</b>' }));

      const seite = (await get(MODULE)).body;

      expect(seite).toContain('&lt;b&gt;Lager&lt;/b&gt;');
      expect(seite).not.toContain('<b>Lager</b>');
    });

    it.each<[string, () => Promise<unknown>, string]>([
      ['schon ein Antrag offen ist', antragOffen, 'schon eine Installation oder ein Update offen'],
      ['der Installer sich nicht meldet', () => pool.query(`UPDATE cockpit.installer SET gemeldet_am = now() - interval '5 minutes'`), 'Der Installer meldet sich nicht'],
    ])('lässt den Knopf weg und sagt warum, wenn %s', async (_name, vorbereiten, grund) => {
      await paket();
      await stand();
      await vorbereiten();

      const seite = (await get(MODULE)).body;

      expect(seite).not.toContain(`action="${PRUEFEN}"`);
      expect(seite).toContain(grund);
      expect((await post(PRUEFEN)).statusCode).toBe(303);
      expect(await pruefungen()).toEqual([]);
    });

    it('zeigt die agent-blueprints-Module darunter und das Paket nur einmal', async () => {
      rolle = 'betreuer';
      await paket();
      await stand();

      const seite = (await get(MODULE)).body;

      expect(seite.match(/class="bereich-name">[^<]*Lagerliste</g)).toHaveLength(1);
      expect(seite).toContain('Freigabe von Updates');
      expect(seite).not.toContain('id="freigabe-cockpit"');
      expect((await get(SYSTEM)).body).not.toContain('id="freigabe-module"');
    });

    it('zeigt dem Betriebs-Admin keinen Freigabemodus', async () => {
      await paket();

      expect((await get(MODULE)).body).not.toContain('Freigabe von Updates');
    });

    it('sagt im Modus „Automatisch installieren“, dass er nicht für Pakete gilt', async () => {
      rolle = 'betreuer';
      const satz = 'Gilt nicht für Module aus Paketen: Deren Updates bestätigen Sie selbst.';
      expect((await get(MODULE)).body).not.toContain(satz);

      const bestaetigen = await post('/einstellungen/freigabe', { bereich: 'module', modus: 'automatisch' });
      await freigabeModusSetzen(pool, { bereich: 'module', modus: 'automatisch', konto: KONTO });

      expect(bestaetigen.body).toContain(satz);
      expect(bestaetigen.body).toContain(`href="${MODULE}"`);
      expect((await get(MODULE)).body).toContain(satz);
    });

    it.each([
      ['module', MODULE],
      ['cockpit', SYSTEM],
    ])('kehrt nach dem Freigabemodus für %s auf seinen Reiter zurück', async (bereich, ziel) => {
      rolle = 'betreuer';

      const antwort = await post('/einstellungen/freigabe', { bereich, modus: 'rueckfrage' });

      expect(antwort.headers.location).toBe(`${ziel}?freigabe=unveraendert#freigabe-titel`);
      expect((await get(`${ziel}?freigabe=unveraendert`)).body).toContain('galt schon');
    });
  });

  describe('eine kaputte Modulzeile', () => {
    const KAPUTT = 'kaputt';
    const SATZ = 'Das Manifest dieses Moduls ist ungültig.';
    const FREMD = 'fremder-inhalt';
    let protokoll: string;

    async function kaputt(block: object, manifest: object | null, herkunft: string | null = null, version: string | null = null): Promise<void> {
      await pool.query(
        `INSERT INTO cockpit.modul (kennung, version, block, manifest, block_roh, pruefsumme, eingespielt_von, aktiv, aktiv_seit, herkunft, paket_version, view_schema)
         VALUES ($1, 1, $2::jsonb, $3::jsonb, 'roh', $4, 'test', true, now(), $5, $6, CASE WHEN $6::text IS NOT NULL THEN 'paket' END)`,
        [KAPUTT, JSON.stringify(block), manifest === null ? null : JSON.stringify(manifest), 'e'.repeat(64), herkunft, version],
      );
    }

    beforeEach(async () => {
      await app.close();
      const logStrom = new Writable({ write: (teil: Buffer, _kodierung, fertig) => ((protokoll += teil.toString()), fertig()) });
      app = buildApp({ nodeEnv: 'test' }, { pool, sitzungLesen: () => Promise.resolve({ sitzungVorhanden: true, zweiterFaktorAktiv: true }), zugangLesen: zugang, logStrom });
      await app.ready();
      rolle = 'betreuer';
      await paket();
    });

    afterEach(async () => {
      await pool.query('DELETE FROM cockpit.modul WHERE kennung = $1', [KAPUTT]);
    });

    it.each<[string, object, object | null]>([
      ['einem ungültigen Block', { [FREMD]: 1 }, null],
      ['einem ungültigen Manifest', manifestBeispiel().ansicht ?? {}, { [FREMD]: 1 }],
    ])('lässt beide Reiter mit %s stehen, nennt die Kennung und die übrigen Module', async (_fall, block, manifest) => {
      await kaputt({ ...block }, manifest);

      for (const [adresse, andere] of [[MODULE, 'Lagerliste'], [AGENTEN, 'Lagerhelfer']] as const) {
        protokoll = '';
        const antwort = await get(adresse);

        expect(antwort.statusCode, adresse).toBe(200);
        expect(antwort.body).toContain(SATZ);
        expect(antwort.body).toContain(KAPUTT);
        expect(antwort.body).toContain(andere);
        expect(antwort.body).not.toContain(FREMD);
        expect(protokoll.match(/Ungültiges Modul-Manifest/g), adresse).toHaveLength(1);
        expect(protokoll).not.toContain(FREMD);
      }
    });

    it('nennt ein kaputtes Modul ohne Paket nur einmal', async () => {
      await kaputt({ [FREMD]: 1 }, null);

      const seite = (await get(MODULE)).body;

      expect(seite.match(new RegExp(SATZ, 'g'))).toHaveLength(1);
      expect(seite.match(new RegExp(`class="bereich-name">[^<]*${KAPUTT}<`, 'g'))).toHaveLength(1);
    });

    it('bietet ihr Paket-Update weiter an, wenn Version und Quelle lesbar sind', async () => {
      await kaputt({ [FREMD]: 1 }, null, `github.com/beispiel/kaputt@${'b'.repeat(40)}`, '0.9.0');
      await pool.query(
        `INSERT INTO cockpit.modul_quelle_stand (modul_kennung, quelle, neueste_version, geprueft_am, versucht_am)
         VALUES ($1, 'github.com/beispiel/kaputt', '1.0.0', now(), now())
         ON CONFLICT (modul_kennung) DO UPDATE SET quelle = EXCLUDED.quelle, neueste_version = EXCLUDED.neueste_version, geprueft_am = now(), versucht_am = now()`,
        [KAPUTT],
      );

      const seite = (await get(MODULE)).body;

      expect(seite).toContain(`action="${MODULE}/${KAPUTT}/pruefen"`);
      expect(seite.match(new RegExp(SATZ, 'g'))).toHaveLength(1);
      expect((await post(`${MODULE}/${KAPUTT}/pruefen`)).statusCode).toBe(303);
      expect(await pruefungen()).toEqual([{ quelle: 'https://github.com/beispiel/kaputt', version: '1.0.0' }]);
    });
  });

  describe('Karte eines Pakets', () => {
    it('nennt den Zeitpunkt der letzten gelungenen Prüfung als solchen', async () => {
      await paket();
      await stand();

      expect((await get(MODULE)).body).toContain('<dt>Zuletzt erfolgreich geprüft</dt>');
    });
  });

  describe('Update prüfen', () => {
    it('prüft die gefundene Version, nicht eine aus dem Formular, und leitet auf die Prüfseite', async () => {
      await paket();
      await stand();

      const antwort = await post(PRUEFEN, { version: '9.9.9', quelle: 'https://github.com/boese/modul' });

      expect(antwort.statusCode).toBe(303);
      expect(antwort.headers.location).toMatch(/^\/verwaltung\/system\/module\/pruefung\/\d+$/);
      expect(await pruefungen()).toEqual([{ quelle: `https://${QUELLE}`, version: '1.0.0' }]);
    });

    it('legt bei doppeltem Klick nur eine Prüfung an', async () => {
      await paket();
      await stand();

      const antworten = await Promise.all([post(PRUEFEN), post(PRUEFEN), post(PRUEFEN)]);
      const danach = await post(PRUEFEN);

      expect(await pruefungen()).toHaveLength(1);
      expect(new Set([...antworten, danach].map((antwort) => antwort.headers.location))).toHaveLength(1);
    });

    it('legt ohne neuere Version nichts an und sagt es', async () => {
      await paket('1.0.0');
      await stand();

      const antwort = await post(PRUEFEN);

      expect(antwort.headers.location).toBe(`${MODULE}?pruefen=nicht-moeglich`);
      expect((await get(String(antwort.headers.location))).body).toContain('Es wurde nichts geprüft');
      expect(await pruefungen()).toEqual([]);
    });

    it.each([PRUEFEN, SUCHEN])('verlangt Recht und eigene Herkunft: %s', async (pfad) => {
      await paket();
      await stand();

      expect((await post(pfad, {}, { host: HOST, origin: 'https://boese.example' })).statusCode).toBe(403);
      rolle = 'betrieb_mitarbeiter';
      expect((await post(pfad)).statusCode).toBe(403);
      expect(await pruefungen()).toEqual([]);
      expect((await pool.query('SELECT 1 FROM cockpit.modul_quelle_stand WHERE angefordert_am IS NOT NULL')).rowCount).toBe(0);
    });
  });

  describe('Jetzt prüfen', () => {
    const angefordert = async (): Promise<Date | null> => (await pool.query<{ angefordert_am: Date | null }>('SELECT angefordert_am FROM cockpit.modul_quelle_stand WHERE modul_kennung = $1', [KENNUNG])).rows[0]?.angefordert_am ?? null;

    it('merkt jedes Paket vor, ein zweiter Klick ändert nichts', async () => {
      await paket();
      await stand();

      const marke = await protokollMarke(pool);

      const erste = await post(SUCHEN);
      const zeitpunkt = await angefordert();
      const zweite = await post(SUCHEN);

      // Nur der Klick, der etwas vormerkt, steht im Protokoll.
      expect(await protokollSeit(pool, marke)).toEqual([{ art: 'modul_pruefung_angefordert', akteur: KONTO, ziel: null, einzelheiten: { anzahl: 1 } }]);

      expect(erste.headers.location).toBe(`${MODULE}?suche=angefordert`);
      expect(await faelligesModulLesen(pool)).toMatchObject({ kennung: KENNUNG });
      expect(zweite.headers.location).toBe(`${MODULE}?suche=nichts`);
      expect(await angefordert()).toEqual(zeitpunkt);
      const meldung = (await get(String(zweite.headers.location))).body;
      expect(meldung).toContain('nichts neu angefordert');
      expect(meldung).toContain('ohnehin gleich an der Reihe');
    });

    it('fragt nicht noch einmal, was in der letzten Minute gefragt wurde', async () => {
      await paket();
      await stand({ versuchtVor: '30 seconds' });

      expect((await post(SUCHEN)).headers.location).toBe(`${MODULE}?suche=nichts`);
      expect(await angefordert()).toBeNull();
      expect(await faelligesModulLesen(pool)).toBeUndefined();
    });

    it('merkt ohne Installer nichts vor', async () => {
      await paket();
      await stand();
      await pool.query('DELETE FROM cockpit.installer');

      expect((await post(SUCHEN)).headers.location).toBe(`${MODULE}?suche=ohne-installer`);
      expect(await angefordert()).toBeNull();
    });
  });

  describe('Reiter System', () => {
    const WARNUNG = 'zuletzt mit';
    const instanz = (version: string): Promise<unknown> => pool.query('INSERT INTO cockpit.instanz (id, version, gestartet_am) VALUES (true, $1, now())', [version]);

    it('nennt dem Betreuer Version und letzte Meldung des Installers und warnt bei abweichender Version', async () => {
      rolle = 'betreuer';
      await instanz('2.10.0+0123456');

      const seite = (await get(SYSTEM)).body;

      expect(seite).toContain('Letzte Meldung');
      expect(seite).toContain('Der Installer hat sich zuletzt mit Version 2.9.0 gemeldet, das Cockpit hat Version 2.10.0.');
    });

    it('warnt den Betriebs-Admin ohne Versionsnummern', async () => {
      await instanz('2.10.0+0123456');

      const seite = (await get(SYSTEM)).body;

      expect(seite).toContain(WARNUNG);
      expect(seite).not.toContain('2.9.0');
      expect(seite).not.toContain('2.10.0');
    });

    it('warnt nicht bei gleicher Version', async () => {
      await instanz('2.9.0+0123456');

      const seite = (await get(SYSTEM)).body;

      expect(seite).toContain('Letzte Meldung');
      expect(seite).not.toContain(WARNUNG);
    });

    it.each([
      ['2.9.0', false],
      ['2.10.0', true],
    ])('sagt, dass sich der Installer nicht meldet (Cockpit %s)', async (version, abweichend) => {
      rolle = 'betreuer';
      await instanz(`${version}+0123456`);
      await pool.query(`UPDATE cockpit.installer SET gemeldet_am = now() - interval '5 minutes'`);

      const seite = (await get(SYSTEM)).body;

      expect(seite).toContain('Der Installer meldet sich nicht.');
      expect(seite.includes(WARNUNG)).toBe(abweichend);
      expect(seite).not.toContain('Der Installer läuft');
    });

    it('sagt ohne eingerichteten Installer nichts über ihn', async () => {
      await instanz('2.10.0+0123456');
      await pool.query('DELETE FROM cockpit.installer');

      expect((await get(SYSTEM)).body).not.toContain('Installer');
    });

    it('zeigt die offene Installation unter Module, nicht unter System', async () => {
      await pruefungGeprueft(pool);

      expect((await get(SYSTEM)).body).not.toContain('Modul-Installationen');
    });
  });

  describe('Reiter Agenten', () => {
    it('zeigt das gemeldete Inventar mit Version und die Agenten der Module', async () => {
      rolle = 'betreuer';
      await inventarErsetzen(pool, [{ kennung: 'admin-agent', rolle: 'Betrieb <1>', version: '4.2.0', grenzen: {}, zeitplan: [] }], new Date());
      await paket();

      const seite = (await get(AGENTEN)).body;

      for (const text of ['Betrieb &lt;1&gt;', 'admin-agent', '4.2.0', 'Lagerhelfer', 'Lagerliste', 'Kein Token']) {
        expect(seite, text).toContain(text);
      }
      expect(seite).not.toContain('<form method="post" action="/verwaltung');
    });
  });

  describe('Hinweispunkt', () => {
    it('erscheint beim Betriebs-Admin für ein Paket-Update und führt zum Reiter Module', async () => {
      await paket();
      await stand();
      const konto = await zugang();

      expect(await updateInstallierbarLesen(pool, konto, new Date())).toBe(true);
      expect(navigationFuerZugang('verwaltung', { ...konto, updateInstallierbar: true }).verwaltung?.punkt).toBe(true);
      expect((await get(SYSTEM)).body).toMatch(new RegExp(`href="${MODULE}"[^>]*>Module<span class="nav-punkt">`));
    });

    it('fehlt, wenn nichts angeboten wird, und für Konten ohne die Rechte', async () => {
      await paket();
      await stand();
      await antragOffen();

      expect(await updateInstallierbarLesen(pool, await zugang(), new Date())).toBe(false);
      await pool.query('DELETE FROM cockpit.eingriff');
      rolle = 'betrieb_mitarbeiter';
      expect(await updateInstallierbarLesen(pool, await zugang(), new Date())).toBe(false);
    });
  });
});
