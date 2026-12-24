/**
 * Ansicht als Rolle (COPI-259, E6) mit echten Sitzungen gegen die echte Datenbank: das Cookie (fremdes Konto, abgelaufen), die Sicht
 * (Mitarbeiter ohne Verwaltung, nie mehr als die Person selbst), die Fachmodul-Regel für Betreuer (Review Focus 2) und die Sperre
 * (Review Focus 4): jede schreibende Anfrage ist in der Vorschau `403`, und es wird nichts geschrieben.
 *
 * Läuft nur mit `TEST_DATABASE_URL`. Niemals gegen eine Kundendatenbank laufen lassen.
 */
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Rolle } from '../src/auth/berechtigung.js';
import { eigeneRolleAnlegen } from '../src/auth/eigene-rollen-speicher.js';
import { erzeugeAuth, type CockpitAuth } from '../src/auth/konfiguration.js';
import { VORSCHAU_COOKIE, vorschauCookieBauen, vorschauGeheimnisAbleiten, type VorschauZiel } from '../src/auth/vorschau.js';
import { buildApp } from '../src/server/app.js';
import { vorschauAusnahme } from '../src/server/vorschau-sperre.js';
import { betreuerZugriffeAbraeumen, FORMULAR_KOPF, formular, kontenLoeschen, kontoEinrichten, navModulEinfuegen, protokollMarke, protokollSeit } from './hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

const PASSWORT = 'ein-ausreichend-langes-passwort';
const BASIS_URL = 'http://localhost:3000';
const HERKUNFT = { host: 'localhost:3000', origin: BASIS_URL };
const GEHEIMNIS = 'test-geheimnis-mit-mehr-als-32-zeichen-laenge';
const VORSCHAU_SCHLUESSEL = vorschauGeheimnisAbleiten(GEHEIMNIS);
const SEITE = '/verwaltung/system/rollen';
const MODUL_MANIFEST = { widgets: [{ kennung: 'liste', titel: 'Liste', groessen: { min: '1x1', standard: '1x1' }, quelle: { view: 'v_modul_nav_test' } }] };
const MITARBEITER: VorschauZiel = { art: 'grundrolle', rolle: 'betrieb_mitarbeiter' };
const ADMIN: VorschauZiel = { art: 'grundrolle', rolle: 'betriebs_admin' };

type Wer = 'betreuer' | 'admin' | 'mitarbeiter';

