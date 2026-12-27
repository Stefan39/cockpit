/**
 * Die Bestätigung direkt in der Aktion an allen übrigen Routen mit der 15-Minuten-Regel (COPI-277), über die echten Routen gegen
 * eine echte PostgreSQL. Je Aktion: mit frischer Sitzung wie bisher, mit alter erst die Bestätigungsseite und danach ausgeführt,
 * ohne Recht oder mit falschem Ziel die bisherige Antwort. Läuft nur, wenn `TEST_DATABASE_URL` gesetzt ist.
 *
 * ACHTUNG: räumt `cockpit."user"` ab. Niemals gegen eine Kundendatenbank laufen lassen.
 */
import { randomBytes } from 'node:crypto';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { Writable } from 'node:stream';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eigeneRolleAnlegen, kontoRolleVergeben } from '../src/auth/eigene-rollen-speicher.js';
import { erzeugeAuth, type CockpitAuth } from '../src/auth/konfiguration.js';
import { zustellungenAbwarten } from '../src/ereignisse/melden.js';
import { tresorMitSchluessel } from '../src/geheimnisse/tresor.js';
import { installerMelden } from '../src/installer/installer-speicher.js';
import type { Mailversand, Nachricht } from '../src/mail/versand.js';
import { einstellungenLesen } from '../src/module/einstellungen-speicher.js';
import { buildApp } from '../src/server/app.js';
import { SEITE_BESTAETIGEN, siegelAus, sitzungOeffnen as anmeldungOeffnen } from './bestaetigung-hilfen.js';
import { cookieKopf, formular, FORMULAR_KOPF, kontenLoeschen, kontoEinrichten, passkeyEinrichten, sperrenLeeren } from './hilfen.js';
import { installationenAbraeumen, KENNUNG, manifestBeispiel, modulInstalliert, pruefungGeprueft } from './modul-installation-hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';
import type { SoftwareAuthenticator } from './webauthn-authenticator.js';

const BASIS_URL = 'http://localhost:3000';
const PASSWORT = 'ein-ausreichend-langes-passwort';
const ADRESSE = 'bestaetigung-aktionen@example.org';
const HERKUNFT = { origin: BASIS_URL, host: 'localhost:3000' };
const KLARTEXT = 'streng-geheimer-wert-4711';
const EINRICHTEN = `/verwaltung/system/module/${KENNUNG}/einrichten`;
const MODULE = '/verwaltung/system/module';
const ZIEL = '/benutzer/ziel-m';
const SYSTEM_BETREUUNG = '/verwaltung/system/betreuung';
const BETRIEB = '/verwaltung/betrieb/betreuung';
const BETRIEBS_ADMINS = '/verwaltung/system/betriebs-admins';
const EINSTELLUNGEN = [
  { kennung: 'adresse', label: 'Adresse des Lagers', typ: 'url', pflicht: false },
  { kennung: 'schluessel', label: 'API-Schlüssel', typ: 'secret', pflicht: false },
];

type Rolle = 'betriebs_admin' | 'betreuer';
type Felder = Record<string, string>;

/** Eine vorbereitete Aktion: wohin sie geht, was sie schickt und was sie ändert. */
interface Aktion {
  readonly url: string;
  readonly felder: Felder;
  readonly zurueck: string;
  /** Der Stand in der Datenbank, an dem man die Ausführung sieht. */
  readonly stand: () => Promise<unknown>;
}

interface Fall {
  readonly name: string;
  readonly rolle: Rolle;
  readonly anlass: string;
  /** Die Antwort nach der Ausführung. */
  readonly status: number;
  /** Was nach der Ausführung an der Antwort zu sehen ist (Ziel der Umleitung oder Text). */
  readonly ergebnis: string;
  /** Die Antwort ohne das Recht. */
  readonly ohneRecht: number;
  /** Ein erster Schritt von zweien: er ändert nichts. */
  readonly aendertNichts?: true;
  /** `frisch`: der Cookie einer frischen Sitzung, für das, was man vor der Aktion öffnen muss. */
  readonly vorbereiten: (frisch: string) => Promise<Aktion>;
}

