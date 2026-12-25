/**
 * Module mit Code ohne `ansicht` (COPI-261, H5): Manifest, Registry, Seiten und alle Listen. Sie haben kein Schema, keine Rolle und
 * keinen Block in der Datenbank. Installation, Update und Abgleich stehen in `installer-code-datenbank.test.ts`.
 *
 * Die Datenbanktests laufen nur mit `TEST_DATABASE_URL`. Niemals gegen eine Kundendatenbank laufen lassen.
 */
import { readFileSync } from 'node:fs';
import { Writable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { stringify } from 'yaml';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Rolle, Zugang } from '../src/auth/berechtigung.js';
import { modul, type ModulRoute } from '../src/modul-api.js';
import { routenLesen, type CodeModul } from '../src/module/code/routen.js';
import { paketAnsicht } from '../src/module/installation-ansicht.js';
import { betreuerZugriffSetzen } from '../src/module/betreuer-zugriff.js';
import { manifestPruefen, type ModulManifest } from '../src/module/manifest/schema.js';
import { registryLesen } from '../src/module/manifest/registry.js';
import { aktiveModule, modulEinspielen } from '../src/module/modul-speicher.js';
import { buildApp } from '../src/server/app.js';
import { betreuerZugriffeAbraeumen, kontenLoeschen } from './hilfen.js';
import { CODE, codeManifest, codeModulEintragen, codeOrdner, codeOrdnerEntfernen } from './modul-code-hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

const KENNUNG = 'ansichtslos';
const BASIS = `/module/${KENNUNG}/seiten`;
const SUMME = 'c'.repeat(64);

function rohManifest(zusatz: Readonly<Record<string, unknown>> = {}, rollen: readonly string[] | null = ['betriebs_admin']): Record<string, unknown> {
  return {
    manifest: 1,
    kennung: KENNUNG,
    name: 'Nur Seiten',
    version: '1.0.0',
    lizenz: 'Apache-2.0',
    herausgeber: 'Beispiel',
    kern: '>=2.0.0',
    gruppe: { kennung: 'module', name: 'Module' },
    menue: [{ kennung: 'seiten', text: 'Nur-Seiten-Menü', pfad: `/module/${KENNUNG}` }],
    widgets: [],
    einstellungen: [],
    rechte: [],
    agenten: [],
    ereignisse: [],
    code: { ...CODE, ...(rollen === null ? {} : { rollen }) },
    ...zusatz,
  };
}

function ohneAnsicht(zusatz: Readonly<Record<string, unknown>> = {}, rollen?: readonly string[]): ModulManifest {
  const geprueft = manifestPruefen(rohManifest(zusatz, rollen));
  if (!geprueft.ok) {
    throw new Error(geprueft.grund);
  }
  return geprueft.manifest;
}

describe('Manifest ohne ansicht', () => {
  it('ist mit code und code.rollen gültig', () => {
    expect(ohneAnsicht().code?.rollen).toEqual(['betriebs_admin']);
  });

  it.each([
    ['ohne code.rollen', rohManifest({}, null), 'code.rollen'],
    ['leere code.rollen', rohManifest({}, []), 'code.rollen'],
    ['unbekannte Rolle', rohManifest({}, ['chef']), 'code.rollen.0'],
    ['Fachmodul nur für die Betreuung', rohManifest({}, ['betreuer']), 'code.rollen'],
    ['migrationen', rohManifest({ migrationen: 'sql/x' }), 'migrationen'],
    ['widgets', rohManifest({ widgets: [{ kennung: 'a', titel: 'A', groessen: { min: '1x1', standard: '1x1' }, quelle: { view: 'v_modul_a' } }] }), 'widgets'],
    ['Agent mit Datenbankrolle', rohManifest({ agenten: [{ kennung: 'a', name: 'A', zweck: 'B', datenbank: true }] }), 'agenten.0.datenbank'],
  ])('weist ab und nennt das Feld: %s', (_name, daten, feld) => {
    expect(manifestPruefen(daten)).toEqual({ ok: false, grund: expect.stringContaining(`${feld}: `) as unknown });
  });

  it('nimmt code.rollen nicht neben ansicht', () => {
    const { ansicht } = codeManifest();
    expect(manifestPruefen({ ...rohManifest({ kennung: ansicht?.kennung, menue: [], ansicht }) })).toEqual({ ok: false, grund: expect.stringContaining('code.rollen: ') as unknown });
  });

  it('steht im JSON-Schema', () => {
    const schema = JSON.parse(readFileSync('schema/cockpit-modul.schema.json', 'utf8')) as { properties: { code: { properties: Record<string, unknown> } } };
    expect(Object.keys(schema.properties.code.properties)).toContain('rollen');
  });

  it('zeigt auf der Prüfseite, wer die Seiten sieht, und nennt keinen Datenbankbereich', () => {
    const texte = paketAnsicht(ohneAnsicht(), {}, undefined).rechte.map((zeile) => zeile.text);
    expect(texte).toContain('Sichtbar für: Betriebs-Admin');
    expect(texte.join()).not.toContain('Datenbankbereich');
  });
});

