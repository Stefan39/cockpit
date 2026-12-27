/**
 * Einladen nur anbieten, wo es geht (COPI-280): das Recht `einladen` wirkt auch in einer eigenen Rolle (nur für Mitarbeiter),
 * und ohne Mailversand steht statt des Knopfs ein Satz.
 *
 * Läuft nur mit `TEST_DATABASE_URL`. Niemals gegen eine Kundendatenbank laufen lassen.
 */
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Recht } from '../src/auth/berechtigung.js';
import { eigeneRolleAnlegen, kontoRolleVergeben } from '../src/auth/eigene-rollen-speicher.js';
import { erzeugeAuth, type CockpitAuth } from '../src/auth/konfiguration.js';
import { VORSCHAU_COOKIE, vorschauCookieBauen, vorschauGeheimnisAbleiten, type VorschauZiel } from '../src/auth/vorschau.js';
import type { Mailversand, Nachricht } from '../src/mail/versand.js';
import { buildApp } from '../src/server/app.js';
import { FORMULAR_KOPF, formular, kontenLoeschen, kontoEinrichten } from './hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

const PASSWORT = 'ein-ausreichend-langes-passwort';
const BASIS_URL = 'http://localhost:3000';
const GEHEIMNIS = 'test-geheimnis-mit-mehr-als-32-zeichen-laenge';
const HERKUNFT = { origin: 'https://localhost', host: 'localhost' };
const NEU = 'neu@example.org';
const KNOPF = 'href="/einladung"';
const BETRIEBS_ADMINS = '/verwaltung/system/betriebs-admins';
const SATZ = 'Einladen geht erst, wenn der E-Mail-Versand eingerichtet ist.';
const SATZ_KUNDE = `${SATZ} Wenden Sie sich dafür an Ihren Betreuer.`;
const SATZ_BETREUER = `${SATZ} Richten Sie ihn mit den Umgebungsvariablen SMTP_HOST und SMTP_FROM ein, dazu COCKPIT_DOMAIN für die Adresse in den Links, und starten Sie das Cockpit neu.`;

type Wer = 'betreuer' | 'admin' | 'mitarbeiter';

