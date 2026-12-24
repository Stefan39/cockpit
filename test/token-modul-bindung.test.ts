/**
 * Ein an ein Modul gebundenes Token (COPI-261, G2) gegen eine echte PostgreSQL: es gilt nur für sein Modul. Geprüft wird jede
 * Route unter `/intern` aus der Routenliste; eine neue Route ohne Zeile in `ANFRAGEN` lässt den Test scheitern.
 *
 * Läuft nur mit `TEST_DATABASE_URL`. Niemals gegen eine Kundendatenbank laufen lassen.
 */
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { Writable } from 'node:stream';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { apiTokenAnlegen, apiTokenAuflisten, apiTokenWiderrufen, type AngelegterZugang } from '../src/intern/token-speicher.js';
import { API_SCOPES } from '../src/intern/token.js';
import type { InterneRoute } from '../src/intern/zugang.js';
import { einstellungenSpeichern, einstellungenStand } from '../src/module/einstellungen-speicher.js';
import { buildApp } from '../src/server/app.js';
import { deaktivieren, einspielen, quelleAbbauen, quelleAnlegen, wissenManifest, zielManifest } from './auftrag-hilfen.js';
import { ereignisseAbraeumen, kontenLoeschen, protokollMarke, protokollSeit } from './hilfen.js';
import { ROUTEN } from './routen-kategorien.js';
import { testDatenbankUrl } from './testdatenbank.js';

const ANNA = 'konto-anna';
const MINUTE = 60_000;
const START = new Date('2026-12-24T12:00:00.000Z');
const ART = { kennung: 'neu', name: 'Neu', schwere: 'info' };
const FELDER = [
  { kennung: 'adresse', label: 'Adresse', typ: 'url', pflicht: true },
  { kennung: 'standort', label: 'Standort', typ: 'text', standard: 'Nord' },
  { kennung: 'menge', label: 'Menge', typ: 'zahl' },
  { kennung: 'schluessel', label: 'Schlüssel', typ: 'secret', pflicht: true },
  { kennung: 'zweiter-schluessel', label: 'Zweiter Schlüssel', typ: 'secret', pflicht: true },
];

interface Anfrage {
  readonly url: string;
  readonly rumpf?: unknown;
}

/** Wie eine Route ihr Modul nennt: gar nicht, oder die Anfrage zu einem Modul. */
const ANFRAGEN: Readonly<Record<string, 'keiner' | 'egal' | ((modul: string, id: string) => Anfrage)>> = {
  'GET /intern/ping': 'egal',
  'POST /intern/befund': 'keiner',
  'PUT /intern/agenten': 'keiner',
  'GET /intern/eingriffe': 'keiner',
  'GET /intern/eingriffe/:id': 'keiner',
  'POST /intern/eingriffe/:id/status': 'keiner',
  'POST /intern/ereignis': (modul) => ({ url: '/intern/ereignis', rumpf: { schluessel: `${modul}.neu` } }),
  'POST /intern/chat/antwort': 'keiner',
  'POST /intern/chat/agenten': 'keiner',
  'POST /intern/agenten/ereignis': 'keiner',
  'GET /intern/zustand': 'keiner',
  'GET /intern/chat/verbrauch': 'keiner',
  'GET /intern/modul/einstellungen': (modul) => ({ url: `/intern/modul/einstellungen?modul=${modul}` }),
  'GET /intern/vorgaenge/sperre': (modul) => ({ url: `/intern/vorgaenge/sperre?modul=${modul}&id=v-1` }),
  'GET /intern/vorgaenge/freigabe': (modul) => ({ url: `/intern/vorgaenge/freigabe?modul=${modul}&id=v-1&fassung=1&hash=${'a'.repeat(64)}` }),
  'GET /intern/vorgaenge/entscheidungen': (modul) => ({ url: `/intern/vorgaenge/entscheidungen?modul=${modul}` }),
  'GET /intern/vorgaenge/erfassungen': (modul) => ({ url: `/intern/vorgaenge/erfassungen?modul=${modul}` }),
  'POST /intern/vorgaenge/erfassungen/:id/uebernommen': (modul) => ({ url: `/intern/vorgaenge/erfassungen/1/uebernommen?modul=${modul}`, rumpf: { vorgang_id: 'v-1' } }),
  'GET /intern/vorgaenge/auftraege': (modul) => ({ url: `/intern/vorgaenge/auftraege?an=${modul}` }),
  'POST /intern/vorgaenge/auftraege/:id/angenommen': (modul, id) => ({ url: `/intern/vorgaenge/auftraege/${id}/angenommen?modul=${modul}` }),
  'POST /intern/vorgaenge/auftraege/:id/erledigt': (modul, id) => ({
    url: `/intern/vorgaenge/auftraege/${id}/erledigt?modul=${modul}`,
    rumpf: { schluessel: 'ABC-1', url: 'https://tickets.example.org/browse/ABC-1' },
  }),
  'POST /intern/verbrauch': 'keiner',
  'GET /intern/verbrauch/tickets': 'keiner',
  'POST /intern/wechselkurs': 'keiner',
  'POST /intern/pipeline/jobs': 'keiner',
  'GET /intern/pipeline/jobs': 'keiner',
  'GET /intern/pipeline/jobs/:id': 'keiner',
  'GET /intern/pipeline/freigaben': 'keiner',
  'POST /intern/pipeline/jobs/:id/freigabe-erledigt': 'keiner',
  'POST /intern/pipeline/aufraeumen': 'keiner',
  'GET /intern/pipeline/verbrauch': 'keiner',
  'POST /intern/pipeline/aufwand': 'keiner',
  'POST /intern/pipeline/merkmal': 'keiner',
};