describe.skipIf(!testDatenbankUrl)('Bestätigung direkt in jeder Aktion (echte Datenbank)', () => {
  let pool: pg.Pool;
  let auth: CockpitAuth;
  let app: FastifyInstance;
  let geraet: SoftwareAuthenticator;
  let ersatzcodes: string[];
  let kontoId: string;
  let laufendeNummer = 0;
  const gesendet: Nachricht[] = [];
  const versand: Mailversand = { senden: (nachricht) => { gesendet.push(nachricht); return Promise.resolve(); } };

  const sitzung = (alterMinuten: number): Promise<string> =>
    anmeldungOeffnen({ app, pool, geraet, email: ADRESSE, passwort: PASSWORT, basisUrl: BASIS_URL }, alterMinuten);

  async function senden(cookie: string, url: string, felder: Felder = {}, kopf: Record<string, string> = HERKUNFT): Promise<LightMyRequestResponse> {
    const antwort = await app.inject({ method: 'POST', url, headers: { ...FORMULAR_KOPF, ...kopf, cookie }, payload: formular(felder) });
    await zustellungenAbwarten();
    return antwort;
  }

  const seite = async (cookie: string, url: string): Promise<string> => (await app.inject({ method: 'GET', url, headers: { cookie } })).body;

  const mitCode = (cookie: string, url: string, siegel: string): Promise<LightMyRequestResponse> => senden(cookie, url, { __bestaetigung: siegel, code: ersatzcodes[0] ?? '' });

  const zeilen = async (sql: string, werte: unknown[] = []): Promise<unknown[]> => (await pool.query(sql, werte)).rows;

  /** Auch vom Hauptbetreuer weg: das darf sonst nur die Übergabe, und die sagt es der Datenbank in der Transaktion. */
  async function rolleSetzen(rolle: string): Promise<void> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('cockpit.betreuer_aenderung', 'ja', true)");
      await client.query('UPDATE cockpit."user" SET rolle = $2, betreuer_art = $3 WHERE id = $1', [kontoId, rolle, rolle === 'betreuer' ? 'haupt' : null]);
      await client.query('COMMIT');
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  }

  const versuche = async (): Promise<unknown[]> => zeilen(`SELECT fehlversuche FROM cockpit.anmeldeversuch WHERE art = 'code-konto' AND fehlversuche > 0`);

  /** Ein Konto ohne Sitzung, an dem gehandelt wird. */
  async function konto(id: string, rolle: string, betreuerArt: string | null = null): Promise<void> {
    await pool.query(
      `INSERT INTO cockpit."user" (id, name, email, "emailVerified", "createdAt", "updatedAt", rolle, betreuer_art, aktiviert_am)
       VALUES ($1, $1, $1 || '@example.org', true, now(), now(), $2, $3, now())`,
      [id, rolle, betreuerArt],
    );
    await pool.query(
      `INSERT INTO cockpit.account (id, "accountId", "providerId", "userId", password, "createdAt", "updatedAt")
       VALUES ($1 || '-konto', $1, 'credential', $1, 'altes-passwort', now(), now())`,
      [id],
    );
  }

  const versteckte = (html: string): Felder =>
    Object.fromEntries([...html.matchAll(/<input type="hidden" name="([a-z]+)" value="([^"]*)"/g)].map((treffer) => [treffer[1] ?? '', treffer[2] ?? '']));

  const gespeichert = async (): Promise<unknown> => Object.fromEntries(await einstellungenLesen(pool, KENNUNG));
  const zielStand = (): Promise<unknown> => zeilen(`SELECT name, rolle FROM cockpit."user" WHERE id = 'ziel-m'`);
  const vergaben = (): Promise<unknown> => zeilen(`SELECT rolle_id FROM cockpit.konto_eigene_rolle WHERE benutzer_id = 'ziel-m' AND entzogen_am IS NULL`);
  const einladungen = (): Promise<unknown> => zeilen('SELECT email FROM cockpit.einladung');
  const adminPasswort = (): Promise<unknown> => zeilen(`SELECT password FROM cockpit.account WHERE "userId" = 'ziel-a'`);
  const vertretungen = (): Promise<unknown> => zeilen('SELECT an FROM cockpit.admin_vertretung WHERE beendet_am IS NULL');
  const antraege = (): Promise<unknown> => zeilen(`SELECT status FROM cockpit.eingriff WHERE art = 'modul-installieren'`);

  async function einrichtenFelder(frisch: string, aenderung: Felder): Promise<Felder> {
    const stand = /name="stand" value="([^"]*)"/.exec(await seite(frisch, EINRICHTEN))?.[1] ?? '';
    return { stand, 'wert-adresse': '', 'wert-schluessel': '', ...aenderung };
  }

  async function secretSetzen(frisch: string): Promise<Aktion> {
    const felder = await einrichtenFelder(frisch, { 'wert-schluessel': KLARTEXT, 'wert-adresse': 'https://lager.example.org' });
    return { url: EINRICHTEN, felder, zurueck: EINRICHTEN, stand: gespeichert };
  }

  async function installieren(frisch: string): Promise<Aktion> {
    await installerMelden(pool, '2.8.0');
    const id = await pruefungGeprueft(pool);
    const pruefseite = `${MODULE}/pruefung/${String(id)}`;
    const felder = { ...versteckte(await seite(frisch, pruefseite)), vertraut: 'ja' };
    return { url: `${pruefseite}/installieren`, felder, zurueck: pruefseite, stand: antraege };
  }

  async function eigeneRolle(vergeben: boolean): Promise<Aktion> {
    laufendeNummer += 1;
    const rolle = await eigeneRolleAnlegen(pool, { name: `Rolle ${String(laufendeNummer)}`, rechte: [], module: [], von: kontoId });
    if (!vergeben) {
      await kontoRolleVergeben(pool, 'ziel-m', rolle, kontoId);
    }
    return { url: `${ZIEL}/rollen/${vergeben ? 'vergeben' : 'entziehen'}`, felder: { rolle: String(rolle) }, zurueck: ZIEL, stand: vergaben };
  }

  /** Der zweite Schritt: die Felder kommen von der Bestätigungsseite des ersten. */
  async function zweiterSchritt(frisch: string, url: string, felder: Felder): Promise<Felder> {
    return versteckte((await senden(frisch, url, felder)).body);
  }

  const FAELLE: readonly Fall[] = [
    { name: 'Secret setzen', rolle: 'betriebs_admin', anlass: 'Sie möchten ein Secret ändern.', status: 303, ergebnis: '?stand=gespeichert', ohneRecht: 403, vorbereiten: secretSetzen },
    {
      name: 'Secret entfernen',
      rolle: 'betriebs_admin',
      anlass: 'Sie möchten ein Secret ändern.',
      status: 303,
      ergebnis: '?stand=gespeichert',
      ohneRecht: 403,
      vorbereiten: async (frisch) => {
        await senden(frisch, EINRICHTEN, (await secretSetzen(frisch)).felder);
        return { url: EINRICHTEN, felder: await einrichtenFelder(frisch, { 'wert-adresse': 'https://lager.example.org', 'entfernen-schluessel': 'ja' }), zurueck: EINRICHTEN, stand: gespeichert };
      },
    },
    { name: 'Modul installieren', rolle: 'betriebs_admin', anlass: 'Sie möchten ein Modul installieren.', status: 303, ergebnis: `${MODULE}/pruefung/`, ohneRecht: 403, vorbereiten: installieren },
    {
      name: 'Konto bearbeiten, erster Schritt',
      rolle: 'betriebs_admin',
      anlass: 'Sie möchten ein Konto bearbeiten.',
      status: 200,
      ergebnis: `action="${ZIEL}/bestaetigen"`,
      ohneRecht: 404,
      aendertNichts: true,
      vorbereiten: () => Promise.resolve({ url: `${ZIEL}/aendern`, felder: { aktion: 'name', wert: 'Neuer Name' }, zurueck: ZIEL, stand: zielStand }),
    },
    {
      name: 'Konto bearbeiten, zweiter Schritt',
      rolle: 'betriebs_admin',
      anlass: 'Sie möchten ein Konto bearbeiten.',
      status: 303,
      ergebnis: `${ZIEL}?erledigt=name`,
      ohneRecht: 404,
      vorbereiten: async (frisch) => ({ url: `${ZIEL}/bestaetigen`, felder: await zweiterSchritt(frisch, `${ZIEL}/aendern`, { aktion: 'name', wert: 'Neuer Name' }), zurueck: ZIEL, stand: zielStand }),
    },
    { name: 'Rolle vergeben', rolle: 'betriebs_admin', anlass: 'Sie möchten die Rollen eines Kontos ändern.', status: 303, ergebnis: `${ZIEL}?erledigt=rolle-vergeben`, ohneRecht: 404, vorbereiten: () => eigeneRolle(true) },
    { name: 'Rolle entziehen', rolle: 'betriebs_admin', anlass: 'Sie möchten die Rollen eines Kontos ändern.', status: 303, ergebnis: `${ZIEL}?erledigt=rolle-entzogen`, ohneRecht: 404, vorbereiten: () => eigeneRolle(false) },
    {
      name: 'Betreuung einladen',
      rolle: 'betreuer',
      anlass: 'Sie möchten eine Person der Betreuung einladen.',
      status: 303,
      ergebnis: '?einladung=verschickt',
      ohneRecht: 404,
      vorbereiten: () => Promise.resolve({ url: `${SYSTEM_BETREUUNG}/einladen`, felder: { email: 'neu-person@example.org', bis: '' }, zurueck: SYSTEM_BETREUUNG, stand: einladungen }),
    },
    {
      name: 'Betriebs-Admin wiederherstellen, erster Schritt',
      rolle: 'betreuer',
      anlass: 'Sie möchten den Zugang eines Betriebs-Admins wiederherstellen.',
      status: 200,
      ergebnis: `action="${BETRIEBS_ADMINS}/ziel-a/bestaetigen"`,
      ohneRecht: 404,
      aendertNichts: true,
      vorbereiten: () => Promise.resolve({ url: `${BETRIEBS_ADMINS}/ziel-a/zuruecksetzen`, felder: {}, zurueck: BETRIEBS_ADMINS, stand: adminPasswort }),
    },
    {
      name: 'Betriebs-Admin wiederherstellen, zweiter Schritt',
      rolle: 'betreuer',
      anlass: 'Sie möchten den Zugang eines Betriebs-Admins wiederherstellen.',
      status: 200,
      ergebnis: 'Zweiter Faktor zurückgesetzt',
      ohneRecht: 404,
      vorbereiten: async (frisch) => ({
        url: `${BETRIEBS_ADMINS}/ziel-a/bestaetigen`,
        felder: await zweiterSchritt(frisch, `${BETRIEBS_ADMINS}/ziel-a/zuruecksetzen`, {}),
        zurueck: BETRIEBS_ADMINS,
        stand: adminPasswort,
      }),
    },
    {
      name: 'Vertretung erteilen',
      rolle: 'betriebs_admin',
      anlass: 'Sie möchten eine Vertretung einsetzen.',
      status: 303,
      ergebnis: '?vertretung=erteilt',
      ohneRecht: 404,
      vorbereiten: () => Promise.resolve({ url: `${BETRIEB}/vertretung/erteilen`, felder: { an: 'ziel-b', bis: tag(5) }, zurueck: BETRIEB, stand: vertretungen }),
    },
  ];

  const tag = (tage: number): string => new Date(Date.now() + tage * 24 * 60 * 60_000).toISOString().slice(0, 10);

  /** Die Ausführung ist gelaufen: Status und Ergebnis, und der Stand hat sich geändert (beim ersten Schritt gerade nicht). */
  async function ausgefuehrt(fall: Fall, aktion: Aktion, antwort: LightMyRequestResponse, vorher: unknown): Promise<void> {
    expect(antwort.statusCode).toBe(fall.status);
    expect(`${String(antwort.headers.location)} ${antwort.body}`).toContain(fall.ergebnis);
    expect(antwort.body).not.toContain(SEITE_BESTAETIGEN);
    if (fall.aendertNichts) {
      expect(await aktion.stand()).toEqual(vorher);
    } else {
      expect(await aktion.stand()).not.toEqual(vorher);
    }
  }

  async function vorbereiten(fall: Fall): Promise<Aktion> {
    await rolleSetzen(fall.rolle);
    return fall.vorbereiten(await sitzung(0));
  }

  async function abraeumen(): Promise<void> {
    await installationenAbraeumen(pool);
    await pool.query('DELETE FROM cockpit.modul_einstellung');
    await pool.query('DELETE FROM cockpit.anmeldeversuch');
    await pool.query('DELETE FROM cockpit.einladung');
    await kontenLoeschen(pool);
    await sperrenLeeren(pool);
  }

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: testDatenbankUrl });
    auth = erzeugeAuth({ databaseUrl: testDatenbankUrl ?? '', basisUrl: BASIS_URL, secret: 'test-geheimnis-mit-mehr-als-32-zeichen-laenge', pool });
    app = buildApp(
      { nodeEnv: 'test' },
      { auth, pool, basisUrl: BASIS_URL, versand, tresor: tresorMitSchluessel(randomBytes(32)), logStrom: new Writable({ write: (_t, _k, fertig) => fertig() }) },
    );
  }, 60_000);

  beforeEach(async () => {
    gesendet.length = 0;
    await abraeumen();
    await modulInstalliert(pool, manifestBeispiel({ einstellungen: EINSTELLUNGEN }));
    const angelegt = await kontoEinrichten(app, auth, { email: ADRESSE, passwort: PASSWORT, name: 'Stefan', mitZweitemFaktor: false });
    ({ geraet, ersatzcodes } = await passkeyEinrichten(app, angelegt, PASSWORT, BASIS_URL));
    kontoId = angelegt.id;
    await konto('ziel-m', 'betrieb_mitarbeiter');
    await konto('ziel-a', 'betriebs_admin');
    await konto('ziel-b', 'betreuer', 'weitere');
    await pool.query('INSERT INTO cockpit.betreuer_person (benutzer_id, eingeladen_von) VALUES ($1, $2)', ['ziel-b', kontoId]);
    await zustellungenAbwarten();
  });

  afterAll(async () => {
    await abraeumen();
    await app.close();
    await pool.end();
  });

  describe.each(FAELLE)('$name', (fall) => {
    it('führt mit frischer Sitzung ohne Rückfrage aus', async () => {
      const aktion = await vorbereiten(fall);
      const vorher = await aktion.stand();

      await ausgefuehrt(fall, aktion, await senden(await sitzung(0), aktion.url, aktion.felder), vorher);
    });

    it('fragt mit alter Sitzung erst nach dem Faktor, ändert bis dahin nichts und führt dann aus', async () => {
      const aktion = await vorbereiten(fall);
      const vorher = await aktion.stand();
      const alt = await sitzung(16);
      const gefragt = await senden(alt, aktion.url, aktion.felder);

      expect(gefragt.statusCode).toBe(403);
      expect(gefragt.body).toContain(SEITE_BESTAETIGEN);
      expect(gefragt.body).toContain(fall.anlass);
      expect(gefragt.body).toContain(`<a href="${aktion.zurueck}"`);
      expect(gefragt.body).not.toContain(KLARTEXT);
      expect(await aktion.stand()).toEqual(vorher);

      await ausgefuehrt(fall, aktion, await mitCode(alt, aktion.url, siegelAus(gefragt.body)), vorher);
    });

    it('antwortet ohne Recht oder von fremder Herkunft wie bisher, ohne Bestätigungsseite', async () => {
      const aktion = await vorbereiten(fall);
      const vorher = await aktion.stand();
      const alt = await sitzung(16);
      const siegel = siegelAus((await senden(alt, aktion.url, aktion.felder)).body);
      const fremd = await senden(alt, aktion.url, aktion.felder, { origin: 'https://boese.example', host: HERKUNFT.host });
      expect(fremd.statusCode).toBe(403);
      expect(fremd.body).not.toContain(SEITE_BESTAETIGEN);

      await rolleSetzen('betrieb_mitarbeiter');
      for (const antwort of [await senden(alt, aktion.url, aktion.felder), await mitCode(alt, aktion.url, siegel)]) {
        expect(antwort.statusCode).toBe(fall.ohneRecht);
        expect(antwort.body).not.toContain(SEITE_BESTAETIGEN);
      }
      expect(await aktion.stand()).toEqual(vorher);
      expect(await versuche()).toEqual([]);
    });
  });

  /** Mit alter Sitzung: die bisherige Antwort, keine Bestätigungsseite. */
  async function ohneRueckfrage(rolle: Rolle, url: string, felder: Felder, status: number, ergebnis = ''): Promise<void> {
    await rolleSetzen(rolle);
    const antwort = await senden(await sitzung(16), url, felder);

    expect(antwort.statusCode).toBe(status);
    expect(antwort.body).not.toContain(SEITE_BESTAETIGEN);
    expect(`${String(antwort.headers.location)} ${antwort.body}`).toContain(ergebnis);
  }

  it.each([
    ['ein unbekanntes Modul', 'betriebs_admin', `${MODULE}/gibt-es-nicht/einrichten`, {}],
    ['eine unbekannte Prüfung', 'betriebs_admin', `${MODULE}/pruefung/999999/installieren`, {}],
    ['ein unbekanntes Konto', 'betriebs_admin', '/benutzer/gibt-es-nicht/aendern', { aktion: 'name', wert: 'X Y' }],
    ['Rollen an einem unbekannten Konto', 'betriebs_admin', '/benutzer/gibt-es-nicht/rollen/vergeben', { rolle: '1' }],
    ['Rollen an der Betreuung', 'betriebs_admin', '/benutzer/ziel-b/rollen/entziehen', { rolle: '1' }],
    ['einen Mitarbeiter wiederherstellen', 'betreuer', `${BETRIEBS_ADMINS}/ziel-m/zuruecksetzen`, {}],
    ['ein unbekanntes Konto wiederherstellen', 'betreuer', `${BETRIEBS_ADMINS}/gibt-es-nicht/bestaetigen`, {}],
  ] as const)('falsches Ziel (%s): neutrale 404', async (_name, rolle, url, felder) => {
    await ohneRueckfrage(rolle, url, felder, 404);
  });

  it.each([
    ['anderes als Entfernen am Betriebs-Admin', 'betriebs_admin', '/benutzer/ziel-a/bestaetigen', { aktion: 'name', wert: 'X Y' }, 403, 'Es wurde nichts geändert'],
    ['ungültiger Name', 'betriebs_admin', `${ZIEL}/aendern`, { aktion: 'name', wert: 'x' }, 400, ''],
    ['ungültige Bestätigung am Konto', 'betriebs_admin', `${ZIEL}/bestaetigen`, { aktion: 'name', wert: 'X Y', bis: '1', token: 'x' }, 403, 'abgelaufen oder ungültig'],
    ['Rolle, die es nicht gibt', 'betriebs_admin', `${ZIEL}/rollen/vergeben`, { rolle: '999999' }, 422, 'nicht vergeben'],
    ['Rolle ohne Nummer', 'betriebs_admin', `${ZIEL}/rollen/entziehen`, { rolle: 'x' }, 422, ''],
    ['Einladung ohne Adresse', 'betreuer', `${SYSTEM_BETREUUNG}/einladen`, { email: 'keine' }, 303, 'einladung=adresse'],
    ['Einladung mit Ablauf gestern', 'betreuer', `${SYSTEM_BETREUUNG}/einladen`, { email: 'neu-person@example.org', bis: '2020-01-01' }, 303, 'einladung=ablauf'],
    ['ungültige Bestätigung zum Wiederherstellen', 'betreuer', `${BETRIEBS_ADMINS}/ziel-a/bestaetigen`, { bis: '1', token: 'x' }, 403, 'abgelaufen oder ungültig'],
    ['Vertretung ohne Ende', 'betriebs_admin', `${BETRIEB}/vertretung/erteilen`, { an: 'ziel-b' }, 303, 'vertretung=eingabe'],
    ['Vertretung bis gestern', 'betriebs_admin', `${BETRIEB}/vertretung/erteilen`, { an: 'ziel-b', bis: '2020-01-01' }, 303, 'vertretung=vergangen'],
    ['Vertretung zu lang', 'betriebs_admin', `${BETRIEB}/vertretung/erteilen`, { an: 'ziel-b', bis: '2999-01-01' }, 303, 'vertretung=zu-lang'],
    ['Vertretung an ein unbekanntes Konto', 'betriebs_admin', `${BETRIEB}/vertretung/erteilen`, { an: 'gibt-es-nicht', bis: tag(5) }, 303, 'vertretung=kein-betreuer'],
    ['Vertretung an einen Betriebs-Admin', 'betriebs_admin', `${BETRIEB}/vertretung/erteilen`, { an: 'ziel-a', bis: tag(5) }, 303, 'vertretung=kein-betreuer'],
  ] as const)('%s: die bisherige Antwort, ohne Rückfrage', async (_name, rolle, url, felder, status, ergebnis) => {
    await ohneRueckfrage(rolle, url, felder, status, ergebnis);
  });

  // Ob es zu einer Adresse ein Konto gibt, erfährt eine alte (womöglich übernommene) Sitzung erst nach dem Faktor.
  it.each([
    ['Konto', 'betriebs_admin', `${ZIEL}/aendern`, { aktion: 'email', wert: 'ziel-a@example.org' }, 400, 'gibt es bereits ein Konto', 'SELECT 1 FROM cockpit.email_aenderung'],
    ['Einladung', 'betreuer', `${SYSTEM_BETREUUNG}/einladen`, { email: 'ziel-a@example.org' }, 303, 'einladung=vorhanden', 'SELECT 1 FROM cockpit.einladung'],
  ] as const)('%s mit belegter Adresse: die Meldung erst nach dem Faktor, geschrieben wird nichts', async (_name, rolle, url, felder, status, ergebnis, geschrieben) => {
    await rolleSetzen(rolle);
    const alt = await sitzung(16);
    const gefragt = await senden(alt, url, felder);

    expect(gefragt.statusCode).toBe(403);
    expect(gefragt.body).toContain(SEITE_BESTAETIGEN);
    expect(`${String(gefragt.headers.location)} ${gefragt.body}`).not.toContain(ergebnis);

    const antwort = await mitCode(alt, url, siegelAus(gefragt.body));

    expect(antwort.statusCode).toBe(status);
    expect(`${String(antwort.headers.location)} ${antwort.body}`).toContain(ergebnis);
    expect(await zeilen(geschrieben)).toEqual([]);
    expect(gesendet.filter((nachricht) => nachricht.an === 'ziel-a@example.org')).toEqual([]);
  });

  it('meldet eine schon laufende Vertretung vor der Rückfrage', async () => {
    const felder = { an: 'ziel-b', bis: tag(5) };
    await rolleSetzen('betriebs_admin');
    await senden(await sitzung(0), `${BETRIEB}/vertretung/erteilen`, felder);

    await ohneRueckfrage('betriebs_admin', `${BETRIEB}/vertretung/erteilen`, felder, 303, 'vertretung=schon-aktiv');
  });

  it('meldet fehlende Häkchen und eine falsche Bestätigung beim Installieren vor der Rückfrage', async () => {
    await rolleSetzen('betriebs_admin');
    const aktion = await installieren(await sitzung(0));
    const ohneHaken = Object.fromEntries(Object.entries(aktion.felder).filter(([name]) => name !== 'vertraut'));

    await ohneRueckfrage('betriebs_admin', aktion.url, ohneHaken, 400, 'Häkchen');
    await ohneRueckfrage('betriebs_admin', aktion.url, { ...aktion.felder, token: 'x' }, 403, 'abgelaufen oder ungültig');
  });

  it('zeigt das Formular zum Installieren auch bei alter Sitzung', async () => {
    await rolleSetzen('betriebs_admin');
    const aktion = await installieren(await sitzung(0));
    const html = await seite(await sitzung(16), aktion.zurueck);

    expect(html).toContain(`action="${aktion.url}"`);
    expect(html).not.toContain('neu anmelden');
  });

  it.each([ZIEL, BETRIEBS_ADMINS])('zeigt die Formulare von %s auch bei alter Sitzung', async (url) => {
    await rolleSetzen(url === ZIEL ? 'betriebs_admin' : 'betreuer');
    const html = await seite(await sitzung(16), url);

    expect(html).toContain(url === ZIEL ? `action="${ZIEL}/aendern"` : `action="${BETRIEBS_ADMINS}/ziel-a/zuruecksetzen"`);
    expect(html).not.toContain('neu anmelden');
  });

  it.each([
    ['Konto', 'betriebs_admin', `${ZIEL}/aendern`, `${ZIEL}/bestaetigen`, { aktion: 'name', wert: 'Neuer Name' }, zielStand],
    ['Betriebs-Admin', 'betreuer', `${BETRIEBS_ADMINS}/ziel-a/zuruecksetzen`, `${BETRIEBS_ADMINS}/ziel-a/bestaetigen`, {}, adminPasswort],
  ] as const)('%s: nach der Bestätigung im ersten Schritt fragt der zweite nicht noch einmal', async (_name, rolle, erster, zweiter, felder, stand) => {
    await rolleSetzen(rolle);
    const vorher = await stand();
    const alt = await sitzung(16);
    const bestaetigt = await mitCode(alt, erster, siegelAus((await senden(alt, erster, felder)).body));
    expect(bestaetigt.statusCode).toBe(200);

    const antwort = await senden(`${alt}; ${cookieKopf(bestaetigt.headers['set-cookie'])}`, zweiter, versteckte(bestaetigt.body));

    expect([200, 303]).toContain(antwort.statusCode);
    expect(antwort.body).not.toContain(SEITE_BESTAETIGEN);
    expect(await stand()).not.toEqual(vorher);
  });

  it('speichert nach der Bestätigung das Secret und die übrigen Felder', async () => {
    await rolleSetzen('betriebs_admin');
    const aktion = await secretSetzen(await sitzung(0));
    const alt = await sitzung(16);

    await mitCode(alt, aktion.url, siegelAus((await senden(alt, aktion.url, aktion.felder)).body));

    expect(await gespeichert()).toMatchObject({ schluessel: { geheim: true }, adresse: { wert: 'https://lager.example.org' } });
  });

  it('prüft den Stand auch nach der Bestätigung', async () => {
    await rolleSetzen('betriebs_admin');
    const frisch = await sitzung(0);
    const aktion = await secretSetzen(frisch);
    const alt = await sitzung(16);
    const siegel = siegelAus((await senden(alt, aktion.url, aktion.felder)).body);
    await senden(frisch, EINRICHTEN, await einrichtenFelder(frisch, { 'wert-adresse': 'https://anders.example.org' }));

    const antwort = await mitCode(alt, aktion.url, siegel);

    expect(antwort.statusCode).toBe(409);
    expect(antwort.body).toContain('inzwischen geändert');
    expect(antwort.body).not.toContain(KLARTEXT);
    expect(await gespeichert()).not.toHaveProperty('schluessel');
  });

  it('beendet eine Vertretung mit alter Sitzung ohne Rückfrage', async () => {
    await rolleSetzen('betriebs_admin');
    await senden(await sitzung(0), `${BETRIEB}/vertretung/erteilen`, { an: 'ziel-b', bis: tag(5) });
    const [laufend] = (await pool.query<{ id: string }>('SELECT id FROM cockpit.admin_vertretung')).rows;

    await ohneRueckfrage('betriebs_admin', `${BETRIEB}/vertretung/${String(laufend?.id)}/beenden`, {}, 303, 'vertretung=beendet');
    expect(await vertretungen()).toEqual([]);
  });
});
