/**
 * Verwaltung → System → Module (COPI-261): prüfen lassen, bestätigen, zurückziehen — mit echten Anfragen gegen die echte
 * Datenbank, ohne Installer: seine Ergebnisse schreibt der Test. Läuft nur mit `TEST_DATABASE_URL`.
 */
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { Writable } from 'node:stream';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { rechteBerechnen, type Recht, type Rolle, type Zugang } from '../src/auth/berechtigung.js';
import { installerMelden } from '../src/installer/installer-speicher.js';
import { pruefungAbschliessen, pruefungLesen } from '../src/installer/pruefung-speicher.js';
import { buildApp } from '../src/server/app.js';
import { freigabeModusSetzen } from '../src/status/freigabe-modus.js';
import { modulInstallationBeantragen } from '../src/status/update-antrag-speicher.js';
import { FORMULAR_KOPF, formular, protokollMarke, protokollSeit } from './hilfen.js';
import {
  EIGENE_QUELLE,
  INHALT_SUMME,
  installationenAbraeumen,
  KENNUNG,
  manifestBeispiel,
  modulInstalliert,
  pruefungGeprueft,
  pruefungOffen,
  QUELLE,
  SCHEMA,
} from './modul-installation-hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

const HOST = 'cockpit.example';
const EIGENE_HERKUNFT = { host: HOST, origin: `https://${HOST}` };
const KONTO = 'module-oberflaeche-konto';
const MODULE = '/verwaltung/system/module';
const HINZUFUEGEN = `${MODULE}/hinzufuegen`;
const pruefseite = (id: number): string => `${MODULE}/pruefung/${String(id)}`;

