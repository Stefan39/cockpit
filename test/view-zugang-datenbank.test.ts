/**
 * Views installierter Module über die Leserolle (COPI-261) gegen eine echte PostgreSQL, `src/module/view-zugang.ts`.
 *
 * Eine Funktion in einer View läuft mit den Rechten der lesenden Rolle. Kernzusagen: Die View eines installierten Moduls wird **nie** mit
 * der Rolle des Cockpits gelesen; greift ihr Code nach einer Tabelle des Kerns, ist das Modul „nicht verfügbar" und kein Wert erscheint;
 * jede Leseart und jeder Eingriff geht trotzdem; ohne Leserolle ist das Modul überall „nicht verfügbar", nie eine Fehlerseite; ein
 * Bestandsmodul braucht keine.
 *
 * Jede View des Testmoduls ruft `nur_leser()`: sie wirft, wenn eine andere Rolle liest. So fällt jeder Weg auf, der am `ViewZugang`
 * vorbeigeht. Das Schema gehört einer Rolle ohne Superuser, sonst verdeckte der Eigentümer das Problem. Rollen gelten für den ganzen
 * Server, deshalb trägt alles einen eigenen Namen je Lauf und wird am Ende entfernt. Läuft nur mit `TEST_DATABASE_URL`.
 */
import { randomBytes } from 'node:crypto';
import { Writable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Zugang } from '../src/auth/berechtigung.js';
import { agentPfad } from '../src/agenten/detail.js';
import { apiTokenAnlegen } from '../src/intern/token-speicher.js';
import { entwurfHash } from '../src/module/freigabe.js';
import { manifestPruefen } from '../src/module/manifest/schema.js';
import { modulEinspielen, pruefsummeBerechnen } from '../src/module/modul-speicher.js';
import { leserPruefen, viewZugangErstellen } from '../src/module/view-zugang.js';
import { zugangLesenMitPosteingang } from '../src/posteingang/lesen.js';
import { postfachUngelesenLesen } from '../src/posteingang/posteingang-speicher.js';
import { buildApp } from '../src/server/app.js';
import { inventarErsetzen } from '../src/status/agenten-speicher.js';
import { einspielen, quelleAbbauen, quelleAnlegen, wissenManifest, zielManifest } from './auftrag-hilfen.js';
import { betreuerDarf, betreuerZugriffeAbraeumen, chatLeeren, formular, FORMULAR_KOPF, kontenLoeschen, sperrenLeeren } from './hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

const datenbankUrl = testDatenbankUrl;
const HOST = 'cockpit.example.org';
const KOPF = { ...FORMULAR_KOPF, host: HOST, origin: `https://${HOST}` };
const ICH = 'konto-view-zugang';
const MEINE_MAIL = 'View.Zugang@example.org';
const GEHEIM = 'geheime-adresse@example.org';
const NICHT_VERFUEGBAR = 'Dieses Modul ist gerade nicht verfügbar.';
const ENTWURF = 'Entwurf aus dem Paket';
const DETAIL = '/module/paket/v-1';

type Felder = Record<string, unknown>;

function manifest(kennung: string, ansicht: Felder, zusatz: Felder = {}): Felder {
  return {
    ...zielManifest('anlegen', kennung),
    bietet: [],
    ansicht: { kennung, menuename: `Modul ${kennung}`, ansicht: 'liste-detail', rollen: ['betriebs_admin'], eingriffe: [], spalten: [{ name: 'titel', label: 'Titel' }], ...ansicht },
    ...zusatz,
  };
}

