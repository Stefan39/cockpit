/**
 * Anmeldung nur mit Passkey, ohne E-Mail und Passwort (COPI-268, Migration 0078), gegen eine echte PostgreSQL.
 * Läuft nur, wenn `TEST_DATABASE_URL` gesetzt ist.
 *
 * ACHTUNG: Der Test räumt `cockpit."user"` (samt Passkeys), `cockpit.anmeldeversuch`, `cockpit.anmeldevorgang` und
 * `cockpit.passkey_direkt` ab. Niemals gegen eine Kundendatenbank laufen lassen.
 *
 * Schwerpunkt sind wie in `passkey-anmeldung-datenbank.test.ts` die Negativfälle: jeder Fehlschlag endet mit derselben
 * neutralen Antwort, ohne Sitzung, und zählt gegen dieselben Grenzen wie der zweistufige Weg.
 */
import type { PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/server';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { cookieLesen } from '../src/auth/anmeldevorgang.js';
import { erzeugeAuth, SITZUNGS_COOKIE_NAME, type CockpitAuth } from '../src/auth/konfiguration.js';
import { DIREKT_OFFEN_JE_IP } from '../src/auth/passkey-anmeldung.js';
import { sperrePruefen } from '../src/auth/ratenbegrenzung.js';
import { buildApp } from '../src/server/app.js';
import {
  cookieKopf,
  formular,
  FORMULAR_KOPF,
  kontenLoeschen,
  kontoEinrichten,
  passkeyEinrichten,
  protokollMarke,
  protokollSeit,
  type Konto,
} from './hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';
import { SoftwareAuthenticator, type Abweichung } from './webauthn-authenticator.js';

const datenbankUrl = testDatenbankUrl;

const BASIS_URL = 'http://localhost:3000';
const PASSWORT = 'ein-ausreichend-langes-passwort';
const EMAIL = 'passkey-direkt@example.org';
const MINUTE = 60 * 1000;
const SECRET = 'test-geheimnis-mit-mehr-als-32-zeichen-laenge';

/** Die eine neutrale Meldung jeder abgelehnten Anmeldung nur mit Passkey. */
const ABGELEHNT = 'Die Anmeldung mit dem Passkey ist nicht gelungen.';

describe.skipIf(!datenbankUrl)('Anmeldung nur mit Passkey (echte Datenbank)', () => {
  let pool: pg.Pool;
  let auth: CockpitAuth;
  let app: FastifyInstance;
  let versatzMs = 0;
  let konto: Konto;
  let geraet: SoftwareAuthenticator;

  async function optionenHolen(kopf: Record<string, string> = {}) {
    return app.inject({ method: 'POST', url: '/anmelden/passkey-direkt/optionen', headers: { ...FORMULAR_KOPF, ...kopf }, payload: '' });
  }

  async function pruefen(antwort: unknown, kopf: Record<string, string> = {}) {
    return app.inject({
      method: 'POST',
      url: '/anmelden/passkey-direkt/pruefen',
      headers: { ...FORMULAR_KOPF, ...kopf },
      payload: formular({ antwort: typeof antwort === 'string' ? antwort : JSON.stringify(antwort) }),
    });
  }

  /** Optionen holen, das Gerät signieren lassen (mit gezielter Abweichung), einreichen. */
  async function anmeldung(gerat: SoftwareAuthenticator, abweichung: Abweichung = {}) {
    const optionen = await optionenHolen();
    expect(optionen.statusCode).toBe(200);
    const aufgabe = optionen.json<PublicKeyCredentialRequestOptionsJSON>();
    const signiert = gerat.signieren({ ...aufgabe, rpId: aufgabe.rpId ?? 'localhost' }, BASIS_URL, abweichung);
    return { aufgabe, signiert, antwort: await pruefen(signiert) };
  }

  function sitzungsCookie(antwort: { headers: Record<string, unknown> }): string | undefined {
    return cookieLesen(cookieKopf(antwort.headers['set-cookie'] as string | string[] | undefined), SITZUNGS_COOKIE_NAME);
  }

  async function sitzungenZaehlen(id: string): Promise<number> {
    const ergebnis = await pool.query<{ anzahl: string }>('SELECT count(*)::text AS anzahl FROM cockpit.session WHERE "userId" = $1', [id]);
    return Number(ergebnis.rows[0]?.anzahl ?? '0');
  }

  async function offeneChallenges(): Promise<number> {
    const ergebnis = await pool.query<{ anzahl: string }>('SELECT count(*)::text AS anzahl FROM cockpit.passkey_direkt');
    return Number(ergebnis.rows[0]?.anzahl ?? '0');
  }

  async function versuche(): Promise<{ art: string; fehlversuche: number }[]> {
    const ergebnis = await pool.query<{ art: string; fehlversuche: number }>('SELECT art, fehlversuche FROM cockpit.anmeldeversuch ORDER BY art');
    return ergebnis.rows;
  }

  async function istNeutralAbgelehnt(antwort: Awaited<ReturnType<typeof pruefen>>) {
    expect(antwort.statusCode).toBe(400);
    expect(antwort.body).toContain(ABGELEHNT);
    expect(sitzungsCookie(antwort)).toBeUndefined();
    expect(await sitzungenZaehlen(konto.id)).toBe(0);
  }

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: datenbankUrl });
    await kontenLoeschen(pool);
    auth = erzeugeAuth({ databaseUrl: datenbankUrl ?? '', basisUrl: BASIS_URL, secret: SECRET, pool });
    app = buildApp({ nodeEnv: 'test' }, { auth, pool, basisUrl: BASIS_URL, jetzt: () => new Date(Date.now() + versatzMs) });
  }, 60_000);

  beforeEach(async () => {
    versatzMs = 0;
    await pool.query('DELETE FROM cockpit.anmeldeversuch');
    await pool.query('DELETE FROM cockpit.anmeldevorgang');
    await pool.query('DELETE FROM cockpit.passkey_direkt');
    await kontenLoeschen(pool);
    konto = await kontoEinrichten(app, auth, { email: EMAIL, passwort: PASSWORT, name: 'Passkey-Konto', mitZweitemFaktor: false });
    ({ geraet } = await passkeyEinrichten(app, konto, PASSWORT, BASIS_URL));
    // Die Sitzung aus der Einrichtung gehört nicht zum Test.
    await pool.query('DELETE FROM cockpit.session');
  }, 30_000);

  afterAll(async () => {
    await app.close();
    await pool.query('DELETE FROM cockpit.passkey_direkt');
    await kontenLoeschen(pool);
    await pool.end();
  });

  describe('DoD: ein Konto mit Passkey meldet sich ohne Passwort an', () => {
    it('legt die Sitzung an, das Tor lässt durch, protokolliert einmal', async () => {
      const marke = await protokollMarke(pool);

      const { antwort } = await anmeldung(geraet);

      expect(antwort.statusCode).toBe(303);
      expect(antwort.headers.location).toBe('/');
      const sitzung = sitzungsCookie(antwort);
      expect(sitzung).toBeDefined();
      expect(await sitzungenZaehlen(konto.id)).toBe(1);
      const start = await app.inject({ method: 'GET', url: '/', headers: { cookie: cookieKopf(antwort.headers['set-cookie']) } });
      expect(start.statusCode).toBe(200);
      expect((await protokollSeit(pool, marke)).map((zeile) => [zeile.art, zeile.akteur, zeile.einzelheiten])).toEqual([
        ['anmeldung_erfolgreich', konto.id, { schritt: 'passkey', faktor: 'passkey' }],
      ]);
      expect(await offeneChallenges()).toBe(0);
      // Ein Erfolg verbraucht kein Budget: weder bei der Adresse noch beim Konto steht ein Fehlversuch.
      expect((await versuche()).filter((zeile) => zeile.fehlversuche > 0)).toEqual([]);
    });

    it('verlangt Benutzerprüfung und nennt keinen Passkey: das Gerät wählt', async () => {
      const optionen = (await optionenHolen()).json<PublicKeyCredentialRequestOptionsJSON>();

      expect(optionen.userVerification).toBe('required');
      expect(optionen.allowCredentials ?? []).toEqual([]);
      expect(JSON.stringify(optionen)).not.toContain(geraet.kennung);
      expect(JSON.stringify(optionen)).not.toContain(konto.id);
    });

    it('nimmt den userHandle des Besitzers an', async () => {
      const { antwort } = await anmeldung(geraet, { userHandle: konto.id });

      expect(antwort.statusCode).toBe(303);
    });

    it('bietet auf /anmelden den Knopf und den Passkey im Autofill an, das Skript gibt es ohne Sitzung', async () => {
      const seite = await app.inject({ method: 'GET', url: '/anmelden' });
      const skript = await app.inject({ method: 'GET', url: '/anmelden/passkey-direkt/skript.js' });

      expect(seite.body).toContain('Mit Passkey anmelden');
      expect(seite.body).toContain('autocomplete="username webauthn"');
      expect(seite.body).toContain('data-optionen-url="/anmelden/passkey-direkt/optionen"');
      expect(skript.statusCode).toBe(200);
      expect(skript.body).toContain('data-passkey-direkt');
    });

    it('lässt den zweistufigen Weg unverändert: nach dem Passwort folgt der zweite Schritt', async () => {
      const antwort = await app.inject({ method: 'POST', url: '/anmelden', headers: FORMULAR_KOPF, payload: formular({ email: EMAIL, passwort: PASSWORT }) });

      expect(antwort.statusCode).toBe(303);
      expect(antwort.headers.location).toBe('/anmelden/code');
    });
  });

  describe('Negativ: ohne Sitzung, dieselbe neutrale Antwort', () => {
    it('bei einem unbekannten Passkey, ohne Eintrag im Protokoll', async () => {
      const marke = await protokollMarke(pool);

      const { antwort } = await anmeldung(new SoftwareAuthenticator());

      await istNeutralAbgelehnt(antwort);
      expect(await protokollSeit(pool, marke)).toEqual([]);
    });

    it('bei einer falschen Signatur: zur Kennung passend, aber mit einem anderen Schlüssel; protokolliert am Konto', async () => {
      const marke = await protokollMarke(pool);

      const { antwort } = await anmeldung(new SoftwareAuthenticator(geraet.kennungAlsBytes));

      await istNeutralAbgelehnt(antwort);
      expect((await protokollSeit(pool, marke)).map((zeile) => [zeile.art, zeile.ziel, zeile.einzelheiten])).toEqual([
        ['anmeldung_fehlgeschlagen', konto.id, { schritt: 'passkey', faktor: 'passkey' }],
      ]);
    });

    it('bei einem userHandle, der ein anderes Konto nennt', async () => {
      const { antwort } = await anmeldung(geraet, { userHandle: 'ein-anderes-konto' });

      await istNeutralAbgelehnt(antwort);
    });

    it('bei Wiederholung derselben Antwort nach Erfolg: die Challenge ist verbraucht', async () => {
      const { signiert, antwort } = await anmeldung(geraet);
      expect(antwort.statusCode).toBe(303);
      await pool.query('DELETE FROM cockpit.session');

      await istNeutralAbgelehnt(await pruefen(signiert));
    });

    it('bei Wiederholung mit einem Gerät ohne Zähler (synchronisierte Passkeys): nur der Verbrauch der Challenge hält', async () => {
      const { signiert, antwort } = await anmeldung(geraet, { zaehler: 0 });
      expect(antwort.statusCode).toBe(303);
      await pool.query('DELETE FROM cockpit.session');

      await istNeutralAbgelehnt(await pruefen(signiert));
    });

    it('bei einer Challenge, die der Server nie ausgegeben hat', async () => {
      const aufgabe = (await optionenHolen()).json<PublicKeyCredentialRequestOptionsJSON>();

      const antwort = await pruefen(geraet.signieren(aufgabe, BASIS_URL, { challenge: 'erfundene-challenge-mit-genug-zeichen' }));

      await istNeutralAbgelehnt(antwort);
    });

    it('bei abgelaufener Challenge (nach 5 Minuten)', async () => {
      const aufgabe = (await optionenHolen()).json<PublicKeyCredentialRequestOptionsJSON>();
      versatzMs = 5 * MINUTE + 1000;

      await istNeutralAbgelehnt(await pruefen(geraet.signieren(aufgabe, BASIS_URL)));
    });

    it('bei fremder Herkunft in der signierten Antwort', async () => {
      const { antwort } = await anmeldung(geraet, { origin: 'https://boese.example.com' });

      await istNeutralAbgelehnt(antwort);
    });

    it('bei kaputten Antworten: 400, ohne dass ein Versuch verbraucht wird', async () => {
      for (const kaputt of ['', 'kein-json', '{}', JSON.stringify({ id: geraet.kennung })]) {
        const antwort = await pruefen(kaputt);
        expect(antwort.statusCode).toBe(400);
        expect(antwort.body).toContain(ABGELEHNT);
      }
      expect(await versuche()).toEqual([]);
    });

    it('weist ein Formular von fremder Herkunft ab, ohne zu zählen und ohne Optionen', async () => {
      const fremd = { origin: 'https://boese.example.com' };
      const signiert = geraet.signieren((await optionenHolen()).json<PublicKeyCredentialRequestOptionsJSON>(), BASIS_URL);

      expect((await optionenHolen(fremd)).statusCode).toBe(403);
      expect((await pruefen(signiert, fremd)).statusCode).toBe(403);
      expect(await versuche()).toEqual([]);
      expect(await sitzungenZaehlen(konto.id)).toBe(0);
    });
  });

  describe('Ratenbegrenzung wie im zweistufigen Weg', () => {
    it('sperrt das Konto nach fünf Fehlversuchen: der sechste, richtige Versuch wird abgewiesen', async () => {
      const marke = await protokollMarke(pool);
      const klon = new SoftwareAuthenticator(geraet.kennungAlsBytes);
      for (let versuch = 0; versuch < 5; versuch += 1) {
        await istNeutralAbgelehnt((await anmeldung(klon)).antwort);
      }

      await istNeutralAbgelehnt((await anmeldung(geraet)).antwort);
      expect(await sperrePruefen(pool, 'code-konto', konto.id, new Date())).toBe(true);
      expect((await protokollSeit(pool, marke)).filter((zeile) => zeile.art === 'sperre_ausgeloest')).toHaveLength(1);
    });

    it('lässt eine Sperre aus dem zweiten Schritt auch hier gelten, und sie läuft nach fünfzehn Minuten ab', async () => {
      for (let versuch = 0; versuch < 5; versuch += 1) {
        await istNeutralAbgelehnt((await anmeldung(new SoftwareAuthenticator(geraet.kennungAlsBytes))).antwort);
      }
      await istNeutralAbgelehnt((await anmeldung(geraet)).antwort);

      versatzMs = 15 * MINUTE + 1000;
      expect((await anmeldung(geraet)).antwort.statusCode).toBe(303);
    });

    it('zählt unbekannte Passkeys gegen die Adresse: nach zwanzig ist auch der richtige gesperrt', async () => {
      for (let versuch = 0; versuch < 20; versuch += 1) {
        await istNeutralAbgelehnt((await anmeldung(new SoftwareAuthenticator())).antwort);
      }

      await istNeutralAbgelehnt((await anmeldung(geraet)).antwort);
    });
  });

  describe('Offene Challenges', () => {
    it(`hält je Adresse höchstens ${String(DIREKT_OFFEN_JE_IP)} offen; die älteste fällt weg`, async () => {
      const erste = (await optionenHolen()).json<PublicKeyCredentialRequestOptionsJSON>();
      for (let mal = 0; mal < DIREKT_OFFEN_JE_IP + 5; mal += 1) {
        await optionenHolen();
      }

      expect(await offeneChallenges()).toBe(DIREKT_OFFEN_JE_IP);
      await istNeutralAbgelehnt(await pruefen(geraet.signieren(erste, BASIS_URL)));
    });

    it('räumt abgelaufene Challenges beim nächsten Abruf ab', async () => {
      await optionenHolen();
      await optionenHolen({ 'x-cockpit-client-ip': '203.0.113.7' });
      versatzMs = 5 * MINUTE + 1000;

      await optionenHolen();

      expect(await offeneChallenges()).toBe(1);
    });
  });

  describe('abgeschaltet (COCKPIT_PASSKEY_DIREKT=aus)', () => {
    let aus: FastifyInstance;

    beforeAll(() => {
      aus = buildApp({ nodeEnv: 'test', passkeyDirekt: false }, { auth, pool, basisUrl: BASIS_URL });
    });

    afterAll(async () => {
      await aus.close();
    });

    it('gibt es weder Routen noch Knopf; E-Mail und Passwort bleiben', async () => {
      const seite = await aus.inject({ method: 'GET', url: '/anmelden' });
      const optionen = await aus.inject({ method: 'POST', url: '/anmelden/passkey-direkt/optionen', headers: FORMULAR_KOPF, payload: '' });

      expect(seite.statusCode).toBe(200);
      expect(seite.body).not.toContain('Mit Passkey anmelden');
      expect(seite.body).not.toContain('webauthn');
      expect(seite.body).toContain('name="passwort"');
      expect(optionen.statusCode).toBe(404);
    });
  });

  it('gibt es ohne feste Basis-URL nicht', async () => {
    const ohne = buildApp({ nodeEnv: 'test' }, { auth, pool });
    try {
      expect((await ohne.inject({ method: 'GET', url: '/anmelden' })).body).not.toContain('Mit Passkey anmelden');
      expect((await ohne.inject({ method: 'POST', url: '/anmelden/passkey-direkt/optionen', headers: FORMULAR_KOPF, payload: '' })).statusCode).toBe(404);
    } finally {
      await ohne.close();
    }
  });
});