describe.skipIf(!testDatenbankUrl)('Module in der Verwaltung (echte Datenbank)', () => {
  let pool: pg.Pool;
  let app: FastifyInstance;
  let rolle: Rolle;
  let betreiber: boolean;
  let privateQuelle: string | undefined;
  let angemeldet: () => Promise<Zugang>;
  let angemeldetVorMs: number;
  let zusatz: Recht[];

  const get = (url: string): Promise<LightMyRequestResponse> => app.inject({ method: 'GET', url });
  const post = (url: string, felder: Record<string, string> = {}, kopf: Record<string, string> = EIGENE_HERKUNFT): Promise<LightMyRequestResponse> =>
    app.inject({ method: 'POST', url, headers: { ...FORMULAR_KOPF, ...kopf }, payload: formular(felder) });

  /** Die versteckten Felder des Formulars zum Installieren. */
  function felderAus(html: string): Record<string, string> {
    const formularHtml = /<form[^>]*\/installieren"[^]*?<\/form>/.exec(html)?.[0] ?? '';
    return Object.fromEntries([...formularHtml.matchAll(/<input type="hidden" name="([a-z]+)" value="([^"]*)"/g)].map((treffer) => [treffer[1] ?? '', treffer[2] ?? '']));
  }

  async function installieren(id: number, zusatz: Record<string, string> = { vertraut: 'ja' }): Promise<LightMyRequestResponse> {
    const seite = await get(pruefseite(id));
    return post(`${pruefseite(id)}/installieren`, { ...felderAus(seite.body), ...zusatz });
  }

  async function antraege(): Promise<{ status: string; freigabe_modus: string; pruefung_id: number }[]> {
    return (await pool.query<{ status: string; freigabe_modus: string; pruefung_id: number }>(
      `SELECT status, freigabe_modus, pruefung_id::int AS pruefung_id FROM cockpit.eingriff WHERE art = 'modul-installieren' ORDER BY id`,
    )).rows;
  }

  const pruefungen = async (): Promise<number> => (await pool.query('SELECT 1 FROM cockpit.modul_pruefung')).rowCount ?? 0;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: testDatenbankUrl });
    await pool.query(
      `INSERT INTO cockpit."user" (id, name, email, "emailVerified", rolle) VALUES ($1, 'Module Test', $2, true, 'betriebs_admin') ON CONFLICT (id) DO NOTHING`,
      [KONTO, `${KONTO}@example.org`],
    );
  });

  afterAll(async () => {
    await installationenAbraeumen(pool);
    await pool.query('DELETE FROM cockpit.update_freigabemodus');
    await pool.query('DELETE FROM cockpit."user" WHERE id = $1', [KONTO]);
    await pool.end();
  });

  beforeEach(async () => {
    await installationenAbraeumen(pool);
    await pool.query('DELETE FROM cockpit.update_freigabemodus');
    await installerMelden(pool, '2.8.0');
    rolle = 'betriebs_admin';
    betreiber = false;
    privateQuelle = undefined;
    angemeldetVorMs = 0;
    zusatz = [];
    const zugang = (): Promise<Zugang> =>
      Promise.resolve({ angemeldet: true, rolle, zweiterFaktorAktiv: true, benutzerId: KONTO, betreiberInstanz: betreiber, ...(zusatz.length > 0 ? { rechte: rechteBerechnen({ rolle, zweiterFaktorAktiv: true, betreiberInstanz: betreiber, zusatz }) } : {}), angemeldetSeit: new Date(Date.now() - angemeldetVorMs) });
    await appBauen(zugang);
  });

  async function appBauen(zugang: () => Promise<Zugang> = angemeldet): Promise<void> {
    angemeldet = zugang;
    app = buildApp(
      { nodeEnv: 'test', privateQuelle },
      {
        pool,
        sitzungLesen: () => Promise.resolve({ sitzungVorhanden: true, zweiterFaktorAktiv: true }),
        zugangLesen: zugang,
        logStrom: new Writable({ write: (_t, _k, fertig) => fertig() }),
      },
    );
    await app.ready();
  }

  afterEach(async () => {
    await app.close();
  });

  describe('Rechte', () => {
    it('zeigt den Eintrag „Module“ unter Verwaltung', async () => {
      expect((await get('/verwaltung')).body).toContain(`href="${MODULE}"`);
    });

    it('antwortet dem Mitarbeiter auf jeder Route mit 403 und ändert nichts', async () => {
      const id = await pruefungGeprueft(pool);
      rolle = 'betrieb_mitarbeiter';

      const antworten = [
        await get(MODULE),
        await get(HINZUFUEGEN),
        await post(HINZUFUEGEN, { quelle: QUELLE, version: '1.0.0' }),
        await get(pruefseite(id)),
        await post(`${pruefseite(id)}/installieren`, { vertraut: 'ja' }),
        await post(`${pruefseite(id)}/zurueckziehen`),
      ];

      expect(antworten.map((antwort) => antwort.statusCode)).toEqual([403, 403, 403, 403, 403, 403]);
      expect(await pruefungen()).toBe(1);
      expect(await antraege()).toEqual([]);
    });

    it.each([HINZUFUEGEN, `${MODULE}/pruefung/1/installieren`, `${MODULE}/pruefung/1/zurueckziehen`])('weist eine fremde Herkunft ab: %s', async (pfad) => {
      const antwort = await post(pfad, { quelle: QUELLE, version: '1.0.0' }, { host: HOST, origin: 'https://boese.example' });

      expect(antwort.statusCode).toBe(403);
      expect(await pruefungen()).toBe(0);
    });
  });

  describe('Hinzufügen', () => {
    it('nimmt eine Adresse der privaten Quelle, wenn der Server eine nennt, und sagt es am Feld', async () => {
      const adresse = 'https://module.example.com/herausgeber/modul';
      expect((await post(HINZUFUEGEN, { quelle: adresse, version: '1.0.0' })).statusCode).toBe(400);
      expect((await get(HINZUFUEGEN)).body).not.toContain('module.example.com');

      await app.close();
      privateQuelle = 'module.example.com';
      await appBauen();

      expect((await get(HINZUFUEGEN)).body).toContain('https://module.example.com/besitzer/modul');
      expect((await post(HINZUFUEGEN, { quelle: adresse, version: '1.0.0' })).statusCode).toBe(303);
      expect(await pruefungen()).toBe(1);
    });

    it('legt die Prüfung an und leitet auf ihre Seite', async () => {
      const marke = await protokollMarke(pool);

      const antwort = await post(HINZUFUEGEN, { quelle: ` ${QUELLE} `, version: 'v1.2.0' });

      expect(antwort.statusCode).toBe(303);
      const id = Number(/pruefung\/(\d+)$/.exec(String(antwort.headers.location))?.[1]);
      expect(await pruefungLesen(pool, id)).toMatchObject({ quelle: QUELLE, version: '1.2.0', status: 'offen', angefragtVon: KONTO });
      expect((await protokollSeit(pool, marke)).map((eintrag) => eintrag.art)).toEqual(['modul_pruefung_angefragt']);
    });

    it.each([
      ['eine Adresse, die kein Repo auf github.com ist', 'https://example.org/modul', '1.0.0', 'github.com'],
      ['eine Version, die keine ist', QUELLE, 'neu', 'Version'],
    ])('weist ab: %s', async (_name, quelle, version, hinweis) => {
      const antwort = await post(HINZUFUEGEN, { quelle, version });

      expect(antwort.statusCode).toBe(400);
      expect(antwort.body).toContain('role="alert"');
      expect(antwort.body).toContain(hinweis);
      expect(await pruefungen()).toBe(0);
    });

    it('sagt ohne eingerichteten Installer, was fehlt, und bietet nichts an (Bestandsinstanz)', async () => {
      await pool.query('DELETE FROM cockpit.installer');

      const liste = await get(MODULE);
      const seite = await get(HINZUFUEGEN);
      const antwort = await post(HINZUFUEGEN, { quelle: QUELLE, version: '1.0.0' });

      expect(liste.statusCode).toBe(200);
      expect(liste.body).toContain('nicht eingerichtet');
      expect(liste.body).not.toContain('role="alert"');
      expect(liste.body).not.toContain(`href="${HINZUFUEGEN}"`);
      expect(seite.body).toContain('Betreuer');
      expect(seite.body).not.toContain('<form method="post" action="/verwaltung');
      expect(antwort.statusCode).toBe(409);
      expect(await pruefungen()).toBe(0);
    });

    it('sagt, wenn der Installer sich nicht mehr meldet, dass er auch veraltet sein kann', async () => {
      await pool.query(`UPDATE cockpit.installer SET gemeldet_am = now() - interval '5 minutes'`);

      const liste = await get(MODULE);

      expect(liste.body).toContain('meldet sich nicht');
      expect(liste.body).toContain('älteren Version');
      expect(liste.body).not.toContain(`href="${HINZUFUEGEN}"`);
      expect((await post(HINZUFUEGEN, { quelle: QUELLE, version: '1.0.0' })).statusCode).toBe(409);
    });

    it('zeigt mit verbundenem Installer den Weg zum Hinzufügen und die installierten Module', async () => {
      await modulInstalliert(pool, manifestBeispiel(), '0.9.0');

      const liste = (await get(MODULE)).body;

      expect(liste).toContain('verbunden');
      expect(liste).toContain(`href="${HINZUFUEGEN}"`);
      expect(liste).toContain('Lagerliste');
      expect(liste).toContain('0.9.0');
      expect(liste).toContain(QUELLE);
    });
  });

  describe('Prüfseite', () => {
    it('lädt sich ohne Skript neu, solange geprüft wird', async () => {
      const id = await pruefungOffen(pool);

      const seite = (await get(pruefseite(id))).body;

      const inhalt = `3; url=${pruefseite(id)}`;
      // Mit JavaScript fragt `pwa.js` erst nach, ohne bleibt der Meta-Weg.
      expect(seite).toContain(`<meta name="neu-laden" content="${inhalt}"`);
      expect(seite).toContain(`<noscript><meta http-equiv="refresh" content="${inhalt}" /></noscript>`);
      expect(seite).toContain('wird geprüft');
    });

    it('lädt sich nicht endlos neu, wenn der Installer fehlt', async () => {
      const id = await pruefungOffen(pool);
      await pool.query(`UPDATE cockpit.installer SET gemeldet_am = now() - interval '5 minutes'`);

      const seite = (await get(pruefseite(id))).body;

      expect(seite).not.toContain('http-equiv="refresh"');
      expect(seite).toContain('meldet sich nicht');
    });

    it('nennt den Grund einer Ablehnung und lädt nicht neu', async () => {
      const id = await pruefungOffen(pool);
      await pruefungAbschliessen(pool, id, { status: 'abgelehnt', grund: 'Den Tag v1.0.0 gibt es <nicht>.' });

      const seite = (await get(pruefseite(id))).body;

      expect(seite).toContain('Den Tag v1.0.0 gibt es &lt;nicht&gt;.');
      expect(seite).not.toContain('http-equiv="refresh"');
      expect(felderAus(seite)).toEqual({});
    });

    it('zeigt, was das Paket ist, darf und tut', async () => {
      const id = await pruefungGeprueft(pool);

      const seite = (await get(pruefseite(id))).body;

      for (const text of ['Lagerliste', '1.0.0', 'Beispiel GmbH', 'Apache-2.0', 'e'.repeat(40), QUELLE, 'fremde Quelle', 'Darf Bestände buchen.', `${SCHEMA}_agent`, 'Adresse des Lagers', 'Lagerhelfer', 'v_modul_lager', 'Die Werte tragen Sie nach der Installation unter „Einrichten“ ein.', 'Migrationen im Paket', `sql/${SCHEMA}/0001_anfang.sql`, 'Sicherung']) {
        expect(seite, text).toContain(text);
      }
      expect(seite).not.toContain('http-equiv="refresh"');
      expect(seite).not.toContain(`href="${QUELLE}`);
    });

    it('nennt bei einem Update die bisherige Version und markiert nur, was neu dazukommt', async () => {
      await modulInstalliert(pool, manifestBeispiel({ rechte: [] }));
      const id = await pruefungGeprueft(pool, { versionVorher: '0.9.0' });

      const seite = (await get(pruefseite(id))).body;

      expect(seite).toContain('Update von Version 0.9.0');
      const neu = [...seite.matchAll(/<li>([^]*?)<\/li>/g)].map((treffer) => treffer[1] ?? '').filter((zeile) => zeile.includes('>neu<'));
      expect(neu).toHaveLength(1);
      expect(neu[0]).toContain('Darf Bestände buchen.');
    });

    it('maskiert Texte aus dem Manifest und verlinkt sie nie', async () => {
      const boese = '<script>alert(1)</script> https://boese.example';
      const id = await pruefungGeprueft(pool, { manifest: { ...manifestBeispiel(), herausgeber: boese, rechte: [{ kennung: 'x', name: '<img src=x>', beschreibung: boese }] } });

      const seite = (await get(pruefseite(id))).body;

      expect(seite).toContain('&lt;script&gt;alert(1)&lt;/script&gt; https://boese.example');
      expect(seite).not.toContain('<script>alert');
      expect(seite).not.toContain('<img src=x>');
      expect(seite).not.toContain('href="https://boese.example');
    });

    it('kennt eine unbekannte Nummer nicht', async () => {
      expect((await get(pruefseite(999_999))).statusCode).toBe(404);
      expect((await get(`${MODULE}/pruefung/abc`)).statusCode).toBe(404);
    });
  });

  describe('Installieren', () => {
    it('stellt den Antrag auf genau diese Prüfung und zeigt den Fortschritt', async () => {
      const id = await pruefungGeprueft(pool);
      const marke = await protokollMarke(pool);

      const antwort = await installieren(id);

      expect(antwort.statusCode).toBe(303);
      expect(antwort.headers.location).toBe(pruefseite(id));
      expect(await antraege()).toEqual([{ status: 'beantragt', freigabe_modus: 'rueckfrage', pruefung_id: id }]);
      expect((await protokollSeit(pool, marke)).map((eintrag) => eintrag.art)).toEqual(['modul_installation_beantragt']);
      const seite = (await get(pruefseite(id))).body;
      expect(seite).toContain('wartet auf Freigabe');
      expect(seite).toContain('Antrag zurückziehen');
      expect(felderAus(seite)).toEqual({});
      expect((await get(MODULE)).body).toContain('wartet auf Freigabe');
    });

    it.each<['direkt' | 'automatisch', string]>([
      ['direkt', 'freigegeben'],
      ['automatisch', 'beantragt'],
    ])('Freigabemodus %s: Antrag %s', async (modus, status) => {
      await freigabeModusSetzen(pool, { bereich: 'module', modus, konto: KONTO });
      const id = await pruefungGeprueft(pool);

      await installieren(id);

      expect(await antraege()).toMatchObject([{ status }]);
    });

    it('stellt nichts, wenn sich der Freigabemodus seit dem Anzeigen geändert hat', async () => {
      const id = await pruefungGeprueft(pool);
      const felder = felderAus((await get(pruefseite(id))).body);
      await freigabeModusSetzen(pool, { bereich: 'module', modus: 'direkt', konto: KONTO });

      const antwort = await post(`${pruefseite(id)}/installieren`, { ...felder, vertraut: 'ja' });

      expect(antwort.statusCode).toBe(409);
      expect(await antraege()).toEqual([]);
    });

    it('verlangt bei fremder Quelle das Häkchen, bei eigener nicht', async () => {
      const fremd = await pruefungGeprueft(pool);

      const ohne = await installieren(fremd, {});

      expect(ohne.statusCode).toBe(400);
      expect(ohne.body).toContain('name="vertraut"');
      expect(await antraege()).toEqual([]);

      await installationenAbraeumen(pool);
      await installerMelden(pool, '2.8.0');
      const eigen = await pruefungGeprueft(pool, { fremd: false, quelle: EIGENE_QUELLE });
      expect((await get(pruefseite(eigen))).body).not.toContain('name="vertraut"');
      expect((await installieren(eigen, {})).statusCode).toBe(303);
    });

    it('lässt den Betreuer keine fremde Quelle installieren, die eigene schon', async () => {
      const fremd = await pruefungGeprueft(pool);
      const felder = felderAus((await get(pruefseite(fremd))).body);
      rolle = 'betreuer';

      const seite = await get(pruefseite(fremd));
      const antwort = await post(`${pruefseite(fremd)}/installieren`, { ...felder, vertraut: 'ja' });

      expect(seite.statusCode).toBe(200);
      expect(felderAus(seite.body)).toEqual({});
      expect(seite.body).toContain('nur ein Betriebs-Admin');
      expect(antwort.statusCode).toBe(403);
      expect(await antraege()).toEqual([]);

      const eigen = await pruefungGeprueft(pool, { fremd: false });
      expect((await installieren(eigen, {})).statusCode).toBe(303);
    });

    it('lässt den Betreuer der Betreiber-Instanz eine fremde Quelle installieren', async () => {
      rolle = 'betreuer';
      betreiber = true;

      expect((await installieren(await pruefungGeprueft(pool))).statusCode).toBe(303);
    });

    it('verlangt eine frische Anmeldung', async () => {
      const id = await pruefungGeprueft(pool);
      const felder = felderAus((await get(pruefseite(id))).body);
      angemeldetVorMs = 16 * 60_000;

      const seite = (await get(pruefseite(id))).body;
      const antwort = await post(`${pruefseite(id)}/installieren`, { ...felder, vertraut: 'ja' });

      expect(seite).toContain('neu anmelden');
      expect(felderAus(seite)).toEqual({});
      expect(antwort.statusCode).toBe(403);
      expect(await antraege()).toEqual([]);
    });

    it('nimmt keine Bestätigung an, die zu einer anderen Prüfung gehört', async () => {
      const erste = await pruefungGeprueft(pool);
      const felder = felderAus((await get(pruefseite(erste))).body);
      const zweite = await pruefungGeprueft(pool);

      const antwort = await post(`${pruefseite(zweite)}/installieren`, { ...felder, vertraut: 'ja' });

      expect(antwort.statusCode).toBe(403);
      expect(await antraege()).toEqual([]);
    });

    it('lehnt die ältere von zwei Prüfungen desselben Moduls ab', async () => {
      const alt = await pruefungGeprueft(pool);
      const felder = felderAus((await get(pruefseite(alt))).body);
      const neu = await pruefungGeprueft(pool);

      const antwort = await post(`${pruefseite(alt)}/installieren`, { ...felder, vertraut: 'ja' });

      expect(antwort.statusCode).toBe(409);
      expect(await antraege()).toEqual([]);
      const seite = (await get(pruefseite(alt))).body;
      expect(seite).toContain(`href="${pruefseite(neu)}"`);
      expect(felderAus(seite)).toEqual({});
    });

    it('nimmt eine abgelehnte und eine schon benutzte Prüfung nicht noch einmal', async () => {
      const abgelehnt = await pruefungOffen(pool);
      await pruefungAbschliessen(pool, abgelehnt, { status: 'abgelehnt', grund: 'kaputt' });
      expect((await post(`${pruefseite(abgelehnt)}/installieren`, { vertraut: 'ja' })).statusCode).toBe(409);

      const id = await pruefungGeprueft(pool);
      const felder = felderAus((await get(pruefseite(id))).body);
      await post(`${pruefseite(id)}/installieren`, { ...felder, vertraut: 'ja' });
      await post(`${pruefseite(id)}/zurueckziehen`);

      const nochmal = await post(`${pruefseite(id)}/installieren`, { ...felder, vertraut: 'ja' });

      expect(nochmal.statusCode).toBe(409);
      expect(await antraege()).toMatchObject([{ status: 'zurueckgezogen' }]);
    });

    it('stellt keinen zweiten offenen Antrag für dasselbe Modul', async () => {
      await installieren(await pruefungGeprueft(pool));
      const zweite = await pruefungGeprueft(pool);

      const seite = (await get(pruefseite(zweite))).body;

      expect(felderAus(seite)).toEqual({});
      expect((await post(`${pruefseite(zweite)}/installieren`, { vertraut: 'ja' })).statusCode).toBe(409);
      expect(await antraege()).toHaveLength(1);
    });

    it('zeigt bei einem gescheiterten Antrag den Grund, und bei Erfolg den Weg zum Modul', async () => {
      const id = await pruefungGeprueft(pool);
      await installieren(id);
      await pool.query(`UPDATE cockpit.eingriff SET status = 'freigegeben'`);
      await pool.query(`UPDATE cockpit.eingriff SET status = 'laeuft'`);
      expect((await get(pruefseite(id))).body).toContain('wird installiert');
      await pool.query(`UPDATE cockpit.eingriff SET status = 'fehlgeschlagen', fehler_grund = 'sql/0001.sql: <kaputt>'`);

      for (const pfad of [pruefseite(id), MODULE]) {
        const seite = (await get(pfad)).body;
        expect(seite).toContain('fehlgeschlagen');
        expect(seite).toContain('sql/0001.sql: &lt;kaputt&gt;');
        expect(seite).not.toContain('http-equiv="refresh"');
      }

      await installationenAbraeumen(pool);
      await installerMelden(pool, '2.8.0');
      const zweite = await pruefungGeprueft(pool);
      await installieren(zweite);
      await pool.query(`UPDATE cockpit.eingriff SET status = 'freigegeben'`);
      await pool.query(`UPDATE cockpit.eingriff SET status = 'laeuft'`);
      await modulInstalliert(pool, manifestBeispiel(), '1.0.0', INHALT_SUMME);
      await pool.query(`UPDATE cockpit.eingriff SET status = 'erledigt' WHERE status = 'laeuft'`);

      const fertig = (await get(pruefseite(zweite))).body;

      expect(fertig).toContain('Antrag: installiert');
      expect(fertig).toContain(`href="/module/${KENNUNG}"`);
      expect(fertig).not.toContain('http-equiv="refresh"');
    });
  });

  describe('Nach der Abnahme', () => {
    const direkt = (): Promise<unknown> => freigabeModusSetzen(pool, { bereich: 'module', modus: 'direkt', konto: KONTO });
    const NEU_PRUEFEN = `action="${HINZUFUEGEN}"`;
    const WARTEN = 'wartet der Antrag, bis';

    it('lädt nach einem gescheiterten Zurückziehen die Prüfseite, nicht die Adresse des POSTs', async () => {
      await direkt();
      const id = await pruefungGeprueft(pool);
      await installieren(id);
      await pool.query(`UPDATE cockpit.eingriff SET status = 'laeuft'`);

      const antwort = await post(`${pruefseite(id)}/zurueckziehen`);

      expect(antwort.statusCode).toBe(409);
      expect(antwort.body).toContain(`<meta http-equiv="refresh" content="5; url=${pruefseite(id)}"`);
      expect(antwort.body).toContain('wird installiert');
    });

    it('sagt beim Zurückziehen, dass es nicht geklappt hat, wenn die Datenbank scheitert', async () => {
      const id = await pruefungGeprueft(pool);
      await installieren(id);
      await pool.query(`CREATE FUNCTION public.oberflaeche_kaputt() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'kaputt'; END $$`);
      await pool.query('CREATE TRIGGER oberflaeche_kaputt BEFORE UPDATE ON cockpit.eingriff FOR EACH ROW EXECUTE FUNCTION public.oberflaeche_kaputt()');
      try {
        const antwort = await post(`${pruefseite(id)}/zurueckziehen`);

        expect(antwort.statusCode).toBe(500);
        expect(antwort.body).toContain('Das hat nicht geklappt');
      } finally {
        await pool.query('DROP TRIGGER oberflaeche_kaputt ON cockpit.eingriff');
        await pool.query('DROP FUNCTION public.oberflaeche_kaputt()');
      }
    });

    it('schickt ein gescheitertes Zurückziehen über den Weg der Updates auf die Modulseite', async () => {
      await direkt();
      const id = await pruefungGeprueft(pool);
      await installieren(id);
      await pool.query(`UPDATE cockpit.eingriff SET status = 'laeuft'`);
      const antrag = (await pool.query<{ id: string }>('SELECT id::text FROM cockpit.eingriff')).rows[0]?.id ?? '';

      const antwort = await post('/einstellungen/update/zurueckziehen', { id: antrag });

      expect(antwort.statusCode).toBe(303);
      expect(antwort.headers.location).toBe(`${MODULE}?antrag=nicht-zurueckgezogen`);
      expect((await get(String(antwort.headers.location))).body).toContain('lässt sich nicht mehr zurückziehen');
    });

    it('sagt vor und nach dem Beantragen, wer bei Rückfrage freigibt und was ohne einen solchen Agenten nötig ist', async () => {
      const id = await pruefungGeprueft(pool);

      const vorher = (await get(pruefseite(id))).body;
      await installieren(id);
      const nachher = (await get(pruefseite(id))).body;

      for (const seite of [vorher, nachher]) {
        expect(seite).toContain('ein Agent');
        expect(seite).toContain(WARTEN);
        expect(seite).toContain('Direkt installieren');
        expect(seite).toContain('Verwaltung → Updates');
        // Der Betriebs-Admin darf den Modus nicht ändern: kein Link, sondern der Betreuer.
        expect(seite).not.toContain('href="/verwaltung/system/updates/module"');
        expect(seite).toContain('Betreuer');
      }
      expect(nachher).toContain('ziehen Sie diesen Antrag zurück');
      rolle = 'betreuer';
      expect((await get(pruefseite(id))).body).toContain('href="/verwaltung/system/updates/module"');
    });

    it('verspricht nicht, dass Module voneinander nichts lesen, und warnt bei fremder Quelle davor', async () => {
      const fremd = (await get(pruefseite(await pruefungGeprueft(pool)))).body;

      expect(fremd).not.toContain('oder anderer Module');
      expect(fremd).toContain('die eigenen Daten des Cockpits kann es nicht lesen');
      expect(fremd).toContain('was andere installierte Module anzeigen');
    });

    it.each([
      ['eine neuere Prüfung', async (): Promise<number> => {
        const alt = await pruefungGeprueft(pool);
        await pruefungGeprueft(pool);
        return alt;
      }],
      ['eine schon benutzte Prüfung', async (): Promise<number> => {
        const id = await pruefungGeprueft(pool);
        await installieren(id);
        await post(`${pruefseite(id)}/zurueckziehen`);
        return id;
      }],
    ])('weist auch beim Schreiben ab: %s', async (_name, vorbereiten) => {
      const pruefung = await vorbereiten();
      const vorher = await antraege();

      const ergebnis = await modulInstallationBeantragen(pool, { modul: KENNUNG, pruefung, kontoId: KONTO, erwartet: 'rueckfrage' });

      expect(ergebnis).toEqual({ ok: false, grund: 'gesperrt' });
      expect(await antraege()).toEqual(vorher);
    });

    it('bietet keine Installation an, solange ein Modul-Update offen ist', async () => {
      const id = await pruefungGeprueft(pool);
      await pool.query(`INSERT INTO cockpit.eingriff (art, modul_kennung, ziel_commit, herkunft_vorher, beantragt_von) VALUES ('modul', $1, 'c0ffee1', 'h', $2)`, [KENNUNG, KONTO]);

      const seite = (await get(pruefseite(id))).body;

      expect(felderAus(seite)).toEqual({});
      expect(seite).toContain('schon eine Installation oder ein Update offen');
    });

    it.each(['fehlgeschlagen', 'zurueckgezogen'])('bietet nach einem Antrag mit Stand %s an, neu zu prüfen', async (stand) => {
      const id = await pruefungGeprueft(pool);
      await installieren(id);
      expect((await get(pruefseite(id))).body).not.toContain(NEU_PRUEFEN);
      if (stand === 'zurueckgezogen') {
        await post(`${pruefseite(id)}/zurueckziehen`);
      } else {
        await pool.query(`UPDATE cockpit.eingriff SET status = 'freigegeben'`);
        await pool.query(`UPDATE cockpit.eingriff SET status = 'laeuft'`);
        await pool.query(`UPDATE cockpit.eingriff SET status = 'fehlgeschlagen', fehler_grund = 'kaputt'`);
      }

      const seite = (await get(pruefseite(id))).body;

      expect(seite).toContain(NEU_PRUEFEN);
      expect(seite).toContain(`name="quelle" value="${QUELLE}"`);
      expect(seite).toContain('name="version" value="1.0.0"');
    });

    it('sagt bei unverändertem Paket, dass diese Version schon installiert ist', async () => {
      await modulInstalliert(pool, manifestBeispiel(), '1.0.0', INHALT_SUMME);
      const id = await pruefungGeprueft(pool, { versionVorher: '1.0.0' });

      const seite = (await get(pruefseite(id))).body;

      expect(seite).toContain('Diese Version ist schon installiert');
      expect(seite).toContain('Views und Rechte');
      expect(seite).not.toContain('Update von Version');
      expect(seite).not.toContain('Migrationen im Paket');
      expect(felderAus(seite)).toHaveProperty('token');
    });

    it('bleibt dabei, wenn die erneute Installation beantragt ist', async () => {
      await modulInstalliert(pool, manifestBeispiel(), '1.0.0', INHALT_SUMME);
      const id = await pruefungGeprueft(pool, { versionVorher: '1.0.0', unveraendert: true });
      expect((await installieren(id)).statusCode).toBe(303);

      const seite = (await get(pruefseite(id))).body;

      expect(seite).toContain('Diese Version ist schon installiert');
      expect(seite).not.toContain('Update von Version');
    });

    it('nennt die Übernahme eines von Hand eingespielten Moduls in derselben Version', async () => {
      const id = await pruefungGeprueft(pool, { versionVorher: '1.0.0' });

      const seite = (await get(pruefseite(id))).body;

      expect(seite).toContain('Ersetzt die von Hand eingespielte Version 1.0.0');
      expect(seite).not.toContain('schon installiert');
    });

    it('lässt im Menü den Weg zu /module für Konten ohne das Recht zum Installieren', async () => {
      rolle = 'betrieb_mitarbeiter';
      zusatz = ['erscheinungsbild_aendern'];

      const seite = (await get('/verwaltung')).body;

      expect(seite).toContain('<a href="/module"');
      expect(seite).not.toContain(`href="${MODULE}"`);
    });
  });

  describe('eine kaputte Modulzeile', () => {
    const KAPUTT = 'kaputt';
    const SATZ = 'Das Manifest dieses Moduls ist ungültig.';
    const UNVERGLEICHBAR = 'lässt sich nicht mit diesem Paket vergleichen';
    const block = { 'fremder-inhalt': 1 };

    async function zeile(kennung: string): Promise<void> {
      await pool.query(
        `INSERT INTO cockpit.modul (kennung, version, block, block_roh, pruefsumme, eingespielt_von, aktiv, aktiv_seit) VALUES ($1, 1, $2::jsonb, 'roh', $3, 'test', true, now())`,
        [kennung, JSON.stringify(block), 'e'.repeat(64)],
      );
    }

    afterEach(async () => {
      await pool.query('DELETE FROM cockpit.modul WHERE kennung = $1', [KAPUTT]);
    });

    it('lässt die Modulseite stehen, nennt das kaputte Modul einmal und die übrigen', async () => {
      await modulInstalliert(pool, manifestBeispiel(), '0.9.0');
      await zeile(KAPUTT);

      const seite = await get(MODULE);

      expect(seite.statusCode).toBe(200);
      expect(seite.body).toContain('Lagerliste');
      expect(seite.body.match(new RegExp(SATZ, 'g'))).toHaveLength(1);
      expect(seite.body.match(new RegExp(`>${KAPUTT}<`, 'g'))).toHaveLength(1);
      expect(seite.body).not.toContain('fremder-inhalt');
    });

    it.each<[string, () => Promise<unknown>]>([
      ['ein anderes Modul', () => zeile(KAPUTT)],
      ['das geprüfte Modul selbst', () => modulInstalliert(pool, { ...manifestBeispiel(), ansicht: block } as never, '0.9.0')],
    ])('lässt prüfen und installieren, wenn %s kaputt ist', async (fall, vorbereiten) => {
      await vorbereiten();
      const id = await pruefungGeprueft(pool, { versionVorher: fall === 'ein anderes Modul' ? null : '0.9.0' });

      const seite = await get(pruefseite(id));
      const antwort = await installieren(id);

      expect(seite.statusCode).toBe(200);
      expect(seite.body).not.toContain('fremder-inhalt');
      expect(seite.body.includes(UNVERGLEICHBAR)).toBe(fall !== 'ein anderes Modul');
      expect(seite.body.includes(SATZ)).toBe(fall !== 'ein anderes Modul');
      expect(antwort.statusCode).toBe(303);
      expect(await antraege()).toMatchObject([{ pruefung_id: id }]);
    });
  });

  describe('Zurückziehen und Updates-Seite', () => {
    async function beantragt(): Promise<{ pruefung: number; antrag: string }> {
      const pruefung = await pruefungGeprueft(pool);
      await installieren(pruefung);
      const antrag = (await pool.query<{ id: string }>('SELECT id::text FROM cockpit.eingriff')).rows[0]?.id ?? '';
      return { pruefung, antrag };
    }

    it('zieht den Antrag von der Prüfseite zurück', async () => {
      const { pruefung } = await beantragt();

      const antwort = await post(`${pruefseite(pruefung)}/zurueckziehen`);

      expect(antwort.statusCode).toBe(303);
      expect(await antraege()).toMatchObject([{ status: 'zurueckgezogen' }]);
    });

    it('zieht ihn auch über den Weg der Updates zurück, mit dem Recht der Module', async () => {
      const { antrag } = await beantragt();

      const antwort = await post('/einstellungen/update/zurueckziehen', { id: antrag });

      expect(antwort.statusCode).toBe(303);
      expect(antwort.headers.location).toBe(`${MODULE}?antrag=zurueckgezogen`);
      expect((await get(String(antwort.headers.location))).body).toContain('Antrag zurückgezogen.');
      expect(await antraege()).toMatchObject([{ status: 'zurueckgezogen' }]);
    });

    it('lässt den Mitarbeiter auch dort nichts zurückziehen', async () => {
      const { antrag } = await beantragt();
      rolle = 'betrieb_mitarbeiter';

      expect((await post('/einstellungen/update/zurueckziehen', { id: antrag })).statusCode).toBe(403);
      expect(await antraege()).toMatchObject([{ status: 'beantragt' }]);
    });

    it.each<Rolle>(['betreuer', 'betriebs_admin'])('zeigt dem %s die offene Installation mit Name, Version und Quelle unter Updates, Reiter Module', async (r) => {
      await beantragt();
      rolle = r;

      const seite = (await get('/verwaltung/system/updates/module')).body;

      for (const text of ['Lagerliste', '1.0.0', QUELLE, 'wartet auf Freigabe', `href="${MODULE}"`]) {
        expect(seite, text).toContain(text);
      }
    });

    it('bietet an der Karte eines Moduls kein Update an, solange seine Installation läuft', async () => {
      // Ein von Hand eingespieltes Modul, das gerade als Paket übernommen wird: seine Karte bleibt die alte.
      await pool.query(
        `INSERT INTO cockpit.modul (kennung, version, block, block_roh, pruefsumme, eingespielt_von, aktiv, aktiv_seit, herkunft)
         VALUES ($1, 1, $2::jsonb, 'roh', $3, 'test', true, now(), $4)`,
        [KENNUNG, JSON.stringify(manifestBeispiel().ansicht), 'f'.repeat(64), `agent-blueprints@8d41e07:module/${KENNUNG}.cockpit.yaml`],
      );
      await beantragt();
      rolle = 'betreuer';

      const seite = (await get('/verwaltung/system/updates/module')).body;

      expect(seite).toContain('Für dieses Modul ist eine Installation offen');
      expect(seite).not.toContain('action="/einstellungen/modul-update"');
    });
  });

  describe('Lizenz aus der privaten Quelle', () => {
    const HERKUNFT = `module.example.com/herausgeber/lager@${'a'.repeat(40)}`;
    const LIZENZ = `${MODULE}/lizenz`;
    const tag = (vorTagen: number): string => new Date(Date.now() - vorTagen * 86_400_000).toISOString().slice(0, 10);

    async function stand(art: 'kauf' | 'miete', bis: string | null = null, genannt: string[] = [KENNUNG], fehler: string | null = null): Promise<void> {
      await pool.query('INSERT INTO cockpit.modul_lizenz (modul_kennung, art, bis) VALUES ($1, $2, $3)', [KENNUNG, art, bis]);
      await pool.query(
        `INSERT INTO cockpit.lizenz_pruefung (versucht_am, gelesen_am, genannt, fehler) VALUES (now() - interval '2 minutes', now() - interval '2 minutes', $1, $2)`,
        [genannt, fehler],
      );
    }

    beforeEach(async () => {
      await pool.query('TRUNCATE cockpit.modul_lizenz, cockpit.lizenz_pruefung');
      privateQuelle = 'module.example.com';
      await app.close();
      await appBauen();
      await modulInstalliert(pool, manifestBeispiel(), '1.0.0', 'f'.repeat(64), HERKUNFT);
    });

    afterAll(async () => {
      await pool.query('TRUNCATE cockpit.modul_lizenz, cockpit.lizenz_pruefung');
    });

    it.each([
      ['gekauft', 'kauf', null, 'Gekauft.'],
      ['gemietet', 'miete', null, 'Gemietet.'],
    ] as const)('zeigt je Modul den Stand: %s', async (_fall, art, bis, text) => {
      await stand(art, bis);

      const seite = (await get(MODULE)).body;

      expect(seite).toContain(text);
      expect(seite).toContain('Zuletzt gelesen');
      expect(seite).toContain(`action="${LIZENZ}"`);
    });

    it('nennt ein abgelaufenes Mietende mit dem Herausgeber', async () => {
      await stand('miete', tag(20));

      expect((await get(MODULE)).body).toContain('Zum Verlängern wenden Sie sich an Beispiel GmbH.');
    });

    it('zeigt eine Störung und ein Modul, das die Datei nicht mehr nennt', async () => {
      await stand('miete', null, [], 'Die Lizenzdatei ist ungültig.');

      const seite = (await get(MODULE)).body;

      expect(seite).toContain('Die Lizenzdatei ist ungültig.');
      expect(seite).toContain('Die Lizenzdatei nennt dieses Modul nicht. Der letzte Stand bleibt.');
    });

    it('sagt, solange nie gelesen wurde, genau das', async () => {
      const seite = (await get(MODULE)).body;

      expect(seite).toContain('Noch nicht gelesen.');
      expect(seite).not.toContain('nennt dieses Modul nicht');
    });

    it('zeigt ohne private Quelle und ohne Modul von dort nichts davon', async () => {
      await installationenAbraeumen(pool);
      privateQuelle = undefined;
      await app.close();
      await appBauen();
      await modulInstalliert(pool, manifestBeispiel(), '1.0.0', 'f'.repeat(64), `github.com/beispiel/lager@${'a'.repeat(40)}`);

      const seite = (await get(MODULE)).body;

      expect(seite).not.toContain('Lizenz');
    });

    it('merkt „Jetzt prüfen“ einmal vor und hält es im Protokoll fest', async () => {
      await stand('miete');
      const marke = await protokollMarke(pool);

      expect((await post(LIZENZ)).headers.location).toBe(`${MODULE}?lizenz=vorgemerkt`);
      expect((await post(LIZENZ)).headers.location).toBe(`${MODULE}?lizenz=schon`);

      expect((await pool.query('SELECT 1 FROM cockpit.lizenz_pruefung WHERE angefordert_am > versucht_am')).rowCount).toBe(1);
      expect((await protokollSeit(pool, marke)).map((eintrag) => eintrag.art)).toEqual(['modul_lizenz_angefordert']);
      expect((await get(`${MODULE}?lizenz=vorgemerkt`)).body).toContain('Die Prüfung der Lizenz ist vorgemerkt.');
    });

    it('nennt während des Vorrangs kein Mietende als Ruhen, sondern dass geprüft wird', async () => {
      await stand('miete', tag(20));
      await pool.query(`UPDATE cockpit.lizenz_pruefung SET gelesen_am = now() - interval '90 days'`);

      const seite = (await get(MODULE)).body;

      expect(seite).toContain('Lizenz wird gerade geprüft.');
      expect(seite).not.toContain('abgelaufen');
    });

    it('nimmt „Jetzt prüfen“ auch an, wenn die Zeitpunkte in der Zukunft liegen', async () => {
      await stand('miete');
      await pool.query(`UPDATE cockpit.lizenz_pruefung SET versucht_am = now() + interval '30 days', angefordert_am = now() + interval '31 days'`);

      expect((await post(LIZENZ)).headers.location).toBe(`${MODULE}?lizenz=vorgemerkt`);
    });

    it('nennt eine offene Vormerkung und verspricht keine Sekunden', async () => {
      await stand('miete');
      expect((await get(MODULE)).body).not.toContain('noch nicht ausgeführt');
      await post(LIZENZ);

      const seite = (await get(`${MODULE}?lizenz=vorgemerkt`)).body;

      expect(seite).toContain('Eine Prüfung ist vorgemerkt und noch nicht ausgeführt.');
      expect(seite).not.toContain('in wenigen Sekunden');
    });

    it('lässt „Jetzt prüfen“ nur mit Recht und eigener Herkunft zu', async () => {
      expect((await post(LIZENZ, {}, { host: HOST, origin: 'https://boese.example' })).statusCode).toBe(403);
      rolle = 'betrieb_mitarbeiter';
      expect((await post(LIZENZ)).statusCode).toBe(403);
      expect((await pool.query('SELECT 1 FROM cockpit.lizenz_pruefung')).rowCount).toBe(0);
    });
  });
});