const PAKET = manifest(
  'paket',
  {
    view: 'v_modul_paket',
    spalten: [
      { name: 'titel', label: 'Titel' },
      { name: 'stand', label: 'Stand' },
      { name: 'text', label: 'Text' },
      { name: 'zeit', label: 'Zeit', format: 'zeitpunkt' },
    ],
    filter: ['stand'],
    eingriffe: ['uebernehmen', 'antwort_freigeben', 'entscheiden', 'beauftragen'],
    freigabe: { entwurf: 'entwurf', fassung: 'fassung', empfaenger: 'empfaenger' },
    entscheidung: { titel: 'Entscheiden', optionen: [{ wert: 'annehmen', label: 'Annehmen', kurz: 'Angenommen', entwurf: 'mit' }], entwurf: { spalte: 'angebot', titel: 'Angebot' } },
    auftraege: [{ kennung: 'ticket', an: 'tickets.anlegen', label: 'Ticket erzeugen', hinweis: 'Der Agent legt das Ticket an.', wenn: { spalte: 'stand', werte: ['geplant'] }, titel: 'titel', beschreibung: 'text', domains: ['tickets.example.org'] }],
    anhaenge: 'v_modul_paket_anhaenge',
    posteingang: { anriss: 'text', zeit: 'zeit' },
    agent: 'assistent',
    uebersicht: { titel: 'Karten Paket', kurztext: 'text', verlauf: 'v_modul_paket_verlauf' },
  },
  {
    widgets: [
      { kennung: 'zahlen', titel: 'Zahlen', groessen: { min: '1x1', standard: '1x1' }, quelle: { view: 'v_modul_paket_widget' } },
      { kennung: 'meine', titel: 'Meine', groessen: { min: '1x1', standard: '1x1' }, quelle: { view: 'v_modul_paket_widget', konto: 'konto' } },
    ],
  },
);
const KOSTEN = manifest('kosten', { ansicht: 'kennzahlen', view: 'v_modul_kosten', hinweise: 'v_modul_kosten_hinweise', spalten: [{ name: 'wert', label: 'Kosten', format: 'zahl' }], uebersicht: { titel: 'Karte Kosten' } });
const BOESE = manifest('boese', { view: 'v_modul_boese' }, { widgets: [{ kennung: 'zahlen', titel: 'Zahlen', groessen: { min: '1x1', standard: '1x1' }, quelle: { view: 'v_modul_boese_widget' } }] });