describe.skipIf(!testDatenbankUrl)('Module ohne ansicht (echte Datenbank)', () => {
  let pool: pg.Pool;
  let app: FastifyInstance | undefined;
  let rolle: Rolle;
  let aufrufe: number;

  const routen = (): readonly ModulRoute[] =>
    modul({
      routen: [
        {
          methode: 'GET',
          pfad: '/',
          bearbeiten: (_anfrage, kern) => {
            aufrufe += 1;
            return Promise.resolve({ art: 'seite', titel: 'Nur Seiten', ansicht: 'liste', daten: { db: 'db' in kern, pipeline: 'pipeline' in kern } });
          },
        },
      ],
    }).routen;

  async function starten(manifest: ModulManifest, herkunft?: string, geladenerCode = true): Promise<void> {
    await app?.close();
    await codeModulEintragen(pool, manifest, SUMME, null, herkunft);
    const geladen: CodeModul = { manifest, ordner: codeOrdner({ liste: '<p>db:<%= it.db %></p>' }), routen: routen(), summe: SUMME };
    const zugang = (): Promise<Zugang> => Promise.resolve({ angemeldet: true, rolle, zweiterFaktorAktiv: true, benutzerId: 'ansichtslos-konto', angemeldetSeit: new Date() });
    app = buildApp(
      { nodeEnv: 'test' },
      {
        pool,
        sitzungLesen: () => Promise.resolve({ sitzungVorhanden: true, zweiterFaktorAktiv: true }),
        zugangLesen: zugang,
        logStrom: new Writable({ write: (_t, _k, fertig) => fertig() }),
        codeLauf: {
          stand: { nummer: '00000000-0000-4000-8000-000000000000', module: [{ kennung: KENNUNG, version: manifest.version, inhaltSumme: SUMME }] },
          ergebnis: { geladen: geladenerCode ? [geladen] : [], gescheitert: geladenerCode ? [] : [{ kennung: KENNUNG, grund: 'Test' }] },
        },
        codeModule: geladenerCode ? [geladen] : [],
      },
    );
    await app.ready();
  }

  const get = async (url: string): Promise<{ status: number; ziel: unknown; text: string }> => {
    const antwort = await app!.inject({ method: 'GET', url });
    return { status: antwort.statusCode, ziel: antwort.headers.location, text: antwort.body };
  };

  async function abraeumen(): Promise<void> {
    await betreuerZugriffeAbraeumen(pool);
    await pool.query('TRUNCATE cockpit.modul_lizenz, cockpit.lizenz_pruefung');
    await pool.query('DELETE FROM cockpit.modul WHERE kennung = $1', [KENNUNG]);
  }

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: testDatenbankUrl });
    await pool.query(
      `INSERT INTO cockpit."user" (id, name, email, "emailVerified", rolle) VALUES ('ansichtslos-konto', 'Ansichtslos', 'ansichtslos@example.org', true, 'betriebs_admin') ON CONFLICT (id) DO NOTHING`,
    );
  });

  beforeEach(async () => {
    await abraeumen();
    rolle = 'betriebs_admin';
    aufrufe = 0;
  });

  afterAll(async () => {
    await app?.close();
    codeOrdnerEntfernen();
    await abraeumen();
    await kontenLoeschen(pool);
    await pool.end();
  });

  it('steht ohne Block und View-Schema in der Registry und gilt als installiert', async () => {
    await starten(ohneAnsicht());

    const gespeichert = await pool.query('SELECT block, view_schema FROM cockpit.modul WHERE kennung = $1', [KENNUNG]);
    expect(gespeichert.rows).toEqual([{ block: null, view_schema: null }]);
    const registriert = (await registryLesen(pool)).module.find((eintrag) => eintrag.kennung === KENNUNG);
    expect(registriert).toMatchObject({ installiert: true, block: { menuename: 'Nur Seiten', art: 'fach', rollen: ['betriebs_admin'] } });
    expect((await aktiveModule(pool)).find((eintrag) => eintrag.kennung === KENNUNG)).toMatchObject({ installiert: true });
  });

  it('nimmt keine Zeile ohne Block an, die nicht zu einem solchen Paket passt', async () => {
    await starten(ohneAnsicht());
    await expect(
      pool.query(
        `INSERT INTO cockpit.modul (kennung, version, block, manifest, block_roh, pruefsumme, eingespielt_von)
         SELECT kennung, 2, NULL, manifest, block_roh, pruefsumme, eingespielt_von FROM cockpit.modul WHERE kennung = $1`,
        [KENNUNG],
      ),
    ).rejects.toThrow(/modul_block_vorhanden/);
  });

  it('nimmt modul-einspielen nicht an', async () => {
    const manifest = ohneAnsicht();
    expect(await modulEinspielen(pool, { rohtext: stringify(manifest), manifest, akteur: 'konsole' })).toMatchObject({ ok: false });
  });

  it('leitet von der Modulseite auf die eigenen Seiten und gibt dem Code weder db noch pipeline', async () => {
    await starten(ohneAnsicht());

    expect(await get(`/module/${KENNUNG}`)).toMatchObject({ status: 302, ziel: BASIS });
    const seite = await get(BASIS);
    expect(seite.status).toBe(200);
    expect(seite.text).toContain('db:false');
    expect(seite.text).toContain('Nur-Seiten-Menü');
  });

  it.each([`/module/${KENNUNG}/1`, `/module/${KENNUNG}/erfassen`])('antwortet unter %s mit der neutralen 404', async (url) => {
    await starten(ohneAnsicht());
    expect((await get(url)).status).toBe(404);
  });

  it('zeigt Seite und Menü nur den Rollen aus code.rollen', async () => {
    await starten(ohneAnsicht({ art: 'betrieb' }, ['betreuer']));

    expect((await get(BASIS)).status).toBe(404);
    expect((await get(`/module/${KENNUNG}`)).status).toBe(404);
    expect((await get('/module')).text).not.toContain('Nur-Seiten-Menü');

    rolle = 'betreuer';
    expect((await get(BASIS)).status).toBe(200);
    expect((await get('/module')).text).toContain('Nur-Seiten-Menü');
  });

  it('zeigt ein Fachmodul dem Betreuer erst nach der Freigabe', async () => {
    await starten(ohneAnsicht());
    rolle = 'betreuer';
    expect((await get(BASIS)).status).toBe(404);

    expect(await betreuerZugriffSetzen(pool, { kennung: KENNUNG, stufe: 'lesen', konto: 'ansichtslos-konto' })).toMatchObject({ ok: true });
    expect((await get(BASIS)).status).toBe(200);
  });

  it('überspringt ein Modul mit ungültigem Manifest, nennt es in der Verwaltung und lässt die übrigen Seiten stehen', async () => {
    await starten(ohneAnsicht());
    await pool.query('BEGIN; SET LOCAL session_replication_role = replica; UPDATE cockpit.modul SET manifest = manifest || \'{"lizenz":5}\' WHERE kennung = \'ansichtslos\'; COMMIT');

    expect((await aktiveModule(pool)).map((eintrag) => eintrag.kennung)).not.toContain(KENNUNG);
    expect((await get(BASIS)).status).toBe(404);
    expect((await get('/module')).status).toBe(200);
    const verwaltung = await get('/verwaltung/system/module');
    expect(verwaltung.status).toBe(200);
    expect(verwaltung.text).toContain('Das Manifest dieses Moduls ist ungültig.');
  });

  it('zeigt bei nicht geladenem Code eine Erklärung statt der 404, aber nur, wer das Modul sieht', async () => {
    await starten(ohneAnsicht(), undefined, false);

    expect(await get(`/module/${KENNUNG}`)).toMatchObject({ status: 302, ziel: BASIS });
    const seite = await get(BASIS);
    expect(seite.status).toBe(503);
    expect(seite.text).toContain('Sein Code ist nicht geladen.');
    rolle = 'betrieb_mitarbeiter';
    expect((await get(BASIS)).status).toBe(404);
  });

  it('lädt ohne ansicht nur Code mit einer Route GET /', () => {
    const route = { methode: 'GET', pfad: '/neu', bearbeiten: () => undefined };
    expect(routenLesen(ohneAnsicht(), [route])).toEqual({ ok: false, grund: 'Ohne ansicht braucht das Modul eine Route GET „/“.' });
    expect(routenLesen(ohneAnsicht(), [{ ...route, pfad: '/' }])).toMatchObject({ ok: true });
  });

  it.each(['betriebs_admin', 'betreuer'] as const)('bricht für %s keine Seite, die Module auflistet', async (wer) => {
    await starten(ohneAnsicht({ art: 'betrieb' }, ['betriebs_admin', 'betreuer']));
    rolle = wer;

    for (const url of ['/', '/module', '/posteingang', '/agenten', '/einstellungen', '/konto', '/verwaltung/system/module', '/verwaltung/system/updates', '/verwaltung/benutzer/rollen', '/verwaltung/system/kanaele', '/verwaltung/system/navigation', '/glocke']) {
      expect([url, (await get(url)).status]).toEqual([url, expect.toSatisfy((status: number) => status < 500) as unknown]);
    }
  });

  it('sperrt die Seiten, wenn die Miete abgelaufen ist', async () => {
    await starten(ohneAnsicht(), `module.example.com/herausgeber/ansichtslos@${'a'.repeat(40)}`);
    await pool.query('INSERT INTO cockpit.lizenz_pruefung (versucht_am, gelesen_am) VALUES (now(), now()) ON CONFLICT DO NOTHING');
    await pool.query(`INSERT INTO cockpit.modul_lizenz (modul_kennung, art, bis, gelesen_am) VALUES ($1, 'miete', current_date - 40, now())`, [KENNUNG]);

    const seite = await get(BASIS);
    expect(seite.status).toBeLessThan(500);
    expect(seite.text).not.toContain('db:false');
    expect(aufrufe).toBe(0);
    expect(seite.text).toContain(`<a href="/module" class="knopf knopf-sekundaer">Zurück</a>`);
  });
});
