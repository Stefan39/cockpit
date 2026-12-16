/**
 * Hell, Dunkel oder System je Instanz und Nutzer (COPI-259, Migration 0064) gegen eine echte PostgreSQL, mit der echten
 * Kette der Zugangsleser und echter Sitzung: die Wahl eines angemeldeten Nutzers gilt auch ohne Cookie und auf einem
 * anderen Gerät, der Standard der Instanz gilt für Nutzer ohne eigene Wahl, die Anmeldeseite nutzt weiter das Cookie.
 * Fragmente und Ereignisstrom (`ohneSeitenrahmen`) lesen die Wahl nicht.
 *
 * Läuft nur mit `TEST_DATABASE_URL`; räumt Konten und Wahlen ab. Niemals gegen eine Kundendatenbank laufen lassen.
 */
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { erzeugeAuth, type CockpitAuth } from '../src/auth/konfiguration.js';
import { buildApp } from '../src/server/app.js';
import { DARSTELLUNG_COOKIE } from '../src/server/darstellung.js';
import type * as Speicher from '../src/server/darstellung-speicher.js';
import { darstellungLesen } from '../src/server/darstellung-speicher.js';
import { dashboardsAbraeumen, kontenLoeschen, kontoEinrichten } from './hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

vi.mock('../src/server/darstellung-speicher.js', async (original) => {
  const echt = await original<typeof Speicher>();
  return { ...echt, darstellungLesen: vi.fn(echt.darstellungLesen) };
});

const BASIS_URL = 'http://localhost:3000';
const HERKUNFT = { host: 'localhost:3000', origin: 'http://localhost:3000' };
const FORMULAR = { 'content-type': 'application/x-www-form-urlencoded' };
const PASSWORT = 'ein-ausreichend-langes-passwort';
const INSTANZ_PFAD = '/verwaltung/system/erscheinungsbild/darstellung';

