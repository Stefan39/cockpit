/**
 * Eigene Rollen (COPI-259) mit echten Sitzungen gegen die echte Datenbank: Verwaltung › System › Rollen, Vergeben am Konto und
 * die Zugang-Schicht. Der Test hält fest, dass kein Bündel und keine Vergabe mehr Rechte gibt, als der Handelnde hat (Review
 * Focus 1), dass ein Betreuer über eine Rolle kein Fachmodul erreicht (Review Focus 2) und dass die Rolle in Navigation,
 * Widget-Katalog und Modulseite wirkt.
 *
 * Läuft nur mit `TEST_DATABASE_URL`. Niemals gegen eine Kundendatenbank laufen lassen.
 */
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Rolle } from '../src/auth/berechtigung.js';
import { betreuerUebergeben } from '../src/auth/betreuer.js';
import { eigeneRolleAnlegen, kontoRollenLesen, zugangLesenMitEigenenRollen } from '../src/auth/eigene-rollen-speicher.js';
import { erzeugeAuth, type CockpitAuth } from '../src/auth/konfiguration.js';
import { buildApp } from '../src/server/app.js';
import { betreuerZugriffeAbraeumen, FORMULAR_KOPF, formular, kontenLoeschen, kontoEinrichten, navModulEinfuegen, protokollMarke, protokollSeit } from './hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

const PASSWORT = 'ein-ausreichend-langes-passwort';
const BASIS_URL = 'http://localhost:3000';
const HERKUNFT = { host: 'localhost:3000', origin: BASIS_URL };
const SEITE = '/verwaltung/system/rollen';

type Wer = 'betreuer' | 'admin' | 'mitarbeiter';

const MODUL_MANIFEST = {
  rechte: [{ kennung: 'lesen', name: 'Lesen', beschreibung: 'Darf lesen' }],
  widgets: [{ kennung: 'liste', titel: 'Liste', groessen: { min: '1x1', standard: '1x1' }, quelle: { view: 'v_modul_nav_test' } }],
};

