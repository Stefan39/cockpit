/**
 * Verwaltung › System › Betriebs-Admins (COPI-259, F1/F2) mit echten Sitzungen gegen die echte Datenbank.
 *
 * Die Betreuung eines Kunden hat die Benutzerverwaltung verloren; geblieben ist der Notweg, den Zugang eines
 * Betriebs-Admins wiederherzustellen. Der Test hält fest: nur der Betreuer, nur an Betriebs-Admins, frisch angemeldet,
 * von dieser Seite aus und mit gültiger Bestätigung; dann sind Faktor und Passwort entwertet, das Protokoll nennt den
 * Betreuer, und alle Betriebs-Admins bekommen eine Mail. Auf der Betreiber-Instanz hat der Betreuer `/benutzer` weiter.
 *
 * Läuft nur mit `TEST_DATABASE_URL`. Niemals gegen eine Kundendatenbank laufen lassen.
 */
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Rolle } from '../src/auth/berechtigung.js';
import { wiederherstellungPruefen } from '../src/auth/entsperrung.js';
import { erzeugeAuth, type CockpitAuth } from '../src/auth/konfiguration.js';
import type { Mailversand, Nachricht } from '../src/mail/versand.js';
import { zustellungenAbwarten } from '../src/ereignisse/melden.js';
import { buildApp } from '../src/server/app.js';
import { ereignisseAbraeumen, FORMULAR_KOPF, formular, kontenLoeschen, kontoEinrichten, protokollMarke, protokollSeit } from './hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

const PASSWORT = 'ein-ausreichend-langes-passwort';
const BASIS_URL = 'http://localhost:3000';
const HERKUNFT = { host: 'localhost:3000', origin: BASIS_URL };
const SEITE = '/verwaltung/system/betriebs-admins';

type Wer = 'betreuer' | 'admin' | 'mitarbeiter';