describe.skipIf(!testDatenbankUrl)('Ansicht als Rolle (echte Datenbank)', () => {
  let pool: pg.Pool;
  let auth: CockpitAuth;
  let app: FastifyInstance;
  let einrichtung: FastifyInstance;
  const cookies: Record<Wer, string> = { betreuer: '', admin: '', mitarbeiter: '' };
  const ids: Record<Wer, string> = { betreuer: '', admin: '', mitarbeiter: '' };

  const kopf = (wer: Wer, vorschau?: string) => ({ cookie: vorschau === undefined ? cookies[wer] : `${cookies[wer]}; ${VORSCHAU_COOKIE}=${vorschau}` });
  const seite = (wer: Wer, url: string, vorschau?: string) => app.inject({ method: 'GET', url, headers: kopf(wer, vorschau) });
  const senden = (wer: Wer, url: string, felder: Record<string, string | string[]> = {}, vorschau?: string, herkunft: Record<string, string> = HERKUNFT) =>
    app.inject({ method: 'POST', url, headers: { ...FORMULAR_KOPF, ...herkunft, ...kopf(wer, vorschau) }, payload: formular(felder) });
  const anzahl = async (tabelle: string) => (await pool.query(`SELECT 1 FROM cockpit.${tabelle}`)).rowCount;
  /** Ein Cookie, wie die Route es ausstellt, für ein Ziel und ein Konto zu einer Zeit. */
  const cookieFuer = (wer: Wer, ziel: VorschauZiel, zeit = new Date()) => vorschauCookieBauen(ziel, ids[wer], VORSCHAU_SCHLUESSEL, zeit);
  const loeschtCookie = (antwort: { headers: Record<string, unknown> }) => [antwort.headers['set-cookie']].flat().some((kopfzeile) => typeof kopfzeile === 'string' && kopfzeile.startsWith(`${VORSCHAU_COOKIE}=;`));

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: testDatenbankUrl });
    await pool.query('DELETE FROM cockpit.einladung');
    await kontenLoeschen(pool);
    await pool.query(`CREATE OR REPLACE VIEW cockpit.v_modul_nav_test AS SELECT '1'::text AS id, 'T'::text AS titel, 'offen'::text AS status, now() AS aktualisiert_am`);
    auth = erzeugeAuth({ databaseUrl: testDatenbankUrl ?? '', basisUrl: BASIS_URL, secret: GEHEIMNIS, pool });
    app = buildApp({ nodeEnv: 'test', authSecret: GEHEIMNIS }, { auth, pool, basisUrl: BASIS_URL });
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
    for (const tabelle of ['admin_vertretung', 'konto_eigene_rolle', 'eigene_rolle_stand', 'eigene_rolle']) {
      await pool.query(`DELETE FROM cockpit.${tabelle}`);
    }
    // Auf einer Kunden-Instanz hat die Betreuung `rollen_verwalten` und damit die Vorschau nur in einer Admin-Vertretung (Review I1).
    await pool.query(`INSERT INTO cockpit.admin_vertretung (an, erteilt_von, bis) VALUES ($1, $2, now() + interval '1 day')`, [ids.betreuer, ids.admin]);
    await pool.query('DELETE FROM cockpit.dashboard_widget');
    await pool.query('DELETE FROM cockpit.start_dashboard');
    await pool.query('DELETE FROM cockpit.dashboard');
    await betreuerZugriffeAbraeumen(pool);
    await pool.query('DELETE FROM cockpit.modul');
    await pool.query(`DELETE FROM cockpit."user" WHERE id LIKE 'ziel-%'`);
    await pool.query(
      `INSERT INTO cockpit."user" (id, name, email, "emailVerified", "createdAt", "updatedAt", rolle, aktiviert_am) VALUES ('ziel-mitarbeiter', 'Ziel', 'ziel@example.org', true, now(), now(), 'betrieb_mitarbeiter', now())`,
    );
    await navModulEinfuegen(pool, 'akquise', 'fach', 'betriebs_admin', 'fachlich', true, false, MODUL_MANIFEST);
    await navModulEinfuegen(pool, 'nurma', 'fach', 'betrieb_mitarbeiter', 'fachlich', true, false, MODUL_MANIFEST);
    await pool.query('DELETE FROM cockpit.posteingang_stand');
    await pool.query(`UPDATE cockpit.session SET "createdAt" = now()`);
  });

  afterAll(async () => {
    await Promise.all([app.close(), einrichtung.close()]);
    await betreuerZugriffeAbraeumen(pool);
    await pool.query('DELETE FROM cockpit.modul');
    await pool.query('DROP VIEW IF EXISTS cockpit.v_modul_nav_test');
    await pool.query('DELETE FROM cockpit.einladung');
    await kontenLoeschen(pool);
    await pool.end();
  });

  describe('beginnen und beenden', () => {
    it('setzt als Betriebs-Admin das Cookie (host-only, HttpOnly, Secure, Lax, eine Stunde) und führt zum Dashboard', async () => {
      const antwort = await senden('admin', '/vorschau', { ziel: 'grundrolle:betrieb_mitarbeiter' });

      expect(antwort.statusCode).toBe(303);
      expect(antwort.headers.location).toBe('/');
      const gesetzt = [antwort.headers['set-cookie']].flat().join('\n');
      expect(gesetzt).toMatch(new RegExp(`^${VORSCHAU_COOKIE}=grundrolle:betrieb_mitarbeiter\\.`));
      expect(gesetzt).toContain('Max-Age=3600');
      expect(gesetzt).toContain('Path=/');
      expect(gesetzt).toContain('HttpOnly');
      expect(gesetzt).toContain('Secure');
      expect(gesetzt).toContain('SameSite=Lax');
      expect(gesetzt).not.toContain('Domain');
    });

    it('lehnt Mitarbeiter, Betreuer als Ziel, unbekannte Ziele und fehlende Herkunft ab, ohne ein Cookie zu setzen', async () => {
      const faelle = [
        await senden('mitarbeiter', '/vorschau', { ziel: 'grundrolle:betrieb_mitarbeiter' }),
        await senden('admin', '/vorschau', { ziel: 'grundrolle:betreuer' }),
        await senden('admin', '/vorschau', { ziel: 'eigene:999' }),
        await senden('admin', '/vorschau', { ziel: 'quatsch' }),
        await senden('admin', '/vorschau', {}),
        await senden('admin', '/vorschau', { ziel: 'grundrolle:betrieb_mitarbeiter' }, undefined, {}),
      ];

      expect(faelle.map((antwort) => antwort.statusCode)).toEqual([404, 404, 404, 404, 404, 403]);
      expect(faelle.every((antwort) => antwort.headers['set-cookie'] === undefined)).toBe(true);
    });

    it('beendet die Vorschau: POST /vorschau/beenden geht, löscht das Cookie, und danach wird wieder geschrieben', async () => {
      const vorschau = cookieFuer('admin', MITARBEITER);

      const antwort = await senden('admin', '/vorschau/beenden', {}, vorschau);

      expect(antwort.statusCode).toBe(303);
      expect(antwort.headers.location).toBe(SEITE);
      expect(loeschtCookie(antwort)).toBe(true);
      expect((await senden('admin', `${SEITE}/neu`, { name: 'Nach dem Ende' })).statusCode).toBe(303);
      expect(await anzahl('eigene_rolle')).toBe(1);
    });

    it('verlangt für das Beenden die Herkunft', async () => {
      expect((await senden('admin', '/vorschau/beenden', {}, cookieFuer('admin', MITARBEITER), {})).statusCode).toBe(403);
    });

    it('lässt Beenden, Abmelden und Better Auth als einzige schreibende Wege zu', () => {
      expect(['/vorschau/beenden', '/abmelden', '/api/auth/sign-out'].every(vorschauAusnahme)).toBe(true);
      expect(['/vorschau', '/dashboard', '/benutzer/x/bestaetigen', '/vorschau/beenden/', '/api/authx', '//abmelden', '//x/api/auth/y', '/vorschau/beenden/../x', '/api/auth/../dashboard', '/api%2Fauth/x', '/vorschau%2Fbeenden', '/api/auth/%2e%2e/x', '/abmelden\\x'].some(vorschauAusnahme)).toBe(false);
    });

    it('beendet die Vorschau mit dem Abmelden: das Cookie wird gelöscht, eine neue Sitzung setzt sie nicht fort', async () => {
      const konto = await kontoEinrichten(einrichtung, auth, { email: 'abmelder@example.org', passwort: PASSWORT, name: 'Abmelder', mitZweitemFaktor: true });
      await pool.query('UPDATE cockpit."user" SET rolle = $2 WHERE id = $1', [konto.id, 'betriebs_admin']);
      const vorschau = vorschauCookieBauen(MITARBEITER, konto.id, VORSCHAU_SCHLUESSEL, new Date());

      const antwort = await app.inject({ method: 'POST', url: '/abmelden', headers: { ...FORMULAR_KOPF, ...HERKUNFT, cookie: `${konto.cookie}; ${VORSCHAU_COOKIE}=${vorschau}` } });

      expect(antwort.statusCode).toBe(303);
      expect(loeschtCookie(antwort)).toBe(true);
    });

    it('lässt rohe Umweg-Pfade nicht als Ausnahme durch', async () => {
      for (const url of ['//x/api/auth/y', '/vorschau/beenden/../dashboard', '/api/auth/../dashboard']) {
        const antwort = await app.inject({ method: 'POST', url, headers: { ...HERKUNFT, ...kopf('admin', cookieFuer('admin', ADMIN)) } });
        // Das Tor antwortet auf manche dieser Pfade selbst (neutrale 404); entscheidend ist: nie ein Handler, nie eine Ausnahme.
        expect([403, 404], url).toContain(antwort.statusCode);
      }
    });

    it('schreibt beim Ansehen keine Lesemarken unter dem echten Konto', async () => {
      const alt = new Date('2026-01-01T00:00:00Z');
      await pool.query(`INSERT INTO cockpit.posteingang_stand (benutzer_id, quelle, gelesen_bis) VALUES ($1, 'meldungen', $2)`, [ids.admin, alt]);
      const stand = async () => (await pool.query<{ gelesen_bis: Date }>(`SELECT gelesen_bis FROM cockpit.posteingang_stand WHERE benutzer_id = $1 AND quelle = 'meldungen'`, [ids.admin])).rows[0]?.gelesen_bis.getTime();

      await seite('admin', '/meldungen', cookieFuer('admin', ADMIN));
      expect(await stand()).toBe(alt.getTime());
      await seite('admin', '/meldungen');
      expect(await stand()).toBeGreaterThan(alt.getTime());
    });

    it('legt nichts im Protokoll ab', async () => {
      const marke = await protokollMarke(pool);
      await senden('admin', '/vorschau', { ziel: 'grundrolle:betrieb_mitarbeiter' });
      await senden('admin', '/vorschau/beenden', {}, cookieFuer('admin', MITARBEITER));

      expect(await protokollSeit(pool, marke)).toEqual([]);
    });
  });

  describe('die Betreuung ohne Admin-Vertretung', () => {
    it('hat keine Vorschau: POST /vorschau gibt die neutrale 404, ein Cookie gilt nicht', async () => {
      await pool.query('UPDATE cockpit.admin_vertretung SET beendet_am = now(), beendet_von = $1', [ids.admin]);

      expect((await senden('betreuer', '/vorschau', { ziel: 'grundrolle:betrieb_mitarbeiter' })).statusCode).toBe(404);
      expect((await seite('betreuer', '/', cookieFuer('betreuer', MITARBEITER))).body).not.toContain('/vorschau/beenden');
    });
  });

  describe('das Cookie', () => {
    it('eines anderen Kontos gilt nicht: keine Vorschau, das Cookie wird gelöscht, geschrieben wird weiter', async () => {
      const fremd = cookieFuer('admin', MITARBEITER);

      const start = await seite('betreuer', '/', fremd);
      expect(start.statusCode).toBe(200);
      expect(start.body).not.toContain('/vorschau/beenden');
      expect(loeschtCookie(start)).toBe(true);
      expect((await senden('betreuer', `${SEITE}/neu`, { name: 'Trotzdem' }, fremd)).statusCode).toBe(303);
    });

    it('das abgelaufen ist, gilt nicht', async () => {
      const abgelaufen = cookieFuer('admin', MITARBEITER, new Date(Date.now() - 61 * 60_000));

      const start = await seite('admin', '/', abgelaufen);
      expect(start.body).not.toContain('/vorschau/beenden');
      expect(loeschtCookie(start)).toBe(true);
      expect((await senden('admin', `${SEITE}/neu`, { name: 'Trotzdem' }, abgelaufen)).statusCode).toBe(303);
    });

    it('das verändert ist oder von einem anderen Geheimnis stammt, gilt nicht', async () => {
      const echt = cookieFuer('admin', ADMIN);
      const fremdesGeheimnis = vorschauCookieBauen(MITARBEITER, ids.admin, 'ein-ganz-anderes-geheimnis-mit-laenge', new Date());

      for (const wert of [echt.replace('betriebs_admin', 'betrieb_mitarbeiter'), fremdesGeheimnis, 'unsinn']) {
        expect((await seite('admin', '/', wert)).body, wert).not.toContain('/vorschau/beenden');
      }
    });

    it('ohne rollen_verwalten gilt es nicht, auch wenn es sauber signiert ist', async () => {
      const fuerMitarbeiter = cookieFuer('mitarbeiter', MITARBEITER);

      const start = await seite('mitarbeiter', '/', fuerMitarbeiter);

      expect(start.body).not.toContain('/vorschau/beenden');
    });
  });

  describe('die Sicht', () => {
    it('zeigt als Mitarbeiter keine Verwaltung, dafür das Band mit dem Namen der Rolle und dem Knopf Beenden', async () => {
      const vorschau = cookieFuer('admin', MITARBEITER);

      expect((await seite('admin', '/verwaltung')).statusCode).toBe(200);
      expect((await seite('admin', '/verwaltung', vorschau)).statusCode).toBe(404);
      expect((await seite('admin', SEITE, vorschau)).statusCode).toBe(404);
      const start = (await seite('admin', '/', vorschau)).body;
      expect(start).not.toContain('href="/verwaltung"');
      expect(start).toContain('Ansicht als <strong>Mitarbeiter</strong>');
      expect(start).toMatch(/<form method="post" action="\/vorschau\/beenden">/);
      expect((await seite('admin', '/')).body).not.toContain('/vorschau/beenden');
    });

    it('zeigt die Module einer Grundrolle, die die Person selbst sieht, und sonst nichts', async () => {
      expect((await seite('admin', '/module/akquise')).statusCode).toBe(200);
      expect((await seite('admin', '/module/akquise', cookieFuer('admin', MITARBEITER))).statusCode).toBe(404);
      expect((await seite('admin', '/module/akquise', cookieFuer('admin', ADMIN))).statusCode).toBe(200);
    });

    it('zeigt eine eigene Rolle mit ihren Rechten und Modulen, nie mehr als die Person selbst sieht', async () => {
      const id = await eigeneRolleAnlegen(pool, { name: 'Vertrieb', rechte: ['einladen'], module: ['akquise'], von: ids.admin });
      const vorschau = cookieFuer('admin', { art: 'eigene', rolleId: id });

      expect((await seite('admin', '/module/akquise', vorschau)).statusCode).toBe(200);
      expect((await seite('admin', SEITE, vorschau)).statusCode).toBe(404);
      expect((await seite('admin', '/benutzer')).statusCode).toBe(200);
      expect((await seite('admin', '/benutzer', vorschau)).statusCode, 'benutzer_sehen hat die Rolle nicht').toBe(404);
      expect((await seite('admin', '/', vorschau)).body).toContain('Ansicht als <strong>Vertrieb</strong>');
      await navModulEinfuegen(pool, 'geheim', 'betrieb', 'betreuer');
      const fremd = await eigeneRolleAnlegen(pool, { name: 'Geheim', rechte: [], module: ['geheim'], von: ids.betreuer });
      expect((await seite('admin', '/module/geheim')).statusCode).toBe(404);
      expect((await seite('admin', '/module/geheim', cookieFuer('admin', { art: 'eigene', rolleId: fremd }))).statusCode, 'die Rolle zeigt kein Modul, das die Person nicht sieht').toBe(404);
    });

    it('zeigt nie ein Modul, das die Person selbst nicht sieht, auch wenn die Rolle es nennt (Modulgrenze)', async () => {
      const mitarbeiter = cookieFuer('admin', MITARBEITER);
      const eigene = await eigeneRolleAnlegen(pool, { name: 'Nur Ma', rechte: [], module: ['nurma'], von: ids.betreuer });
      const alsRolle = cookieFuer('admin', { art: 'eigene', rolleId: eigene });

      // Kontrolle: ein echter Mitarbeiter sieht das Modul, der Betriebs-Admin ohne Vorschau nicht.
      expect((await seite('mitarbeiter', '/module/nurma')).statusCode).toBe(200);
      expect((await seite('mitarbeiter', '/widget/nurma.liste')).statusCode).toBe(200);
      expect((await seite('admin', '/module/nurma')).statusCode).toBe(404);
      for (const vorschau of [mitarbeiter, alsRolle]) {
        expect((await seite('admin', '/module/nurma', vorschau)).statusCode, vorschau).toBe(404);
        expect((await seite('admin', '/widget/nurma.liste', vorschau)).statusCode, vorschau).toBe(404);
        expect((await seite('admin', '/', vorschau)).body, vorschau).not.toContain('href="/module/nurma"');
        expect((await seite('admin', '/module', vorschau)).body, vorschau).not.toContain('nurma');
      }
    });

    it('lässt einen Betreuer als Rolle mit Fachmodul das Fachmodul ohne Freigabe nicht sehen (Review Focus 2)', async () => {
      const id = await eigeneRolleAnlegen(pool, { name: 'Vertrieb', rechte: [], module: ['akquise'], von: ids.betreuer });
      const faelle = [cookieFuer('betreuer', { art: 'eigene', rolleId: id }), cookieFuer('betreuer', ADMIN), cookieFuer('betreuer', MITARBEITER)];

      for (const vorschau of faelle) {
        const antwort = await seite('betreuer', '/module/akquise', vorschau);
        expect(antwort.statusCode, vorschau).toBe(404);
        expect((await seite('betreuer', '/', vorschau)).body, vorschau).not.toContain('href="/module/akquise"');
        expect((await seite('betreuer', '/module', vorschau)).body, vorschau).not.toContain('akquise');
        expect((await seite('betreuer', '/widget/akquise.liste', vorschau)).statusCode, vorschau).toBe(404);
      }
      expect((await seite('betreuer', '/', faelle[0])).body).toContain('/vorschau/beenden');
    });
  });

  describe('nur lesend (Review Focus 4)', () => {
    it('lehnt POST /dashboard mit 403 ab, und es wird nichts geschrieben', async () => {
      const vorschau = cookieFuer('admin', ADMIN);

      const antwort = await senden('admin', '/dashboard', { titel: 'Neu' }, vorschau);

      expect(antwort.statusCode).toBe(403);
      expect(antwort.json()).toEqual({ fehler: 'vorschau' });
      expect(await anzahl('dashboard')).toBe(0);
      expect((await senden('admin', '/dashboard', { titel: 'Neu' })).statusCode).toBeLessThan(400);
      expect(await anzahl('dashboard')).toBe(1);
    });

    it.each(['beauftragen', 'auftrag-zurueckziehen'])('lehnt POST …/%s mit 403 ab, bevor der Handler läuft', async (aktion) => {
      const antwort = await senden('admin', `/module/akquise/1/${aktion}`, { auftrag: 'ticket', bis: '1', token: 'x' }, cookieFuer('admin', ADMIN));

      expect(antwort.statusCode).toBe(403);
      expect(antwort.json()).toEqual({ fehler: 'vorschau' });
      expect(await anzahl('auftrag')).toBe(0);
    });

    it('lehnt POST an /benutzer/:id/bestaetigen mit 403 ab', async () => {
      const antwort = await senden('admin', '/benutzer/ziel-mitarbeiter/bestaetigen', { aktion: 'entfernen', bis: '1', token: 'x' }, cookieFuer('admin', ADMIN));

      expect(antwort.statusCode).toBe(403);
      expect(antwort.json(), 'die Sperre antwortet, nicht der Handler').toEqual({ fehler: 'vorschau' });
      expect((await pool.query(`SELECT geloescht_am FROM cockpit."user" WHERE id = 'ziel-mitarbeiter'`)).rows[0]).toEqual({ geloescht_am: null });
    });

    it('lehnt jede Methode außer GET und HEAD ab, auch an Pfaden ohne Route', async () => {
      const vorschau = cookieFuer('admin', ADMIN);
      for (const method of ['POST', 'PUT', 'PATCH', 'DELETE'] as const) {
        for (const url of ['/dashboard', '/benutzer/ziel-mitarbeiter/rollen/vergeben', '/gibt-es-nicht', `${SEITE}/neu`, '/vorschau']) {
          const antwort = await app.inject({ method, url, headers: { ...HERKUNFT, ...kopf('admin', vorschau) } });
          expect(antwort.statusCode, `${method} ${url}`).toBe(403);
        }
      }
      expect((await app.inject({ method: 'HEAD', url: '/', headers: kopf('admin', vorschau) })).statusCode).toBe(200);
      expect(await anzahl('eigene_rolle')).toBe(0);
    });

    it('lehnt auch ein schreibendes Konto-Formular ab, das der Betreuer in der Vorschau absendet', async () => {
      const antwort = await senden('betreuer', `${SEITE}/neu`, { name: 'X' }, cookieFuer('betreuer', MITARBEITER));

      expect(antwort.statusCode).toBe(403);
      expect(await anzahl('eigene_rolle')).toBe(0);
    });

    it('sperrt nicht, wenn das Cookie nicht gilt', async () => {
      expect((await senden('admin', `${SEITE}/neu`, { name: 'Ohne Vorschau' }, cookieFuer('betreuer', MITARBEITER))).statusCode).toBe(303);
    });
  });
});