/** Was die Route auf die Anfrage oben antwortet, wenn die Bindung sie durchlässt: für `wissen` und für `tickets`, sonst für beide gleich. */
const STATUS: Readonly<Record<string, number | readonly [wissen: number, tickets: number]>> = {
  'GET /intern/ping': 200,
  'POST /intern/befund': 400,
  'PUT /intern/agenten': 400,
  'GET /intern/eingriffe': 200,
  'GET /intern/eingriffe/:id': 404,
  'POST /intern/eingriffe/:id/status': 400,
  'POST /intern/ereignis': 201,
  'POST /intern/chat/antwort': 400,
  'POST /intern/chat/agenten': 400,
  'POST /intern/agenten/ereignis': 400,
  'GET /intern/zustand': 200,
  'GET /intern/chat/verbrauch': 200,
  'GET /intern/modul/einstellungen': 200,
  'GET /intern/vorgaenge/sperre': 200,
  'GET /intern/vorgaenge/freigabe': 404,
  'GET /intern/vorgaenge/entscheidungen': 404,
  'GET /intern/vorgaenge/erfassungen': 404,
  'POST /intern/vorgaenge/erfassungen/:id/uebernommen': 404,
  'GET /intern/vorgaenge/auftraege': 200,
  // Der Auftrag geht an `tickets`; erledigt melden lässt er sich erst nach dem Annehmen.
  'POST /intern/vorgaenge/auftraege/:id/angenommen': [404, 200],
  'POST /intern/vorgaenge/auftraege/:id/erledigt': [404, 409],
  'POST /intern/verbrauch': 400,
  'GET /intern/verbrauch/tickets': 200,
  'POST /intern/wechselkurs': 400,
  'POST /intern/pipeline/jobs': 400,
  'GET /intern/pipeline/jobs': 200,
  'GET /intern/pipeline/jobs/:id': 400,
  'GET /intern/pipeline/freigaben': 200,
  'POST /intern/pipeline/jobs/:id/freigabe-erledigt': 400,
  'POST /intern/pipeline/aufraeumen': 200,
  'GET /intern/pipeline/verbrauch': 400,
  'POST /intern/pipeline/aufwand': 400,
  'POST /intern/pipeline/merkmal': 400,
};

function erwartet(route: string): readonly (number | undefined)[] {
  const status = STATUS[route];
  return typeof status === 'object' ? status : [status, status];
}