describe.skipIf(!testDatenbankUrl)('Darstellung je Instanz und Nutzer (echte Kette, echte Datenbank)', () => {
  let pool: pg.Pool;
  let app: FastifyInstance;
  let admin = { id: '', cookie: '' };
  let mitarbeiter = { id: '', cookie: '' };

  const holen = (url: string, cookie: string, zusatz = '') => app.inject({ method: 'GET', url, headers: { cookie: `${cookie}${zusatz}` } });
  const waehlen = (cookie: string, felder: Record<string, string>, kopf: Record<string, string> = HERKUNFT) =>
    app.inject({ method: 'POST', url: '/darstellung', headers: { ...FORMULAR, ...kopf, cookie }, payload: new URLSearchParams(felder).toString() });
  const standardSetzen = (cookie: string, modus: string, kopf: Record<string, string> = HERKUNFT) =>
    app.inject({ method: 'POST', url: INSTANZ_PFAD, headers: { ...FORMULAR, ...kopf, cookie }, payload: new URLSearchParams({ modus }).toString() });
  const thema = (body: string): string | undefined => /<html lang="de"(?: data-theme="(\w+)")?[^>]*>/.exec(body)?.[1];
  const wurzel = (body: string): string => /<html [^>]*>/.exec(body)?.[0] ?? '';

  async function aufraeumen(): Promise<void> {
    await pool.query('DELETE FROM cockpit.einladung');
    await dashboardsAbraeumen(pool);
    await kontenLoeschen(pool);
  }

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: testDatenbankUrl });
    await aufraeumen();
    const auth: CockpitAuth = erzeugeAuth({ databaseUrl: testDatenbankUrl ?? '', basisUrl: BASIS_URL, secret: 'test-geheimnis-mit-mehr-als-32-zeichen-laenge', pool });
    const einrichtung = buildApp({ nodeEnv: 'test' }, { auth, pool, basisUrl: BASIS_URL });
    try {
      for (const [wer, rolle] of [
        ['admin', 'betriebs_admin'],
        ['mitarbeiter', 'betrieb_mitarbeiter'],
      ] as const) {
        const konto = await kontoEinrichten(einrichtung, auth, { email: `${wer}@example.org`, passwort: PASSWORT, name: wer, mitZweitemFaktor: true });
        await pool.query('UPDATE cockpit."user" SET rolle = $2 WHERE id = $1', [konto.id, rolle]);
        if (wer === 'admin') {
          admin = konto;
        } else {
          mitarbeiter = konto;
        }
      }
    } finally {
      await einrichtung.close();
    }
    app = buildApp({ nodeEnv: 'test' }, { auth, pool, basisUrl: BASIS_URL });
    await app.ready();
  }, 90_000);

  afterAll(async () => {
    await app.close();
    await aufraeumen();
    await pool.end();
  });

  beforeEach(async () => {
    await pool.query('DELETE FROM cockpit.konto_darstellung');
    await pool.query('DELETE FROM cockpit.darstellung_standard');
    vi.mocked(darstellungLesen).mockClear();
  });

  it('ohne eigene Wahl und ohne Standard folgt die Seite dem Gerät', async () => {
    const seite = await holen('/konto', mitarbeiter.cookie);

    expect(seite.statusCode).toBe(200);
    expect(thema(seite.body)).toBeUndefined();
    expect(seite.headers.vary).toContain('cookie');
  });

  it('die Wahl „dunkel" gilt auch ohne Cookie und auf einem anderen Gerät', async () => {
    const antwort = await waehlen(mitarbeiter.cookie, { darstellung: 'dunkel', zurueck: '/konto' });
    expect(antwort.statusCode).toBe(303);
    expect(antwort.headers['set-cookie']).toContain(`${DARSTELLUNG_COOKIE}=dunkel`);

    // Anderes Gerät: nur die Sitzung, kein Darstellungs-Cookie.
    const anderesGeraet = await holen('/konto', mitarbeiter.cookie);
    expect(thema(anderesGeraet.body)).toBe('dunkel');
    expect(anderesGeraet.headers.vary).toContain('cookie');
    // Und die Wahl hängt am Konto, nicht am Cookie des Geräts.
    const anderesCookie = await holen('/konto', mitarbeiter.cookie, `; ${DARSTELLUNG_COOKIE}=hell`);
    expect(thema(anderesCookie.body)).toBe('dunkel');
    const anderesKonto = await holen('/konto', admin.cookie);
    expect(thema(anderesKonto.body)).toBeUndefined();
  });

  it('„Wie System" speichert „system" und beendet die feste Wahl', async () => {
    await waehlen(mitarbeiter.cookie, { darstellung: 'dunkel', zurueck: '/konto' });
    const antwort = await waehlen(mitarbeiter.cookie, { darstellung: 'auto', zurueck: '/konto' });

    expect(antwort.headers['set-cookie']).toContain('Max-Age=0');
    expect(thema((await holen('/konto', mitarbeiter.cookie)).body)).toBeUndefined();
    const zeilen = await pool.query('SELECT modus FROM cockpit.konto_darstellung WHERE benutzer_id = $1 ORDER BY id', [mitarbeiter.id]);
    expect(zeilen.rows).toEqual([{ modus: 'dunkel' }, { modus: 'system' }]);
  });

  it('weist die Wahl ohne Herkunft aus dem Cockpit ab und speichert nichts', async () => {
    const antwort = await waehlen(mitarbeiter.cookie, { darstellung: 'dunkel' }, { host: 'localhost:3000', origin: 'https://fremd.example' });

    expect(antwort.statusCode).toBe(403);
    expect((await pool.query('SELECT 1 FROM cockpit.konto_darstellung')).rowCount).toBe(0);
  });

  it('der Standard der Instanz gilt für Nutzer ohne eigene Wahl; „system" im Konto schlägt ihn', async () => {
    expect((await standardSetzen(admin.cookie, 'dunkel')).statusCode).toBe(303);

    expect(thema((await holen('/konto', mitarbeiter.cookie)).body)).toBe('dunkel');
    await waehlen(mitarbeiter.cookie, { darstellung: 'auto', zurueck: '/konto' });
    expect(thema((await holen('/konto', mitarbeiter.cookie)).body)).toBeUndefined();
    await waehlen(mitarbeiter.cookie, { darstellung: 'hell', zurueck: '/konto' });
    expect(thema((await holen('/konto', mitarbeiter.cookie)).body)).toBe('hell');
  });

  it('der Standard „hell" und eine spätere Änderung: die jüngste Zeile gilt', async () => {
    await standardSetzen(admin.cookie, 'hell');
    await standardSetzen(admin.cookie, 'dunkel');

    expect(thema((await holen('/konto', mitarbeiter.cookie)).body)).toBe('dunkel');
    expect((await pool.query('SELECT 1 FROM cockpit.darstellung_standard')).rowCount).toBe(2);
  });

  it('„Wie Instanz“ nimmt die eigene Wahl zurück: der Standard der Instanz gilt wieder, das Cookie ist weg (Punkt 81)', async () => {
    await standardSetzen(admin.cookie, 'dunkel');
    await waehlen(mitarbeiter.cookie, { darstellung: 'hell', zurueck: '/konto' });
    expect(thema((await holen('/konto', mitarbeiter.cookie)).body)).toBe('hell');

    const antwort = await waehlen(mitarbeiter.cookie, { darstellung: 'instanz', zurueck: '/konto' });

    expect(antwort.statusCode).toBe(303);
    expect(antwort.headers['set-cookie']).toContain('Max-Age=0');
    expect(thema((await holen('/konto', mitarbeiter.cookie, `; ${DARSTELLUNG_COOKIE}=hell`)).body)).toBe('dunkel');
    const zeilen = await pool.query('SELECT modus FROM cockpit.konto_darstellung WHERE benutzer_id = $1 ORDER BY id', [mitarbeiter.id]);
    expect(zeilen.rows).toEqual([{ modus: 'hell' }, { modus: 'instanz' }]);
  });

  it('„Wie Instanz“ ohne feste Wahl der Instanz folgt dem Gerät', async () => {
    await waehlen(mitarbeiter.cookie, { darstellung: 'dunkel', zurueck: '/konto' });
    await waehlen(mitarbeiter.cookie, { darstellung: 'instanz', zurueck: '/konto' });

    expect(thema((await holen('/konto', mitarbeiter.cookie)).body)).toBeUndefined();
  });

  it('die Seite sagt dem CSS, ob die Instanz einen festen Standard hat und das Konto eine eigene Wahl: „Wie System“ nur ohne Standard, „Wie Instanz“ nur mit beidem (Punkt 82)', async () => {
    expect(wurzel((await holen('/konto', mitarbeiter.cookie)).body)).not.toMatch(/data-standard|data-eigene/);

    await standardSetzen(admin.cookie, 'dunkel');
    const nurStandard = wurzel((await holen('/konto', mitarbeiter.cookie)).body);
    expect(nurStandard).toContain('data-standard="dunkel"');
    expect(nurStandard).not.toContain('data-eigene');

    await waehlen(mitarbeiter.cookie, { darstellung: 'hell', zurueck: '/konto' });
    const beides = wurzel((await holen('/konto', mitarbeiter.cookie)).body);
    expect(beides).toContain('data-standard="dunkel"');
    expect(beides).toContain('data-eigene');

    await waehlen(mitarbeiter.cookie, { darstellung: 'instanz', zurueck: '/konto' });
    expect(wurzel((await holen('/konto', mitarbeiter.cookie)).body)).not.toContain('data-eigene');
    expect((await holen('/konto', mitarbeiter.cookie)).body).toContain('name="darstellung" value="instanz"');
  });

  it('ein POST liest die Wahl nicht, nur eine Seite per GET (Punkt 79)', async () => {
    vi.mocked(darstellungLesen).mockClear();

    await waehlen(mitarbeiter.cookie, { darstellung: 'dunkel', zurueck: '/konto' });
    expect(darstellungLesen).not.toHaveBeenCalled();

    await holen('/konto', mitarbeiter.cookie);
    expect(darstellungLesen).toHaveBeenCalledTimes(1);
  });

  it('die Anmeldeseite nutzt weiter das Cookie, auch bei gesetztem Standard', async () => {
    await standardSetzen(admin.cookie, 'dunkel');
    vi.mocked(darstellungLesen).mockClear();

    const mitCookie = await app.inject({ method: 'GET', url: '/anmelden', headers: { cookie: `${DARSTELLUNG_COOKIE}=hell` } });
    const ohneCookie = await app.inject({ method: 'GET', url: '/anmelden' });

    expect(thema(mitCookie.body)).toBe('hell');
    expect(thema(ohneCookie.body)).toBeUndefined();
    expect(mitCookie.headers.vary).toContain('cookie');
    expect(darstellungLesen).not.toHaveBeenCalled();
  });

  it('eine ganze Seite liest die Wahl einmal, ein Widget-Fragment gar nicht', async () => {
    await holen('/', admin.cookie);
    expect(darstellungLesen).toHaveBeenCalledTimes(1);

    vi.mocked(darstellungLesen).mockClear();
    const fragment = await holen('/widget/kern.meldungen-letzte', admin.cookie);
    expect(fragment.statusCode).toBe(200);
    expect(darstellungLesen).not.toHaveBeenCalled();
  });

  it.each(['/', '/meldungen'])('liefert %s ganz, auch wenn das Lesen der Wahl langsam ist (Handler ohne return)', async (url) => {
    await waehlen(admin.cookie, { darstellung: 'dunkel', zurueck: '/' });
    const echt = (await vi.importActual<typeof Speicher>('../src/server/darstellung-speicher.js')).darstellungLesen;
    vi.mocked(darstellungLesen).mockImplementationOnce(async (db, id) => {
      await new Promise((fertig) => setTimeout(fertig, 150));
      return echt(db, id);
    });

    const seite = await holen(url, admin.cookie);

    expect(seite.statusCode).toBe(200);
    expect(seite.body).toContain('</html>');
    expect(thema(seite.body)).toBe('dunkel');
  });

  it('ohne Recht: neutrale 404, nichts gespeichert; ohne Herkunft 403; ein ungültiger Wert ändert nichts', async () => {
    expect((await standardSetzen(mitarbeiter.cookie, 'dunkel')).statusCode).toBe(404);
    expect((await standardSetzen(admin.cookie, 'dunkel', { host: 'localhost:3000', origin: 'https://fremd.example' })).statusCode).toBe(403);
    expect((await standardSetzen(admin.cookie, 'lila')).statusCode).toBe(400);
    expect((await pool.query('SELECT 1 FROM cockpit.darstellung_standard')).rowCount).toBe(0);
  });

  it('die Seite Erscheinungsbild zeigt den Standard der Instanz, der Mitarbeiter sieht ihn nicht', async () => {
    await standardSetzen(admin.cookie, 'dunkel');

    const seite = await holen('/verwaltung/system/erscheinungsbild', admin.cookie);
    expect(seite.body).toContain(`action="${INSTANZ_PFAD}"`);
    expect(seite.body).toMatch(/value="dunkel"\s+checked/);
    const fremd = await holen('/verwaltung/system/erscheinungsbild', mitarbeiter.cookie);
    expect(fremd.body).not.toContain(INSTANZ_PFAD);
  });

  it('weist in der Datenbank einen unbekannten Modus ab und lässt keine Zeile ändern', async () => {
    await expect(pool.query("INSERT INTO cockpit.konto_darstellung (benutzer_id, modus) VALUES ($1, 'lila')", [mitarbeiter.id])).rejects.toThrow(/konto_darstellung_modus/);
    await pool.query("INSERT INTO cockpit.konto_darstellung (benutzer_id, modus) VALUES ($1, 'hell')", [mitarbeiter.id]);
    await expect(pool.query("UPDATE cockpit.konto_darstellung SET modus = 'dunkel'")).rejects.toThrow(/darstellung_bleibt/);
  });
});