describe.skipIf(!testDatenbankUrl)('Eigene Rollen (echte Datenbank)', () => {
  let pool: pg.Pool;
  let auth: CockpitAuth;
  let app: FastifyInstance;
  let einrichtung: FastifyInstance;
  const cookies: Record<Wer, string> = { betreuer: '', admin: '', mitarbeiter: '' };
  const ids: Record<Wer, string> = { betreuer: '', admin: '', mitarbeiter: '' };

  const seite = (wer: Wer, url: string) => app.inject({ method: 'GET', url, headers: { cookie: cookies[wer] } });
  const senden = (wer: Wer, url: string, felder: Record<string, string | string[]> = {}, kopf: Record<string, string> = HERKUNFT) =>
    app.inject({ method: 'POST', url, headers: { ...FORMULAR_KOPF, ...kopf, cookie: cookies[wer] }, payload: formular(felder) });
  const anzahl = async (tabelle: string) => (await pool.query(`SELECT 1 FROM cockpit.${tabelle}`)).rowCount;

  /** Eine Rolle von Hand angelegt, an den Prüfungen der Seite vorbei (etwa vom Betreuer mit mehr Rechten). */
  const rolleDirekt = (name: string, rechte: string[], module: string[] = []) => eigeneRolleAnlegen(pool, { name, rechte, module, von: ids.betreuer });
  /** Eine laufende Admin-Vertretung für den Betreuer, an der Seite vorbei. */
  const vertretungErteilen = () => pool.query(`INSERT INTO cockpit.admin_vertretung (an, erteilt_von, bis) VALUES ($1, $2, now() + interval '1 day')`, [ids.betreuer, ids.admin]);
  /** Der Zugang eines Mitarbeiter-Kontos nach der Schicht der eigenen Rollen. */
  const schichtFuer = (benutzerId: string) =>
    zugangLesenMitEigenenRollen(() => Promise.resolve({ angemeldet: true, rolle: 'betrieb_mitarbeiter', zweiterFaktorAktiv: true, benutzerId }), pool)({} as never);

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: testDatenbankUrl });
    await pool.query('DELETE FROM cockpit.einladung');
    await kontenLoeschen(pool);
    await pool.query(`CREATE OR REPLACE VIEW cockpit.v_modul_nav_test AS SELECT '1'::text AS id, 'T'::text AS titel, 'offen'::text AS status, now() AS aktualisiert_am`);
    auth = erzeugeAuth({ databaseUrl: testDatenbankUrl ?? '', basisUrl: BASIS_URL, secret: 'test-geheimnis-mit-mehr-als-32-zeichen-laenge', pool });
    app = buildApp({ nodeEnv: 'test' }, { auth, pool, basisUrl: BASIS_URL });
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
    await betreuerZugriffeAbraeumen(pool);
    await pool.query('DELETE FROM cockpit.modul');
    await pool.query(`DELETE FROM cockpit."user" WHERE id LIKE 'ziel-%'`);
    await pool.query(
      `INSERT INTO cockpit."user" (id, name, email, "emailVerified", "createdAt", "updatedAt", rolle, aktiviert_am) VALUES ('ziel-mitarbeiter', 'Ziel', 'ziel@example.org', true, now(), now(), 'betrieb_mitarbeiter', now())`,
    );
    await navModulEinfuegen(pool, 'akquise', 'fach', 'betriebs_admin', 'fachlich', true, false, MODUL_MANIFEST);
    await navModulEinfuegen(pool, 'geheim', 'betrieb', 'betreuer');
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

  describe('die Verwaltung der Rollen', () => {
    it('der Betriebs-Admin sieht sie; die Betreuung ohne Vertretung und ein Mitarbeiter bekommen überall die neutrale 404', async () => {
      expect((await seite('admin', SEITE)).statusCode).toBe(200);
      expect((await seite('betreuer', SEITE)).statusCode).toBe(404);
      expect((await senden('betreuer', `${SEITE}/neu`, { name: 'X', recht: 'technik_sehen' })).statusCode).toBe(404);
      expect((await seite('mitarbeiter', SEITE)).statusCode).toBe(404);
      expect((await seite('mitarbeiter', `${SEITE}/neu`)).statusCode).toBe(404);
      expect((await senden('mitarbeiter', `${SEITE}/neu`, { name: 'X' })).statusCode).toBe(404);
      expect(await anzahl('eigene_rolle')).toBe(0);
    });

    it('legt eine Rolle an, mit Rechten, Modul und Modulrecht, und protokolliert es', async () => {
      const marke = await protokollMarke(pool);
      const antwort = await senden('admin', `${SEITE}/neu`, { name: 'Vertrieb', recht: ['einladen', 'akquise.lesen'], modul: 'akquise' });

      expect(antwort.statusCode).toBe(303);
      expect(antwort.headers.location).toBe(SEITE);
      const liste = await seite('admin', SEITE);
      expect(liste.body).toContain('Vertrieb');
      const stand = (await pool.query<{ name: string; rechte: string[]; module: string[] }>('SELECT name, rechte, module FROM cockpit.eigene_rolle_stand')).rows;
      expect(stand).toEqual([{ name: 'Vertrieb', rechte: ['einladen', 'akquise.lesen'], module: ['akquise'] }]);
      const zeilen = await protokollSeit(pool, marke);
      expect(zeilen.filter((zeile) => zeile.art === 'eigene_rolle_geaendert').map((zeile) => [zeile.akteur, zeile.einzelheiten.weg])).toEqual([[ids.admin, 'angelegt']]);
    });

    it('ändert eine Rolle mit einem neuen Stand und zeigt das Formular mit den gesetzten Häkchen', async () => {
      await senden('admin', `${SEITE}/neu`, { name: 'Vertrieb', recht: 'einladen' });
      const id = (await pool.query<{ id: string }>('SELECT id FROM cockpit.eigene_rolle')).rows[0]?.id ?? '';

      expect((await senden('admin', `${SEITE}/${id}`, { name: 'Vertrieb Nord', recht: 'chat_nutzen' })).statusCode).toBe(303);
      expect(await anzahl('eigene_rolle_stand')).toBe(2);
      const form = (await seite('admin', `${SEITE}/${id}`)).body;
      expect(form).toContain('value="Vertrieb Nord"');
      expect(form).toMatch(/id="recht-chat_nutzen" name="recht" value="chat_nutzen" checked/);
    });

    it('lehnt jedes Bündel mit 422 ab, das mehr enthält als der Handelnde hat, und schreibt nichts (Review Focus 1)', async () => {
      const faelle: Record<string, string | string[]>[] = [
        { name: 'A', recht: 'technik_sehen' },
        { name: 'B', recht: 'rohbefunde_sehen' },
        { name: 'C', recht: 'gibt-es-nicht' },
        { name: 'D', recht: 'geheim.lesen' },
        { name: 'E', modul: 'geheim' },
        { name: 'F', modul: 'gibt-es-nicht' },
        { name: 'G', recht: ['einladen', 'technik_sehen'] },
        { name: '' },
        { name: 'x'.repeat(41) },
      ];
      for (const felder of faelle) {
        const antwort = await senden('admin', `${SEITE}/neu`, felder);
        expect(antwort.statusCode, JSON.stringify(felder)).toBe(422);
      }
      expect(await anzahl('eigene_rolle')).toBe(0);
      expect(await anzahl('eigene_rolle_stand')).toBe(0);
    });

    it('hält auch die vertretende Betreuung an der Grenze des Betriebs-Admins, obwohl sie technik_sehen selbst hat (Review I1)', async () => {
      await vertretungErteilen();

      expect((await seite('betreuer', SEITE)).statusCode).toBe(200);
      for (const recht of ['technik_sehen', 'rohbefunde_sehen', 'update_beantragen', 'betriebs_admins_betreuen']) {
        expect((await senden('betreuer', `${SEITE}/neu`, { name: 'R', recht })).statusCode, recht).toBe(422);
      }
      expect(await anzahl('eigene_rolle')).toBe(0);
      expect((await senden('betreuer', `${SEITE}/neu`, { name: 'Team', recht: ['einladen', 'chat_nutzen'] })).statusCode).toBe(303);
      expect(await anzahl('eigene_rolle')).toBe(1);
    });

    it('gibt der vertretenden Betreuung keinen Weg, technik_sehen über eine Rolle zu vergeben (Review I1)', async () => {
      await vertretungErteilen();
      const id = await rolleDirekt('Technik', ['technik_sehen', 'chat_nutzen']);

      expect((await vergebenAn('betreuer', 'ziel-mitarbeiter', id)).statusCode).toBe(303);

      const zugang = await schichtFuer('ziel-mitarbeiter');
      expect(zugang.rechte?.has('technik_sehen')).toBe(false);
      expect(zugang.rechte?.has('chat_nutzen')).toBe(true);
    });

    it('nimmt ohne Herkunft nichts an', async () => {
      expect((await senden('admin', `${SEITE}/neu`, { name: 'Vertrieb' }, {})).statusCode).toBe(403);
      expect(await anzahl('eigene_rolle')).toBe(0);
    });

    it('eine Rolle mit Rechten jenseits der Grenze gewährt nichts davon, und der Betriebs-Admin kann sie ändern und löschen (Review I1)', async () => {
      const id = await rolleDirekt('Technik', ['technik_sehen', 'update_beantragen', 'einladen']);
      await pool.query(`INSERT INTO cockpit.konto_eigene_rolle (benutzer_id, rolle_id, vergeben_von) VALUES ($1, $2, $3)`, [ids.mitarbeiter, id, ids.admin]);

      const zugang = await schichtFuer(ids.mitarbeiter);
      expect(zugang.rechte?.has('technik_sehen')).toBe(false);
      expect(zugang.rechte?.has('update_beantragen')).toBe(false);
      expect(zugang.rechte?.has('einladen')).toBe(true);
      expect((await seite('mitarbeiter', '/freigaben')).statusCode).toBe(404);

      expect((await seite('admin', `${SEITE}/${id}`)).body).toContain('<form method="post" action="/verwaltung/system/rollen');
      expect((await senden('admin', `${SEITE}/${id}`, { name: 'Team', recht: 'chat_nutzen' })).statusCode).toBe(303);
      const stand = (await pool.query<{ rechte: string[] }>('SELECT rechte FROM cockpit.eigene_rolle_stand ORDER BY id DESC LIMIT 1')).rows[0];
      expect(stand).toEqual({ rechte: ['chat_nutzen'] });
      expect((await senden('admin', `${SEITE}/${id}/loeschen`)).statusCode).toBe(303);
      expect((await pool.query('SELECT 1 FROM cockpit.eigene_rolle WHERE geloescht_am IS NOT NULL')).rowCount).toBe(1);
    });

    it('eine Rolle mit einem Modul nur der Betreuung gewährt es nicht, und der Betriebs-Admin kann sie ändern und löschen (N1)', async () => {
      const id = await rolleDirekt('Verborgen', ['chat_nutzen'], ['geheim']);
      await pool.query(`INSERT INTO cockpit.konto_eigene_rolle (benutzer_id, rolle_id, vergeben_von) VALUES ($1, $2, $3)`, [ids.mitarbeiter, id, ids.admin]);

      expect((await seite('mitarbeiter', '/module/geheim')).statusCode).toBe(404);
      const form = await seite('admin', `${SEITE}/${id}`);
      expect(form.body).toContain('<form method="post" action="/verwaltung/system/rollen');
      expect(form.body).not.toContain('value="geheim"');
      expect((await senden('admin', `${SEITE}/${id}`, { name: 'Neu', recht: 'chat_nutzen' })).statusCode).toBe(303);
      const stand = (await pool.query<{ module: string[] }>('SELECT module FROM cockpit.eigene_rolle_stand ORDER BY id DESC LIMIT 1')).rows[0];
      expect(stand).toEqual({ module: [] });
      expect((await senden('admin', `${SEITE}/${id}/loeschen`)).statusCode).toBe(303);
      expect((await pool.query('SELECT 1 FROM cockpit.eigene_rolle WHERE geloescht_am IS NOT NULL')).rowCount).toBe(1);
    });

    it('lässt die Vertretung kein Modul nur der Betreuung bündeln: 422, keine Zeile (N1)', async () => {
      await vertretungErteilen();

      expect((await seite('betreuer', `${SEITE}/neu`)).body).not.toContain('value="geheim"');
      const antwort = await senden('betreuer', `${SEITE}/neu`, { name: 'Technik', recht: 'chat_nutzen', modul: 'geheim' });

      expect(antwort.statusCode).toBe(422);
      expect(await anzahl('eigene_rolle')).toBe(0);
    });

    it('lässt niemanden betreuer_zugriff_freigeben bündeln (N1)', async () => {
      expect((await senden('admin', `${SEITE}/neu`, { name: 'Freigabe', recht: 'betreuer_zugriff_freigeben' })).statusCode).toBe(422);
      expect(await anzahl('eigene_rolle')).toBe(0);
    });

    it('lässt eine Rolle mit einem nicht mehr aktiven Modul änderbar, löschbar und vergebbar; beim Speichern fällt das Modul weg', async () => {
      const id = await rolleDirekt('Vertrieb', ['einladen', 'akquise.lesen'], ['akquise']);
      await pool.query(`UPDATE cockpit.modul SET aktiv = false, aktiv_seit = NULL WHERE kennung = 'akquise'`);

      expect((await seite('admin', `${SEITE}/${id}`)).body).toContain('<form method="post" action="/verwaltung/system/rollen');
      expect((await vergebenAn('admin', 'ziel-mitarbeiter', id)).statusCode).toBe(303);
      expect((await senden('admin', `${SEITE}/${id}`, { name: 'Vertrieb', recht: 'chat_nutzen' })).statusCode).toBe(303);
      const stand = (await pool.query<{ rechte: string[]; module: string[] }>('SELECT rechte, module FROM cockpit.eigene_rolle_stand ORDER BY id DESC LIMIT 1')).rows[0];
      expect(stand).toEqual({ rechte: ['chat_nutzen'], module: [] });
      expect((await senden('admin', `${SEITE}/${id}/loeschen`)).statusCode).toBe(303);
    });

    it('löscht eine Rolle nur als Markierung und nimmt sie damit allen', async () => {
      const id = await rolleDirekt('Vertrieb', ['chat_nutzen']);
      await pool.query(`INSERT INTO cockpit.konto_eigene_rolle (benutzer_id, rolle_id, vergeben_von) VALUES ($1, $2, $3)`, [ids.mitarbeiter, id, ids.admin]);

      expect((await senden('admin', `${SEITE}/${id}/loeschen`)).statusCode).toBe(303);
      expect(await anzahl('eigene_rolle')).toBe(1);
      expect(await kontoRollenLesen(pool, ids.mitarbeiter)).toEqual([]);
      expect((await seite('admin', `${SEITE}/${id}`)).statusCode).toBe(404);
    });
  });

  describe('Rückfrage vor dem Löschen (COPI-280)', () => {
    const vergeben = (benutzerId: string, rolle: number) =>
      pool.query(`INSERT INTO cockpit.konto_eigene_rolle (benutzer_id, rolle_id, vergeben_von) VALUES ($1, $2, $3)`, [benutzerId, rolle, ids.admin]);
    const geloescht = async () => (await pool.query('SELECT 1 FROM cockpit.eigene_rolle WHERE geloescht_am IS NOT NULL')).rowCount;

    it('GET zeigt Frage und Folge und ändert nichts; die Zahl der Personen stimmt', async () => {
      const id = await rolleDirekt('Vertrieb', ['chat_nutzen']);
      let antwort = await seite('admin', `${SEITE}/${id}/loeschen`);
      expect(antwort.statusCode).toBe(200);
      expect(antwort.headers['cache-control']).toBe('no-store');
      expect(antwort.body).toContain('Rolle „Vertrieb“ löschen?');
      expect(antwort.body).toContain('Die Rolle ist niemandem zugewiesen.');
      expect(antwort.body).toContain(`<form method="post" action="${SEITE}/${id}/loeschen"`);
      expect(antwort.body).toContain(`<a href="${SEITE}/${id}" class="knopf knopf-sekundaer">Abbrechen</a>`);

      await vergeben(ids.mitarbeiter, id);
      antwort = await seite('admin', `${SEITE}/${id}/loeschen`);
      expect(antwort.body).toContain('1 Person verliert damit die Rechte aus dieser Rolle. Ihr Zugang bleibt.');

      await vergeben('ziel-mitarbeiter', id);
      antwort = await seite('admin', `${SEITE}/${id}/loeschen`);
      expect(antwort.body).toContain('2 Personen verlieren damit die Rechte aus dieser Rolle. Ihre Zugänge bleiben.');
      expect(await geloescht()).toBe(0);
    });

    it('die Seite der Rolle verlinkt nur auf die Rückfrage', async () => {
      const id = await rolleDirekt('Vertrieb', ['chat_nutzen']);
      const html = (await seite('admin', `${SEITE}/${id}`)).body;
      expect(html).toContain(`href="${SEITE}/${id}/loeschen"`);
      expect(html).not.toContain(`action="${SEITE}/${id}/loeschen"`);
    });

    it('ohne Recht oder schon gelöscht: neutrale 404', async () => {
      const id = await rolleDirekt('Vertrieb', ['chat_nutzen']);
      expect((await seite('mitarbeiter', `${SEITE}/${id}/loeschen`)).statusCode).toBe(404);
      expect((await seite('betreuer', `${SEITE}/${id}/loeschen`)).statusCode).toBe(404);
      await senden('admin', `${SEITE}/${id}/loeschen`);
      expect((await seite('admin', `${SEITE}/${id}/loeschen`)).statusCode).toBe(404);
      expect((await senden('admin', `${SEITE}/${id}/loeschen`)).statusCode).toBe(404);
    });

    it('fragt bei einer Rolle mit fremden Rechten nicht nach, sondern sagt, warum: 422', async () => {
      await vergeben(ids.mitarbeiter, await rolleDirekt('Rollenpflege', ['rollen_verwalten']));
      const id = await rolleDirekt('Benutzerpflege', ['benutzer_bearbeiten']);
      const antwort = await seite('mitarbeiter', `${SEITE}/${id}/loeschen`);
      expect(antwort.statusCode).toBe(422);
      expect(antwort.body).toContain('weder ändern noch löschen');
      expect(antwort.body).not.toContain(`${SEITE}/${id}/loeschen"`);
    });

    it('zeigt einen Namen mit HTML als Text', async () => {
      const id = await rolleDirekt('<script>x</script>', ['chat_nutzen']);
      const html = (await seite('admin', `${SEITE}/${id}/loeschen`)).body;
      expect(html).toContain('&lt;script&gt;x&lt;/script&gt;');
      expect(html).not.toContain('<script>x');
    });
  });

  const vergebenAn = (wer: Wer, ziel: string, rolle: number | string, kopf: Record<string, string> = HERKUNFT) => senden(wer, `/benutzer/${ziel}/rollen/vergeben`, { rolle: String(rolle) }, kopf);

  describe('Vergeben und Entziehen am Konto', () => {
    const vergeben = vergebenAn;

    it('vergibt und entzieht eine Rolle, zeigt sie auf der Seite des Kontos und protokolliert beides', async () => {
      const id = await rolleDirekt('Vertrieb', ['chat_nutzen']);
      const marke = await protokollMarke(pool);

      expect((await vergeben('admin', 'ziel-mitarbeiter', id)).statusCode).toBe(303);
      expect((await kontoRollenLesen(pool, 'ziel-mitarbeiter')).map((rolle) => rolle.name)).toEqual(['Vertrieb']);
      const konto = await seite('admin', '/benutzer/ziel-mitarbeiter');
      expect(konto.body).toContain('Eigene Rollen');
      expect(konto.body).toContain('/benutzer/ziel-mitarbeiter/rollen/entziehen');

      expect((await senden('admin', '/benutzer/ziel-mitarbeiter/rollen/entziehen', { rolle: String(id) })).statusCode).toBe(303);
      expect(await kontoRollenLesen(pool, 'ziel-mitarbeiter')).toEqual([]);
      const arten = (await protokollSeit(pool, marke)).map((zeile) => zeile.art).filter((art) => art.startsWith('eigene_rolle_'));
      expect(arten).toEqual(['eigene_rolle_vergeben', 'eigene_rolle_entzogen']);
    });

    it('lehnt eine Rolle mit einem Modul ab, das der Handelnde nicht sieht: 422, keine Zeile (Review Focus 1)', async () => {
      // Die Vertretung sieht das Fachmodul ohne Freigabe des Kunden nicht (COPI-134).
      await vertretungErteilen();
      const modulRolle = await rolleDirekt('Akquise', [], ['akquise']);
      const modulRecht = await rolleDirekt('Akquise lesen', ['akquise.lesen']);

      expect((await vergeben('betreuer', 'ziel-mitarbeiter', modulRolle)).statusCode).toBe(422);
      expect((await vergeben('betreuer', 'ziel-mitarbeiter', modulRecht)).statusCode).toBe(422);
      expect((await vergeben('admin', 'ziel-mitarbeiter', 999_999)).statusCode).toBe(422);
      expect((await vergeben('admin', 'ziel-mitarbeiter', 'abc')).statusCode).toBe(422);
      expect(await anzahl('konto_eigene_rolle')).toBe(0);
    });

    it('bietet eine solche Rolle auf der Seite des Kontos gar nicht erst an', async () => {
      await vertretungErteilen();
      await rolleDirekt('Verborgen', [], ['akquise']);
      await rolleDirekt('Vertrieb', ['chat_nutzen']);

      const html = (await seite('betreuer', '/benutzer/ziel-mitarbeiter')).body;
      expect(html).toContain('Vertrieb');
      expect(html).not.toContain('Verborgen');
    });

    it('vergibt nie an einen Betreuer, an sich selbst oder ohne Herkunft und frische Anmeldung', async () => {
      const id = await rolleDirekt('Vertrieb', ['chat_nutzen']);

      expect((await vergeben('admin', ids.betreuer, id)).statusCode).toBe(404);
      expect((await vergeben('admin', ids.admin, id)).statusCode).toBe(404);
      expect((await vergeben('mitarbeiter', 'ziel-mitarbeiter', id)).statusCode).toBe(404);
      expect((await vergeben('admin', 'ziel-mitarbeiter', id, {})).statusCode).toBe(403);
      await pool.query(`UPDATE cockpit.session SET "createdAt" = now() - interval '1 hour'`);
      expect((await vergeben('admin', 'ziel-mitarbeiter', id)).statusCode).toBe(403);
      expect(await anzahl('konto_eigene_rolle')).toBe(0);
    });
  });

  describe('die Zugang-Schicht', () => {
    async function rolleMitModul(wer: Wer = 'mitarbeiter', rechte: string[] = ['chat_nutzen']) {
      const id = await rolleDirekt('Vertrieb', rechte, ['akquise']);
      await pool.query(`INSERT INTO cockpit.konto_eigene_rolle (benutzer_id, rolle_id, vergeben_von) VALUES ($1, $2, $3)`, [ids[wer], id, ids.admin]);
      return id;
    }

    it('zeigt einem Mitarbeiter mit der Rolle das Modul in Navigation, Widget-Katalog und Modulseite', async () => {
      expect((await seite('mitarbeiter', '/module/akquise')).statusCode).toBe(404);
      expect((await seite('mitarbeiter', '/widget/akquise.liste')).statusCode).toBe(404);
      expect((await seite('mitarbeiter', '/')).body).not.toContain('href="/module/akquise"');

      await rolleMitModul();

      expect((await seite('mitarbeiter', '/module/akquise')).statusCode).toBe(200);
      expect((await seite('mitarbeiter', '/widget/akquise.liste')).statusCode).toBe(200);
      expect((await seite('mitarbeiter', '/')).body).toContain('href="/module/akquise"');
    });

    it('verliert der Mitarbeiter mit dem Entzug oder dem Löschen der Rolle wieder', async () => {
      const id = await rolleMitModul();
      await pool.query(`UPDATE cockpit.konto_eigene_rolle SET entzogen_am = now(), entzogen_von = $1`, [ids.admin]);
      expect((await seite('mitarbeiter', '/module/akquise')).statusCode).toBe(404);

      await pool.query(`INSERT INTO cockpit.konto_eigene_rolle (benutzer_id, rolle_id, vergeben_von) VALUES ($1, $2, $3)`, [ids.mitarbeiter, id, ids.admin]);
      expect((await seite('mitarbeiter', '/module/akquise')).statusCode).toBe(200);
      await pool.query(`UPDATE cockpit.eigene_rolle SET geloescht_am = now(), geloescht_von = $1`, [ids.admin]);
      expect((await seite('mitarbeiter', '/module/akquise')).statusCode).toBe(404);
    });

    it('gibt die Rechte der Rolle: mit benutzer_sehen sieht der Mitarbeiter die Benutzerliste, sonst 404', async () => {
      expect((await seite('mitarbeiter', '/benutzer')).statusCode).toBe(404);
      await rolleMitModul('mitarbeiter', ['benutzer_sehen']);
      expect((await seite('mitarbeiter', '/benutzer')).statusCode).toBe(200);
    });

    it('gibt rohbefunde_sehen nie, auch wenn eine Rolle es an den Prüfungen vorbei enthält', async () => {
      await rolleMitModul('mitarbeiter', ['rohbefunde_sehen', 'chat_nutzen']);
      const schicht = zugangLesenMitEigenenRollen(
        () => Promise.resolve({ angemeldet: true, rolle: 'betrieb_mitarbeiter', zweiterFaktorAktiv: true, benutzerId: ids.mitarbeiter }),
        pool,
      );

      const zugang = await schicht({} as never);

      expect(zugang.rechte?.has('chat_nutzen')).toBe(true);
      expect(zugang.rechte?.has('rohbefunde_sehen')).toBe(false);
      expect(zugang.eigeneModule?.has('akquise')).toBe(true);
    });

    it('erweitert die ankommenden Rechte, statt sie neu zu rechnen', async () => {
      await rolleMitModul();
      const schicht = zugangLesenMitEigenenRollen(
        () => Promise.resolve({ angemeldet: true, rolle: 'betrieb_mitarbeiter', zweiterFaktorAktiv: true, benutzerId: ids.mitarbeiter, rechte: new Set(['technik_sehen' as const]), eigeneModule: new Set(['frueher']) }),
        pool,
      );

      const zugang = await schicht({} as never);

      expect([...(zugang.rechte ?? [])].sort()).toEqual(['chat_nutzen', 'technik_sehen']);
      expect([...(zugang.eigeneModule ?? [])].sort()).toEqual(['akquise', 'frueher']);
    });

    it('bietet im Widget-Katalog des eigenen Dashboards das Widget der Rolle an, ohne Rolle nicht', async () => {
      const dashboard = (await pool.query<{ id: string }>(`INSERT INTO cockpit.dashboard (titel, besitzer_id, erstellt_von) VALUES ('Mein', $1, $1) RETURNING id`, [ids.mitarbeiter])).rows[0]?.id;
      const url = `/dashboard/${dashboard}/bearbeiten`;

      expect((await seite('mitarbeiter', url)).body).not.toContain('akquise.liste');
      await rolleMitModul();
      const mit = await seite('mitarbeiter', url);
      expect(mit.statusCode).toBe(200);
      expect(mit.body).toContain('akquise.liste');
      await pool.query('DELETE FROM cockpit.dashboard');
    });

    it('lässt die Datenbank keine Beförderung zum Betreuer zu, solange eine eigene Rolle offen ist', async () => {
      await rolleMitModul();

      await expect(pool.query(`UPDATE cockpit."user" SET rolle = 'betreuer' WHERE id = $1`, [ids.mitarbeiter])).rejects.toThrow('user_betreuer_ohne_eigene_rolle');
    });

    it('überspringt den Betreuer in der Schicht, selbst wenn eine Vergabe an ihm läge', async () => {
      const id = await rolleDirekt('Vertrieb', ['chat_nutzen'], ['akquise']);
      await pool.query('ALTER TABLE cockpit.konto_eigene_rolle DISABLE TRIGGER konto_eigene_rolle_kein_betreuer');
      try {
        await pool.query(`INSERT INTO cockpit.konto_eigene_rolle (benutzer_id, rolle_id, vergeben_von) VALUES ($1, $2, $3)`, [ids.betreuer, id, ids.admin]);
      } finally {
        await pool.query('ALTER TABLE cockpit.konto_eigene_rolle ENABLE TRIGGER konto_eigene_rolle_kein_betreuer');
      }

      expect((await seite('betreuer', '/module/akquise')).statusCode).toBe(404);
      const schicht = zugangLesenMitEigenenRollen(() => Promise.resolve({ angemeldet: true, rolle: 'betreuer', zweiterFaktorAktiv: true, benutzerId: ids.betreuer }), pool);
      expect((await schicht({} as never)).eigeneModule).toBeUndefined();
    });

    it('entzieht bei der Übergabe an den Betreuer die Rollen, und das Fachmodul bleibt ohne Freigabe verschlossen (Review Focus 2)', async () => {
      await rolleMitModul();
      const marke = await protokollMarke(pool);
      expect((await seite('mitarbeiter', '/module/akquise')).statusCode).toBe(200);

      await betreuerUebergeben(pool, { an: ids.mitarbeiter, akteur: ids.admin });
      try {
        expect(await kontoRollenLesen(pool, ids.mitarbeiter)).toEqual([]);
        const arten = (await protokollSeit(pool, marke)).map((zeile) => zeile.art);
        expect(arten).toEqual(['eigene_rolle_entzogen', 'betreuer_uebergeben']);
        expect((await seite('mitarbeiter', '/module/akquise')).statusCode).toBe(404);
        expect((await seite('mitarbeiter', '/widget/akquise.liste')).statusCode).toBe(404);
        expect((await seite('mitarbeiter', '/')).body).not.toContain('href="/module/akquise"');
      } finally {
        await betreuerUebergeben(pool, { an: ids.betreuer, akteur: ids.admin });
      }
    });
  });
});
