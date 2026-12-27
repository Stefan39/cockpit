/**
 * Fehlerseiten mit echten Sitzungen (COPI-280): abgewiesene Herkunft und gesperrte Ansicht als Seite, für `fetch` weiter JSON;
 * die neutrale 404 ist dieselbe, ob die Seite fehlt oder das Recht; in der Ansicht fehlt der Umschalter für hell und dunkel.
 *
 * Läuft nur mit `TEST_DATABASE_URL`. Niemals gegen eine Kundendatenbank laufen lassen.
 */
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { erzeugeAuth, type CockpitAuth } from '../src/auth/konfiguration.js';
import { VORSCHAU_COOKIE, vorschauCookieBauen, vorschauGeheimnisAbleiten } from '../src/auth/vorschau.js';
import { buildApp } from '../src/server/app.js';
import { dashboardsAbraeumen, FORMULAR_KOPF, formular, kontenLoeschen, kontoEinrichten } from './hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

const PASSWORT = 'ein-ausreichend-langes-passwort';
const BASIS_URL = 'http://localhost:3000';
const HERKUNFT = { host: 'localhost:3000', origin: BASIS_URL };
const FREMD = { host: 'localhost:3000', origin: 'https://fremd.example' };
const HTML = { accept: 'text/html,*/*;q=0.8' };
const GEHEIMNIS = 'test-geheimnis-mit-mehr-als-32-zeichen-laenge';
const TEXT_HERKUNFT = 'Die Anfrage wurde nicht ausgeführt. Laden Sie die Seite neu und versuchen Sie es noch einmal.';
const TEXT_VORSCHAU = 'In dieser Ansicht lässt sich nichts ändern.';

type Wer = 'admin' | 'mitarbeiter';

