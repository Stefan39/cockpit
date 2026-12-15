/**
 * Die echte Kette der Zugangsleser (COPI-259, Gesamtprüfung PR B, I1 und Registry je Anfrage) gegen eine echte
 * PostgreSQL: ohne eingereichten `zugangLesen`, mit echter Sitzung. Ein Widget-Fragment (`/widget/…`) braucht Rolle,
 * zweiten Faktor und die Freigaben der Module, aber keinen Seitenrahmen: weder Glocke (kein Lesestand angelegt) noch
 * Navigation noch Update-Hinweis. Eine ganze Seite liest die Registry genau einmal, so oft Navigation, Start-Dashboard
 * und Bereich sie auch brauchen.
 *
 * Läuft nur mit `TEST_DATABASE_URL`; räumt Konten und Dashboards ab. Niemals gegen eine Kundendatenbank laufen lassen.
 */
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { erzeugeAuth, type CockpitAuth } from '../src/auth/konfiguration.js';
import type * as Registry from '../src/module/manifest/registry.js';
import { registryLesen } from '../src/module/manifest/registry.js';
import type * as NavigationSpeicher from '../src/module/manifest/navigation-speicher.js';
import { navEinstellungenLesen } from '../src/module/manifest/navigation-speicher.js';
import { buildApp } from '../src/server/app.js';
import type * as VersionenSpeicher from '../src/status/versionen-speicher.js';
import { betreuerVersionenLesen } from '../src/status/versionen-speicher.js';
import { dashboardsAbraeumen, kontenLoeschen, kontoEinrichten } from './hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

vi.mock('../src/module/manifest/registry.js', async (original) => {
  const echt = await original<typeof Registry>();
  return { ...echt, registryLesen: vi.fn(echt.registryLesen) };
});
vi.mock('../src/module/manifest/navigation-speicher.js', async (original) => {
  const echt = await original<typeof NavigationSpeicher>();
  return { ...echt, navEinstellungenLesen: vi.fn(echt.navEinstellungenLesen) };
});
vi.mock('../src/status/versionen-speicher.js', async (original) => {
  const echt = await original<typeof VersionenSpeicher>();
  return { ...echt, betreuerVersionenLesen: vi.fn(echt.betreuerVersionenLesen) };
});

const BASIS_URL = 'http://localhost:3000';

describe.skipIf(!testDatenbankUrl)('Seitenrahmen nur für ganze Seiten (echte Kette, echte Datenbank)', () => {
  let pool: pg.Pool;
  let auth: CockpitAuth;
  let app: FastifyInstance;
  let cookie = '';
  let benutzerId = '';

  const holen = (url: string) => app.inject({ method: 'GET', url, headers: { cookie } });
  const lesestaende = async (): Promise<number> =>
    (await pool.query('SELECT 1 FROM cockpit.posteingang_stand WHERE benutzer_id = $1', [benutzerId])).rowCount ?? 0;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: testDatenbankUrl });
    await pool.query('DELETE FROM cockpit.einladung');
    await dashboardsAbraeumen(pool);
    await kontenLoeschen(pool);
    auth = erzeugeAuth({ databaseUrl: testDatenbankUrl ?? '', basisUrl: BASIS_URL, secret: 'test-geheimnis-mit-mehr-als-32-zeichen-laenge', pool });
    const einrichtung = buildApp({ nodeEnv: 'test' }, { auth, pool, basisUrl: BASIS_URL });
    try {
      const konto = await kontoEinrichten(einrichtung, auth, { email: 'rahmen@example.org', passwort: 'ein-ausreichend-langes-passwort', name: 'rahmen', mitZweitemFaktor: true });
      cookie = konto.cookie;
      benutzerId = konto.id;
    } finally {
      await einrichtung.close();
    }
    await pool.query('UPDATE cockpit."user" SET rolle = $2 WHERE id = $1', [benutzerId, 'betreuer']);
    app = buildApp({ nodeEnv: 'test' }, { auth, pool, basisUrl: BASIS_URL });
    await app.ready();
  }, 90_000);

  afterAll(async () => {
    await app.close();
    await dashboardsAbraeumen(pool);
    await kontenLoeschen(pool);
    await pool.end();
  });

  beforeEach(async () => {
    await pool.query('DELETE FROM cockpit.posteingang_stand WHERE benutzer_id = $1', [benutzerId]);
    vi.mocked(registryLesen).mockClear();
    vi.mocked(navEinstellungenLesen).mockClear();
    vi.mocked(betreuerVersionenLesen).mockClear();
  });

  it('ein Widget-Fragment lädt weder Glocke noch Navigation noch Update-Hinweis, prüft aber Rolle und Recht', async () => {
    const antwort = await holen('/widget/kern.server-zustand');

    expect(antwort.statusCode).toBe(200);
    expect(antwort.body).toContain('data-widget="kern.server-zustand"');
    expect(await lesestaende()).toBe(0);
    expect(navEinstellungenLesen).not.toHaveBeenCalled();
    expect(betreuerVersionenLesen).not.toHaveBeenCalled();
    expect(registryLesen).toHaveBeenCalledTimes(1);
  });

  it('ohne Sitzung bleibt das Fragment zu', async () => {
    const antwort = await app.inject({ method: 'GET', url: '/widget/kern.server-zustand' });

    expect(antwort.statusCode).toBe(303);
    expect(antwort.body).not.toContain('data-widget=');
  });

  it('eine ganze Seite lädt Glocke, Navigation und Update-Hinweis und liest die Registry genau einmal', async () => {
    const antwort = await holen('/');

    expect(antwort.statusCode).toBe(200);
    expect(antwort.body).toContain('data-widget-src="/widget/kern.server-zustand"');
    expect(await lesestaende()).toBeGreaterThan(0);
    expect(navEinstellungenLesen).toHaveBeenCalledTimes(1);
    expect(betreuerVersionenLesen).toHaveBeenCalled();
    expect(registryLesen).toHaveBeenCalledTimes(1);
  });
});