const INTERNE = Object.entries(ROUTEN).filter(([, kategorie]) => kategorie === 'maschinell').map(([route]) => route);
const MODULROUTEN = INTERNE.filter((route) => typeof ANFRAGEN[route] === 'function');
const FALSCHES_MODUL = { status: 403, json: { fehler: 'falsches_modul' } };

it('kennt jede Route unter /intern', () => {
  expect(Object.keys(ANFRAGEN).sort()).toEqual([...INTERNE].sort());
  expect(Object.keys(STATUS).sort()).toEqual([...INTERNE].sort());
});

describe.skipIf(!testDatenbankUrl)('Token mit Modulbindung (echte Datenbank)', () => {
  let pool: pg.Pool;
  let app: FastifyInstance;
  let gebunden: AngelegterZugang;
  let frei: AngelegterZugang;
  let jetzt: Date;
  let logs: string;
  /** Ein Auftrag von `wissen` an `tickets`. */
  let auftrag: string;

  async function auftragAnlegen(vorgang: string, von: string, an: string): Promise<string> {
    const ergebnis = await pool.query<{ id: string }>(
      `INSERT INTO cockpit.auftrag (von_modul, vorgang_id, kennung, an_modul, faehigkeit, inhalt, domains, beauftragt_von)
       VALUES ($1, $2, 'ticket', $3, 'anlegen', '{"titel": "T", "beschreibung": null}', '{tickets.example.org}', $4) RETURNING id::text AS id`,
      [von, vorgang, an, ANNA],
    );
    return ergebnis.rows[0]?.id ?? '';
  }

  const roh = (methode: string, url: string, token: string, rumpf?: unknown): Promise<LightMyRequestResponse> =>
    app.inject({
      method: methode as 'GET',
      url,
      headers: { authorization: `Bearer ${token}`, ...(rumpf === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(rumpf === undefined ? {} : { payload: JSON.stringify(rumpf) }),
    });

  async function anfragen(route: string, modul: string, token: string, id = auftrag) {
    const [methode = '', muster = ''] = route.split(' ');
    const art = ANFRAGEN[route];
    const { url, rumpf } = typeof art === 'function' ? art(modul, id) : { url: muster.replace(':id', '1'), rumpf: methode === 'GET' ? undefined : {} };
    const antwort = await roh(methode, url, token, rumpf);
    return { status: antwort.statusCode, json: antwort.json<Record<string, unknown>>() };
  }

  const get = async (url: string, token = gebunden.token) => {
    const antwort = await roh('GET', url, token);
    return { status: antwort.statusCode, json: antwort.json<Record<string, unknown>>() };
  };

  /** Alles, was ein Agent über die Modulrouten ändern könnte. */
  async function bestand(): Promise<string> {
    const zeilen = await Promise.all(['auftrag', 'erfassung', 'ereignis'].map((tabelle) => pool.query(`SELECT * FROM cockpit.${tabelle} ORDER BY id`)));
    return JSON.stringify(zeilen.map((ergebnis) => ergebnis.rows as unknown[]));
  }

  async function appBauen(zusatz: InterneRoute[] = []): Promise<void> {
    app = buildApp(
      { nodeEnv: 'test' },
      {
        pool,
        jetzt: () => jetzt,
        interneRoutenErgaenzen: (router) => zusatz.forEach((route) => router.route(route)),
        logStrom: new Writable({ write: (teil, _k, fertig) => { logs += String(teil); fertig(); } }),
      },
    );
    await app.ready();
  }

  async function abraeumen(): Promise<void> {
    await kontenLoeschen(pool);
    await ereignisseAbraeumen(pool);
    await pool.query('DELETE FROM cockpit.api_token');
    await pool.query('DELETE FROM cockpit.modul_einstellung');
    await pool.query('DELETE FROM cockpit.modul');
  }

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: testDatenbankUrl });
    await quelleAnlegen(pool);
  });

  beforeEach(async () => {
    jetzt = new Date(START);
    logs = '';
    await abraeumen();
    await pool.query(`INSERT INTO cockpit."user" (id, name, email, "emailVerified", rolle) VALUES ($1, 'Anna', 'anna@example.org', true, 'betrieb_mitarbeiter')`, [ANNA]);
    await einspielen(pool, { ...wissenManifest(), ereignisse: [ART] });
    await einspielen(pool, { ...zielManifest(), ereignisse: [ART], einstellungen: FELDER });
    auftrag = await auftragAnlegen('idee-1', 'wissen', 'tickets');
    // Alle Rechte: so liegt eine Ablehnung nie am fehlenden Recht.
    gebunden = await apiTokenAnlegen(pool, { name: 'helfer', scopes: [...API_SCOPES], bindung: { modul: 'tickets', agent: 'helfer' } });
    frei = await apiTokenAnlegen(pool, { name: 'konsole', scopes: [...API_SCOPES] });
    await appBauen();
  });

  afterEach(async () => {
    await app.close();
  });

  afterAll(async () => {
    await abraeumen();
    await quelleAbbauen(pool);
    await pool.end();
  });

  describe('jede Route', () => {
    it.each(MODULROUTEN)('%s: für ein anderes Modul 403, nichts geändert', async (route) => {
      const vorher = await bestand();

      expect(await anfragen(route, 'wissen', gebunden.token)).toEqual(FALSCHES_MODUL);
      expect(await anfragen(route, 'gibt-es-nicht', gebunden.token)).toEqual(FALSCHES_MODUL);
      expect(await bestand()).toBe(vorher);
    });

    it.each(INTERNE.filter((route) => ANFRAGEN[route] === 'keiner'))('%s: kennt kein Modul, mit gebundenem Token 403', async (route) => {
      expect(await anfragen(route, 'tickets', gebunden.token)).toEqual(FALSCHES_MODUL);
    });

    it.each(MODULROUTEN)('%s: das eigene Modul scheitert nicht an der Bindung', async (route) => {
      expect((await anfragen(route, 'tickets', gebunden.token)).status).toBe(erwartet(route)[1]);
    });

    it.each(INTERNE.filter((route) => route !== 'GET /intern/modul/einstellungen'))('%s: ein Token ohne Bindung arbeitet wie bisher', async (route) => {
      const status = [(await anfragen(route, 'wissen', frei.token)).status, (await anfragen(route, 'tickets', frei.token)).status];
      expect(status).toEqual(erwartet(route));
    });

    it('/intern/ping geht mit gebundenem Token', async () => {
      expect(await get('/intern/ping')).toMatchObject({ status: 200, json: { status: 'ok', name: 'helfer' } });
    });

    it('eine Route ohne Angabe zum Modul lehnt ein gebundenes Token ab', async () => {
      await app.close();
      // Ein Aufsatz ohne Typprüfung könnte das Feld weglassen.
      await appBauen([{ methode: 'GET', url: '/test/alt', scope: null, handler: () => ({ ok: true }) } as unknown as InterneRoute]);

      expect(await get('/intern/test/alt')).toEqual(FALSCHES_MODUL);
      expect((await get('/intern/test/alt', frei.token)).status).toBe(200);
    });
  });

  describe('Umwege', () => {
    it.each([
      ['ohne Modul', ''],
      ['leer', '?modul='],
      ['zweimal, das eigene zuerst', '?modul=tickets&modul=wissen'],
      ['zweimal, das eigene zuletzt', '?modul=wissen&modul=tickets'],
      ['zweimal das eigene', '?modul=tickets&modul=tickets'],
      ['Großbuchstaben', '?modul=TICKETS'],
      ['anderer Name des Feldes', '?Modul=tickets'],
      ['mit Klammern', '?modul[]=tickets'],
      ['Leerraum', '?modul=tickets%20'],
      ['Zeilenende', '?modul=tickets%0A'],
      ['U+0000', '?modul=tickets%00'],
      ['doppelt kodiert', '?modul=%2574ickets'],
      ['Liste in einem Wert', '?modul=tickets,wissen'],
    ])('Abfrage %s: 403', async (_name, abfrage) => {
      for (const pfad of ['/intern/vorgaenge/entscheidungen', '/intern/modul/einstellungen']) {
        expect(await get(`${pfad}${abfrage}`)).toEqual(FALSCHES_MODUL);
      }
    });

    it('die kodierte Schreibweise des eigenen Moduls ist dasselbe Modul, die eines fremden bleibt fremd', async () => {
      expect((await get('/intern/modul/einstellungen?modul=%74ickets')).status).toBe(200);
      expect(await get('/intern/modul/einstellungen?modul=%77issen')).toEqual(FALSCHES_MODUL);
    });

    it.each([['?von=tickets', 200], ['?an=tickets', 200], ['?von=wissen', 403], ['?an=wissen', 403], ['?an=tickets&von=tickets', 403], ['?an=tickets&von=wissen', 403], ['?von=tickets&an=wissen', 403], ['', 403]])(
      'Aufträge %s: %d',
      async (abfrage, status) => {
        expect((await get(`/intern/vorgaenge/auftraege${abfrage}`)).status).toBe(status);
      },
    );

    it.each([['wissen.neu'], ['kern.agent-token-neu'], ['tickets'], ['.tickets.neu'], ['TICKETS.neu'], ['tickets .neu'], [['tickets.neu', 'wissen.neu']], [{ tickets: 'neu' }], [undefined]])('Ereignis %j: 403', async (schluessel) => {
      const antwort = await roh('POST', '/intern/ereignis', gebunden.token, { schluessel });

      expect([antwort.statusCode, antwort.json()]).toEqual([403, { fehler: 'falsches_modul' }]);
      expect((await pool.query('SELECT 1 FROM cockpit.ereignis')).rowCount).toBe(0);
    });

    it('löst das Ereignis des eigenen Moduls aus', async () => {
      expect((await roh('POST', '/intern/ereignis', gebunden.token, { schluessel: 'tickets.neu' })).statusCode).toBe(201);
    });
  });

  describe('Aufträge nach Nummer', () => {
    it('ein Auftrag an ein anderes Modul ist wie einer, den es nicht gibt, und bleibt unverändert', async () => {
      const fremd = await auftragAnlegen('t-1', 'tickets', 'wissen');
      const vorher = await bestand();

      for (const route of ['POST /intern/vorgaenge/auftraege/:id/angenommen', 'POST /intern/vorgaenge/auftraege/:id/erledigt']) {
        const antwort = await anfragen(route, 'tickets', gebunden.token, fremd);
        expect(antwort).toEqual({ status: 404, json: { fehler: 'nicht_gefunden' } });
        expect(await anfragen(route, 'tickets', gebunden.token, '999999')).toEqual(antwort);
      }
      expect(await bestand()).toBe(vorher);
    });

    it('nimmt den eigenen Auftrag an und erledigt ihn', async () => {
      expect((await anfragen('POST /intern/vorgaenge/auftraege/:id/angenommen', 'tickets', gebunden.token)).status).toBe(200);
      expect((await anfragen('POST /intern/vorgaenge/auftraege/:id/erledigt', 'tickets', gebunden.token)).status).toBe(200);
    });
  });

  describe('deaktiviertes Modul', () => {
    it('sein Token liest und ändert nichts mehr', async () => {
      await deaktivieren(pool, 'tickets');
      const vorher = await bestand();

      for (const route of MODULROUTEN) {
        expect([404, 422], route).toContain((await anfragen(route, 'tickets', gebunden.token)).status);
      }
      expect(await bestand()).toBe(vorher);
    });
  });

  describe('GET /intern/modul/einstellungen', () => {
    const PFAD = '/intern/modul/einstellungen?modul=tickets';

    it('liefert die geltenden Werte und nennt fehlende Pflichtangaben, nie ein Secret', async () => {
      expect(await get(PFAD)).toEqual({ status: 200, json: { werte: { standort: 'Nord' }, fehlend: ['adresse'] } });

      await einstellungenSpeichern(pool, {
        modul: 'tickets',
        konto: ANNA,
        stand: await einstellungenStand(pool, 'tickets'),
        aenderungen: [
          { einstellung: 'adresse', wert: 'https://lager.example' },
          { einstellung: 'menge', wert: 2.5 },
          { einstellung: 'schluessel', geheimnis: Buffer.from('verschluesselt') },
        ],
      });

      expect(await get(PFAD)).toEqual({ status: 200, json: { werte: { adresse: 'https://lager.example', standort: 'Nord', menge: 2.5 }, fehlend: [] } });
    });

    it('verlangt ein gebundenes Token und das Recht vorgang_lesen', async () => {
      expect(await get(PFAD, frei.token)).toEqual({ status: 403, json: { fehler: 'nur_gebunden' } });
      const ohneRecht = await apiTokenAnlegen(pool, { name: 'ohne', scopes: ['modul_schreiben'], bindung: { modul: 'tickets', agent: 'helfer' } });
      expect(await get(PFAD, ohneRecht.token)).toEqual({ status: 403, json: { fehler: 'nicht_erlaubt' } });
    });

    it('lehnt unbekannte Felder der Abfrage ab', async () => {
      expect((await get(`${PFAD}&mehr=1`)).status).toBe(400);
    });
  });

  describe('Protokoll', () => {
    it('hält ein falsches Modul fest, höchstens einmal je Stunde', async () => {
      const marke = await protokollMarke(pool);
      await get('/intern/vorgaenge/entscheidungen?modul=wissen');
      await get('/intern/vorgaenge/entscheidungen?modul=andere');

      expect((await protokollSeit(pool, marke)).map(({ art, akteur, einzelheiten }) => ({ art, akteur, einzelheiten }))).toEqual([
        { art: 'api_zugriff_abgelehnt', akteur: `api_token_${String(gebunden.id)}`, einzelheiten: { token_id: gebunden.id, grund: 'falsches_modul' } },
      ]);
    });
  });

  describe('letzte Nutzung', () => {
    const benutzt = async (id = gebunden.id): Promise<Date | undefined> => (await apiTokenAuflisten(pool)).find((zeile) => zeile.id === id)?.zuletztBenutztAm;

    it('steht nach einer bestandenen Anfrage da und wird höchstens einmal je Minute geschrieben', async () => {
      expect(await benutzt()).toBeUndefined();

      await get('/intern/ping');
      expect(await benutzt()).toEqual(START);
      jetzt = new Date(START.getTime() + MINUTE - 1);
      await get('/intern/ping');
      expect(await benutzt()).toEqual(START);
      jetzt = new Date(START.getTime() + MINUTE);
      await get('/intern/ping');
      expect(await benutzt()).toEqual(jetzt);
    });

    it('zählt weder eine abgelehnte Anfrage noch ein widerrufenes Token', async () => {
      await get('/intern/vorgaenge/entscheidungen?modul=wissen');
      expect(await benutzt()).toBeUndefined();
      await apiTokenWiderrufen(pool, gebunden.id);
      expect((await get('/intern/ping')).status).toBe(401);
      expect(await benutzt()).toBeUndefined();
    });

    it('scheitert das Schreiben, läuft die Anfrage weiter und das Log nennt kein Token', async () => {
      await pool.query(`CREATE FUNCTION cockpit.test_nutzung_scheitert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'nutzung gestoert'; END $$;
        CREATE TRIGGER test_nutzung_scheitert BEFORE UPDATE ON cockpit.api_token FOR EACH ROW EXECUTE FUNCTION cockpit.test_nutzung_scheitert();`);
      try {
        expect((await get('/intern/ping')).status).toBe(200);
      } finally {
        await pool.query('DROP TRIGGER test_nutzung_scheitert ON cockpit.api_token; DROP FUNCTION cockpit.test_nutzung_scheitert();');
      }
      expect(logs).toContain('letzte Nutzung nicht geschrieben');
      expect(logs).not.toContain(gebunden.token);
    });
  });
});