describe.skipIf(!testDatenbankUrl)('Fehlerseiten (echte Datenbank)', () => {
  let pool: pg.Pool;
  let app: FastifyInstance;
  const konten: Record<Wer, { id: string; cookie: string }> = { admin: { id: '', cookie: '' }, mitarbeiter: { id: '', cookie: '' } };

  const vorschauCookie = () => `${VORSCHAU_COOKIE}=${vorschauCookieBauen({ art: 'grundrolle', rolle: 'betrieb_mitarbeiter' }, konten.admin.id, vorschauGeheimnisAbleiten(GEHEIMNIS), new Date())}`;
  const holen = (wer: Wer, url: string, zusatz = '') => app.inject({ method: 'GET', url, headers: { ...HTML, cookie: `${konten[wer].cookie}${zusatz}` } });
  const senden = (wer: Wer, url: string, kopf: Record<string, string>, felder: Record<string, string> = {}, zusatz = '') =>
    app.inject({ method: 'POST', url, headers: { ...FORMULAR_KOPF, ...kopf, cookie: `${konten[wer].cookie}${zusatz}` }, payload: formular(felder) });

  async function aufraeumen(): Promise<void> {
    await pool.query('DELETE FROM cockpit.einladung');
    await dashboardsAbraeumen(pool);
    await kontenLoeschen(pool);
  }

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: testDatenbankUrl });
    await aufraeumen();
    const auth: CockpitAuth = erzeugeAuth({ databaseUrl: testDatenbankUrl ?? '', basisUrl: BASIS_URL, secret: GEHEIMNIS, pool });
    const einrichtung = buildApp({ nodeEnv: 'test' }, { auth, pool, basisUrl: BASIS_URL });
    try {
      for (const [wer, rolle] of [
        ['admin', 'betriebs_admin'],
        ['mitarbeiter', 'betrieb_mitarbeiter'],
      ] as const) {
        const konto = await kontoEinrichten(einrichtung, auth, { email: `${wer}@example.org`, passwort: PASSWORT, name: wer, mitZweitemFaktor: true });
        await pool.query('UPDATE cockpit."user" SET rolle = $2 WHERE id = $1', [konto.id, rolle]);
        konten[wer] = konto;
      }
    } finally {
      await einrichtung.close();
    }
    app = buildApp({ nodeEnv: 'test', authSecret: GEHEIMNIS }, { auth, pool, basisUrl: BASIS_URL });
    await app.ready();
  }, 90_000);

  afterAll(async () => {
    await app.close();
    await aufraeumen();
    await pool.end();
  });

  it.each([
    ['/darstellung', { darstellung: 'dunkel' }],
    ['/dashboard', { name: 'x' }],
    ['/anmelden', { email: 'admin@example.org', passwort: PASSWORT }],
    ['/posteingang/gelesen', {}],
    ['/sicherheit/bestaetigen/code', { code: '000000' }],
    ['/sicherheit/totp', { passwort: PASSWORT }],
  ])('%s aus fremder Herkunft: 403 als Seite', async (url, felder) => {
    const antwort = await senden('admin', url, { ...FREMD, ...HTML }, felder);

    expect(antwort.statusCode).toBe(403);
    expect(antwort.headers['content-type']).toContain('text/html');
    expect(antwort.body).toContain(TEXT_HERKUNFT);
    expect(antwort.body).not.toContain('Ansicht beenden');
  });

  it('antwortet Aufrufen ohne text/html weiter wie bisher', async () => {
    const darstellung = await senden('admin', '/darstellung', FREMD, { darstellung: 'dunkel' });
    expect([darstellung.statusCode, darstellung.json()]).toEqual([403, { fehler: 'herkunft' }]);

    const passkey = await senden('admin', '/anmelden/passkey-direkt/optionen', { ...FREMD, accept: '*/*' });
    expect([passkey.statusCode, passkey.json()]).toEqual([403, { fehler: 'ungültige Herkunft' }]);

    const sicherheit = await senden('admin', '/sicherheit/totp', FREMD, { passwort: PASSWORT });
    expect([sicherheit.statusCode, sicherheit.body]).toEqual([403, '']);
  });

  it('zeigt in der Ansicht bei jeder Änderung eine Seite mit „Ansicht beenden“, für fetch JSON', async () => {
    const vorschau = `; ${vorschauCookie()}`;

    const seite = await senden('admin', '/dashboard', { ...HERKUNFT, ...HTML }, { name: 'x' }, vorschau);
    expect(seite.statusCode).toBe(403);
    expect(seite.body).toContain(TEXT_VORSCHAU);
    expect(seite.body).toMatch(/<form method="post" action="\/vorschau\/beenden"[^>]*>[\s\S]*Ansicht beenden/);

    const fetch = await senden('admin', '/dashboard', { ...HERKUNFT, accept: '*/*' }, { name: 'x' }, vorschau);
    expect([fetch.statusCode, fetch.json()]).toEqual([403, { fehler: 'vorschau' }]);
  });

  it('lässt in der Ansicht den Umschalter für hell und dunkel weg: Leiste, Kopf und Mein Konto', async () => {
    for (const url of ['/', '/konto']) {
      expect((await holen('admin', url)).body).toContain('action="/darstellung"');
      const inAnsicht = await holen('admin', url, `; ${vorschauCookie()}`);
      expect(inAnsicht.statusCode).toBe(200);
      expect(inAnsicht.body).not.toContain('action="/darstellung"');
    }
  });

  it('antwortet mit derselben neutralen 404, ob die Seite fehlt oder das Recht, auch mit eigener Wahl der Darstellung', async () => {
    await senden('mitarbeiter', '/darstellung', HERKUNFT, { darstellung: 'dunkel' });

    const ohneRecht = await holen('mitarbeiter', '/verwaltung/system/rollen');
    const unbekannt = await holen('mitarbeiter', '/gibt-es-nicht');

    expect([ohneRecht.statusCode, unbekannt.statusCode]).toEqual([404, 404]);
    expect(unbekannt.body).toBe(ohneRecht.body);
    expect(unbekannt.body).toContain('data-theme="dunkel"');
    expect(unbekannt.headers['cache-control']).toBe(ohneRecht.headers['cache-control']);
  });
});