describe.skipIf(!testDatenbankUrl)('Einladen nur anbieten, wo es geht (echte Datenbank)', () => {
  let pool: pg.Pool;
  let auth: CockpitAuth;
  let app: FastifyInstance;
  let ohneMail: FastifyInstance;
  let einrichtung: FastifyInstance;
  const cookies: Record<Wer, string> = { betreuer: '', admin: '', mitarbeiter: '' };
  const ids: Record<Wer, string> = { betreuer: '', admin: '', mitarbeiter: '' };
  const gesendet: Nachricht[] = [];
  const versand: Mailversand = { senden: (nachricht) => (gesendet.push(nachricht), Promise.resolve()) };

  const seite = (wer: Wer, url: string, instanz = app) => instanz.inject({ method: 'GET', url, headers: { cookie: cookies[wer] } });
  const posten = (wer: Wer, url: string, felder: Record<string, string> = {}, cookie = cookies[wer]) =>
    app.inject({ method: 'POST', url, headers: { ...FORMULAR_KOPF, ...HERKUNFT, cookie }, payload: formular(felder) });
  const offen = async () => (await pool.query<{ email: string; rolle: string }>('SELECT email, rolle FROM cockpit.einladung WHERE verbraucht_am IS NULL ORDER BY id')).rows;

  async function mitRolle(...rechte: Recht[]): Promise<number> {
    const id = await eigeneRolleAnlegen(pool, { name: 'Empfang', rechte, module: [], von: ids.admin });
    await kontoRolleVergeben(pool, ids.mitarbeiter, id, ids.admin);
    return id;
  }

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: testDatenbankUrl });
    await pool.query('DELETE FROM cockpit.einladung');
    await kontenLoeschen(pool);
    auth = erzeugeAuth({ databaseUrl: testDatenbankUrl ?? '', basisUrl: BASIS_URL, secret: GEHEIMNIS, pool });
    app = buildApp({ nodeEnv: 'test', authSecret: GEHEIMNIS }, { auth, pool, basisUrl: BASIS_URL, versand });
    ohneMail = buildApp({ nodeEnv: 'test' }, { auth, pool, basisUrl: BASIS_URL });
    einrichtung = buildApp({ nodeEnv: 'test' }, { auth, pool, basisUrl: BASIS_URL });
    await Promise.all([app.ready(), ohneMail.ready()]);
    const rollen: Record<Wer, string> = { betreuer: 'betreuer', admin: 'betriebs_admin', mitarbeiter: 'betrieb_mitarbeiter' };
    for (const wer of Object.keys(cookies) as Wer[]) {
      const konto = await kontoEinrichten(einrichtung, auth, { email: `${wer}@example.org`, passwort: PASSWORT, name: wer, mitZweitemFaktor: true });
      cookies[wer] = konto.cookie;
      ids[wer] = konto.id;
      await pool.query('UPDATE cockpit."user" SET rolle = $2 WHERE id = $1', [konto.id, rollen[wer]]);
    }
  }, 90_000);

  beforeEach(async () => {
    gesendet.length = 0;
    for (const tabelle of ['einladung', 'konto_eigene_rolle', 'eigene_rolle_stand', 'eigene_rolle']) {
      await pool.query(`DELETE FROM cockpit.${tabelle}`);
    }
    await pool.query('DELETE FROM cockpit."user" WHERE email = $1', [NEU]);
  });

  afterAll(async () => {
    await Promise.all([app.close(), ohneMail.close(), einrichtung.close()]);
    await pool.query('DELETE FROM cockpit.einladung');
    await kontenLoeschen(pool);
    await pool.end();
  });

  describe('Mitarbeiter mit dem Recht aus einer eigenen Rolle', () => {
    it('lädt einen Mitarbeiter ein, und das Einlösen legt genau einen Mitarbeiter an', async () => {
      await mitRolle('einladen');

      const formularSeite = await seite('mitarbeiter', '/einladung');
      expect(formularSeite.statusCode).toBe(200);
      expect(formularSeite.body).toContain('name="rolle" value="betrieb_mitarbeiter"');
      expect(formularSeite.body).not.toContain('betriebs_admin');

      expect((await posten('mitarbeiter', '/einladung', { email: NEU })).statusCode).toBe(200);
      expect(await offen()).toEqual([{ email: NEU, rolle: 'betrieb_mitarbeiter' }]);

      const token = /\/einladung\/([A-Za-z0-9_-]+)/.exec(gesendet.at(-1)?.text ?? '')?.[1] ?? '';
      const eingeloest = await app.inject({
        method: 'POST',
        url: `/einladung/${token}`,
        headers: FORMULAR_KOPF,
        payload: formular({ name: 'Neu', passwort: PASSWORT, passwortWiederholung: PASSWORT }),
      });
      expect(eingeloest.statusCode).toBe(303);
      expect((await pool.query<{ rolle: string }>('SELECT rolle FROM cockpit."user" WHERE email = $1', [NEU])).rows).toEqual([{ rolle: 'betrieb_mitarbeiter' }]);
    });

    it.each(['betriebs_admin', 'betreuer'])('wird mit rolle=%s von Hand abgewiesen, ohne Einladung und ohne Mail', async (rolle) => {
      await mitRolle('einladen');

      const antwort = await posten('mitarbeiter', '/einladung', { email: NEU, rolle });

      expect(antwort.statusCode).toBe(404);
      expect(await offen()).toEqual([]);
      expect(gesendet).toEqual([]);
    });

    it('erreicht das Formular ohne „Benutzer“ über die Verwaltung, ohne Link ins Leere', async () => {
      await mitRolle('einladen');

      const uebersicht = await seite('mitarbeiter', '/verwaltung');
      expect(uebersicht.statusCode).toBe(200);
      expect(uebersicht.body).toContain(KNOPF);
      expect(uebersicht.body).not.toContain('href="/benutzer"');
      expect((await seite('mitarbeiter', '/')).body).toContain('href="/verwaltung"');
      expect((await seite('mitarbeiter', '/benutzer')).statusCode).toBe(404);
    });

    it('zieht mit „Benutzer“ nur Einladungen an Mitarbeiter zurück', async () => {
      await mitRolle('einladen', 'benutzer_sehen');
      await posten('admin', '/einladung', { email: 'chefin@example.org', rolle: 'betriebs_admin' });
      await posten('admin', '/einladung', { email: NEU });
      const nummern = (await pool.query<{ id: string }>('SELECT id::text AS id FROM cockpit.einladung WHERE verbraucht_am IS NULL ORDER BY id')).rows.map((zeile) => zeile.id);

      const liste = await seite('mitarbeiter', '/benutzer');
      expect(liste.body).toContain(KNOPF);
      expect(liste.body).not.toContain(`/benutzer/einladungen/${nummern[0] ?? ''}/`);
      expect(liste.body).toContain(`/benutzer/einladungen/${nummern[1] ?? ''}/`);

      const fremd = await posten('mitarbeiter', `/benutzer/einladungen/${nummern[0] ?? ''}/zurueckziehen`);
      expect(fremd.headers.location).toContain('nicht-offen');
      const eigene = await posten('mitarbeiter', `/benutzer/einladungen/${nummern[1] ?? ''}/zurueckziehen`);
      expect(eigene.headers.location).toContain('zurueckgezogen');
      expect(await offen()).toEqual([{ email: 'chefin@example.org', rolle: 'betriebs_admin' }]);
    });

    it('sieht ohne das Recht weder Knopf noch Formular, auch nicht nach dem Entzug', async () => {
      const id = await mitRolle('benutzer_sehen');

      expect((await seite('mitarbeiter', '/benutzer')).body).not.toContain(KNOPF);
      expect((await seite('mitarbeiter', '/benutzer')).body).not.toContain(SATZ);
      expect((await seite('mitarbeiter', '/verwaltung')).body).not.toContain(KNOPF);
      expect((await seite('mitarbeiter', '/einladung')).statusCode).toBe(404);
      expect((await posten('mitarbeiter', '/einladung', { email: NEU })).statusCode).toBe(404);

      await pool.query('DELETE FROM cockpit.konto_eigene_rolle WHERE rolle_id = $1', [id]);
      expect((await seite('mitarbeiter', '/verwaltung')).statusCode).toBe(404);
      expect(await offen()).toEqual([]);
    });

    it('zeigt in „Ansehen als“ den Knopf wie der Rolle, Schreiben bleibt gesperrt', async () => {
      const id = await eigeneRolleAnlegen(pool, { name: 'Empfang', rechte: ['einladen', 'benutzer_sehen'], module: [], von: ids.admin });
      const vorschau = `${cookies.admin}; ${VORSCHAU_COOKIE}=${vorschauCookieBauen({ art: 'eigene', rolleId: id }, ids.admin, vorschauGeheimnisAbleiten(GEHEIMNIS), new Date())}`;

      const liste = await app.inject({ method: 'GET', url: '/benutzer', headers: { cookie: vorschau } });
      expect(liste.body).toContain(KNOPF);
      expect((await posten('admin', '/einladung', { email: NEU }, vorschau)).statusCode).toBe(403);
      expect(await offen()).toEqual([]);
    });
  });

  it('weist eine fremde Herkunft mit der 403-Seite ab, ohne Einladung und ohne Mail', async () => {
    const antwort = await app.inject({
      method: 'POST',
      url: '/einladung',
      headers: { ...FORMULAR_KOPF, host: 'localhost', origin: 'https://fremd.example.org', accept: 'text/html', cookie: cookies.admin },
      payload: formular({ email: NEU }),
    });

    expect(antwort.statusCode).toBe(403);
    expect(antwort.body).toContain('Die Anfrage wurde nicht ausgeführt.');
    expect(await offen()).toEqual([]);
    expect(gesendet).toEqual([]);
  });

  // Order of the checks: the permission first, then the origin. Without the right nothing reveals that the form exists.
  it('antwortet einer fremden Herkunft ohne das Recht mit der neutralen 404', async () => {
    const antwort = await app.inject({
      method: 'POST',
      url: '/einladung',
      headers: { ...FORMULAR_KOPF, host: 'localhost', origin: 'https://fremd.example.org', accept: 'text/html', cookie: cookies.mitarbeiter },
      payload: formular({ email: NEU }),
    });

    expect(antwort.statusCode).toBe(404);
    expect(antwort.body).not.toContain('Die Anfrage wurde nicht ausgeführt.');
    expect(await offen()).toEqual([]);
    expect(gesendet).toEqual([]);
  });

  describe.each([
    ['Betreuer der Betreiber-Instanz', true],
    ['Betreuer in der Admin-Vertretung', false],
  ])('„Ansehen als“ durch den %s', (_name, betreiberInstanz) => {
    let mitMail: FastifyInstance;
    let ohne: FastifyInstance;

    beforeAll(async () => {
      const optionen = { nodeEnv: 'test', authSecret: GEHEIMNIS, betreiberInstanz } as const;
      mitMail = buildApp(optionen, { auth, pool, basisUrl: BASIS_URL, versand });
      ohne = buildApp(optionen, { auth, pool, basisUrl: BASIS_URL });
      await Promise.all([mitMail.ready(), ohne.ready()]);
    });

    beforeEach(async () => {
      await pool.query('DELETE FROM cockpit.admin_vertretung');
      if (!betreiberInstanz) {
        await pool.query(`INSERT INTO cockpit.admin_vertretung (an, erteilt_von, bis) VALUES ($1, $2, now() + interval '1 day')`, [ids.betreuer, ids.admin]);
      }
    });

    afterAll(async () => {
      await pool.query('DELETE FROM cockpit.admin_vertretung');
      await Promise.all([mitMail.close(), ohne.close()]);
    });

    const ansehen = async (ziel: VorschauZiel, url: string, instanz = mitMail) => {
      const vorschau = vorschauCookieBauen(ziel, ids.betreuer, vorschauGeheimnisAbleiten(GEHEIMNIS), new Date());
      return instanz.inject({ method: 'GET', url, headers: { cookie: `${cookies.betreuer}; ${VORSCHAU_COOKIE}=${vorschau}` } });
    };
    const eigene = async (): Promise<VorschauZiel> => ({ art: 'eigene', rolleId: await eigeneRolleAnlegen(pool, { name: 'Empfang', rechte: ['einladen'], module: [], von: ids.admin }) });

    it('zeigt eine eigene Rolle mit „einladen“ wie ein Mitarbeiter sie sieht', async () => {
      const ziel = await eigene();

      expect((await ansehen(ziel, '/verwaltung')).body).toContain(KNOPF);
      const formularSeite = await ansehen(ziel, '/einladung');
      expect(formularSeite.statusCode).toBe(200);
      expect(formularSeite.body).toContain('name="rolle" value="betrieb_mitarbeiter"');
      expect(formularSeite.body).not.toContain('value="betriebs_admin"');
      const stumm = await ansehen(ziel, '/verwaltung', ohne);
      expect(stumm.body).toContain(SATZ_KUNDE);
      expect(stumm.body).not.toContain(SATZ_BETREUER);
    });

    it('lässt die Ansichten der Grundrollen, wie sie sind', async () => {
      const mitarbeiter: VorschauZiel = { art: 'grundrolle', rolle: 'betrieb_mitarbeiter' };
      expect((await ansehen(mitarbeiter, '/einladung')).statusCode).toBe(404);
      expect((await ansehen(mitarbeiter, '/verwaltung', ohne)).body).not.toContain(SATZ);

      const chefin: VorschauZiel = { art: 'grundrolle', rolle: 'betriebs_admin' };
      const stumm = await ansehen(chefin, '/verwaltung', ohne);
      expect(stumm.body).toContain(SATZ_BETREUER);
      // Die Vertretung lädt nie Betriebs-Admins ein, auch nicht in der Ansicht.
      expect((await ansehen(chefin, '/einladung')).body.includes('value="betriebs_admin"')).toBe(betreiberInstanz);
    });
  });

  describe('ohne Mailversand', () => {
    it.each([
      ['admin', '/benutzer', SATZ_KUNDE],
      ['admin', '/verwaltung', SATZ_KUNDE],
    ] as const)('sagt %s auf %s statt des Knopfs, woran es liegt', async (wer, url, satz) => {
      const antwort = await seite(wer, url, ohneMail);

      expect(antwort.statusCode).toBe(200);
      expect(antwort.body).toContain(satz);
      expect(antwort.body).not.toContain(KNOPF);
    });

    it('sagt es dem Mitarbeiter mit dem Recht in der Verwaltung', async () => {
      await mitRolle('einladen');

      const antwort = await seite('mitarbeiter', '/verwaltung', ohneMail);

      expect(antwort.body).toContain(SATZ_KUNDE);
      expect(antwort.body).not.toContain(KNOPF);
      expect(antwort.body).not.toMatch(/<ul class="liste">\s*<\/ul>/);
    });

    it.each([
      ['mitarbeiter', '/benutzer', SATZ_KUNDE],
      ['mitarbeiter', '/verwaltung', SATZ_KUNDE],
      ['betreuer', BETRIEBS_ADMINS, SATZ_BETREUER],
      ['betreuer', '/einrichtung', SATZ_BETREUER],
      ['betreuer', '/verwaltung/system/betreuung', undefined],
    ] as const)('nimmt für %s auf %s eine leere Basis-URL wie keine', async (wer, url, satz) => {
      const leer = buildApp({ nodeEnv: 'test' }, { auth, pool, basisUrl: '', versand });
      await mitRolle('einladen', 'benutzer_sehen');
      // Ohne aktiven Betriebs-Admin, sonst lädt die Betreuung keinen ein.
      await pool.query(`UPDATE cockpit."user" SET rolle = 'betrieb_mitarbeiter' WHERE id = $1`, [ids.admin]);
      try {
        const antwort = await seite(wer, url, leer);

        expect(antwort.statusCode).toBe(200);
        expect(antwort.body).not.toContain(KNOPF);
        if (satz !== undefined) {
          expect(antwort.body).toContain(satz);
        }
      } finally {
        await pool.query(`UPDATE cockpit."user" SET rolle = 'betriebs_admin' WHERE id = $1`, [ids.admin]);
        await leer.close();
      }
    });

    it.each([BETRIEBS_ADMINS, '/einrichtung'])('sagt es der Betreuung auf %s', async (url) => {
      await pool.query(`UPDATE cockpit."user" SET rolle = 'betrieb_mitarbeiter' WHERE id = $1`, [ids.admin]);
      try {
        const antwort = await seite('betreuer', url, ohneMail);

        expect(antwort.statusCode).toBe(200);
        expect(antwort.body).toContain(SATZ_BETREUER);
        expect(antwort.body).not.toContain(KNOPF);
        expect((await seite('betreuer', url)).body).toContain(KNOPF);
        expect((await seite('betreuer', url)).body).not.toContain(SATZ);
      } finally {
        await pool.query(`UPDATE cockpit."user" SET rolle = 'betriebs_admin' WHERE id = $1`, [ids.admin]);
      }
    });
  });
});
