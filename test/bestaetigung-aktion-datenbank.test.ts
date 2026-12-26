/**
 * Eine Bestätigung mit einem zweiten Faktor zählt als frische Anmeldung (COPI-277): über die echten Routen gegen eine echte
 * PostgreSQL, am Beispiel „Token erzeugen“ eines Moduls. Läuft nur, wenn `TEST_DATABASE_URL` gesetzt ist.
 *
 * ACHTUNG: räumt `cockpit."user"` ab. Niemals gegen eine Kundendatenbank laufen lassen.
 */
import type { PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/server';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { erzeugeAuth, SITZUNGS_COOKIE_NAME, type CockpitAuth } from '../src/auth/konfiguration.js';
import { zustellungenAbwarten } from '../src/ereignisse/melden.js';
import { apiTokenAuflisten } from '../src/intern/token-speicher.js';
import { buildApp } from '../src/server/app.js';
import { cookieKopf, formular, FORMULAR_KOPF, kontenLoeschen, kontoEinrichten, passkeyEinrichten, sperrenLeeren } from './hilfen.js';
import { installationenAbraeumen, KENNUNG, manifestBeispiel, modulInstalliert } from './modul-installation-hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';
import type { SoftwareAuthenticator } from './webauthn-authenticator.js';

const BASIS_URL = 'http://localhost:3000';
const PASSWORT = 'ein-ausreichend-langes-passwort';
const ADRESSE = 'bestaetigung-aktion@example.org';
const HERKUNFT = { origin: BASIS_URL, host: 'localhost:3000' };
const EINRICHTEN = `/verwaltung/system/module/${KENNUNG}/einrichten`;
const TOKEN = `/verwaltung/system/module/${KENNUNG}/agent/helfer/token`;
const AGENTEN = [{ kennung: 'helfer', name: 'Lagerhelfer', zweck: 'Trägt Bestände ein.', datenbank: true }];
const MINUTE = 60_000;

describe.skipIf(!testDatenbankUrl)('Bestätigung zählt als frische Anmeldung (echte Datenbank)', () => {
  let pool: pg.Pool;
  let auth: CockpitAuth;
  let app: FastifyInstance;
  let geraet: SoftwareAuthenticator;
  let ersatzcodes: string[];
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

  const anzahlToken = async (): Promise<number> => (await apiTokenAuflisten(pool)).length;

  async function abraeumen(): Promise<void> {
    await installationenAbraeumen(pool);
    await pool.query('DELETE FROM cockpit.api_token');
    await kontenLoeschen(pool);
    await sperrenLeeren(pool);
  }

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: testDatenbankUrl });
    auth = erzeugeAuth({ databaseUrl: testDatenbankUrl ?? '', basisUrl: BASIS_URL, secret: 'test-geheimnis-mit-mehr-als-32-zeichen-laenge', pool });
    app = buildApp({ nodeEnv: 'test' }, { auth, pool, basisUrl: BASIS_URL, jetzt: () => new Date(Date.now() + uhrVorMs) });
  }, 60_000);

  beforeEach(async () => {
    uhrVorMs = 0;
    await abraeumen();
    await modulInstalliert(pool, manifestBeispiel({ agenten: AGENTEN }));
    const konto = await kontoEinrichten(app, auth, { email: ADRESSE, passwort: PASSWORT, name: 'Stefan', mitZweitemFaktor: false });
    ({ geraet, ersatzcodes } = await passkeyEinrichten(app, konto, PASSWORT, BASIS_URL));
    await pool.query(`UPDATE cockpit."user" SET rolle = 'betriebs_admin' WHERE id = $1`, [konto.id]);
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
});
