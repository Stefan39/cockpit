/**
 * Die Laufzeit der Module mit Code (COPI-261): was eine Route sein darf (`routenLesen`), die Prüfungen vor jedem Aufruf,
 * Ansichten, Weiterleitung, Fehlerseite und Zeitlimit. Jede abgewiesene Anfrage steht mit dem Nachweis da, dass der
 * Modulcode nicht lief.
 *
 * Die Datenbanktests laufen nur mit `TEST_DATABASE_URL`. Niemals gegen eine Kundendatenbank laufen lassen.
 */
import { PassThrough } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Rolle, Zugang } from '../src/auth/berechtigung.js';
import { BESTAETIGUNG_GUELTIG_MS } from '../src/auth/bestaetigung.js';
import type { SitzungLesen } from '../src/auth/zwei-faktor-tor.js';
import { modul, type KernApi, type ModulAnfrage, type ModulAntwort, type ModulRoute } from '../src/modul-api.js';
import { codePoolBauen } from '../src/module/code/kern-api.js';
import { fehlerFuerLog, routenLesen, stapelFuerLog } from '../src/module/code/routen.js';
import { buildApp } from '../src/server/app.js';
import { betreuerDarf, betreuerZugriffeAbraeumen, formular, FORMULAR_KOPF, kontenLoeschen } from './hilfen.js';
import { CODE_KENNUNG, codeManifest, codeModulEintragen, codeOrdner, codeOrdnerEntfernen, formularFelder } from './modul-code-hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

const datenbankUrl = testDatenbankUrl;
const HOST = 'cockpit.example.org';
const HERKUNFT = { host: HOST, origin: `https://${HOST}` };
const BASIS = `/module/${CODE_KENNUNG}/seiten`;
const SUMME = 'a'.repeat(64);

const fertig = (): Promise<ModulAntwort> => Promise.resolve({ art: 'nicht-gefunden' });

function route(zusatz: Partial<Record<keyof ModulRoute, unknown>>): unknown {
  return { methode: 'GET', pfad: '/', bearbeiten: fertig, ...zusatz };
}

