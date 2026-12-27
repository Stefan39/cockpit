/**
 * Verwaltung › System › Kanäle und „Mein Konto › Benachrichtigungen“ (COPI-259, E7/E8) mit echten Sitzungen gegen die echte
 * Datenbank: Kanäle anlegen (Geheimnis nie wieder sichtbar), testen, entfernen, Regeln als Tabelle und die persönlichen Wege.
 *
 * Läuft nur mit `TEST_DATABASE_URL`. Niemals gegen eine Kundendatenbank laufen lassen.
 */
import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Recht } from '../src/auth/berechtigung.js';
import { erzeugeAuth, type CockpitAuth } from '../src/auth/konfiguration.js';
import { vapidErzeugen } from '../src/chat/push.js';
import type { Senden } from '../src/ereignisse/kanaele.js';
import { tresorAusUmgebung } from '../src/geheimnisse/tresor.js';
import type { Mailversand, Nachricht } from '../src/mail/versand.js';
import { buildApp } from '../src/server/app.js';
import { wegeAbschnitt } from '../src/server/routes/konto-wege.js';
import { betreuerZugriffeAbraeumen, ereignisseAbraeumen, FORMULAR_KOPF,navModulEinfuegen, formular, kanaeleAbraeumen, kontenLoeschen, kontoEinrichten, protokollMarke, protokollSeit } from './hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

const PASSWORT = 'ein-ausreichend-langes-passwort';
const BASIS_URL = 'http://localhost:3000';
const HERKUNFT = { host: 'localhost:3000', origin: BASIS_URL };
const SEITE = '/verwaltung/system/kanaele';
const WEBHOOK = 'https://hooks.slack.com/services/T000/B000/SEHRGEHEIMESTOKEN';
const TOKEN = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw';
const UPDATE = 'kern.update-verfuegbar';
const PAAR = vapidErzeugen();

type Wer = 'admin' | 'betreuer' | 'mitarbeiter';

