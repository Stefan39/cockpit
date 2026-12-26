/**
 * Eine Bestätigung mit einem zweiten Faktor zählt als frische Anmeldung, und sie geht direkt in der Aktion (COPI-277): über die
 * echten Routen gegen eine echte PostgreSQL, am Beispiel „Token erzeugen“ eines Moduls. Läuft nur, wenn `TEST_DATABASE_URL`
 * gesetzt ist.
 *
 * ACHTUNG: räumt `cockpit."user"` ab. Niemals gegen eine Kundendatenbank laufen lassen.
 */
import type { PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/server';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { Writable } from 'node:stream';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { zugangLeserBauen } from '../src/auth/berechtigung.js';
import { frischAngemeldet } from '../src/auth/benutzer-bearbeiten.js';
import { erzeugeAuth, SITZUNGS_COOKIE_NAME, type CockpitAuth } from '../src/auth/konfiguration.js';
import { zustellungenAbwarten } from '../src/ereignisse/melden.js';
import { apiTokenAuflisten } from '../src/intern/token-speicher.js';
import { buildApp } from '../src/server/app.js';
import { frischeBauen } from '../src/server/frische.js';
import { betreuerDarf, cookieKopf, formular, FORMULAR_KOPF, kontenLoeschen, kontoEinrichten, passkeyEinrichten, sperrenLeeren, totpCode, type Konto } from './hilfen.js';
import { installationenAbraeumen, KENNUNG, manifestBeispiel, modulInstalliert } from './modul-installation-hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';
import type { SoftwareAuthenticator } from './webauthn-authenticator.js';

const BASIS_URL = 'http://localhost:3000';
const PASSWORT = 'ein-ausreichend-langes-passwort';
const ADRESSE = 'bestaetigung-aktion@example.org';
const HERKUNFT = { origin: BASIS_URL, host: 'localhost:3000' };
const EINRICHTEN = `/verwaltung/system/module/${KENNUNG}/einrichten`;
const TOKEN = `/verwaltung/system/module/${KENNUNG}/agent/helfer/token`;
const TOKEN_ANDERER_AGENT = `/verwaltung/system/module/${KENNUNG}/agent/zaehler/token`;
const AGENTEN = [
  { kennung: 'helfer', name: 'Lagerhelfer', zweck: 'Trägt Bestände ein.', datenbank: true },
  { kennung: 'zaehler', name: 'Zähler', zweck: 'Zählt Bestände.', datenbank: false },
];
const SEITE_BESTAETIGEN = 'Bitte bestätigen Sie, dass Sie es sind';
const FEHLER_CODE = 'Die Bestätigung ist nicht gelungen.';
const ABGELAUFEN = 'Die Bestätigung ist abgelaufen, diese Anfrage hat nichts ausgeführt.';
const SCHON_VERARBEITET = 'Dieses Formular wurde schon verarbeitet und lief kein zweites Mal.';
/** Eine Aktion nur für diesen Test, ohne eigene Standprüfung: sie zählt, wie oft sie läuft. */
const ZAEHLENDE_AKTION = '/test-aktion';
const MINUTE = 60_000;

describe.skipIf(!testDatenbankUrl)('Bestätigung zählt als frische Anmeldung (echte Datenbank)', () => {
  let pool: pg.Pool;
  let auth: CockpitAuth;
  let app: FastifyInstance;
  let geraet: SoftwareAuthenticator;
  let ersatzcodes: string[];
  /** Das Konto mit dem Passkey. */
  let kontoId: string;
  let logs: string;
  /** Wie oft `ZAEHLENDE_AKTION` gelaufen ist. */
  let ausfuehrungen: number;
  /** Um wie viel die Uhr des Cockpits vorgeht. */
  let uhrVorMs: number;

  function senden(cookie: string, url: string, felder: Record<string, string> = {}): Promise<LightMyRequestResponse> {
    return app.inject({ method: 'POST', url, headers: { ...FORMULAR_KOPF, ...HERKUNFT, cookie }, payload: formular(felder) }).then(async (antwort) => {
      await zustellungenAbwarten();
      return antwort;
    });
  }

  /** Setzt das Alter der Sitzung, die dieser Cookie-Kopf trägt. */
  async function sitzungAltern(cookie: string, minuten: number): Promise<void> {
    const wert = cookie.split('; ').find((teil) => teil.startsWith(`${SITZUNGS_COOKIE_NAME}=`))?.slice(SITZUNGS_COOKIE_NAME.length + 1) ?? '';
    const ergebnis = await pool.query('UPDATE cockpit.session SET "createdAt" = $2 WHERE token = $1', [
      decodeURIComponent(wert).split('.')[0],
      new Date(Date.now() - minuten * MINUTE),
    ]);
    expect(ergebnis.rowCount).toBe(1);
  }

  /** Eine neue Sitzung (Passwort und Passkey), so alt wie verlangt; liefert ihren Cookie-Kopf. */
  async function sitzungOeffnen(alterMinuten: number): Promise<string> {
    const schritt = await app.inject({ method: 'POST', url: '/anmelden', headers: FORMULAR_KOPF, payload: formular({ email: ADRESSE, passwort: PASSWORT }) });
    const zwischen = cookieKopf(schritt.headers['set-cookie']);
    const optionen = await app.inject({ method: 'POST', url: '/anmelden/passkey/optionen', headers: { ...FORMULAR_KOPF, cookie: zwischen }, payload: '' });
    const antwort = await app.inject({
      method: 'POST',
      url: '/anmelden/passkey/pruefen',
      headers: { ...FORMULAR_KOPF, cookie: zwischen },
      payload: formular({ antwort: JSON.stringify(geraet.signieren(optionen.json<PublicKeyCredentialRequestOptionsJSON>(), BASIS_URL)) }),
    });
    expect(antwort.headers.location).toBe('/');
    const cookie = cookieKopf(antwort.headers['set-cookie']);
    await sitzungAltern(cookie, alterMinuten);
    return cookie;
  }

  /** Auf `/sicherheit` mit einem Ersatzcode bestätigen; liefert den Cookie der Bestätigung (ohne den der Sitzung). */
  async function bestaetigen(cookie: string): Promise<string> {
    const antwort = await senden(cookie, '/sicherheit/bestaetigen/code', { code: ersatzcodes.shift() ?? '', weiter: '/sicherheit' });
    expect(antwort.statusCode).toBe(303);
    return cookieKopf(antwort.headers['set-cookie']);
  }

  async function tokenErzeugen(cookie: string): Promise<number> {
    return (await senden(cookie, TOKEN, { bisher: '0' })).statusCode;
  }

  async function rolleSetzen(id: string, rolle: string): Promise<void> {
    await pool.query('UPDATE cockpit."user" SET rolle = $2 WHERE id = $1', [id, rolle]);
  }

  /** Ein zweiter Betriebs-Admin, nur mit Authenticator-App; seine Sitzung ist 16 Minuten alt. */
  async function kontoMitApp(): Promise<Konto> {
    const konto = await kontoEinrichten(app, auth, { email: 'bestaetigung-app@example.org', passwort: PASSWORT, name: 'Erika', mitZweitemFaktor: true });
    await rolleSetzen(konto.id, 'betriebs_admin');
    await sitzungAltern(konto.cookie, 16);
    return konto;
  }

  /** Das Siegel auf der Bestätigungsseite; leer, wenn die Antwort keine ist. */
  const siegelAus = (html: string): string => /name="__bestaetigung" value="([^"]+)"/.exec(html)?.[1] ?? '';

  /** Schickt die Aktion mit alter Sitzung ab und liefert das Siegel der Bestätigungsseite. */
  async function siegelHolen(cookie: string, url = TOKEN): Promise<string> {
    const siegel = siegelAus((await senden(cookie, url, { bisher: '0' })).body);
    expect(siegel).not.toBe('');
    return siegel;
  }

  const mitCode = (cookie: string, siegel: string, code: string, url = TOKEN): Promise<LightMyRequestResponse> => senden(cookie, url, { __bestaetigung: siegel, code });

  /**
   * Zwei Anfragen mit demselben Siegel und je einem gültigen Ersatzcode, sicher gleichzeitig: die Tabelle der Fehlversuche bleibt
   * gesperrt, bis beide an ihr warten, also hinter der ersten Prüfung der Einmal-Nummer stehen. Sortiert nach Status.
   */
  async function gleichzeitig(cookie: string, siegel: string, url: string): Promise<LightMyRequestResponse[]> {
    const sperre = await pool.connect();
    try {
      await sperre.query('BEGIN');
      await sperre.query('LOCK TABLE cockpit.anmeldeversuch IN ACCESS EXCLUSIVE MODE');
      const laufend = Promise.all([mitCode(cookie, siegel, ersatzcodes[0] ?? '', url), mitCode(cookie, siegel, ersatzcodes[1] ?? '', url)]);
      await expect
        .poll(async () => (await sperre.query(`SELECT 1 FROM pg_locks WHERE relation = 'cockpit.anmeldeversuch'::regclass AND NOT granted`)).rowCount, { timeout: 4000 })
        .toBe(2);
      await sperre.query('COMMIT');
      return (await laufend).sort((a, b) => a.statusCode - b.statusCode);
    } finally {
      await sperre.query('ROLLBACK');
      sperre.release();
    }
  }

  /** Stuft das Konto in dem Augenblick zum Mitarbeiter herab, in dem sein Faktor als bestätigt protokolliert wird. */
  async function herabstufenBeimFaktor(id: string): Promise<() => Promise<void>> {
    await pool.query(`
      CREATE FUNCTION cockpit.test_herabstufen() RETURNS trigger LANGUAGE plpgsql
      AS $$ BEGIN UPDATE cockpit."user" SET rolle = 'betrieb_mitarbeiter' WHERE id = NEW.akteur; RETURN NEW; END $$`);
    await pool.query(`
      CREATE TRIGGER test_herabstufen AFTER INSERT ON cockpit.protokoll
      FOR EACH ROW WHEN (NEW.art = 'faktor_bestaetigt' AND NEW.akteur = '${id}') EXECUTE FUNCTION cockpit.test_herabstufen()`);
    return async () => {
      await pool.query('DROP TRIGGER test_herabstufen ON cockpit.protokoll');
      await pool.query('DROP FUNCTION cockpit.test_herabstufen()');
    };
  }

  /** Wie viele Fehlversuche beim zweiten Faktor gezählt sind, über alle Konten. */
  const versuche = async (): Promise<number> =>
    (await pool.query<{ summe: number }>(`SELECT coalesce(sum(fehlversuche), 0)::int AS summe FROM cockpit.anmeldeversuch WHERE art = 'code-konto'`)).rows[0]?.summe ?? -1;

  const anzahlToken = async (): Promise<number> => (await apiTokenAuflisten(pool)).length;

  async function abraeumen(): Promise<void> {
    await installationenAbraeumen(pool);
    await pool.query('DELETE FROM cockpit.api_token');
    await pool.query('DELETE FROM cockpit.anmeldeversuch');
    await kontenLoeschen(pool);
    await sperrenLeeren(pool);
  }

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: testDatenbankUrl });
    auth = erzeugeAuth({ databaseUrl: testDatenbankUrl ?? '', basisUrl: BASIS_URL, secret: 'test-geheimnis-mit-mehr-als-32-zeichen-laenge', pool });
    const logStrom = new Writable({ write: (teil, _k, fertig) => { logs += String(teil); fertig(); } });
    app = buildApp({ nodeEnv: 'test' }, { auth, pool, basisUrl: BASIS_URL, jetzt: () => new Date(Date.now() + uhrVorMs), logStrom });
    const jetzt = (): Date => new Date(Date.now() + uhrVorMs);
    const frische = frischeBauen(app, { auth, pool, jetzt, basisUrl: BASIS_URL, bestaetigungsSchluessel: randomBytes(32), zugangLesen: (request) => zugangLesen(request) });
    const zugangLesen = zugangLeserBauen(auth, pool, false, frische.bestaetigung);
    app.post(ZAEHLENDE_AKTION, { preHandler: frische.kette(() => Promise.resolve(undefined)) }, async (request, reply) => {
      const zugang = await zugangLesen(request);
      if (!frischAngemeldet(zugang, jetzt())) {
        return frische.verlangen(request, reply, zugang, { anlass: 'Sie möchten zählen.', zurueck: EINRICHTEN });
      }
      ausfuehrungen += 1;
      return 'gelaufen';
    });
  }, 60_000);

  beforeEach(async () => {
    uhrVorMs = 0;
    logs = '';
    ausfuehrungen = 0;
    await abraeumen();
    await modulInstalliert(pool, manifestBeispiel({ agenten: AGENTEN }));
    const konto = await kontoEinrichten(app, auth, { email: ADRESSE, passwort: PASSWORT, name: 'Stefan', mitZweitemFaktor: false });
    ({ geraet, ersatzcodes } = await passkeyEinrichten(app, konto, PASSWORT, BASIS_URL));
    kontoId = konto.id;
    await rolleSetzen(kontoId, 'betriebs_admin');
    await zustellungenAbwarten();
  });

  afterAll(async () => {
    await abraeumen();
    await app.close();
    await pool.end();
  });

  it('mit 16 Minuten alter Sitzung und ohne Bestätigung entsteht kein Token', async () => {
    const sitzung = await sitzungOeffnen(16);

    expect((await app.inject({ method: 'GET', url: EINRICHTEN, headers: { cookie: sitzung } })).statusCode).toBe(200);
    expect(await tokenErzeugen(sitzung)).toBe(403);
    expect(await anzahlToken()).toBe(0);
  });

  it('nach der Bestätigung erzeugt die 16 Minuten alte Sitzung das Token ohne Rückfrage', async () => {
    const sitzung = await sitzungOeffnen(16);
    const bestaetigung = await bestaetigen(sitzung);

    expect(await tokenErzeugen(`${sitzung}; ${bestaetigung}`)).toBe(200);
    expect(await anzahlToken()).toBe(1);
  });

  it('die Bestätigung einer anderen Sitzung desselben Kontos zählt nicht', async () => {
    const sitzungA = await sitzungOeffnen(16);
    const sitzungB = await sitzungOeffnen(16);
    const bestaetigungA = await bestaetigen(sitzungA);

    expect(await tokenErzeugen(`${sitzungB}; ${bestaetigungA}`)).toBe(403);
    expect(await anzahlToken()).toBe(0);
  });

  it('eine abgelaufene Bestätigung zählt nicht mehr', async () => {
    const sitzung = await sitzungOeffnen(16);
    const bestaetigung = await bestaetigen(sitzung);
    uhrVorMs = 11 * MINUTE;

    expect(await tokenErzeugen(`${sitzung}; ${bestaetigung}`)).toBe(403);
    expect(await anzahlToken()).toBe(0);
  });

  describe('Bestätigung direkt in der Aktion', () => {
    it('zeigt mit alter Sitzung die Bestätigungsseite an derselben Adresse und erzeugt nichts', async () => {
      const antwort = await senden(await sitzungOeffnen(16), TOKEN, { bisher: '0' });

      expect(antwort.statusCode).toBe(403);
      expect(antwort.headers['cache-control']).toBe('no-store');
      expect(antwort.body).toContain(SEITE_BESTAETIGEN);
      expect(antwort.body).toContain('Lagerhelfer');
      expect([...antwort.body.matchAll(new RegExp(`<form method="post" action="${TOKEN}"`, 'g'))]).toHaveLength(2);
      expect(antwort.body).toContain(`<a href="${EINRICHTEN}"`);
      expect(antwort.body).not.toContain('name="bisher"');
      expect(await anzahlToken()).toBe(0);
    });

    it('erzeugt mit dem richtigen Code genau ein Token und zeigt es; die Bestätigung gilt danach weiter', async () => {
      const sitzung = await sitzungOeffnen(16);
      const antwort = await mitCode(sitzung, await siegelHolen(sitzung), ersatzcodes[0] ?? '');

      expect(antwort.statusCode).toBe(200);
      expect(antwort.headers['cache-control']).toBe('no-store');
      expect(antwort.body).toContain('Neues Token');
      expect(antwort.body).toMatch(/cpk_[A-Za-z0-9_-]{43}/);
      expect(await anzahlToken()).toBe(1);

      const cookie = `${sitzung}; ${cookieKopf(antwort.headers['set-cookie'])}`;
      expect((await senden(cookie, TOKEN_ANDERER_AGENT, { bisher: '0' })).statusCode).toBe(200);
    });

    it('führt dasselbe Formular kein zweites Mal aus und zählt das Neuladen nicht als Fehlversuch', async () => {
      const sitzung = await sitzungOeffnen(16);
      const siegel = await siegelHolen(sitzung);
      const code = ersatzcodes[0] ?? '';
      expect((await mitCode(sitzung, siegel, code)).statusCode).toBe(200);
      const nochmal = await mitCode(sitzung, siegel, code);

      expect(nochmal.statusCode).toBe(409);
      expect(nochmal.headers['cache-control']).toBe('no-store');
      expect(nochmal.body).toContain(SCHON_VERARBEITET);
      expect(nochmal.body).toContain(`<a href="${EINRICHTEN}"`);
      expect(nochmal.headers['set-cookie']).toBeUndefined();
      expect(await versuche()).toBe(0);
      expect(await anzahlToken()).toBe(1);
    });

    it('führt von zwei gleichzeitigen Anfragen mit gültigen Codes nur eine aus', async () => {
      const sitzung = await sitzungOeffnen(16);
      const siegel = await siegelHolen(sitzung);
      const antworten = await gleichzeitig(sitzung, siegel, TOKEN);

      expect(antworten.map((antwort) => antwort.statusCode)).toEqual([200, 409]);
      expect(antworten[1]?.body).toContain(SCHON_VERARBEITET);
      expect(await anzahlToken()).toBe(1);
    });

    it('führt auch eine Aktion ohne eigene Standprüfung bei gleichzeitigen Anfragen nur einmal aus', async () => {
      const sitzung = await sitzungOeffnen(16);
      const antworten = await gleichzeitig(sitzung, await siegelHolen(sitzung, ZAEHLENDE_AKTION), ZAEHLENDE_AKTION);

      expect(ausfuehrungen).toBe(1);
      expect(antworten.map((antwort) => antwort.statusCode)).toEqual([200, 409]);
      expect(antworten[1]?.body).toContain(SCHON_VERARBEITET);
    });

    it('prüft das Recht nach dem Faktor noch einmal', async () => {
      const { ansicht } = manifestBeispiel();
      await installationenAbraeumen(pool);
      await modulInstalliert(pool, manifestBeispiel({ agenten: AGENTEN, ansicht: { ...ansicht, rollen: ['betriebs_admin', 'betrieb_mitarbeiter'] } }));
      const sitzung = await sitzungOeffnen(16);
      const siegel = await siegelHolen(sitzung);
      const aufheben = await herabstufenBeimFaktor(kontoId);
      try {
        const antwort = await mitCode(sitzung, siegel, ersatzcodes[0] ?? '');

        expect((await pool.query<{ rolle: string }>('SELECT rolle FROM cockpit."user" WHERE id = $1', [kontoId])).rows[0]?.rolle).toBe('betrieb_mitarbeiter');
        expect(antwort.statusCode).toBe(403);
        expect(antwort.body).toContain('Nicht erlaubt');
        expect(await anzahlToken()).toBe(0);
      } finally {
        await aufheben();
      }
    });

    it('zeigt bei falschem Code dieselbe Seite mit Fehler; danach geht der richtige', async () => {
      const sitzung = await sitzungOeffnen(16);
      const siegel = await siegelHolen(sitzung);
      const falsch = await mitCode(sitzung, siegel, '000000');

      expect(falsch.statusCode).toBe(403);
      expect(falsch.headers['cache-control']).toBe('no-store');
      expect(falsch.body).toContain(SEITE_BESTAETIGEN);
      expect(falsch.body).toContain(FEHLER_CODE);
      expect(siegelAus(falsch.body)).toBe(siegel);
      expect(falsch.headers['set-cookie']).toBeUndefined();
      expect([await anzahlToken(), await versuche()]).toEqual([0, 1]);

      expect((await mitCode(sitzung, siegel, ersatzcodes[0] ?? '')).statusCode).toBe(200);
      expect(await anzahlToken()).toBe(1);
    });

    it('sperrt nach fünf falschen Codes, auch für den richtigen', async () => {
      const sitzung = await sitzungOeffnen(16);
      const siegel = await siegelHolen(sitzung);
      for (let versuch = 0; versuch < 5; versuch += 1) {
        expect((await mitCode(sitzung, siegel, '000000')).statusCode).toBe(403);
      }
      const richtig = await mitCode(sitzung, siegel, ersatzcodes[0] ?? '');

      expect(richtig.statusCode).toBe(403);
      expect(richtig.body).toContain(FEHLER_CODE);
      expect(await anzahlToken()).toBe(0);
    });

    it('nimmt einen Passkey statt des Codes', async () => {
      const sitzung = await sitzungOeffnen(16);
      const siegel = await siegelHolen(sitzung);
      const optionen = await senden(sitzung, '/sicherheit/bestaetigen/passkey/optionen');
      const signiert = JSON.stringify(geraet.signieren(optionen.json<PublicKeyCredentialRequestOptionsJSON>(), BASIS_URL));
      const antwort = await senden(sitzung, TOKEN, { __bestaetigung: siegel, antwort: signiert });

      expect(antwort.statusCode).toBe(200);
      expect(antwort.body).toContain('Neues Token');
      expect(await anzahlToken()).toBe(1);
    });

    it('bietet ohne Passkey nur den Code an und nimmt den Code der App', async () => {
      const konto = await kontoMitApp();
      const seite = await senden(konto.cookie, TOKEN, { bisher: '0' });

      expect(seite.body).toContain(SEITE_BESTAETIGEN);
      expect(seite.body).not.toContain('data-passkey-anmelden');
      expect((await mitCode(konto.cookie, siegelAus(seite.body), await totpCode(auth, konto.geheimnis))).statusCode).toBe(200);
      expect(await anzahlToken()).toBe(1);
    });

    it('nimmt ein Siegel nur in seiner Sitzung, unter seinem Konto, an seiner Adresse und zu seiner Zeit; nach außen gleich', async () => {
      const sitzung = await sitzungOeffnen(16);
      const andereSitzung = await sitzungOeffnen(16);
      const konto = await kontoMitApp();
      const siegel = await siegelHolen(sitzung);
      const code = ersatzcodes[0] ?? '';

      const antworten = [
        await mitCode(andereSitzung, siegel, code),
        await mitCode(konto.cookie, siegel, await totpCode(auth, konto.geheimnis)),
        await mitCode(sitzung, siegel, code, TOKEN_ANDERER_AGENT),
        await mitCode(sitzung, siegel, code, `${TOKEN}?x=1`),
        await mitCode(sitzung, `${siegel.slice(0, -4)}AAAA`, code),
        await senden(sitzung, TOKEN, { __bestaetigung: '', code }),
        await app.inject({ method: 'POST', url: TOKEN, headers: { ...FORMULAR_KOPF, ...HERKUNFT, cookie: sitzung }, payload: `__bestaetigung=${siegel}&__bestaetigung=${siegel}&code=${code}` }),
      ];
      uhrVorMs = 10 * MINUTE;
      antworten.push(await mitCode(sitzung, siegel, code));

      for (const antwort of antworten) {
        expect(antwort.statusCode).toBe(400);
        expect(antwort.headers['cache-control']).toBe('no-store');
        expect(antwort.headers['set-cookie']).toBeUndefined();
        expect(antwort.body).toContain(ABGELAUFEN);
        expect(antwort.body).not.toContain(EINRICHTEN);
      }
      // Dasselbe Konto sieht in allen Fällen dieselbe Seite.
      const eigene = antworten.filter((_antwort, stelle) => stelle !== 1).map((antwort) => antwort.body);
      expect(new Set(eigene).size).toBe(1);
      expect([await anzahlToken(), await versuche()]).toEqual([0, 0]);

      // Keiner der Versuche hat das Siegel oder den Code verbraucht.
      uhrVorMs = 0;
      expect((await mitCode(sitzung, siegel, code)).statusCode).toBe(200);
    });

    it('prüft die Freigabe nach der Bestätigung noch einmal', async () => {
      await pool.query(`UPDATE cockpit."user" SET rolle = 'betreuer' WHERE id = $1`, [kontoId]);
      await betreuerDarf(pool, KENNUNG, 'entscheiden');
      const sitzung = await sitzungOeffnen(16);
      const siegel = await siegelHolen(sitzung);
      await betreuerDarf(pool, KENNUNG, 'lesen');
      const antwort = await mitCode(sitzung, siegel, ersatzcodes[0] ?? '');

      expect(antwort.statusCode).toBe(403);
      expect(antwort.body).toContain('braucht die Betreuung dazu die Freigabe');
      expect(await anzahlToken()).toBe(0);
    });

    it('weist eine fremde oder fehlende Herkunft ab, ohne einen Versuch zu zählen', async () => {
      const sitzung = await sitzungOeffnen(16);
      const siegel = await siegelHolen(sitzung);
      for (const herkunft of [{ origin: 'https://boese.example', host: HERKUNFT.host }, { host: HERKUNFT.host }]) {
        const antwort = await app.inject({
          method: 'POST',
          url: TOKEN,
          headers: { ...FORMULAR_KOPF, ...herkunft, cookie: sitzung },
          payload: formular({ __bestaetigung: siegel, code: '000000' }),
        });
        expect(antwort.statusCode).toBe(403);
        expect(antwort.body).not.toContain(SEITE_BESTAETIGEN);
      }
      expect([await anzahlToken(), await versuche()]).toEqual([0, 0]);
    });

    it('antwortet ohne das Recht wie bisher, ohne Bestätigungsseite und ohne einen Versuch zu zählen', async () => {
      const sitzung = await sitzungOeffnen(16);
      const siegel = await siegelHolen(sitzung);
      await rolleSetzen(kontoId, 'betrieb_mitarbeiter');

      for (const antwort of [await senden(sitzung, TOKEN, { bisher: '0' }), await mitCode(sitzung, siegel, '000000')]) {
        expect(antwort.statusCode).toBe(403);
        expect(antwort.body).not.toContain(SEITE_BESTAETIGEN);
        expect(antwort.body).not.toContain(FEHLER_CODE);
      }
      expect([await anzahlToken(), await versuche()]).toEqual([0, 0]);
    });

    it('verweist bei zu großen Eingaben auf „Anmeldung & Sicherheit“', async () => {
      const antwort = await senden(await sitzungOeffnen(16), TOKEN, { bisher: 'x'.repeat(256 * 1024) });

      expect(antwort.statusCode).toBe(413);
      expect(antwort.headers['cache-control']).toBe('no-store');
      expect(antwort.body).toContain('<a href="/sicherheit/bestaetigen"');
      expect(antwort.body).not.toContain('__bestaetigung');
      expect(await anzahlToken()).toBe(0);
    });

    it('die Ansicht als Rolle und das Tor des zweiten Faktors greifen vorher', async () => {
      const sitzung = await sitzungOeffnen(16);
      const siegel = await siegelHolen(sitzung);
      const vorschau = await senden(sitzung, '/vorschau', { ziel: 'grundrolle:betrieb_mitarbeiter' });
      const inAnsicht = await mitCode(`${sitzung}; ${cookieKopf(vorschau.headers['set-cookie'])}`, siegel, ersatzcodes[0] ?? '');
      expect([inAnsicht.statusCode, inAnsicht.json()]).toEqual([403, { fehler: 'vorschau' }]);

      const ohneFaktor = await kontoEinrichten(app, auth, { email: 'bestaetigung-ohne@example.org', passwort: PASSWORT, name: 'Ohne', mitZweitemFaktor: false });
      await rolleSetzen(ohneFaktor.id, 'betriebs_admin');
      const amTor = await mitCode(ohneFaktor.cookie, siegel, '000000');
      expect([amTor.statusCode, amTor.headers.location]).toEqual([303, '/zwei-faktor']);

      expect([await anzahlToken(), await versuche()]).toEqual([0, 0]);
    });

    it('schreibt weder Eingaben noch Siegel noch Code in den Log', async () => {
      const sitzung = await sitzungOeffnen(16);
      const siegel = siegelAus((await senden(sitzung, TOKEN, { bisher: 'eingabe-4711' })).body);
      await mitCode(sitzung, siegel, 'falscher-code-4711');
      await mitCode(sitzung, siegel, ersatzcodes[0] ?? '', TOKEN_ANDERER_AGENT);
      await mitCode(sitzung, siegel, ersatzcodes[0] ?? '');
      await mitCode(sitzung, siegel, ersatzcodes[0] ?? '');

      expect(logs).toContain('"grund":"adresse"');
      for (const geheim of ['eingabe-4711', 'falscher-code-4711', siegel.slice(0, 40), ersatzcodes[0] ?? '']) {
        expect(logs).not.toContain(geheim);
      }
    });
  });
});