describe('routenLesen', () => {
  const manifest = codeManifest();

  it('nimmt feste Pfade und Parameter an', () => {
    const routen = [route({}), route({ pfad: '/neu' }), route({ pfad: '/:id' }), route({ pfad: '/:id/stand_2' }), route({ methode: 'POST', pfad: '/neu', recht: 'pflegen' })];
    expect(routenLesen(manifest, routen)).toMatchObject({ ok: true });
  });

  it('liest jede Eigenschaft genau einmal, auch über den Prototyp, und bindet den Handler', async () => {
    let gelesen = 0;
    class Route {
      readonly antwort: ModulAntwort = { art: 'weiter', pfad: '/' };
      get methode() {
        return 'POST' as const;
      }
      get pfad() {
        return '/neu';
      }
      get recht() {
        gelesen += 1;
        return gelesen === 1 ? 'pflegen' : undefined;
      }
      bearbeiten(): Promise<ModulAntwort> {
        return Promise.resolve(this.antwort);
      }
    }
    const ergebnis = routenLesen(manifest, [new Route()]);

    expect(ergebnis).toMatchObject({ ok: true, routen: [{ methode: 'POST', pfad: '/neu', recht: 'pflegen' }] });
    expect(gelesen).toBe(1);
    const handler = ergebnis.ok ? ergebnis.routen[0]?.bearbeiten : undefined;
    expect(await handler?.({} as ModulAnfrage, {} as KernApi)).toEqual({ art: 'weiter', pfad: '/' });
  });

  it.each([
    ['keine Liste', 'routen', /Liste/],
    ['kein Objekt', [null], /Route 1/],
    ['Methode', [route({ methode: 'DELETE' })], /GET oder POST/],
    ['ohne Handler', [route({ bearbeiten: 'x' })], /bearbeiten/],
    ['Stern', [route({ pfad: '/*' })], /Pfad/],
    ['Punkte', [route({ pfad: '/../intern' })], /Pfad/],
    ['doppelter Schrägstrich', [route({ pfad: '//intern' })], /Pfad/],
    ['kodierter Schrägstrich', [route({ pfad: '/a%2fb' })], /Pfad/],
    ['ohne Schrägstrich', [route({ pfad: 'neu' })], /Pfad/],
    ['Schrägstrich am Ende', [route({ pfad: '/neu/' })], /Pfad/],
    ['Stylesheet', [route({ pfad: '/stil.css' })], /Pfad/],
    ['Parameter doppelt', [route({ pfad: '/:id/:id' })], /Pfad/],
    ['doppelte Route', [route({ pfad: '/:id' }), route({ pfad: '/:nummer' })], /doppelt/],
    ['POST ohne Recht', [route({ methode: 'POST' })], /POST braucht ein Recht/],
    ['unbekanntes Recht', [route({ recht: 'loeschen' })], /nicht in rechte deklariert/],
    ['Kernrecht', [route({ recht: 'technik_sehen' })], /nicht in rechte deklariert/],
    ['werfender Zugriff', [Object.defineProperty({}, 'methode', { get: () => { throw new Error('x'); } })], /nicht lesen/],
  ])('weist ab: %s', (_name, routen, grund) => {
    expect(routenLesen(manifest, routen)).toEqual({ ok: false, grund: expect.stringMatching(grund) as unknown });
  });

  it.each([
    ['Lager.Fehler_2$', 'Lager.Fehler_2$'],
    ['x'.repeat(60), 'x'.repeat(60)],
    ['x'.repeat(61), 'unbekannt'],
    ['Schlüssel sk-geheim', 'unbekannt'],
  ])('nennt von einem Fehler der Klasse %s im Log „%s“', (name, grund) => {
    class Fehler extends Error {}
    Object.defineProperty(Fehler, 'name', { value: name });
    expect(fehlerFuerLog(new Fehler('x'))).toEqual({ grund });
  });

  it('nennt vom Stapel eines Fehlers höchstens zehn Aufrufe und nie seinen Text', () => {
    const tief = (rest: number): Error => (rest === 0 ? new TypeError('sk-geheim\n    at sk-geheim (zeile:1:1)\nsk-geheim') : tief(rest - 1));
    const stapel = stapelFuerLog(tief(5));

    expect(stapel[0]).toMatch(/^at \/[^ ()]*modul-code-routen\.test\.ts:\d+:\d+$/);
    expect(stapel.every((zeile) => /^at [^ ()]+$/.test(zeile))).toBe(true);
    expect(stapelFuerLog(Object.assign(new Error('x'), { stack: `Error: x${`\n    at a (${import.meta.url}:1:1)`.repeat(12)}` }))).toHaveLength(10);
    expect(stapel.join()).not.toContain('sk-geheim');
  });

  it('nennt den Stapel auch ohne Text und mit der Kennung eines Node-Fehlers', () => {
    expect(stapelFuerLog(new Error())[0]).toMatch(/^at \//);
    expect(stapelFuerLog(Object.assign(new TypeError('x'), { stack: 'TypeError [ERR_X]: x\n    at new Promise (<anonymous>)\n    at async node:internal/a:1:2\n    at lesen (node:fs:3:4)' }))).toEqual(['at node:fs:3:4']);
  });

  /** Wie in Node, sobald jemand den Stapel gelesen hat: Er behält den Text, den der Fehler da hatte. */
  const geaendert = (erst: string, danach: string): Error => Object.assign(new Error(erst), { stack: `Error: ${erst}\n    at laden (${import.meta.url}:1:1)`, message: danach });

  it.each([
    ['geworfener Text', 'at sk-geheim'],
    ['kein Stapel', Object.assign(new Error('x'), { stack: undefined })],
    ['nachträglich geänderter Text', geaendert('at sk-geheim\n    at sk-geheim', 'x')],
    ['nachträglich gekürzter Text', geaendert('x\n    at sk-geheim:1:1\n    at sk-geheim (zeile:1:1)', 'x')],
    ['nachträglich gekürzter Text mit einer Stelle im Code', geaendert('x\n    at sk-geheim (file:///gibt-es-nicht.js:1:1)', 'x')],
    ['nachträglich geänderter Text mit Stellen im Code', geaendert('Schritt x\n    at sk-geheim (file:///a.js:1:1)', 'x')],
    ['gekürzter Text mit einem Namen wie von Node', geaendert('x\n    at node:sk-geheim:1:1\n    at a (node:internal/sk-geheim:1:1)', 'x')],
    ['gekürzter Text mit einer Datei, die es gibt', geaendert(`x\n    at sk-geheim (${import.meta.filename}:1:1)`, 'x')],
    ['gekürzter Text mit Zusätzen an einer Datei, die es gibt', geaendert(`x\n    at a (${import.meta.url}?sk-geheim:1:1)\n    at a (${import.meta.url}#sk-geheim:1:1)\n    at a (file:///sk-geheim/..${import.meta.filename}:1:1)`, 'x')],
    ['nachträglich geleerter Text', geaendert('at sk-geheim (file:///a.js:1:1)', '')],
    ['werfender Zugriff', Object.defineProperty(new Error('x'), 'stack', { get: () => { throw new Error('sk-geheim'); } })],
  ])('gibt auch dann nichts preis: %s', (_name, fehler) => {
    expect(stapelFuerLog(fehler).join()).not.toContain('sk-geheim');
  });

  it('modul() gibt die Beschreibung unverändert zurück', () => {
    const beschreibung = { routen: [] };
    expect(modul(beschreibung)).toBe(beschreibung);
  });
});

interface Person {
  readonly id: string;
  readonly name: string;
  readonly rolle: Rolle;
}

const BEN: Person = { id: 'konto-ben', name: 'Ben Beispiel', rolle: 'betreuer' };
const CARLA: Person = { id: 'konto-carla', name: 'Carla Conrad', rolle: 'betriebs_admin' };
const DORA: Person = { id: 'konto-dora', name: 'Dora Dorn', rolle: 'betrieb_mitarbeiter' };
const EMIL: Person = { id: 'konto-emil', name: 'Emil Ernst', rolle: 'betriebs_admin' };

/** Recht und Methode nur am Prototyp, das Recht beim zweiten Lesen weg: wie es ein Modul mit einer Klasse schreiben kann. */
class KlassenRoute {
  private gelesen = 0;
  constructor(private readonly merken: (anfrage: ModulAnfrage) => Promise<ModulAntwort>) {}
  get methode() {
    return 'GET' as const;
  }
  get pfad() {
    return '/klasse';
  }
  get recht() {
    this.gelesen += 1;
    return this.gelesen === 1 ? 'sehen' : undefined;
  }
  bearbeiten(anfrage: ModulAnfrage): Promise<ModulAntwort> {
    return this.merken(anfrage);
  }
}

const ZWEI = 'codezwei';
/** Ein Modul ohne `GET /` und eines, dessen `GET /` ein Recht verlangt. */
const OHNE_START = 'codeohne';
const START_MIT_RECHT = 'coderecht';

const LISTE = `<p>Liste <%= it.name %></p>
<form method="post" action="<%= it.pfad('/neu') %>"><%~ it.formular('/neu') %></form>
<form method="post" action="<%= it.pfad('/7/aendern') %>"><%~ it.formular('/7/aendern') %></form>
<a href="<%= it.pfad('/') %>">zur Liste</a>`;

describe.skipIf(!datenbankUrl)('Modulcode: Routen (echte Datenbank)', () => {
  let pool: pg.Pool;
  let modulPool: pg.Pool;
  let app: FastifyInstance;
  let wer: Person;
  let angemeldet: boolean;
  let faktor: boolean;
  let jetzt: Date;
  let log: string;
  const aufrufe: ModulAnfrage[] = [];
  let antwort: () => Promise<ModulAntwort>;

  const merken = (anfrage: ModulAnfrage): Promise<ModulAntwort> => {
    aufrufe.push(anfrage);
    return antwort();
  };
  const ROUTEN: readonly ModulRoute[] = [
    { methode: 'GET', pfad: '/', bearbeiten: () => Promise.resolve({ art: 'seite', titel: '<Titel>', ansicht: 'liste', daten: { name: '<script>x</script>' } }) },
    { methode: 'GET', pfad: '/:id', bearbeiten: merken },
    { methode: 'GET', pfad: '/geheim', recht: 'sehen', bearbeiten: merken },
    { methode: 'POST', pfad: '/neu', recht: 'pflegen', bearbeiten: merken },
    { methode: 'POST', pfad: '/:id/aendern', recht: 'pflegen', bearbeiten: merken },
  ];

  const manifestMit = (kennung: string) => {
    const ansicht = codeManifest().ansicht;
    return codeManifest({ kennung, ansicht: { ...ansicht, kennung } });
  };
  const weitereModule = (kennung: string, routen: readonly ModulRoute[]) => ({ manifest: manifestMit(kennung), ordner: codeOrdner({ liste: LISTE }), routen, pool: modulPool, summe: SUMME });

  async function holen(url: string) {
    return app.inject({ method: 'GET', url, headers: { host: HOST } });
  }

  async function senden(pfad: string, werte: Record<string, string | readonly string[]>, kopf: Record<string, string> = HERKUNFT) {
    return app.inject({ method: 'POST', url: `${BASIS}${pfad}`, headers: { ...FORMULAR_KOPF, ...kopf }, payload: formular(werte) });
  }

  async function felder(pfad = '/neu'): Promise<Record<string, string>> {
    return formularFelder((await holen(BASIS)).body, `${BASIS}${pfad}`);
  }

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: datenbankUrl });
    modulPool = codePoolBauen(datenbankUrl ?? '');
    const basis = (): Promise<Zugang> =>
      Promise.resolve({
        angemeldet,
        rolle: wer.rolle,
        zweiterFaktorAktiv: faktor,
        benutzerId: wer.id,
        // Carla und Emil haben alle Rechte des Moduls, Dora keines.
        modulRechte: new Set(wer === DORA ? [] : [`${CODE_KENNUNG}.pflegen`, `${CODE_KENNUNG}.sehen`]),
      });
    const sitzung: SitzungLesen = () => Promise.resolve({ sitzungVorhanden: angemeldet, zweiterFaktorAktiv: faktor });
    const strom = new PassThrough();
    strom.on('data', (stueck: Buffer) => {
      log += stueck.toString();
    });
    app = buildApp(
      { nodeEnv: 'test' },
      {
        pool,
        jetzt: () => jetzt,
        sitzungLesen: sitzung,
        zugangLesen: basis,
        logStrom: strom,
        codeModule: [
          { manifest: codeManifest(), ordner: codeOrdner({ liste: LISTE, haengt: '<% await it.nie %>' }), routen: [...ROUTEN, new KlassenRoute(merken) as ModulRoute], pool: modulPool, summe: SUMME },
          weitereModule(ZWEI, ROUTEN),
          weitereModule(OHNE_START, [{ methode: 'GET', pfad: '/:id', bearbeiten: merken }]),
          weitereModule(START_MIT_RECHT, [
            { methode: 'GET', pfad: '/', recht: 'sehen', bearbeiten: merken },
            { methode: 'GET', pfad: '/:id', bearbeiten: merken },
          ]),
        ],
      },
    );
    await app.ready();
  });

  beforeEach(async () => {
    wer = CARLA;
    angemeldet = true;
    faktor = true;
    jetzt = new Date();
    log = '';
    aufrufe.length = 0;
    antwort = () => Promise.resolve({ art: 'weiter', pfad: '/' });
    await betreuerZugriffeAbraeumen(pool);
    await kontenLoeschen(pool);
    await pool.query('DELETE FROM cockpit.modul');
    for (const person of [BEN, CARLA, DORA, EMIL]) {
      await pool.query(`INSERT INTO cockpit."user" (id, name, email, "emailVerified", rolle) VALUES ($1, $2, $3, true, $4)`, [person.id, person.name, `${person.id}@example.org`, person.rolle]);
    }
    await codeModulEintragen(pool, codeManifest(), SUMME);
    for (const kennung of [ZWEI, OHNE_START, START_MIT_RECHT]) {
      await codeModulEintragen(pool, manifestMit(kennung), SUMME, kennung);
    }
  });

  afterAll(async () => {
    await app.close();
    await betreuerZugriffeAbraeumen(pool);
    await kontenLoeschen(pool);
    await pool.query('DELETE FROM cockpit.modul');
    await modulPool.end();
    await pool.end();
    codeOrdnerEntfernen();
  });

  describe('ein ruhendes Modul (COPI-261)', () => {
    /** Das Codemodul neu als Paket der privaten Quelle, mit einem Mietende vor `tageHer` Tagen. */
    async function vermieten(tageHer: number): Promise<void> {
      await pool.query('DELETE FROM cockpit.modul WHERE kennung = $1', [CODE_KENNUNG]);
      await codeModulEintragen(pool, codeManifest(), SUMME, 'codemodul', `module.example.com/herausgeber/codemodul@${'a'.repeat(40)}`);
      await pool.query('TRUNCATE cockpit.modul_lizenz, cockpit.lizenz_pruefung');
      await pool.query(`INSERT INTO cockpit.modul_lizenz (modul_kennung, art, bis, gelesen_am) VALUES ($1, 'miete', current_date - $2::int, now())`, [CODE_KENNUNG, tageHer]);
      await pool.query('INSERT INTO cockpit.lizenz_pruefung (versucht_am, gelesen_am) VALUES (now(), now())');
    }

    afterAll(async () => {
      await pool.query('TRUNCATE cockpit.modul_lizenz, cockpit.lizenz_pruefung');
    });

    it('führt weder bei GET noch bei einem alten Formular Modulcode aus', async () => {
      await vermieten(2);
      const werte = await felder();
      await pool.query('UPDATE cockpit.modul_lizenz SET bis = current_date - 20');
      aufrufe.length = 0;
      for (const antwortSeite of [await holen(BASIS), await holen(`${BASIS}/12`), await senden('/neu', werte)]) {
        expect(antwortSeite.statusCode).toBe(403);
        expect(antwortSeite.body).toContain('Die Mietzeit dieses Moduls ist am ');
      }
      expect(aufrufe).toEqual([]);
    });

    it('läuft nach einer Verlängerung ohne Neustart wieder', async () => {
      await vermieten(20);
      expect((await holen(`${BASIS}/12`)).statusCode).toBe(403);
      await pool.query('UPDATE cockpit.modul_lizenz SET bis = current_date + 30');

      await holen(`${BASIS}/12`);

      expect(aufrufe).toHaveLength(1);
    });

    it('prüft die Sichtbarkeit vor der Miete: der Betreuer ohne Freigabe erfährt nichts davon', async () => {
      await vermieten(20);
      wer = BEN;

      const antwortSeite = await holen(`${BASIS}/geheim`);

      expect(antwortSeite.statusCode).toBe(404);
      expect(antwortSeite.body).not.toContain('Mietzeit');
      expect(aufrufe).toEqual([]);
    });

    it('prüft die Miete vor dem Recht der Route', async () => {
      await vermieten(20);
      wer = DORA;

      expect((await holen(`${BASIS}/geheim`)).body).toContain('Mietzeit');
      expect(aufrufe).toEqual([]);
    });
  });

  describe('die Prüfungen vor dem Aufruf', () => {
    it('ruft mit allem genau einmal auf und antwortet auf „weiter“ mit 303', async () => {
      const antwortSeite = await senden('/neu', { ...(await felder()), titel: ['alt', 'neu'] });

      expect(antwortSeite.statusCode).toBe(303);
      expect(antwortSeite.headers.location).toBe(BASIS);
      expect(aufrufe).toEqual([{ parameter: {}, abfrage: {}, formular: { titel: 'neu' }, konto: { id: CARLA.id, name: CARLA.name } }]);
    });

    it('reicht Parameter und Abfrage durch, ohne Formular', async () => {
      await holen(`${BASIS}/12?hinweis=a&hinweis=b`);
      expect(aufrufe).toEqual([{ parameter: { id: '12' }, abfrage: { hinweis: 'b' }, formular: {}, konto: { id: CARLA.id, name: CARLA.name } }]);
    });

    it.each([
      ['anonym', () => (angemeldet = false)],
      ['ohne zweiten Faktor', () => (faktor = false)],
    ])('ruft %s nicht auf', async (_name, aendern) => {
      const werte = await felder();
      aendern();
      expect((await holen(`${BASIS}/12`)).statusCode).not.toBe(200);
      expect((await senden('/neu', werte)).headers.location).not.toBe(BASIS);
      expect(aufrufe).toEqual([]);
    });

    it('antwortet ohne Recht mit der neutralen 404', async () => {
      const werte = await felder();
      wer = DORA;
      for (const antwortSeite of [await holen(`${BASIS}/geheim`), await senden('/neu', werte)]) {
        expect(antwortSeite.statusCode).toBe(404);
        expect(antwortSeite.body).toContain('Diese Seite gibt es nicht.');
      }
      expect(aufrufe).toEqual([]);
    });

    it('antwortet dem Betreuer ohne Freigabe mit 404', async () => {
      const werte = await felder();
      wer = BEN;
      expect((await holen(`${BASIS}/12`)).statusCode).toBe(404);
      expect((await senden('/neu', werte)).statusCode).toBe(404);
      expect(aufrufe).toEqual([]);
    });

    it('lässt den Betreuer mit „nur lesen“ lesen, aber nicht senden', async () => {
      await betreuerDarf(pool, CODE_KENNUNG, 'lesen');
      wer = BEN;
      const werte = await felder();
      expect((await senden('/neu', werte)).statusCode).toBe(404);
      expect(aufrufe).toEqual([]);
      expect((await holen(`${BASIS}/12`)).statusCode).toBe(303);
    });

    it('lässt den Betreuer mit „entscheiden“ senden', async () => {
      await betreuerDarf(pool, CODE_KENNUNG);
      wer = BEN;
      expect((await senden('/neu', await felder())).statusCode).toBe(303);
      expect(aufrufe).toHaveLength(1);
    });

    it.each([
      ['eines inaktiven Moduls', 'UPDATE cockpit.modul SET aktiv = false, aktiv_seit = NULL'],
      ['eines ausgetauschten Moduls', undefined],
    ])('ruft den Code %s nicht auf, ohne Neustart', async (_name, sql) => {
      const werte = await felder();
      if (sql === undefined) {
        await codeModulEintragen(pool, codeManifest(), 'b'.repeat(64));
      } else {
        await pool.query(sql);
      }
      expect((await holen(`${BASIS}/12`)).statusCode).toBe(404);
      expect((await senden('/neu', werte)).statusCode).toBe(404);
      expect((await holen(`${BASIS}/stil.css`)).statusCode).toBe(404);
      expect(aufrufe).toEqual([]);
    });

    it.each([
      ['fremder', { host: HOST, origin: 'https://boese.example.org' }],
      ['fehlender', { host: HOST }],
    ])('weist %s Herkunft ab', async (_name, kopf) => {
      const antwortSeite = await senden('/neu', await felder(), kopf);
      expect(antwortSeite.statusCode).toBe(403);
      expect(antwortSeite.body).toContain('nicht von dieser Seite');
      expect(aufrufe).toEqual([]);
    });

    it('weist eine fehlende, fremde und abgelaufene Bestätigung ab', async () => {
      const gueltig = await felder();
      const andereRoute = await felder('/7/aendern');
      wer = EMIL;
      const anderesKonto = await felder();
      wer = CARLA;

      for (const werte of [{}, andereRoute, anderesKonto]) {
        expect((await senden('/neu', werte)).statusCode).toBe(403);
      }
      // Dieselbe Route mit anderem Parameterwert.
      expect((await senden('/8/aendern', andereRoute)).statusCode).toBe(403);
      jetzt = new Date(jetzt.getTime() + BESTAETIGUNG_GUELTIG_MS + 1);
      expect((await senden('/neu', gueltig)).body).toContain('zu lange geöffnet');
      expect(aufrufe).toEqual([]);
    });

    it('nimmt die Bestätigung eines anderen Moduls nicht an', async () => {
      const fremd = formularFelder((await holen(`/module/${ZWEI}/seiten`)).body, `/module/${ZWEI}/seiten/neu`);
      expect((await senden('/neu', fremd)).statusCode).toBe(403);
      expect(aufrufe).toEqual([]);
    });

    it('prüft das Recht auch bei einer Route aus einer Klasse', async () => {
      wer = DORA;
      expect((await holen(`${BASIS}/klasse`)).statusCode).toBe(404);
      expect(aufrufe).toEqual([]);
      wer = CARLA;
      expect((await holen(`${BASIS}/klasse`)).statusCode).toBe(303);
    });

    it('ruft bei HEAD ohne Zugriff nichts auf', async () => {
      wer = DORA;
      const antwortSeite = await app.inject({ method: 'HEAD', url: `${BASIS}/geheim`, headers: { host: HOST } });
      expect(antwortSeite.statusCode).toBe(404);
      expect(aufrufe).toEqual([]);
    });

    it('beantwortet einen leeren Parameter mit der neutralen 404', async () => {
      const antwortSeite = await holen(`${BASIS}/`);
      expect(antwortSeite.statusCode).toBe(404);
      expect(antwortSeite.body).toContain('Diese Seite gibt es nicht.');
      expect(aufrufe).toEqual([]);
    });

    const zurueckZiel = async (kennung: string): Promise<string | undefined> => {
      antwort = () => Promise.reject(new Error('x'));
      return /<a href="([^"]*)" class="knopf knopf-sekundaer">Zurück/.exec((await holen(`/module/${kennung}/seiten/1`)).body)?.[1];
    };

    it('führt „Zurück“ auf die Startseite der Seiten, wenn das Konto sie öffnen darf', async () => {
      expect(await zurueckZiel(CODE_KENNUNG)).toBe(BASIS);
      expect(await zurueckZiel(START_MIT_RECHT)).toBe(`/module/${START_MIT_RECHT}/seiten`);
    });

    it('führt „Zurück“ ohne GET / auf die Modulseite', async () => {
      expect(await zurueckZiel(OHNE_START)).toBe(`/module/${OHNE_START}`);
    });

    it('führt „Zurück“ ohne das Recht der Startseite auf die Modulseite', async () => {
      wer = DORA;
      expect(await zurueckZiel(START_MIT_RECHT)).toBe(`/module/${START_MIT_RECHT}`);
    });

    it('nimmt die Bestätigung für genau diesen Pfad an', async () => {
      expect((await senden('/7/aendern', await felder('/7/aendern'))).statusCode).toBe(303);
      expect(aufrufe.map((anfrage) => anfrage.parameter)).toEqual([{ id: '7' }]);
    });
  });

  describe('Ansichten und Antworten', () => {
    it('setzt die maskierte Ansicht in den Rahmen des Kerns, mit dem Stylesheet des Moduls', async () => {
      const antwortSeite = await holen(BASIS);

      expect(antwortSeite.statusCode).toBe(200);
      expect(antwortSeite.body).toContain('Liste &lt;script&gt;x&lt;/script&gt;');
      expect(antwortSeite.body).not.toContain('<script>x');
      expect(antwortSeite.body).toContain('<h1>&lt;Titel&gt;</h1>');
      expect(antwortSeite.body).toContain(`<link rel="stylesheet" href="${BASIS}/stil.css?${SUMME}" />`);
      expect(antwortSeite.body).toContain(`<a href="${BASIS}">zur Liste</a>`);
      expect(antwortSeite.body).toContain('class="app-inhalt"');
      expect(antwortSeite.headers['content-security-policy']).toContain("script-src 'self'");
      expect(antwortSeite.headers['cache-control']).toBe('no-store');
    });

    it('liefert das Stylesheet', async () => {
      const antwortSeite = await holen(`${BASIS}/stil.css?${SUMME}`);
      expect(antwortSeite.statusCode).toBe(200);
      expect(antwortSeite.headers['content-type']).toBe('text/css; charset=utf-8');
      expect(antwortSeite.body).toBe('p { margin: 0; }\n');
    });

    it('beantwortet „nicht-gefunden“ mit der neutralen 404', async () => {
      antwort = fertig;
      const antwortSeite = await holen(`${BASIS}/12`);
      expect(antwortSeite.statusCode).toBe(404);
      expect(antwortSeite.body).toContain('Diese Seite gibt es nicht.');
    });

    it('löst „weiter“ unter den Seiten des Moduls auf', async () => {
      antwort = () => Promise.resolve({ art: 'weiter', pfad: '/12?hinweis=für sie' });
      expect((await holen(`${BASIS}/1`)).headers.location).toBe(`${BASIS}/12?hinweis=f%C3%BCr%20sie`);
    });

    it.each(['https://boese.example.org/', '//boese.example.org', '/../../konto', '/%2e%2e/konto', '/module/andere/seiten', '/a\\b', 'konto'])(
      'beantwortet „weiter“ auf %s mit 500 und Logeintrag',
      async (pfad) => {
        antwort = () => Promise.resolve({ art: 'weiter', pfad });
        const antwortSeite = await holen(`${BASIS}/1`);
        expect(antwortSeite.statusCode).toBe(500);
        expect(antwortSeite.headers.location).toBeUndefined();
        expect(log).toContain('Weiterleitung außerhalb der eigenen Seiten');
      },
    );

    it.each([
      ['werfender Code', () => Promise.reject(new TypeError('Schlüssel sk-geheim abgelehnt'))],
      ['unbekannte Antwort', () => Promise.resolve({ art: 'roh' } as unknown as ModulAntwort)],
      ['Vorlage außerhalb des Ordners', () => Promise.resolve({ art: 'seite', titel: 't', ansicht: '../stil.css' } satisfies ModulAntwort)],
      ['fehlende Vorlage', () => Promise.resolve({ art: 'seite', titel: 't', ansicht: 'sk-geheim' } satisfies ModulAntwort)],
    ])('zeigt bei %s die Fehlerseite ohne Text der Ausnahme', async (_name, liefern) => {
      antwort = liefern;
      const antwortSeite = await holen(`${BASIS}/1`);
      expect(antwortSeite.statusCode).toBe(500);
      expect(antwortSeite.body).toContain('Dieses Modul konnte die Anfrage nicht beantworten.');
      expect(antwortSeite.body + log).not.toContain('sk-geheim');
      expect(log).toContain('Modulcode: Anfrage gescheitert');
    });

    const ohneKonstruktor = Object.assign(new Error('x'), { constructor: null });
    it.each([
      ['werfendem code', Object.defineProperty(new Error('x'), 'code', { get: () => { throw new Error('y'); } })],
      ['null', null],
      ['einem Fehler ohne Konstruktor', ohneKonstruktor],
      ['einem Objekt ohne Prototyp', Object.create(null) as object],
    ])('zeigt die Fehlerseite auch bei %s', async (_name, fehler) => {
      // Modulcode kann alles werfen.
      antwort = () => Promise.reject(fehler);
      const antwortSeite = await holen(`${BASIS}/1`);
      expect(antwortSeite.statusCode).toBe(500);
      expect(antwortSeite.body).toContain('Dieses Modul konnte die Anfrage nicht beantworten.');
    });

    it('rechnet das Rendern ins Zeitlimit ein', async () => {
      let gestartet: () => void = () => undefined;
      const laeuft = new Promise<void>((los) => (gestartet = los));
      antwort = () => {
        gestartet();
        return Promise.resolve({ art: 'seite', titel: 't', ansicht: 'haengt', daten: { nie: new Promise(() => undefined) } });
      };
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        const anfrage = holen(`${BASIS}/1`);
        const status = anfrage.then((antwortSeite) => antwortSeite.statusCode);
        await laeuft;
        await vi.advanceTimersByTimeAsync(10_000);
        expect(await status).toBe(500);
      } finally {
        vi.useRealTimers();
      }
      expect(log).toContain('Zeitlimit überschritten');
    });

    it('bricht nach 10 Sekunden ab und ignoriert das späte Ergebnis', async () => {
      let ablehnen: (fehler: Error) => void = () => undefined;
      let gestartet: () => void = () => undefined;
      const laeuft = new Promise<void>((los) => (gestartet = los));
      antwort = () =>
        new Promise<ModulAntwort>((_los, nein) => {
          ablehnen = nein;
          gestartet();
        });
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        let status: number | undefined;
        const anfrage = holen(`${BASIS}/1`).then((antwortSeite) => (status = antwortSeite.statusCode));
        await laeuft;
        await vi.advanceTimersByTimeAsync(9_999);
        expect(status).toBeUndefined();
        await vi.advanceTimersByTimeAsync(1);
        await anfrage;
        expect(status).toBe(500);
      } finally {
        vi.useRealTimers();
      }
      ablehnen(new Error('zu spät'));
      expect(log).toContain('Zeitlimit überschritten');
    });
  });

  it('gibt dem Code weder Anfrage noch Kopfzeilen', async () => {
    await holen(`${BASIS}/12`);
    expect(Object.keys(aufrufe[0] ?? {}).sort()).toEqual(['abfrage', 'formular', 'konto', 'parameter']);
  });
});
