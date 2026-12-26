/**
 * Verwaltung → System → Module → Einrichten (COPI-261): mit echten Anfragen gegen die echte Datenbank. Läuft nur mit
 * `TEST_DATABASE_URL`.
 */
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { randomBytes } from 'node:crypto';
import { Writable } from 'node:stream';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Rolle, Zugang } from '../src/auth/berechtigung.js';
import { tresorAusUmgebung, type Tresor } from '../src/geheimnisse/tresor.js';
import { einstellungenLesen } from '../src/module/einstellungen-speicher.js';
import { buildApp } from '../src/server/app.js';
import { FORMULAR_KOPF, formular, protokollMarke, protokollSeit } from './hilfen.js';
import { installationenAbraeumen, KENNUNG, manifestBeispiel, modulInstalliert } from './modul-installation-hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

const HOST = 'cockpit.example';
const EIGENE_HERKUNFT = { host: HOST, origin: `https://${HOST}` };
const KONTO = 'module-einrichten-konto';
const SEITE = `/verwaltung/system/module/${KENNUNG}/einrichten`;
const DOMAIN_FELD = { kennung: 'ticketsystem', label: 'Ticketsystem', typ: 'text', standard: 'atlassian.net' };
const KLARTEXT = 'streng-geheimer-wert-4711';

const FELDER = [
  { kennung: 'adresse', label: 'Adresse des Lagers', typ: 'url', pflicht: true },
  { kennung: 'standort', label: '<script>alert(1)</script>', typ: 'text', standard: 'Nord' },
  { kennung: 'menge', label: 'Menge', typ: 'zahl' },
  { kennung: 'farbe', label: 'Farbe', typ: 'auswahl', optionen: ['rot', '"><script>x()</script>'], standard: 'rot' },
  { kennung: 'aktiv', label: 'Aktiv', typ: 'schalter', standard: true },
  { kennung: 'leise', label: 'Leise', typ: 'schalter', pflicht: true },
  { kennung: 'schluessel', label: 'API-Schlüssel', typ: 'secret', pflicht: true },
];

/** Was das Formular mitschickt, wenn jemand nichts ändert: Vorgaben in den Feldern, die Schalter als Marke mit Haken. */
const UNVERAENDERT: Record<string, string> = {
  'wert-adresse': '',
  'wert-standort': 'Nord',
  'wert-menge': '',
  'wert-farbe': 'rot',
  'da-aktiv': '1',
  'wert-aktiv': 'ja',
  'wert-leise': '',
  'wert-schluessel': '',
};

