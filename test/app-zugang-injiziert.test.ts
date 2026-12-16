/**
 * Ein von außen gereichter `zugangLesen` ersetzt in `buildApp` nur den innersten Leser (COPI-259, Task 10): Navigationsgruppen,
 * eigene Rollen und die Ansicht als Rolle legen sich auch um ihn. Der Nachweis läuft über eine Erweiterung, die den Zugang
 * zeigt, den der Kern ihr gibt. Läuft nur mit `TEST_DATABASE_URL`.
 */
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { rechteBerechnen, type Zugang } from '../src/auth/berechtigung.js';
import { VORSCHAU_COOKIE, vorschauCookieBauen, vorschauGeheimnisAbleiten, type VorschauZiel } from '../src/auth/vorschau.js';
import { buildApp } from '../src/server/app.js';
import type { Erweiterung } from '../src/server/erweiterungen.js';
import { testDatenbankUrl } from './testdatenbank.js';

const GEHEIMNIS = 'test-geheimnis-mit-mehr-als-32-zeichen-laenge';
const KONTO = 'injiziert-admin';
const MITARBEITER: VorschauZiel = { art: 'grundrolle', rolle: 'betrieb_mitarbeiter' };
const PFAD = '/zugang-sicht';

const ADMIN: Zugang = {
  angemeldet: true,
  rolle: 'betriebs_admin',
  zweiterFaktorAktiv: true,
  benutzerId: KONTO,
  rechte: rechteBerechnen({ rolle: 'betriebs_admin', zweiterFaktorAktiv: true, betreiberInstanz: false }),
};

/** Zeigt, welche Gruppen und welche Rolle der Zugang trägt, den der Kern der Erweiterung reicht. */
const SICHT: Erweiterung = {
  kennung: 'sicht',
  recht: 'rollen_verwalten',
  navigation: { text: 'Sicht', href: PFAD, gruppe: { kennung: 'pipeline', name: 'Pipeline' } },
  plugin: async (kapsel, { zugangLesen }) => {
    kapsel.get(PFAD, async (request) => {
      const zugang = await zugangLesen(request);
      return {
        gruppen: zugang.navigation?.gruppen.map((gruppe) => ({ kennung: gruppe.kennung, name: gruppe.name })),
        rolle: zugang.rolle,
        vorschau: zugang.vorschau?.name,
      };
    });
  },
};

describe.skipIf(!testDatenbankUrl)('buildApp mit übergebenem zugangLesen (echte Datenbank)', () => {
  let pool: pg.Pool;
  let app: FastifyInstance | undefined;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: testDatenbankUrl });
    await pool.query(`DELETE FROM cockpit."user" WHERE id = $1`, [KONTO]);
    await pool.query(
      `INSERT INTO cockpit."user" (id, name, email, "emailVerified", "createdAt", "updatedAt", rolle, aktiviert_am) VALUES ($1, 'Injiziert', 'injiziert@example.org', true, now(), now(), 'betriebs_admin', now())`,
      [KONTO],
    );
  });

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  afterAll(async () => {
    await pool.query(`DELETE FROM cockpit."user" WHERE id = $1`, [KONTO]);
    await pool.end();
  });

  async function antwort(kopf: Record<string, string> = {}) {
    app = buildApp({ nodeEnv: 'test', authSecret: GEHEIMNIS }, { pool, sitzungLesen: () => Promise.resolve({ sitzungVorhanden: true, zweiterFaktorAktiv: true }), zugangLesen: () => Promise.resolve(ADMIN), erweiterungen: [SICHT] });
    await app.ready();
    return app.inject({ method: 'GET', url: PFAD, headers: kopf });
  }

  async function holen(kopf: Record<string, string> = {}): Promise<{ gruppen: { kennung: string; name: string }[] | undefined; rolle: string; vorschau: string | undefined }> {
    const gelesen = await antwort(kopf);
    expect(gelesen.statusCode).toBe(200);
    return gelesen.json();
  }

  it('der injizierte Leser bekommt die Navigationsgruppen samt der Gruppe der Erweiterung', async () => {
    const sicht = await holen();

    expect(sicht.gruppen).toEqual(expect.arrayContaining([{ kennung: 'pipeline', name: 'Pipeline' }]));
  });

  it('die Ansicht als Rolle schneidet auch den injizierten Zugang: die Seite verlangt ein Recht, das der Mitarbeiter nicht hat', async () => {
    const cookie = vorschauCookieBauen(MITARBEITER, KONTO, vorschauGeheimnisAbleiten(GEHEIMNIS), new Date());

    expect((await antwort({ cookie: `${VORSCHAU_COOKIE}=${cookie}` })).statusCode).toBe(404);
  });

  it('ein Cookie für ein anderes Konto ändert nichts', async () => {
    const cookie = vorschauCookieBauen(MITARBEITER, 'anderes-konto', vorschauGeheimnisAbleiten(GEHEIMNIS), new Date());
    const sicht = await holen({ cookie: `${VORSCHAU_COOKIE}=${cookie}` });

    expect(sicht.rolle).toBe('betriebs_admin');
    expect(sicht.vorschau).toBeUndefined();
  });
});