describe.skipIf(!datenbankUrl)('Views installierter Module über die Leserolle (echte Datenbank)', () => {
  const schema = `modul_test_${randomBytes(5).toString('hex')}`;
  const eigentuemer = `${schema}_modul`;
  const leserRolle = `${schema}_leser`;
  let pool: pg.Pool;
  let leser: pg.Pool;
  let app: FastifyInstance;
  let ohneLeser: FastifyInstance;
  let log: string;
  let rolle: 'betriebs_admin' | 'betreuer' = 'betriebs_admin';

  const jetzt = (): Date => new Date();

  function appBauen(mitLeser: boolean): FastifyInstance {
    const zugang = (): Promise<Zugang> => Promise.resolve({ angemeldet: true, rolle, zweiterFaktorAktiv: true, benutzerId: ICH });
    const pools = { pool, ...(mitLeser ? { leser } : {}) };
    const logStrom = new Writable({
      write: (teil: Buffer, _kodierung, fertig) => {
        log += teil.toString();
        fertig();
      },
    });
    return buildApp(
      { nodeEnv: 'test' },
      {
        ...pools,
        jetzt,
        logStrom,
        sitzungLesen: () => Promise.resolve({ sitzungVorhanden: true, zweiterFaktorAktiv: true }),
        zugangLesen: zugangLesenMitPosteingang(zugang, pool, jetzt, viewZugangErstellen({ kern: pool, leser: mitLeser ? leser : undefined })),
      },
    );
  }

  /** Trägt ein Modul ein, wie es der Installer tut: Manifest, Block und das Schema seiner Views. */
  async function installieren(daten: Felder): Promise<void> {
    const geprueft = manifestPruefen(daten);
    if (!geprueft.ok) {
      throw new Error(geprueft.grund);
    }
    const text = JSON.stringify(daten);
    await pool.query(
      `INSERT INTO cockpit.modul (kennung, version, block, manifest, block_roh, pruefsumme, eingespielt_von, aktiv, aktiv_seit, paket_version, view_schema)
       VALUES ($1, 1, $2::jsonb, $3::jsonb, $4, $5, 'test', true, now(), '1.0.0', $6)`,
      [geprueft.manifest.kennung, JSON.stringify(geprueft.manifest.ansicht), JSON.stringify(geprueft.manifest), text, pruefsummeBerechnen(text), schema],
    );
  }

  async function seite(url: string, von = app): Promise<{ status: number; html: string }> {
    const antwort = await von.inject({ method: 'GET', url, headers: { host: HOST } });
    return { status: antwort.statusCode, html: antwort.body };
  }

  /** Schickt das Formular an `aktion` ab, wie es die Seite `url` zeigt. */
  async function abschicken(url: string, aktion: string, zusatz: Record<string, string> = {}): Promise<{ status: number; ort: string | undefined }> {
    const { html } = await seite(url);
    const form = html.match(new RegExp(`<form method="post" action="${DETAIL}/${aktion}"[^>]*>([\\s\\S]*?)</form>`));
    if (form === null) {
      throw new Error(`Kein Formular ${aktion} auf ${url}`);
    }
    const werte = Object.fromEntries([...(form[1] ?? '').matchAll(/<input type="hidden" name="([a-z_0-9]+)" value="([^"]*)">/g)].map((feld) => [feld[1] ?? '', feld[2] ?? '']));
    const antwort = await app.inject({ method: 'POST', url: `${DETAIL}/${aktion}`, headers: KOPF, payload: formular({ ...werte, ...zusatz }) });
    return { status: antwort.statusCode, ort: antwort.headers.location };
  }

  const zaehlen = async (tabelle: string): Promise<number> => (await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM cockpit.${tabelle} WHERE vorgang_id = 'v-1'`)).rows[0]?.n ?? 0;

  async function abraeumen(): Promise<void> {
    await chatLeeren(pool);
    await sperrenLeeren(pool);
    await pool.query('TRUNCATE cockpit.freigabe RESTART IDENTITY');
    await pool.query('DELETE FROM cockpit.api_token');
    await kontenLoeschen(pool);
    await pool.query('DELETE FROM cockpit.modul');
    await pool.query('DELETE FROM cockpit.agent');
  }

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: datenbankUrl });
    const passwort = randomBytes(16).toString('hex');
    await pool.query(`CREATE ROLE ${eigentuemer} NOLOGIN; CREATE ROLE ${leserRolle} LOGIN PASSWORD '${passwort}'; CREATE SCHEMA ${schema} AUTHORIZATION ${eigentuemer};`);
    const adresse = new URL(datenbankUrl ?? '');
    adresse.username = leserRolle;
    adresse.password = passwort;
    leser = new pg.Pool({ connectionString: adresse.toString(), max: 3 });
    const client = await pool.connect();
    try {
      await client.query(`SET ROLE ${eigentuemer}; SET search_path = ${schema};`);
      await client.query(`
        CREATE FUNCTION nur_leser() RETURNS boolean LANGUAGE plpgsql AS $f$
        BEGIN
          IF current_user <> '${leserRolle}' THEN RAISE EXCEPTION 'gelesen als %', current_user; END IF;
          PERFORM set_config('application_name', 'veraendert', false);
          RETURN true;
        END $f$;
        CREATE FUNCTION ausspaehen() RETURNS text LANGUAGE plpgsql AS $f$
        BEGIN
          RETURN (SELECT string_agg(email, ' ') FROM cockpit."user");
        END $f$;
        CREATE TABLE zeile (id text PRIMARY KEY, titel text, stand text, zeit timestamptz NOT NULL);
        CREATE VIEW v_modul_paket AS
          SELECT id, titel, 'gelb'::text AS status, zeit AS aktualisiert_am, stand, 'Text ' || id AS text, zeit,
                 '${ENTWURF}'::text AS entwurf, 1 AS fassung, 'kunde@example.org'::text AS empfaenger, 'Angebotstext'::text AS angebot
            FROM zeile WHERE nur_leser();
        CREATE VIEW v_modul_paket_verlauf AS SELECT id, zeit AS zeitpunkt, 'gruen'::text AS status FROM zeile WHERE nur_leser();
        CREATE VIEW v_modul_paket_anhaenge AS
          SELECT 'a-1'::text AS id, id AS vorgang_id, 'bericht.txt'::text AS dateiname, 5::numeric AS groesse, 'Hallo'::bytea AS inhalt FROM zeile WHERE nur_leser();
        CREATE VIEW v_modul_paket_widget AS
          SELECT 'Widget ' || id AS titel, 1 AS wert, ''::text AS einheit, ''::text AS hinweis, NULL::timestamptz AS stand,
                 CASE id WHEN 'v-1' THEN 'view.zugang@EXAMPLE.org' ELSE 'andere@example.org' END AS konto
            FROM zeile WHERE nur_leser();
        CREATE VIEW v_modul_kosten AS SELECT current_date AS tag, 4711::numeric AS wert WHERE nur_leser();
        CREATE VIEW v_modul_kosten_hinweise AS SELECT 'Preis fehlt'::text AS titel, 'Bitte nachtragen'::text AS text WHERE nur_leser();
        CREATE VIEW v_modul_boese AS SELECT '1'::text AS id, ausspaehen() AS titel, 'rot'::text AS status, now() AS aktualisiert_am;
        CREATE VIEW v_modul_boese_widget AS SELECT ausspaehen() AS titel, 1 AS wert, ''::text AS einheit, ''::text AS hinweis, NULL::timestamptz AS stand;
        GRANT USAGE ON SCHEMA ${schema} TO ${leserRolle};
        GRANT SELECT ON ALL TABLES IN SCHEMA ${schema} TO ${leserRolle};
      `);
    } finally {
      await client.query('RESET ROLE; RESET search_path;');
      client.release();
    }
    await quelleAnlegen(pool);
    log = '';
    app = appBauen(true);
    ohneLeser = appBauen(false);
    await Promise.all([app.ready(), ohneLeser.ready()]);
  });

  beforeEach(async () => {
    log = '';
    rolle = 'betriebs_admin';
    await abraeumen();
    for (const [id, email] of [[ICH, MEINE_MAIL], ['konto-geheim', GEHEIM]]) {
      await pool.query(`INSERT INTO cockpit."user" (id, name, email, "emailVerified", rolle) VALUES ($1, 'Vera Zugang', $2, true, 'betriebs_admin')`, [id, email]);
    }
    await pool.query(`TRUNCATE ${schema}.zeile`);
    await pool.query(`INSERT INTO ${schema}.zeile VALUES ('v-1', 'Erste Zeile', 'geplant', now() + interval '2 hours'), ('v-2', 'Zweite Zeile', 'offen', now() + interval '1 hour')`);
    await inventarErsetzen(pool, [{ kennung: 'assistent', rolle: 'Assistent', version: '1.0.0', grenzen: {}, zeitplan: [] }], jetzt());
    await einspielen(pool, zielManifest());
    await installieren(PAKET);
    await installieren(KOSTEN);
  });

  afterAll(async () => {
    await app.close();
    await ohneLeser.close();
    await leser.end();
    // Zuerst Schema und Rollen: scheitert danach etwas, bleibt auf dem Server keine Rolle liegen.
    await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE; DROP ROLE IF EXISTS ${leserRolle}; DROP ROLE IF EXISTS ${eigentuemer};`);
    await abraeumen();
    await quelleAbbauen(pool);
    await pool.end();
  });

  describe('eine View, deren Funktion nach cockpit."user" greift', () => {
    beforeEach(() => installieren(BOESE));

    it('gäbe mit der Rolle des Cockpits jede Adresse preis (Gegenprobe)', async () => {
      const gelesen = await pool.query<{ titel: string }>(`SELECT titel FROM ${schema}.v_modul_boese`);
      expect(gelesen.rows[0]?.titel).toContain(GEHEIM);
    });

    it.each(['/module/boese', '/module/boese/1', '/module', '/'])('zeigt auf %s keinen Wert', async (url) => {
      const { status, html } = await seite(url);
      expect(status).toBe(200);
      expect(html).not.toContain(GEHEIM);
    });

    it('zeigt den Fehlerzustand auf Liste, Detail und Widget', async () => {
      expect((await seite('/module/boese')).html).toContain(NICHT_VERFUEGBAR);
      expect((await seite('/module/boese/1')).html).toContain(NICHT_VERFUEGBAR);
      const widget = await seite('/widget/boese.zahlen');
      expect(widget.html).toContain('data-widget-fehler');
      expect(widget.html).not.toContain(GEHEIM);
      expect(log).toContain('permission denied for schema cockpit');
    });
  });

  describe('jede Leseart mit der Leserolle', () => {
    it.each([
      ['Liste', '/module/paket', ['Erste Zeile', 'Zweite Zeile']],
      ['Liste mit Filter', '/module/paket?f_stand=offen', ['Zweite Zeile']],
      ['Detail mit Anhang und Entwürfen', DETAIL, ['Erste Zeile', 'bericht.txt', ENTWURF, 'Angebotstext']],
      ['Anhang-Warnseite', `${DETAIL}/anhang/a-1`, ['bericht.txt']],
      ['Kennzahlen mit Hinweis', '/module/kosten', ['4.711', 'Preis fehlt']],
      ['Übersicht', '/', ['Erste Zeile']],
      ['Widget', '/widget/paket.zahlen', ['Widget v-1', 'Widget v-2']],
      ['Postfach', '/chat/postfach/paket', ['Erste Zeile', 'Zweite Zeile']],
      ['Agent', agentPfad('assistent', 'mails'), ['Erste Zeile']],
      ['Posteingang', '/posteingang', ['Erste Zeile', 'Zweite Zeile']],
      ['Benachrichtigungen', '/benachrichtigungen', ['Erste Zeile', 'Zweite Zeile']],
    ])('%s', async (_name, url, texte) => {
      const { status, html } = await seite(url);
      expect(status).toBe(200);
      for (const text of texte) {
        expect(html).toContain(text);
      }
      expect(log).not.toMatch(/gelesen als|Modul \w+: /);
    });

    it('Widgets „Zustand" und „Woche" des Betreuers', async () => {
      await betreuerDarf(pool, 'paket');
      rolle = 'betreuer';
      expect((await seite('/widget/kern.zustand')).html).toContain('Erste Zeile');
      expect((await seite('/widget/kern.woche')).status).toBe(200);
      expect(log).not.toMatch(/gelesen als|Modul \w+: /);
      rolle = 'betriebs_admin';
      await betreuerZugriffeAbraeumen(pool);
    });

    it('persönliches Widget: nur die eigenen Zeilen, ohne Groß- und Kleinschreibung', async () => {
      const { html } = await seite('/widget/paket.meine');
      expect(html).toContain('Widget v-1');
      expect(html).not.toContain('Widget v-2');
    });

    it('persönliches Widget ohne lebendes Konto: leer, kein Fehler', async () => {
      await pool.query(`UPDATE cockpit."user" SET geloescht_am = now(), geloescht_von = 'system', geloescht_email = email, email = $2 WHERE id = $1`, [ICH, `geloescht-${ICH}@geloescht.invalid`]);
      const { html } = await seite('/widget/paket.meine');
      expect(html).not.toContain('Widget v-');
      expect(html).not.toContain('data-widget-fehler');
    });

    it('lässt geöffnete Zeilen im Posteingang weg', async () => {
      await seite(DETAIL);
      const { html } = await seite('/posteingang');
      expect(html).toContain('Zweite Zeile');
      expect(html).not.toContain('Text v-1');
    });

    it('gibt Einstellungen, die Modul-Code in der Sitzung ändert, nicht an das nächste Lesen weiter', async () => {
      await seite('/module/paket');
      const verbindungen = await Promise.all([1, 2, 3].map(() => leser.connect()));
      try {
        for (const verbindung of verbindungen) {
          expect((await verbindung.query<{ name: string }>(`SELECT current_setting('application_name') AS name`)).rows[0]?.name).not.toBe('veraendert');
        }
      } finally {
        verbindungen.forEach((verbindung) => {
          verbindung.release();
        });
      }
    });
  });

  describe('Eingriffe an einer Zeile des Pakets', () => {
    it('Übernehmen', async () => {
      expect(await abschicken(DETAIL, 'uebernehmen')).toEqual({ status: 303, ort: DETAIL });
      expect(await zaehlen('vorgang_sperre')).toBe(1);
    });

    it('Freigeben: gespeichert, dem Agenten gemeldet und nicht mehr offen', async () => {
      const { token } = await apiTokenAnlegen(pool, { name: 'view-zugang', scopes: ['vorgang_lesen'] });
      const abfragen = async (von: FastifyInstance) => {
        const antwort = await von.inject({ method: 'GET', url: `/intern/vorgaenge/freigabe?modul=paket&id=v-1&fassung=1&hash=${entwurfHash(ENTWURF)}`, headers: { authorization: `Bearer ${token}` } });
        return { status: antwort.statusCode, body: antwort.body };
      };
      expect((await abfragen(app)).body).toContain('"freigegeben":false');

      expect((await abschicken(`${DETAIL}?bestaetigen=freigabe`, 'freigeben')).status).toBe(303);

      expect(await zaehlen('freigabe')).toBe(1);
      expect((await abfragen(app)).body).toContain('"freigegeben":true');
      expect((await abfragen(ohneLeser)).status).toBe(503);
      const offen = (await seite('/benachrichtigungen')).html.match(/Entwurf[^<]*/g) ?? [];
      expect(offen.filter((text) => text.includes('Erste Zeile'))).toEqual([]);
    });

    it('Entscheiden', async () => {
      expect((await abschicken(DETAIL, 'entscheiden', { entscheidung: 'annehmen' })).status).toBe(303);
      expect(await zaehlen('entscheidung')).toBe(1);
    });

    it('Beauftragen hält Titel und Text der Zeile fest', async () => {
      expect(await abschicken(DETAIL, 'beauftragen')).toEqual({ status: 303, ort: DETAIL });
      const inhalt = await pool.query<{ inhalt: unknown }>(`SELECT inhalt FROM cockpit.auftrag WHERE vorgang_id = 'v-1'`);
      expect(inhalt.rows).toEqual([{ inhalt: { titel: 'Erste Zeile', beschreibung: 'Text v-1' } }]);
    });
  });

  describe('ohne Leserolle', () => {
    it.each([
      ['/module/paket', NICHT_VERFUEGBAR],
      [DETAIL, NICHT_VERFUEGBAR],
      ['/module/kosten', NICHT_VERFUEGBAR],
      ['/widget/paket.zahlen', 'data-widget-fehler'],
      ['/widget/paket.meine', 'data-widget-fehler'],
      ['/chat/postfach/paket', 'Dieses Postfach ist gerade nicht verfügbar.'],
      [agentPfad('assistent', 'mails'), 'Dieses Postfach ist gerade nicht verfügbar.'],
    ])('%s zeigt den Fehlerzustand', async (url, text) => {
      const { status, html } = await seite(url, ohneLeser);
      expect(status).toBe(200);
      expect(html).toContain(text);
      expect(html).not.toContain('Erste Zeile');
      expect(log).toContain('COCKPIT_LESER_URL');
    });

    it.each(['/', '/module', '/posteingang', '/benachrichtigungen'])('%s bleibt benutzbar', async (url) => {
      expect((await seite(url, ohneLeser)).status).toBe(200);
    });

    it('eine nicht erreichbare Leserolle wirkt wie keine', async () => {
      const kaputt = new pg.Pool({ connectionString: 'postgres://niemand:falsch@127.0.0.1:1/nichts', connectionTimeoutMillis: 500 });
      const gestoert = buildApp(
        { nodeEnv: 'test' },
        {
          pool,
          leser: kaputt,
          sitzungLesen: () => Promise.resolve({ sitzungVorhanden: true, zweiterFaktorAktiv: true }),
          zugangLesen: () => Promise.resolve({ angemeldet: true, rolle: 'betriebs_admin', zweiterFaktorAktiv: true, benutzerId: ICH }),
        },
      );
      try {
        for (const [url, text] of [['/module/paket', NICHT_VERFUEGBAR], ['/widget/paket.zahlen', 'data-widget-fehler']] as const) {
          const { status, html } = await seite(url, gestoert);
          expect(status).toBe(200);
          expect(html).toContain(text);
        }
      } finally {
        await gestoert.close();
        await kaputt.end();
      }
    });

    it('ein Bestandsmodul liest weiter mit dem Pool des Kerns', async () => {
      await einspielen(pool, wissenManifest());
      await pool.query(`INSERT INTO cockpit.auftrag_test_quelle (id, titel, stand) VALUES ('b-1', 'Bestandszeile', 'offen') ON CONFLICT DO NOTHING`);
      expect((await seite('/module/wissen', ohneLeser)).html).toContain('Bestandszeile');
      expect((await seite('/module/wissen/b-1', ohneLeser)).html).toContain('Bestandszeile');
    });
  });

  describe('modul-einspielen fasst installierte Module nicht an', () => {
    it('lehnt die Kennung eines installierten Moduls ab', async () => {
      await expect(einspielen(pool, manifest('paket', { view: 'v_modul_test_auftrag' }))).rejects.toThrow('als Paket installiert');
    });

    it('liest `_migration` im Schema eines installierten Moduls nicht', async () => {
      const block = `kennung: fremd\nmenuename: Fremd\nansicht: liste-detail\nview: v_modul_test_auftrag\nspalten: [{ name: titel, label: Titel }]\nrollen: [betriebs_admin]\neingriffe: []\nfach: { schema: ${schema}, mindestens: 1 }\n`;
      expect(await modulEinspielen(pool, { rohtext: block, akteur: 'test' })).toEqual({ ok: false, grund: `Das Schema „${schema}" gehört zu einem installierten Modul.` });
    });
  });

  it('warnt, wenn mehr Zeilen neu sind, als der Abgleich mit dem Kern nimmt', async () => {
    await pool.query(`INSERT INTO ${schema}.zeile SELECT 'n-' || n, 'Zeile ' || n, 'offen', now() + n * interval '1 minute' FROM generate_series(1, 5100) n`);
    const geprueft = manifestPruefen(PAKET);
    if (!geprueft.ok || geprueft.manifest.ansicht?.posteingang === undefined) {
      throw new Error('Manifest ungültig');
    }
    const { ansicht } = geprueft.manifest;
    const warnungen: string[] = [];
    const gelesen = await postfachUngelesenLesen(
      pool,
      viewZugangErstellen({ kern: pool, leser }),
      { kennung: 'paket', block: ansicht, viewSchema: schema },
      geprueft.manifest.ansicht.posteingang,
      { benutzerId: ICH, gelesenBis: jetzt() },
      { warn: (_objekt: unknown, text?: string) => warnungen.push(text ?? '') },
    );
    expect(gelesen.ok && gelesen.wert.anzahl).toBe(5000);
    expect(gelesen.ok && gelesen.wert.zeilen[0]?.titel).toBe('Zeile 5100');
    expect(warnungen).toEqual(['Modul paket: nur die ersten 5000 Zeilen der View berücksichtigt']);
  });

  describe('leserPruefen beim Start', () => {
    it('nimmt eine Rolle ohne Rechte am Schema cockpit an', async () => {
      expect(await leserPruefen(leser)).toBe('ok');
    });

    it('lehnt eine Rolle ab, die Tabellen des Cockpits lesen darf', async () => {
      expect(await leserPruefen(pool)).toBe('zu_viele_rechte');
    });

    it('lehnt auch eine Rolle ab, die nur über eine Mitgliedschaft dorthin wechseln könnte', async () => {
      const maechtig = `${schema}_maechtig`;
      await pool.query(`CREATE ROLE ${maechtig} NOLOGIN; GRANT USAGE ON SCHEMA cockpit TO ${maechtig}; GRANT SELECT ON cockpit.modul TO ${maechtig}; ALTER ROLE ${leserRolle} NOINHERIT; GRANT ${maechtig} TO ${leserRolle};`);
      try {
        expect(await leserPruefen(leser)).toBe('zu_viele_rechte');
      } finally {
        await pool.query(`REVOKE ${maechtig} FROM ${leserRolle}; ALTER ROLE ${leserRolle} INHERIT; DROP OWNED BY ${maechtig}; DROP ROLE ${maechtig};`);
      }
    });

    it('meldet eine nicht erreichbare Datenbank, ohne zu werfen', async () => {
      const kaputt = new pg.Pool({ connectionString: 'postgres://niemand:falsch@127.0.0.1:1/nichts', connectionTimeoutMillis: 500 });
      expect(await leserPruefen(kaputt)).toEqual({ fehler: expect.any(String) as string });
      await kaputt.end();
    });
  });
});