describe.skipIf(!testDatenbankUrl)('Kanäle, Regeln und persönliche Wege (echte Datenbank)', () => {
  let pool: pg.Pool;
  let auth: CockpitAuth;
  let app: FastifyInstance;
  let ohneSchluessel: FastifyInstance;
  let einrichtung: FastifyInstance;
  const cookies: Record<Wer, string> = { admin: '', betreuer: '', mitarbeiter: '' };
  const ids: Record<Wer, string> = { admin: '', betreuer: '', mitarbeiter: '' };
  const gesendet: Nachricht[] = [];
  const aufrufe: string[] = [];
  let antwort: () => Response = () => new Response('ok');

  const versand: Mailversand = { senden: (nachricht) => (gesendet.push(nachricht), Promise.resolve()) };
  const senden: Senden = (url) => {
    aufrufe.push(url);
    return Promise.resolve(antwort());
  };
  const tresor = tresorAusUmgebung(randomBytes(32).toString('base64'));

  const seite = (wer: Wer, url: string, instanz = app) => instanz.inject({ method: 'GET', url, headers: { cookie: cookies[wer] } });
  const posten = (wer: Wer, url: string, felder: Record<string, string | string[]> = {}, kopf: Record<string, string> = HERKUNFT, instanz = app) =>
    instanz.inject({ method: 'POST', url, headers: { ...FORMULAR_KOPF, ...kopf, cookie: cookies[wer] }, payload: formular(felder) });
  const anzahl = async (tabelle: string) => (await pool.query(`SELECT 1 FROM cockpit.${tabelle}`)).rowCount;
  const kanalId = async (name: string) => Number((await pool.query<{ id: string }>('SELECT id FROM cockpit.ereignis_kanal WHERE name = $1', [name])).rows[0]?.id);
  const mailKanal = (name = 'Postfach') => posten('admin', SEITE, { art: 'mail', name, ziel: 'team@example.org' });

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: testDatenbankUrl });
    await kontenLoeschen(pool);
    auth = erzeugeAuth({ databaseUrl: testDatenbankUrl ?? '', basisUrl: BASIS_URL, secret: 'test-geheimnis-mit-mehr-als-32-zeichen-laenge', pool });
    const mitSchluessel = { auth, pool, basisUrl: BASIS_URL, versand, senden, push: { oeffentlich: PAAR.oeffentlich, privat: PAAR.privat, kontakt: 'mailto:cockpit@localhost' }, ...(tresor ? { tresor } : {}) };
    app = buildApp({ nodeEnv: 'test' }, mitSchluessel);
    ohneSchluessel = buildApp({ nodeEnv: 'test' }, { auth, pool, basisUrl: BASIS_URL, versand, senden });
    einrichtung = buildApp({ nodeEnv: 'test' }, { auth, pool, basisUrl: BASIS_URL });
    await Promise.all([app.ready(), ohneSchluessel.ready()]);
    const rollen: Record<Wer, string> = { admin: 'betriebs_admin', betreuer: 'betreuer', mitarbeiter: 'betrieb_mitarbeiter' };
    for (const wer of Object.keys(cookies) as Wer[]) {
      const konto = await kontoEinrichten(einrichtung, auth, { email: `${wer}@example.org`, passwort: PASSWORT, name: wer, mitZweitemFaktor: true });
      cookies[wer] = konto.cookie;
      ids[wer] = konto.id;
      await pool.query('UPDATE cockpit."user" SET rolle = $2 WHERE id = $1', [konto.id, rollen[wer]]);
    }
  }, 90_000);

  beforeEach(async () => {
    gesendet.length = 0;
    aufrufe.length = 0;
    antwort = () => new Response('ok');
    await ereignisseAbraeumen(pool);
    await kanaeleAbraeumen(pool);
  });

  afterAll(async () => {
    await Promise.all([app.close(), ohneSchluessel.close(), einrichtung.close()]);
    await kanaeleAbraeumen(pool);
    await kontenLoeschen(pool);
    await pool.end();
  });

  describe('Kanäle', () => {
    it('Betriebs-Admin und Betreuer sehen die Seite, ein Mitarbeiter bekommt überall die neutrale 404', async () => {
      expect((await seite('admin', SEITE)).statusCode).toBe(200);
      expect((await seite('betreuer', SEITE)).statusCode).toBe(200);
      expect((await seite('mitarbeiter', SEITE)).statusCode).toBe(404);
      for (const url of [SEITE, `${SEITE}/testmail`, `${SEITE}/1/test`, `${SEITE}/1/entfernen`, `${SEITE}/regeln`]) {
        expect((await posten('mitarbeiter', url, { art: 'mail', name: 'X', ziel: 'x@example.org' })).statusCode, url).toBe(404);
      }
      expect(await anzahl('ereignis_kanal')).toBe(0);
    });

    it('verlangt für jedes Schreiben die Herkunft', async () => {
      const antwortOhne = await posten('admin', SEITE, { art: 'mail', name: 'X', ziel: 'x@example.org' }, {});
      expect(antwortOhne.statusCode).toBe(403);
      expect(await anzahl('ereignis_kanal')).toBe(0);
    });

    it('legt einen Mail-Kanal an, zeigt ihn mit Adresse und protokolliert es', async () => {
      const marke = await protokollMarke(pool);
      const ergebnis = await mailKanal();
      expect(ergebnis.statusCode).toBe(303);
      expect(ergebnis.headers.location).toBe(`${SEITE}?hinweis=angelegt`);
      const html = (await seite('admin', SEITE)).body;
      expect(html).toContain('Postfach');
      expect(html).toContain('team@example.org');
      const zeilen = await protokollSeit(pool, marke);
      expect(zeilen.filter((z) => z.art === 'kanal_angelegt').map((z) => [z.akteur, z.einzelheiten.kanal_id, z.einzelheiten.weg])).toEqual([[ids.admin, await kanalId('Postfach'), 'mail']]);
    });

    it('legt Slack und Telegram mit Geheimnis an: verschlüsselt gespeichert, nie wieder angezeigt, das Feld bleibt leer', async () => {
      const slack = await posten('admin', SEITE, { art: 'slack', name: 'Team-Slack', geheimnis: WEBHOOK });
      const telegram = await posten('admin', SEITE, { art: 'telegram', name: 'Bot', ziel: '-1001234567890', geheimnis: TOKEN });
      expect([slack.statusCode, telegram.statusCode]).toEqual([303, 303]);
      const html = (await seite('admin', SEITE)).body;
      expect(html).toContain('Team-Slack');
      expect(html).toContain('hinterlegt');
      expect(html).toContain('-1001234567890');
      for (const geheim of [WEBHOOK, TOKEN, 'SEHRGEHEIMESTOKEN', 'hooks.slack.com']) {
        expect(html).not.toContain(geheim);
      }
      expect(html).toMatch(/name="geheimnis"[^>]*type="password"|type="password"[^>]*name="geheimnis"/);
      expect(html).not.toMatch(/name="geheimnis"[^>]*value="/);
      const roh = (await pool.query<{ geheimnis: Buffer }>('SELECT geheimnis FROM cockpit.ereignis_kanal ORDER BY id')).rows;
      expect(roh).toHaveLength(2);
      expect(roh.map((z) => z.geheimnis.toString('latin1')).join('')).not.toContain('SEHRGEHEIMESTOKEN');
      expect(roh.map((z) => z.geheimnis.toString('latin1')).join('')).not.toContain('AAHdqTcvCH1v');
      expect(tresor?.entschluesseln(roh[0]?.geheimnis ?? Buffer.alloc(0))).toBe(WEBHOOK);
    });

    it('ohne COCKPIT_SCHLUESSEL sind Slack und Telegram ausgegraut, mit Erklärung, und nicht anlegbar; Mail geht', async () => {
      const html = (await seite('admin', SEITE, ohneSchluessel)).body;
      expect(html).toMatch(/<option value="slack"[^>]*disabled/);
      expect(html).toMatch(/<option value="telegram"[^>]*disabled/);
      expect(html).toContain('COCKPIT_SCHLUESSEL');
      const slack = await posten('admin', SEITE, { art: 'slack', name: 'X', geheimnis: WEBHOOK }, HERKUNFT, ohneSchluessel);
      expect(slack.statusCode).toBe(422);
      expect(slack.body).not.toContain(WEBHOOK);
      expect(await anzahl('ereignis_kanal')).toBe(0);
      expect((await posten('admin', SEITE, { art: 'mail', name: 'Postfach', ziel: 'team@example.org' }, HERKUNFT, ohneSchluessel)).statusCode).toBe(303);
    });

    it('weist ungültige Eingaben mit 422 ab, schreibt nichts und zeigt das Geheimnis nicht wieder', async () => {
      const faelle: Record<string, string>[] = [
        { art: 'mail', name: 'X', ziel: 'keine-adresse' },
        { art: 'mail', name: '', ziel: 'x@example.org' },
        { art: 'mail', name: 'x'.repeat(61), ziel: 'x@example.org' },
        { art: 'mail', name: 'X', ziel: `${'a'.repeat(250)}@example.org` },
        { art: 'slack', name: 'X', geheimnis: 'https://intern.example.org/hook' },
        { art: 'slack', name: 'X', geheimnis: '' },
        { art: 'telegram', name: 'X', ziel: 'abc', geheimnis: TOKEN },
        { art: 'telegram', name: 'X', ziel: '-100123', geheimnis: 'kein-token' },
        { art: 'fax', name: 'X', ziel: '1' },
      ];
      for (const felder of faelle) {
        const ergebnis = await posten('admin', SEITE, felder);
        expect(ergebnis.statusCode, JSON.stringify(felder)).toBe(422);
        expect(ergebnis.body).not.toContain(felder['geheimnis'] || 'wird-nicht-gefunden-xyz');
      }
      expect(await anzahl('ereignis_kanal')).toBe(0);
    });

    it('testet einen Kanal mit einer festen Nachricht und meldet nur Art und Status des Fehlers', async () => {
      await posten('admin', SEITE, { art: 'slack', name: 'Team', geheimnis: WEBHOOK });
      const id = await kanalId('Team');
      const gut = await posten('admin', `${SEITE}/${id}/test`);
      expect(gut.statusCode).toBe(303);
      expect(gut.headers.location).toBe(`${SEITE}?test=ok#kanaele-titel`);
      expect(aufrufe).toEqual([WEBHOOK]);

      antwort = () => new Response(`kaputt ${WEBHOOK}`, { status: 404 });
      const schlecht = await posten('admin', `${SEITE}/${id}/test`);
      expect(schlecht.headers.location).toBe(`${SEITE}?test=slack-404#kanaele-titel`);
      const html = (await seite('admin', String(schlecht.headers.location))).body;
      expect(html).toContain('slack-404');
      expect(html).not.toContain('SEHRGEHEIMESTOKEN');
    });

    it('die Testmail geht an die eigene Adresse; ohne Mailversand gibt es sie nicht', async () => {
      const ergebnis = await posten('admin', `${SEITE}/testmail`);
      expect(ergebnis.statusCode).toBe(303);
      expect(ergebnis.headers.location).toContain('test=mail-ok');
      expect(gesendet.map((m) => m.an)).toEqual(['admin@example.org']);
      const ohne = buildApp({ nodeEnv: 'test' }, { auth, pool, basisUrl: BASIS_URL });
      try {
        const html = (await seite('admin', SEITE, ohne)).body;
        expect(html).toContain('nicht eingerichtet');
        expect((await posten('admin', `${SEITE}/testmail`, {}, HERKUNFT, ohne)).headers.location).toContain('test=mail-aus');
      } finally {
        await ohne.close();
      }
    });

    it('entfernt einen Kanal (nur markiert), protokolliert es und lässt ihn nicht mehr zu', async () => {
      await mailKanal();
      const id = await kanalId('Postfach');
      const marke = await protokollMarke(pool);
      expect((await posten('admin', `${SEITE}/${id}/entfernen`)).statusCode).toBe(303);
      expect((await seite('admin', SEITE)).body).not.toContain('team@example.org');
      expect(await anzahl('ereignis_kanal')).toBe(1);
      expect((await protokollSeit(pool, marke)).filter((z) => z.art === 'kanal_entfernt').map((z) => [z.akteur, z.einzelheiten.kanal_id])).toEqual([[ids.admin, id]]);
      expect((await posten('admin', `${SEITE}/${id}/test`)).statusCode).toBe(404);
      expect((await posten('admin', `${SEITE}/${id}/entfernen`)).statusCode).toBe(404);
    });

    it('fragt vor dem Entfernen nach: GET zeigt Name und Folge und ändert nichts', async () => {
      await mailKanal();
      const id = await kanalId('Postfach');

      const antwort = await seite('admin', `${SEITE}/${id}/entfernen`);

      expect(antwort.statusCode).toBe(200);
      expect(antwort.headers['cache-control']).toBe('no-store');
      expect(antwort.body).toContain('Kanal „Postfach“ entfernen?');
      expect(antwort.body).toContain('Er bekommt keine Meldungen mehr, auch seine Regeln entfallen.');
      expect(antwort.body).not.toContain('Ein hinterlegtes Geheimnis');
      expect(antwort.body).toContain(`<form method="post" action="${SEITE}/${id}/entfernen"`);
      expect(antwort.body).toContain(`<a href="${SEITE}" class="knopf knopf-sekundaer">Abbrechen</a>`);
      expect((await pool.query('SELECT 1 FROM cockpit.ereignis_kanal WHERE geloescht_am IS NULL')).rowCount).toBe(1);
      const liste = (await seite('admin', SEITE)).body;
      expect(liste).toContain(`href="${SEITE}/${id}/entfernen"`);
      expect(liste).not.toContain(`action="${SEITE}/${id}/entfernen"`);
    });

    it('nennt in der Rückfrage das Geheimnis nur bei einem Kanal, der eines hat', async () => {
      await posten('admin', SEITE, { art: 'slack', name: 'Team-Slack', geheimnis: WEBHOOK });

      const html = (await seite('admin', `${SEITE}/${await kanalId('Team-Slack')}/entfernen`)).body;

      expect(html).toContain('Ein hinterlegtes Geheimnis lässt sich danach nicht mehr verwenden');
      expect(html).not.toContain('SEHRGEHEIMESTOKEN');
    });

    it('fragt nicht nach ohne Recht, bei unbekanntem oder schon entferntem Kanal: neutrale 404', async () => {
      await mailKanal();
      const id = await kanalId('Postfach');
      expect((await seite('mitarbeiter', `${SEITE}/${id}/entfernen`)).statusCode).toBe(404);
      expect((await seite('admin', `${SEITE}/999999/entfernen`)).statusCode).toBe(404);
      expect((await seite('admin', `${SEITE}/abc/entfernen`)).statusCode).toBe(404);
      await posten('admin', `${SEITE}/${id}/entfernen`);
      expect((await seite('admin', `${SEITE}/${id}/entfernen`)).statusCode).toBe(404);
    });

    it('schreibt beim bloßen Ansehen nichts', async () => {
      await mailKanal();
      const vorher = [await anzahl('ereignis_kanal'), await anzahl('ereignis_regel'), await anzahl('konto_weg'), await anzahl('protokoll')];
      await seite('admin', SEITE);
      await seite('admin', '/konto');
      expect([await anzahl('ereignis_kanal'), await anzahl('ereignis_regel'), await anzahl('konto_weg'), await anzahl('protokoll')]).toEqual(vorher);
    });
  });

  describe('Regeln', () => {
    it('zeigt die Ereignisarten mal Kanäle als Tabelle mit Kontrollkästchen', async () => {
      expect((await seite('admin', SEITE)).body).toContain('Legen Sie zuerst');
      await mailKanal();
      const id = await kanalId('Postfach');
      const html = (await seite('admin', SEITE)).body;
      expect(html).toContain('Update verfügbar');
      expect(html).toContain('Neue Anmeldung');
      expect(html).toContain(`name="regel" value="${UPDATE}|${id}"`);
      expect(html).not.toMatch(new RegExp(`value="${UPDATE}\\|${String(id)}"[^>]*checked`));
    });

    it('speichert die Auswahl: neue Zeilen für Änderungen, nichts für Unverändertes, und protokolliert sie', async () => {
      await mailKanal();
      const id = await kanalId('Postfach');
      const marke = await protokollMarke(pool);
      expect((await posten('admin', `${SEITE}/regeln`, { regel: [`${UPDATE}|${id}`, `kern.freigabe-offen|${id}`] })).statusCode).toBe(303);
      expect(await anzahl('ereignis_regel')).toBe(2);
      expect((await seite('admin', SEITE)).body).toMatch(new RegExp(`value="${UPDATE}\\|${String(id)}"[^>]*checked`));

      await posten('admin', `${SEITE}/regeln`, { regel: [`${UPDATE}|${id}`] });
      expect(await anzahl('ereignis_regel')).toBe(3);
      const jetzt = (await pool.query<{ schluessel: string; aktiv: boolean }>('SELECT schluessel, aktiv FROM cockpit.ereignis_regel ORDER BY id DESC LIMIT 1')).rows[0];
      expect(jetzt).toEqual({ schluessel: 'kern.freigabe-offen', aktiv: false });
      await posten('admin', `${SEITE}/regeln`, { regel: [`${UPDATE}|${id}`] });
      expect(await anzahl('ereignis_regel')).toBe(3);
      expect((await protokollSeit(pool, marke)).filter((z) => z.art === 'regel_geaendert')).toHaveLength(3);
    });

    it('lehnt eine unbekannte Ereignisart, einen unbekannten oder entfernten Kanal ab und ändert nichts', async () => {
      await mailKanal();
      const id = await kanalId('Postfach');
      for (const wert of [`gibt.es-nicht|${id}`, `${UPDATE}|99999`, `${UPDATE}|abc`, 'ohne-trenner', `${UPDATE}|${id}|x`]) {
        expect((await posten('admin', `${SEITE}/regeln`, { regel: [`${UPDATE}|${id}`, wert] })).statusCode, wert).toBe(422);
      }
      expect(await anzahl('ereignis_regel')).toBe(0);
      await posten('admin', `${SEITE}/${id}/entfernen`);
      expect((await posten('admin', `${SEITE}/regeln`, { regel: [`${UPDATE}|${id}`] })).statusCode).toBe(422);
    });
  });

  describe('Fachmodule ohne Freigabe (COPI-134)', () => {
    const MODUL_EREIGNIS = 'lager.ausfall';

    beforeEach(async () => {
      await pool.query('DELETE FROM cockpit.modul');
      await betreuerZugriffeAbraeumen(pool);
      await navModulEinfuegen(pool, 'lager', 'fach', 'betriebs_admin,betreuer', 'fachlich', true, false, { ereignisse: [{ kennung: 'ausfall', name: 'Lagerausfall', schwere: 'stoerung' }] });
    });

    afterAll(async () => {
      await pool.query('DELETE FROM cockpit.modul');
      await betreuerZugriffeAbraeumen(pool);
    });

    it('der Betreuer sieht Ereignisse eines nicht freigegebenen Moduls nicht und kann dafür keine Regel setzen; die Regel des Admins bleibt', async () => {
      await mailKanal();
      const id = await kanalId('Postfach');
      expect((await seite('admin', SEITE)).body).toContain('Lagerausfall');
      expect((await seite('betreuer', SEITE)).body).not.toContain('Lagerausfall');
      await posten('admin', `${SEITE}/regeln`, { regel: [`${MODUL_EREIGNIS}|${id}`] });
      expect(await anzahl('ereignis_regel')).toBe(1);

      expect((await posten('betreuer', `${SEITE}/regeln`, { regel: [`${MODUL_EREIGNIS}|${id}`] })).statusCode).toBe(422);
      expect((await posten('betreuer', `${SEITE}/regeln`, { regel: [`${UPDATE}|${id}`] })).statusCode).toBe(303);
      const modul = (await pool.query<{ aktiv: boolean }>('SELECT aktiv FROM cockpit.ereignis_regel WHERE schluessel = $1 ORDER BY id DESC LIMIT 1', [MODUL_EREIGNIS])).rows;
      expect(modul).toEqual([{ aktiv: true }]);
      expect(await anzahl('ereignis_regel')).toBe(2);
    });
  });

  describe('Ereignisse mit gleichem Namen aus zwei Modulen (COPI-280)', () => {
    const neu = { ereignisse: [{ kennung: 'neu', name: 'Neuer Eintrag', schwere: 'info' }] };

    beforeEach(async () => {
      await pool.query('DELETE FROM cockpit.modul');
      for (const kennung of ['lager', 'akten']) {
        await navModulEinfuegen(pool, kennung, 'fach', 'betriebs_admin', 'fachlich', true, false, neu);
      }
    });

    afterAll(async () => {
      await pool.query('DELETE FROM cockpit.modul');
    });

    it('Kanalregeln und „Meldungen an Sie“ nennen das Modul, auch für Screenreader; Kern-Ereignisse bleiben ohne Zusatz', async () => {
      await mailKanal();
      const regeln = (await seite('admin', SEITE)).body;
      const konto = (await seite('admin', '/konto')).body;
      for (const modul of ['lager', 'akten']) {
        expect(regeln).toContain(`>${modul}: Neuer Eintrag</th>`);
        expect(regeln).toContain(`>${modul}: Neuer Eintrag an Postfach</label>`);
        expect(konto).toContain(`>${modul}: Neuer Eintrag</th>`);
        expect(konto).toContain(`>Mail an mich: ${modul}: Neuer Eintrag</label>`);
        expect(konto).toContain(`>Push: ${modul}: Neuer Eintrag</label>`);
      }
      for (const html of [regeln, konto]) {
        expect(html).toContain('>Neue Anmeldung</th>');
      }
    });
  });

  describe('Mein Konto › Benachrichtigungen', () => {
    const zeilen = (wer: Wer) => pool.query<{ schluessel: string; weg: string; aktiv: boolean }>('SELECT schluessel, weg, aktiv FROM cockpit.konto_weg WHERE benutzer_id = $1 ORDER BY id', [ids[wer]]).then((e) => e.rows);

    it('zeigt je sichtbarem Ereignis „Mail an mich“ und „Push“; ein Mitarbeiter sieht das Update-Ereignis nicht', async () => {
      const admin = (await seite('admin', '/konto')).body;
      const betreuer = (await seite('betreuer', '/konto')).body;
      const mitarbeiter = (await seite('mitarbeiter', '/konto')).body;
      expect(betreuer).toContain('name="weg" value="kern.update-verfuegbar|mail"');
      expect(betreuer).toContain('name="weg" value="kern.update-verfuegbar|push"');
      expect(admin).not.toContain('kern.update-verfuegbar');
      expect(mitarbeiter).not.toContain('kern.update-verfuegbar');
      expect(mitarbeiter).toContain('Neue Anmeldung');
      expect(mitarbeiter).not.toContain('Neuer Betreuer');
    });

    it('die Mail bei Sicherheitsereignissen ist fest und nicht abschaltbar, Push dafür schaltbar', async () => {
      const html = (await seite('mitarbeiter', '/konto')).body;
      expect(html).not.toContain('value="kern.anmeldung-neu|mail"');
      expect(html).toContain('value="kern.anmeldung-neu|push"');
      expect(html).toContain('immer');
      expect((await posten('mitarbeiter', '/konto/wege', { weg: ['kern.anmeldung-neu|mail'] })).statusCode).toBe(422);
      expect(await zeilen('mitarbeiter')).toEqual([]);
    });

    it('speichert die Wahl als neue Zeilen und zeigt sie wieder; unverändert schreibt nichts', async () => {
      expect((await posten('betreuer', '/konto/wege', { weg: [`${UPDATE}|mail`, 'kern.anmeldung-neu|push'] })).statusCode).toBe(303);
      expect(await zeilen('betreuer')).toEqual([
        { schluessel: UPDATE, weg: 'mail', aktiv: true },
        { schluessel: 'kern.anmeldung-neu', weg: 'push', aktiv: true },
      ]);
      const html = (await seite('betreuer', '/konto')).body;
      expect(html).toMatch(/value="kern\.update-verfuegbar\|mail"[^>]*checked/);
      expect(html).not.toMatch(/value="kern\.update-verfuegbar\|push"[^>]*checked/);
      await posten('betreuer', '/konto/wege', { weg: [`${UPDATE}|mail`, 'kern.anmeldung-neu|push'] });
      expect(await zeilen('betreuer')).toHaveLength(2);
      await posten('betreuer', '/konto/wege', { weg: ['kern.anmeldung-neu|push'] });
      expect((await zeilen('betreuer')).at(-1)).toEqual({ schluessel: UPDATE, weg: 'mail', aktiv: false });
    });

    it('lehnt ein Ereignis ab, das das Konto nicht sehen darf, ein unbekanntes und einen unbekannten Weg', async () => {
      for (const wert of [`${UPDATE}|mail`, `${UPDATE}|push`, 'gibt.es-nicht|mail', 'kern.anmeldung-neu|sms', 'kern.betreuer-neu|push', 'kaputt']) {
        expect((await posten('mitarbeiter', '/konto/wege', { weg: [wert] })).statusCode, wert).toBe(422);
      }
      expect(await zeilen('mitarbeiter')).toEqual([]);
    });

    it('ohne Push auf der Instanz gibt es den Push-Weg nicht: nicht angeboten, gefälscht 422', async () => {
      const ohnePush = buildApp({ nodeEnv: 'test' }, { auth, pool, basisUrl: BASIS_URL, versand, senden });
      try {
        const html = (await seite('betreuer', '/konto', ohnePush)).body;
        expect(html).toContain(`value="${UPDATE}|mail"`);
        expect(html).not.toContain('|push"');
        expect((await posten('betreuer', '/konto/wege', { weg: [`${UPDATE}|push`] }, HERKUNFT, ohnePush)).statusCode).toBe(422);
        expect(await zeilen('betreuer')).toEqual([]);
      } finally {
        await ohnePush.close();
      }
    });

    it('ohne Mailversand steht bei Sicherheitsereignissen nicht „immer“', async () => {
      const ohneMail = buildApp({ nodeEnv: 'test' }, { auth, pool, basisUrl: BASIS_URL });
      try {
        expect((await seite('mitarbeiter', '/konto', ohneMail)).body).not.toContain('immer');
      } finally {
        await ohneMail.close();
      }
    });

    it('nennt den Push-Schalter nur für ein Konto mit dem Recht chat_nutzen (COPI-280)', async () => {
      const zugang = { angemeldet: true, zweiterFaktorAktiv: true, rolle: 'betrieb_mitarbeiter', benutzerId: ids.mitarbeiter } as const;
      const schalter = async (rechte?: ReadonlySet<Recht>) => (await wegeAbschnitt(pool, { ...zugang, ...(rechte ? { rechte } : {}) }, { mail: true, push: true }, {}))?.pushSchalter;

      expect(await schalter()).toBe(true);
      expect(await schalter(new Set())).toBe(false);
    });

    it('verlangt die Herkunft', async () => {
      expect((await posten('betreuer', '/konto/wege', { weg: [`${UPDATE}|mail`] }, {})).statusCode).toBe(403);
      expect(await zeilen('betreuer')).toEqual([]);
    });
  });
});