describe.skipIf(!testDatenbankUrl)('Betriebs-Admins betreuen (echte Datenbank)', () => {
  let pool: pg.Pool;
  let auth: CockpitAuth;
  let app: FastifyInstance;
  let appBetreiber: FastifyInstance;
  let appOhneMail: FastifyInstance;
  let einrichtung: FastifyInstance;
  const gesendet: Nachricht[] = [];
  const cookies: Record<Wer, string> = { betreuer: '', admin: '', mitarbeiter: '' };
  const ids: Record<Wer, string> = { betreuer: '', admin: '', mitarbeiter: '' };

  const versand: Mailversand = {
    senden: (nachricht) => {
      gesendet.push(nachricht);
      return Promise.resolve();
    },
  };

  async function ziel(id: string, rolle: Rolle): Promise<void> {
    await pool.query(
      `INSERT INTO cockpit."user" (id, name, email, "emailVerified", "createdAt", "updatedAt", rolle, aktiviert_am)
       VALUES ($1, $1, $1 || '@example.org', true, now(), now(), $2, now())`,
      [id, rolle],
    );
    await pool.query(
      `INSERT INTO cockpit.account (id, "accountId", "providerId", "userId", password, "createdAt", "updatedAt")
       VALUES ($1 || '-konto', $1, 'credential', $1, 'altes-passwort', now(), now())`,
      [id],
    );
  }

  async function passwort(id: string): Promise<string | undefined> {
    return (await pool.query<{ password: string }>('SELECT password FROM cockpit.account WHERE "userId" = $1', [id])).rows[0]?.password;
  }

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: testDatenbankUrl });
    await pool.query('DELETE FROM cockpit.einladung');
    await kontenLoeschen(pool);
    auth = erzeugeAuth({ databaseUrl: testDatenbankUrl ?? '', basisUrl: BASIS_URL, secret: 'test-geheimnis-mit-mehr-als-32-zeichen-laenge', pool });
    app = buildApp({ nodeEnv: 'test' }, { auth, pool, basisUrl: BASIS_URL, versand });
    appBetreiber = buildApp({ nodeEnv: 'test', betreiberInstanz: true }, { auth, pool, basisUrl: BASIS_URL });
    appOhneMail = buildApp({ nodeEnv: 'test' }, { auth, pool, basisUrl: BASIS_URL });
    einrichtung = buildApp({ nodeEnv: 'test' }, { auth, pool, basisUrl: BASIS_URL });
    await app.ready();
    const rollen: Record<Wer, Rolle> = { betreuer: 'betreuer', admin: 'betriebs_admin', mitarbeiter: 'betrieb_mitarbeiter' };
    for (const wer of Object.keys(cookies) as Wer[]) {
      const konto = await kontoEinrichten(einrichtung, auth, { email: `${wer}@example.org`, passwort: PASSWORT, name: wer, mitZweitemFaktor: true });
      cookies[wer] = konto.cookie;
      ids[wer] = konto.id;
      await pool.query('UPDATE cockpit."user" SET rolle = $2 WHERE id = $1', [konto.id, rollen[wer]]);
    }
  }, 90_000);

  beforeEach(async () => {
    gesendet.length = 0;
    await ereignisseAbraeumen(pool);
    await pool.query(`DELETE FROM cockpit."user" WHERE id LIKE 'ziel-%'`);
    await ziel('ziel-admin', 'betriebs_admin');
    await ziel('ziel-mitarbeiter', 'betrieb_mitarbeiter');
    await pool.query(`UPDATE cockpit.session SET "createdAt" = now()`);
  });

  afterAll(async () => {
    await Promise.all([app.close(), appBetreiber.close(), appOhneMail.close(), einrichtung.close()]);
    await pool.query('DELETE FROM cockpit.einladung');
    await kontenLoeschen(pool);
    await pool.end();
  });

  const seite = (wer: Wer, url: string, instanz = app) => instanz.inject({ method: 'GET', url, headers: { cookie: cookies[wer] } });

  const senden = (wer: Wer, url: string, felder: Record<string, string> = {}, kopf: Record<string, string> = HERKUNFT, instanz = app) =>
    instanz.inject({ method: 'POST', url, headers: { ...FORMULAR_KOPF, ...kopf, cookie: cookies[wer] }, payload: formular(felder) }).then(async (antwort) => {
    await zustellungenAbwarten();
    return antwort;
    });;

  async function vorbereiten(wer: Wer, zielId: string, instanz = app) {
    const antwort = await senden(wer, `${SEITE}/${zielId}/zuruecksetzen`, {}, HERKUNFT, instanz);
    const bis = /name="bis" value="(\d+)"/.exec(antwort.body)?.[1] ?? '';
    const token = /name="token" value="([A-Za-z0-9_-]{43})"/.exec(antwort.body)?.[1] ?? '';
    return { antwort, felder: { aktion: 'zuruecksetzen', wert: '', bis, token } };
  }

  describe('Benutzerverwaltung des Kunden (F1/F2)', () => {
    it('GET /benutzer: für den Betreuer eines Kunden 404, auf der Betreiber-Instanz 200, für den Betriebs-Admin 200', async () => {
      expect((await seite('betreuer', '/benutzer')).statusCode).toBe(404);
      expect((await seite('betreuer', '/benutzer', appBetreiber)).statusCode).toBe(200);
      expect((await seite('admin', '/benutzer')).statusCode).toBe(200);
    });

    it('GET /benutzer/:id: der Betreuer eines Kunden bekommt die 404, auf der Betreiber-Instanz die Seite', async () => {
      expect((await seite('betreuer', '/benutzer/ziel-mitarbeiter')).statusCode).toBe(404);
      expect((await seite('betreuer', '/benutzer/ziel-mitarbeiter', appBetreiber)).statusCode).toBe(200);
    });
  });

  describe('die Seite', () => {
    it('listet für den Betreuer nur Betriebs-Admins, keinen Mitarbeiter und nicht ihn selbst', async () => {
      const antwort = await seite('betreuer', SEITE);

      expect(antwort.statusCode).toBe(200);
      expect(antwort.headers['cache-control']).toBe('no-store');
      expect(antwort.body).toContain('<p class="konto-adresse">ziel-admin@example.org</p>');
      expect(antwort.body).toContain('<p class="konto-adresse">admin@example.org</p>');
      expect(antwort.body).not.toContain('>ziel-mitarbeiter@example.org<');
      expect(antwort.body).not.toContain('>mitarbeiter@example.org<');
      expect(antwort.body).not.toContain('>betreuer@example.org<');
      expect(antwort.body).toContain('action="/verwaltung/system/betriebs-admins/ziel-admin/zuruecksetzen"');
      expect(antwort.body).not.toContain('href="/einladung"');
      expect(antwort.body).toContain('solange es keinen aktiven gibt');
    });

    it('bietet den Link „Betriebs-Admin einladen“ nur an, wenn kein Betriebs-Admin aktiv ist (F1N)', async () => {
      await pool.query(`UPDATE cockpit."user" SET rolle = 'betrieb_mitarbeiter' WHERE rolle = 'betriebs_admin'`);
      try {
        const antwort = await seite('betreuer', SEITE);

        expect(antwort.body).toContain('href="/einladung"');
        expect(antwort.body).not.toContain('solange es keinen aktiven gibt');
      } finally {
        await pool.query(`UPDATE cockpit."user" SET rolle = 'betriebs_admin' WHERE id IN ($1, 'ziel-admin')`, [ids.admin]);
      }
    });

    it.each(['admin', 'mitarbeiter'] as const)('antwortet %s mit der neutralen 404', async (wer) => {
      expect((await seite(wer, SEITE)).statusCode).toBe(404);
      expect((await senden(wer, `${SEITE}/ziel-admin/zuruecksetzen`)).statusCode).toBe(404);
    });

    it('zeigt die Formulare auch ohne frische Anmeldung', async () => {
      await pool.query(`UPDATE cockpit.session SET "createdAt" = now() - interval '16 minutes' WHERE "userId" = $1`, [ids.betreuer]);
      const antwort = await seite('betreuer', SEITE);

      expect(antwort.body).toContain('/zuruecksetzen"');
    });
  });

  describe('Zugang wiederherstellen', () => {
    const linkMail = (): Nachricht | undefined => gesendet.find((mail) => mail.betreff === 'Zugang zu Ihrem Konto wiederherstellen');
    const tokenAusMail = (): string => /zugang-wiederherstellen\/([A-Za-z0-9_-]+)/.exec(linkMail()?.text ?? '')?.[1] ?? '';

    it('setzt den Faktor zurück: Bestätigungsseite, dann der Link nur per Mail, Passwort entwertet, Protokoll mit dem Betreuer als Akteur', async () => {
      const marke = await protokollMarke(pool);
      const { antwort, felder } = await vorbereiten('betreuer', 'ziel-admin');
      expect(antwort.statusCode).toBe(200);
      expect(antwort.body).toContain('Der zweite Faktor wird zurückgesetzt');
      expect(await passwort('ziel-admin')).toBe('altes-passwort');

      const fertig = await senden('betreuer', `${SEITE}/ziel-admin/bestaetigen`, felder);

      expect(fertig.statusCode).toBe(200);
      expect(fertig.headers['cache-control']).toBe('no-store');
      const token = tokenAusMail();
      expect(token).not.toBe('');
      expect(linkMail()?.an).toBe('ziel-admin@example.org');
      expect(fertig.body).not.toContain(token);
      expect(fertig.body).not.toContain('zugang-wiederherstellen');
      expect(fertig.body).toContain('per Mail');
      expect(await wiederherstellungPruefen(pool, token)).toMatchObject({ gueltig: true, email: 'ziel-admin@example.org' });
      expect(await passwort('ziel-admin')).not.toBe('altes-passwort');
      expect(await protokollSeit(pool, marke)).toEqual([
        { art: 'konto_entsperrt', akteur: ids.betreuer, ziel: 'ziel-admin', einzelheiten: { rolle: 'betriebs_admin', weg: 'oberflaeche' } },
      ]);
      expect((await seite('betreuer', SEITE)).body).not.toContain(token);
    });

    it('schickt allen Betriebs-Admins eine Sicherheitsmail, ohne Link und ohne Token; den Link nur dem Konto selbst', async () => {
      const { felder } = await vorbereiten('betreuer', 'ziel-admin');
      await senden('betreuer', `${SEITE}/ziel-admin/bestaetigen`, felder);
      const token = tokenAusMail();

      // Das eben gesperrte Konto bekommt nur noch den Link, keine Sicherheitsmail (COPI-279).
      expect(gesendet.map((mail) => mail.an).sort()).toEqual(['admin@example.org', 'ziel-admin@example.org']);
      for (const mail of gesendet.filter((eintrag) => eintrag !== linkMail())) {
        expect(mail.betreff).toContain('wiederhergestellt');
        expect(mail.text).toContain('Sie');
        expect(mail.text + mail.html).not.toContain(token);
        expect(mail.text + mail.html).not.toContain('http');
      }
    });

    it('schickt nichts an einen Betriebs-Admin, der sein Konto noch nicht aktiviert hat', async () => {
      await ziel('ziel-neu', 'betriebs_admin');
      await pool.query(`UPDATE cockpit."user" SET aktiviert_am = NULL WHERE id = 'ziel-neu'`);
      const { felder } = await vorbereiten('betreuer', 'ziel-admin');

      await senden('betreuer', `${SEITE}/ziel-admin/bestaetigen`, felder);

      expect(gesendet.map((mail) => mail.an).sort()).toEqual(['admin@example.org', 'ziel-admin@example.org']);
    });

    it('bietet ohne Mailversand nichts an: Hinweis statt Aktion, beide Schritte 403, nichts geändert', async () => {
      const liste = await seite('betreuer', SEITE, appOhneMail);
      const erster = await senden('betreuer', `${SEITE}/ziel-admin/zuruecksetzen`, {}, HERKUNFT, appOhneMail);
      const zweiter = await senden('betreuer', `${SEITE}/ziel-admin/bestaetigen`, { bis: '1', token: 'A'.repeat(43) }, HERKUNFT, appOhneMail);

      expect(liste.body).toContain('Ohne Mailversand nicht möglich');
      expect(liste.body).not.toContain('Zugang wiederherstellen</button>');
      expect([erster.statusCode, zweiter.statusCode]).toEqual([403, 403]);
      expect(erster.body).toContain('Ohne Mailversand nicht möglich');
      expect(await passwort('ziel-admin')).toBe('altes-passwort');
      expect(gesendet).toEqual([]);
    });

    it('meldet, wenn die Mail mit dem Link nicht rausgeht, wie unter /benutzer: 502, derselbe neutrale Satz, kein Link', async () => {
      const kaputt = buildApp({ nodeEnv: 'test' }, { auth, pool, basisUrl: BASIS_URL, versand: { senden: (n) => (n.betreff === 'Zugang zu Ihrem Konto wiederherstellen' ? Promise.reject(new Error('smtp')) : Promise.resolve()) } });
      await kaputt.ready();
      const { felder } = await vorbereiten('betreuer', 'ziel-admin', kaputt);

      const fertig = await senden('betreuer', `${SEITE}/ziel-admin/bestaetigen`, felder, HERKUNFT, kaputt);
      await kaputt.close();

      expect(fertig.statusCode).toBe(502);
      expect(fertig.body).toContain('Bis zu einem neuen Link hat das Konto keinen Zugang; bitte das Zurücksetzen später noch einmal auslösen.');
      expect(fertig.body).not.toContain('entsperren');
      expect(fertig.body).not.toContain('zugang-wiederherstellen/');
    });

    it.each(['ziel-mitarbeiter', 'betreuer-selbst', 'gibt-es-nicht', '..%2F..%2Fbenutzer'])('antwortet für %s mit der neutralen 404 und ändert nichts', async (zielId) => {
      const id = zielId === 'betreuer-selbst' ? ids.betreuer : zielId;
      const ersterSchritt = await senden('betreuer', `${SEITE}/${id}/zuruecksetzen`);
      const zweiterSchritt = await senden('betreuer', `${SEITE}/${id}/bestaetigen`, { bis: '1', token: 'A'.repeat(43) });

      expect([ersterSchritt.statusCode, zweiterSchritt.statusCode]).toEqual([404, 404]);
      expect(await passwort('ziel-mitarbeiter')).toBe('altes-passwort');
      expect(gesendet).toEqual([]);
    });

    it('verlangt die Bestätigung für genau dieses Konto', async () => {
      await ziel('ziel-admin-2', 'betriebs_admin');
      const { felder } = await vorbereiten('betreuer', 'ziel-admin');

      const fremd = await senden('betreuer', `${SEITE}/ziel-admin-2/bestaetigen`, felder);
      const ohne = await senden('betreuer', `${SEITE}/ziel-admin/bestaetigen`, { ...felder, token: 'A'.repeat(43) });

      expect([fremd.statusCode, ohne.statusCode]).toEqual([403, 403]);
      expect(await passwort('ziel-admin')).toBe('altes-passwort');
      expect(await passwort('ziel-admin-2')).toBe('altes-passwort');
      expect(gesendet).toEqual([]);
    });

    it.each([
      ['fremder Herkunft', { host: 'localhost:3000', origin: 'https://nachbar.example.com' }],
      ['ohne Herkunft', { host: 'localhost:3000' }],
    ])('weist einen POST mit %s ab: 403, nichts geändert', async (_name, kopf) => {
      const { felder } = await vorbereiten('betreuer', 'ziel-admin');

      const antwort = await senden('betreuer', `${SEITE}/ziel-admin/bestaetigen`, felder, kopf);

      expect(antwort.statusCode).toBe(403);
      expect(await passwort('ziel-admin')).toBe('altes-passwort');
    });

    it('verlangt eine frische Anmeldung, auch mit gültiger Bestätigung', async () => {
      const { felder } = await vorbereiten('betreuer', 'ziel-admin');
      await pool.query(`UPDATE cockpit.session SET "createdAt" = now() - interval '16 minutes' WHERE "userId" = $1`, [ids.betreuer]);

      const erster = await senden('betreuer', `${SEITE}/ziel-admin/zuruecksetzen`);
      const zweiter = await senden('betreuer', `${SEITE}/ziel-admin/bestaetigen`, felder);

      expect([erster.statusCode, zweiter.statusCode]).toEqual([403, 403]);
      expect(erster.body).toContain('Bitte bestätigen Sie, dass Sie es sind');
      expect(zweiter.body).toContain('Bitte bestätigen Sie, dass Sie es sind');
      expect(await passwort('ziel-admin')).toBe('altes-passwort');
    });

    it('lässt eine Bestätigung nicht für eine andere Person gelten', async () => {
      const { felder } = await vorbereiten('betreuer', 'ziel-admin');

      const antwort = await senden('admin', `${SEITE}/ziel-admin/bestaetigen`, felder);

      expect(antwort.statusCode).toBe(404);
      expect(await passwort('ziel-admin')).toBe('altes-passwort');
    });
  });
});