describe.skipIf(!testDatenbankUrl)('Modul einrichten (echte Datenbank)', () => {
  let pool: pg.Pool;
  let app: FastifyInstance;
  let rolle: Rolle;
  let angemeldetVorMs: number;
  let tresor: Tresor | undefined;
  let logs: string;

  const get = (url = SEITE): Promise<LightMyRequestResponse> => app.inject({ method: 'GET', url });
  const post = (felder: Record<string, string | string[]>, url = SEITE, kopf: Record<string, string> = EIGENE_HERKUNFT): Promise<LightMyRequestResponse> =>
    app.inject({ method: 'POST', url, headers: { ...FORMULAR_KOPF, ...kopf }, payload: formular(felder) });
  const standAus = (html: string): string => /name="stand" value="([^"]*)"/.exec(html)?.[1] ?? '';
  /** Der Stand einer jetzt geöffneten Seite. */
  const stand = async (): Promise<string> => standAus((await get()).body);
  /** Speichern aus einem eben geöffneten Tab; `stand` in `aenderungen` ersetzt das. */
  const speichern = async (aenderungen: Record<string, string | string[]> = {}): Promise<LightMyRequestResponse> => post({ stand: await stand(), ...UNVERAENDERT, ...aenderungen });
  const haken = (html: string, name: string): boolean => new RegExp(`name="${name}" value="ja"[^>]* checked`).test(html);
  /** Eine neue Version des Moduls, wie sie der Installer einspielt. */
  async function neueVersion(einstellungen: object[] = FELDER): Promise<void> {
    const manifest = manifestBeispiel({ einstellungen, version: '1.1.0' });
    await pool.query('UPDATE cockpit.modul SET aktiv = false, aktiv_seit = NULL WHERE kennung = $1 AND aktiv', [KENNUNG]);
    await pool.query(
      `INSERT INTO cockpit.modul (kennung, version, block, manifest, block_roh, pruefsumme, eingespielt_von, aktiv, aktiv_seit)
       VALUES ($1, 2, $2::jsonb, $3::jsonb, 'roh', $4, 'test', true, now())`,
      [KENNUNG, JSON.stringify(manifest.ansicht), JSON.stringify(manifest), 'a'.repeat(64)],
    );
  }
  const gespeichert = async (): Promise<Record<string, unknown>> => Object.fromEntries(await einstellungenLesen(pool, KENNUNG));
  const zeilen = async (): Promise<number> => (await pool.query('SELECT 1 FROM cockpit.modul_einstellung')).rowCount ?? 0;

  async function appBauen(): Promise<void> {
    const zugang = (): Promise<Zugang> =>
      Promise.resolve({ angemeldet: true, rolle, zweiterFaktorAktiv: true, benutzerId: KONTO, angemeldetSeit: new Date(Date.now() - angemeldetVorMs) });
    app = buildApp(
      { nodeEnv: 'test' },
      {
        pool,
        sitzungLesen: () => Promise.resolve({ sitzungVorhanden: true, zweiterFaktorAktiv: true }),
        zugangLesen: zugang,
        ...(tresor ? { tresor } : {}),
        logStrom: new Writable({ write: (teil, _k, fertig) => { logs += String(teil); fertig(); } }),
      },
    );
    await app.ready();
  }

  /** Ein Modul, dessen Link-Spalte die Einstellung `ticketsystem` nennt. */
  async function mitDomainSpalte(): Promise<void> {
    await installationenAbraeumen(pool);
    const { ansicht } = manifestBeispiel();
    const spalte = { name: 'url', label: 'Adresse', format: 'link', domains_aus: 'ticketsystem' };
    await modulInstalliert(pool, manifestBeispiel({ einstellungen: [DOMAIN_FELD], ansicht: { ...ansicht, spalten: [...(ansicht?.spalten ?? []), spalte] } }));
  }

  async function installiert(einstellungen: object[] = FELDER): Promise<void> {
    await installationenAbraeumen(pool);
    await modulInstalliert(pool, manifestBeispiel({ einstellungen }));
  }

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: testDatenbankUrl });
    await pool.query(
      `INSERT INTO cockpit."user" (id, name, email, "emailVerified", rolle) VALUES ($1, 'Module Test', $2, true, 'betriebs_admin') ON CONFLICT (id) DO NOTHING`,
      [KONTO, `${KONTO}@example.org`],
    );
  });

  afterAll(async () => {
    await installationenAbraeumen(pool);
    await pool.query('DELETE FROM cockpit.modul_einstellung');
    await pool.query('DELETE FROM cockpit."user" WHERE id = $1', [KONTO]);
    await pool.end();
  });

  beforeEach(async () => {
    await pool.query('DELETE FROM cockpit.modul_einstellung');
    await installiert();
    rolle = 'betriebs_admin';
    angemeldetVorMs = 0;
    tresor = tresorAusUmgebung(randomBytes(32).toString('base64'));
    logs = '';
    await appBauen();
  });

  afterEach(async () => {
    await app.close();
  });

  describe('Rechte und Ziele', () => {
    it('antwortet ohne Recht mit 403 und ändert nichts', async () => {
      rolle = 'betrieb_mitarbeiter';

      expect([(await get()).statusCode, (await speichern({ 'wert-menge': '3' })).statusCode]).toEqual([403, 403]);
      expect(await zeilen()).toBe(0);
    });

    it('lässt den Betreuer einrichten', async () => {
      rolle = 'betreuer';

      expect((await speichern({ 'wert-menge': '3' })).statusCode).toBe(303);
    });

    it('weist eine fremde oder fehlende Herkunft ab', async () => {
      const fremd = await post({ 'wert-menge': '3' }, SEITE, { host: HOST, origin: 'https://boese.example' });
      const ohne = await post({ 'wert-menge': '3' }, SEITE, { host: HOST });

      expect([fremd.statusCode, ohne.statusCode]).toEqual([403, 403]);
      expect(await zeilen()).toBe(0);
    });

    it('antwortet für ein unbekanntes Modul und für eines ohne Manifest mit der neutralen 404', async () => {
      const unbekannt = '/verwaltung/system/module/gibt-es-nicht/einrichten';
      expect((await get(unbekannt)).statusCode).toBe(404);
      expect((await post({}, unbekannt)).statusCode).toBe(404);

      // Ein Bestandsmodul: eingespielt vor dem Manifest.
      await installationenAbraeumen(pool);
      await pool.query(
        `INSERT INTO cockpit.modul (kennung, version, block, block_roh, pruefsumme, eingespielt_von, aktiv, aktiv_seit)
         VALUES ($1, 1, $2::jsonb, 'roh', $3, 'test', true, now())`,
        [KENNUNG, JSON.stringify(manifestBeispiel().ansicht), 'f'.repeat(64)],
      );
      expect((await get()).statusCode).toBe(404);
    });

    it.each(['pruefung', 'hinzufuegen'])('lässt auch ein Modul mit der Kennung „%s“ einrichten', async (kennung) => {
      const manifest = manifestBeispiel({ kennung, einstellungen: [{ kennung: 'menge', label: 'Menge', typ: 'zahl' }], ansicht: undefined });
      await pool.query(
        `INSERT INTO cockpit.modul (kennung, version, block, manifest, block_roh, pruefsumme, eingespielt_von, aktiv, aktiv_seit)
         VALUES ($1, 1, $2::jsonb, $3::jsonb, 'roh', $4, 'test', true, now())`,
        [kennung, JSON.stringify({ ...manifestBeispiel().ansicht, kennung }), JSON.stringify(manifest), 'b'.repeat(64)],
      );
      const seite = `/verwaltung/system/module/${kennung}/einrichten`;
      try {
        const offen = await get(seite);
        expect(offen.statusCode).toBe(200);
        expect((await post({ stand: standAus(offen.body), 'wert-menge': '3' }, seite)).statusCode).toBe(303);
      } finally {
        await pool.query('DELETE FROM cockpit.modul WHERE kennung = $1', [kennung]);
      }
    });

    it.each(['abc', 'einrichtenx', '1a'])('antwortet für die Prüfung „%s“ mit der neutralen 404', async (id) => {
      const pruefung = `/verwaltung/system/module/pruefung/${id}`;

      expect((await get(pruefung)).statusCode).toBe(404);
      expect((await post({}, `${pruefung}/installieren`)).statusCode).toBe(404);
      expect((await post({}, `${pruefung}/zurueckziehen`)).statusCode).toBe(404);
    });

    it.each(['https://firma.example', 'firma.example/x', '*.firma.example', 'firma .example'])('weist „%s“ als Domain-Liste ab (COPI-261)', async (wert) => {
      await mitDomainSpalte();

      const antwort = await post({ stand: await stand(), 'wert-ticketsystem': wert });

      expect(antwort.statusCode).toBe(422);
      expect(antwort.body).toContain('erwartet: Domains wie atlassian.net, durch Komma getrennt');
      expect(await zeilen()).toBe(0);
    });

    it('speichert eine Domain-Liste und sagt, was erwartet wird', async () => {
      await mitDomainSpalte();

      expect((await get()).body).toContain('Domains wie atlassian.net, durch Komma getrennt. Höchstens 20; Umlaute in der Punycode-Form (xn--…).');
      // Der Standard des Moduls gilt: nichts davon, dass Adressen reiner Text blieben.
      expect((await get()).body).not.toContain('Ohne eingetragene Domains');
      expect((await post({ stand: await stand(), 'wert-ticketsystem': 'jira.firma.example, atlassian.net' })).statusCode).toBe(303);
      expect(await gespeichert()).toEqual({ ticketsystem: { wert: 'jira.firma.example, atlassian.net' } });
    });

    it('sagt bei einem Modul ohne Einstellungen, dass es keine hat', async () => {
      await installiert([]);

      const seite = await get();

      expect(seite.statusCode).toBe(200);
      expect(seite.body).toContain('Dieses Modul hat keine Einstellungen.');
      expect(seite.body).not.toContain('<button type="submit" class="knopf knopf-primaer">Speichern</button>');
    });
  });

  describe('Seite', () => {
    it('zeigt Felder, Standardwerte und was fehlt, mit maskiertem Fremdtext und ohne Zwischenspeicher', async () => {
      const seite = await get();

      expect(seite.statusCode).toBe(200);
      expect(seite.headers['cache-control']).toBe('no-store');
      expect(seite.body).not.toContain('<script>alert(1)</script>');
      expect(seite.body).not.toContain('<script>x()</script>');
      expect(seite.body).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
      expect(seite.body).toContain('Es fehlen noch Pflichtangaben: Adresse des Lagers, Leise, API-Schlüssel.');
      expect(seite.body).toContain('value="Nord"');
      expect(seite.body).toContain('Verschlüsselt gespeichert, wird nie wieder angezeigt. Genutzt wird der Wert erst von Modulen mit eigenem Code; Agenten bekommen ihn nicht.');
    });

    it('zeigt die Fassung des Formulars nicht als „Stand“ im Seitenkopf', async () => {
      expect((await get()).body).not.toContain('seiten-stand-zeile');
    });

    it('verlinkt in der Modulliste „Einrichten“ und nennt, was fehlt', async () => {
      const liste = await get('/verwaltung/system/module');

      expect(liste.body).toContain(`href="${SEITE}"`);
      expect(liste.body).toContain('Einstellungen fehlen');
      expect(liste.body).toContain('Adresse des Lagers, Leise, API-Schlüssel');
      expect(liste.body).not.toContain('<script>alert(1)</script>');
    });

    it('zeigt ohne fehlende Pflichtwerte keine Marke', async () => {
      await installiert([{ kennung: 'menge', label: 'Menge', typ: 'zahl' }]);

      expect((await get('/verwaltung/system/module')).body).not.toContain('Einstellungen fehlen');
    });

    it('lädt mit Werten, die nicht mehr zum Manifest passen, und zeigt ein altes Secret nie', async () => {
      await speichern({ 'wert-farbe': '"><script>x()</script>', 'wert-menge': '12', 'wert-schluessel': KLARTEXT });
      await installiert([
        { kennung: 'farbe', label: 'Farbe', typ: 'auswahl', optionen: ['rot'], standard: 'rot' },
        { kennung: 'menge', label: 'Menge', typ: 'schalter', pflicht: true },
        { kennung: 'schluessel', label: 'Früher ein Secret', typ: 'text', pflicht: true },
      ]);

      const seite = await get();

      expect(seite.statusCode).toBe(200);
      expect(seite.body).not.toContain(KLARTEXT);
      expect(seite.body).toContain('Es fehlen noch Pflichtangaben: Menge, Früher ein Secret.');
    });
  });

  describe('Speichern', () => {
    it('zeigt für einen unbekannten Stand in der Adresse keinen Hinweis', async () => {
      expect((await get(`${SEITE}?stand=constructor`)).body).not.toContain('hinweis-ok');
    });

    it('speichert nur, was sich geändert hat, und protokolliert Modul und Kennung', async () => {
      const marke = await protokollMarke(pool);

      const antwort = await speichern({ 'wert-adresse': 'https://lager.example', 'wert-menge': '2,5' });

      expect(antwort.statusCode).toBe(303);
      expect(antwort.headers.location).toBe(`${SEITE}?stand=gespeichert`);
      // `leise` hat keinen Standard: bloßes Speichern macht daraus kein „nein“.
      expect(await gespeichert()).toEqual({ adresse: { wert: 'https://lager.example' }, menge: { wert: 2.5 } });
      expect(await protokollSeit(pool, marke)).toEqual(
        ['adresse', 'menge'].map((einstellung) => ({ art: 'modul_einstellung_geaendert', akteur: KONTO, ziel: null, einzelheiten: { modul: KENNUNG, einstellung } })),
      );
      expect((await get(antwort.headers.location as string)).body).toContain('Gespeichert.');

      const nochmal = await speichern({ 'wert-adresse': 'https://lager.example', 'wert-menge': '2,5' });
      expect(nochmal.headers.location).toBe(`${SEITE}?stand=unveraendert`);
      expect(await zeilen()).toBe(2);
    });

    it('setzt mit einem leeren Feld auf den Standard zurück', async () => {
      await speichern({ 'wert-standort': 'Süd', 'wert-menge': '4', 'wert-farbe': '"><script>x()</script>' });

      await speichern({ 'wert-standort': '', 'wert-menge': '', 'wert-farbe': '' });

      expect(await gespeichert()).toEqual({});
      expect((await get()).body).toContain('value="Nord"');
    });

    it('speichert einen abgewählten Schalter, lässt einen nicht gesendeten und setzt auf Wunsch zurück', async () => {
      const ohneHaken: Record<string, string> = { ...UNVERAENDERT };
      delete ohneHaken['wert-aktiv'];
      await post({ stand: await stand(), ...ohneHaken });
      expect(await gespeichert()).toMatchObject({ aktiv: { wert: false } });

      await post({ stand: await stand(), 'wert-menge': '1' });
      expect(await gespeichert()).toMatchObject({ aktiv: { wert: false }, menge: { wert: 1 } });

      await speichern({ 'standard-aktiv': 'ja' });
      expect(await gespeichert()).not.toHaveProperty('aktiv');
    });

    it('speichert bei einem Fehler nichts, nennt ihn am Feld und behält die Eingaben', async () => {
      const antwort = await speichern({ 'wert-adresse': 'http://lager.example', 'wert-menge': '7', 'wert-farbe': 'grün', 'wert-standort': ['a', 'b'] });

      expect(antwort.statusCode).toBe(422);
      expect(antwort.headers['cache-control']).toBe('no-store');
      expect(antwort.body).toContain('Es wurde nichts gespeichert.');
      expect(antwort.body).toContain('erwartet: eine Adresse, die mit https:// beginnt');
      expect(antwort.body).toContain('value="http://lager.example"');
      expect(antwort.body).toContain('value="7"');
      expect(await zeilen()).toBe(0);
    });
  });

  describe('Schalter ohne Standard', () => {
    it('ist eine Auswahl, bei der „Nein“ sich speichern und zurücknehmen lässt', async () => {
      const seite = (await get()).body;
      expect(seite).toMatch(/<select[^>]*name="wert-leise"[^]*?<option value="">Bitte wählen<\/option>\s*<option value="ja">Ja<\/option>\s*<option value="nein">Nein<\/option>/);
      expect(seite).toContain('type="checkbox" id="einstellung-aktiv"');

      await speichern({ 'wert-leise': 'nein' });
      expect(await gespeichert()).toEqual({ leise: { wert: false } });
      expect((await get()).body).toContain('<option value="nein" selected>');

      await speichern({ 'wert-leise': '' });
      expect(await gespeichert()).toEqual({});
    });

    it('zählt einen Standard der falschen Art nicht: Auswahl statt Haken, kein „Standard“ angeboten', async () => {
      await installiert([
        { kennung: 'leise', label: 'Leise', typ: 'schalter', standard: 'ja' },
      ]);

      const seite = (await get()).body;

      expect(seite).toMatch(/<select[^>]*name="wert-leise"/);
      expect(seite).not.toContain('Standard des Moduls verwenden');
    });
  });

  describe('Veralteter Tab', () => {
    const MELDUNG = 'Die Einstellungen wurden inzwischen geändert, es wurde nichts gespeichert. Bitte prüfen Sie die Werte und speichern Sie noch einmal.';

    async function erwarteKonflikt(antwort: LightMyRequestResponse): Promise<void> {
      expect(antwort.statusCode).toBe(409);
      expect(antwort.headers['cache-control']).toBe('no-store');
      expect(antwort.body).toContain(MELDUNG);
      expect(standAus(antwort.body)).toBe(await stand());
    }

    it('überschreibt nicht, was ein anderer inzwischen gesetzt hat, und zeigt die geltenden Werte', async () => {
      const alt = await stand();
      await speichern({ 'wert-adresse': 'https://lager.example' });

      const antwort = await speichern({ stand: alt, 'wert-menge': '5' });

      await erwarteKonflikt(antwort);
      expect(antwort.body).toContain('value="https://lager.example"');
      expect(antwort.body).not.toContain('value="5"');
      expect(await gespeichert()).toEqual({ adresse: { wert: 'https://lager.example' } });
      expect((await speichern({ stand: standAus(antwort.body), 'wert-adresse': 'https://lager.example', 'wert-menge': '5' })).statusCode).toBe(303);
    });

    it('entfernt kein Secret, das sich seit dem Öffnen geändert hat', async () => {
      await speichern({ 'wert-schluessel': KLARTEXT });
      const alt = await stand();
      await speichern({ 'wert-schluessel': 'ein-neuer-wert' });

      const antwort = await speichern({ stand: alt, 'entfernen-schluessel': 'ja' });

      await erwarteKonflikt(antwort);
      expect(haken(antwort.body, 'entfernen-schluessel')).toBe(false);
      expect(await gespeichert()).toEqual({ schluessel: { geheim: true } });
      expect(await zeilen()).toBe(2);
    });

    it('speichert nicht, wenn das Modul inzwischen aktualisiert wurde', async () => {
      const alt = await stand();
      await neueVersion();

      await erwarteKonflikt(await speichern({ stand: alt, 'wert-menge': '5' }));

      expect(await zeilen()).toBe(0);
    });

    it.each([undefined, '', 'murks', '0', ['0.1', '0.1']])('zählt den Stand %o als veraltet', async (falsch) => {
      const felder = { ...UNVERAENDERT, 'wert-menge': '5', ...(falsch === undefined ? {} : { stand: falsch }) };

      await erwarteKonflikt(await post(felder));

      expect(await zeilen()).toBe(0);
    });

    it('behält nach einem Fehler den abgeschickten Stand', async () => {
      const alt = await stand();
      await speichern({ 'wert-adresse': 'https://lager.example' });

      const antwort = await speichern({ stand: alt, 'wert-menge': 'viele' });

      expect(antwort.statusCode).toBe(422);
      expect(standAus(antwort.body)).toBe(alt);
    });

    it.each([undefined, 'murks', ['0.1', '0.1']])('macht nach einem Fehler aus dem Stand %o keinen gültigen: das nächste Speichern ist veraltet', async (falsch) => {
      const antwort = await post({ ...UNVERAENDERT, 'wert-menge': 'viele', ...(falsch === undefined ? {} : { stand: falsch }) });

      expect(antwort.statusCode).toBe(422);
      expect(standAus(antwort.body)).not.toBe(await stand());
      await erwarteKonflikt(await post({ ...UNVERAENDERT, stand: standAus(antwort.body), 'wert-menge': '5' }));
      expect(await zeilen()).toBe(0);
    });

    it('lässt von zwei gleichzeitigen Speichern nur eines durch', async () => {
      const alt = await stand();

      const antworten = await Promise.all([speichern({ stand: alt, 'wert-menge': '1' }), speichern({ stand: alt, 'wert-menge': '2' })]);

      expect(antworten.map((antwort) => antwort.statusCode).sort()).toEqual([303, 409]);
      expect(await zeilen()).toBe(1);
    });
  });

  describe('Nach einem Fehler', () => {
    it('bleiben die Häkchen zum Entfernen und Zurücksetzen gesetzt', async () => {
      await speichern({ 'wert-schluessel': KLARTEXT, 'wert-aktiv': 'ja', 'standard-aktiv': '' });
      await post({ stand: await stand(), 'da-aktiv': '1' });

      const antwort = await speichern({ 'entfernen-schluessel': 'ja', 'standard-aktiv': 'ja', 'wert-menge': 'viele' });

      expect(antwort.statusCode).toBe(422);
      expect([haken(antwort.body, 'entfernen-schluessel'), haken(antwort.body, 'standard-aktiv')]).toEqual([true, true]);
      expect([haken((await get()).body, 'entfernen-schluessel'), haken((await get()).body, 'standard-aktiv')]).toEqual([false, false]);
    });

    it.each(['https://name:kennwort-4711@lager.example', 'http://name:kennwort-4711@lager.example', 'name:kennwort-4711@lager.example'])(
      'kommt eine Adresse mit Zugangsdaten nicht zurück ins Feld: %s',
      async (adresse) => {
        const antwort = await speichern({ 'wert-adresse': adresse });

        expect(antwort.statusCode).toBe(422);
        expect(antwort.body).not.toContain('kennwort-4711');
        expect(logs).not.toContain('kennwort-4711');
      },
    );

    it('antwortet bei einem Fehler der Datenbank mit einem festen Satz und verrät nichts', async () => {
      const seitenStand = await stand();
      await pool.query(`ALTER TABLE cockpit.modul_einstellung ADD CONSTRAINT test_bruch CHECK (gesetzt_von <> '${KONTO}') NOT VALID`);
      try {
        const antwort = await speichern({ stand: seitenStand, 'wert-schluessel': KLARTEXT, 'wert-menge': '5' });

        expect(antwort.statusCode).toBe(500);
        expect(antwort.body).toContain('Das hat nicht geklappt, es wurde nichts geändert. Bitte versuchen Sie es später noch einmal.');
        expect(antwort.body).not.toContain('test_bruch');
        expect(`${antwort.body}${logs}`).not.toContain(KLARTEXT);
        expect(await zeilen()).toBe(0);
      } finally {
        await pool.query('ALTER TABLE cockpit.modul_einstellung DROP CONSTRAINT test_bruch');
      }
    });
  });

  describe('Secrets', () => {
    it('speichert verschlüsselt und zeigt den Klartext nirgends', async () => {
      const antwort = await speichern({ 'wert-schluessel': KLARTEXT });
      const seite = await get();

      expect(antwort.statusCode).toBe(303);
      const zeile = await pool.query<{ wert: unknown; geheimnis: Buffer }>('SELECT wert, geheimnis FROM cockpit.modul_einstellung WHERE einstellung = $1', ['schluessel']);
      expect(zeile.rows[0]?.wert).toBeNull();
      expect(tresor?.entschluesseln(zeile.rows[0]?.geheimnis as Buffer)).toBe(KLARTEXT);
      expect(`${antwort.body}${String(antwort.headers.location)}${seite.body}${logs}`).not.toContain(KLARTEXT);
    });

    it('gibt den Klartext auch bei einem Fehler in einem anderen Feld nicht zurück', async () => {
      const antwort = await speichern({ 'wert-schluessel': KLARTEXT, 'wert-menge': 'viele' });

      expect(antwort.statusCode).toBe(422);
      expect(antwort.body).not.toContain(KLARTEXT);
      expect(logs).not.toContain(KLARTEXT);
      expect(await zeilen()).toBe(0);
    });

    it('behält das Secret bei leerem Feld und entfernt es nur mit dem Häkchen', async () => {
      await speichern({ 'wert-schluessel': KLARTEXT });

      await speichern({ 'wert-menge': '1' });
      expect(await gespeichert()).toMatchObject({ schluessel: { geheim: true } });

      await speichern({ 'entfernen-schluessel': 'ja' });
      expect(await gespeichert()).not.toHaveProperty('schluessel');
    });

    it('weist neuen Wert und Entfernen zugleich ab', async () => {
      await speichern({ 'wert-schluessel': KLARTEXT });

      const antwort = await speichern({ 'wert-schluessel': 'neu', 'entfernen-schluessel': 'ja' });

      expect(antwort.statusCode).toBe(422);
      expect(await gespeichert()).toMatchObject({ schluessel: { geheim: true } });
    });

    it('verlangt zum Setzen und Entfernen eine frische Anmeldung, für anderes nicht', async () => {
      await speichern({ 'wert-schluessel': KLARTEXT });
      angemeldetVorMs = 16 * 60_000;

      const setzen = await speichern({ 'wert-schluessel': 'neuer-wert-0815', 'wert-menge': '9' });
      const entfernen = await speichern({ 'entfernen-schluessel': 'ja' });

      expect([setzen.statusCode, entfernen.statusCode]).toEqual([403, 403]);
      // Der gereichte Zugang hat keine echte Sitzung: statt der Bestätigungsseite der Hinweis (`bestaetigung-aktionen-datenbank`).
      expect(setzen.body).toContain('Bitte bestätigen Sie sich zuerst');
      expect(setzen.body).not.toContain('neuer-wert-0815');
      expect(await gespeichert()).not.toHaveProperty('menge');
      expect(await gespeichert()).toMatchObject({ schluessel: { geheim: true } });
      expect((await speichern({ 'wert-menge': '9' })).statusCode).toBe(303);
    });

    it('speichert ohne COCKPIT_SCHLUESSEL nichts vom Formular und sagt warum', async () => {
      await app.close();
      tresor = undefined;
      await appBauen();

      const antwort = await speichern({ 'wert-schluessel': KLARTEXT, 'wert-menge': '9' });

      expect(antwort.statusCode).toBe(409);
      expect(antwort.body).toContain('COCKPIT_SCHLUESSEL');
      expect(antwort.body).not.toContain(KLARTEXT);
      expect(await zeilen()).toBe(0);
    });
  });
});
