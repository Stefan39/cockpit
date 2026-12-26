/**
 * Ein von außen gereichter `zugangLesen` ersetzt in `buildApp` nur den innersten Leser (COPI-259, Task 10): Navigationsgruppen,
 * eigene Rollen und die Ansicht als Rolle legen sich auch um ihn. Der Nachweis läuft über eine Seite des Kerns, die ein
 * Recht verlangt und die Navigation zeigt. Läuft nur mit `TEST_DATABASE_URL`.
 */
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { rechteBerechnen, type Zugang } from '../src/auth/berechtigung.js';
import { VORSCHAU_COOKIE, vorschauCookieBauen, vorschauGeheimnisAbleiten, type VorschauZiel } from '../src/auth/vorschau.js';
import { buildApp } from '../src/server/app.js';
import { testDatenbankUrl } from './testdatenbank.js';

const GEHEIMNIS = 'test-geheimnis-mit-mehr-als-32-zeichen-laenge';
const KONTO = 'injiziert-admin';
const MITARBEITER: VorschauZiel = { art: 'grundrolle', rolle: 'betrieb_mitarbeiter' };
const PFAD = '/verwaltung/system/rollen';

const ADMIN: Zugang = {
  angemeldet: true,
  rolle: 'betriebs_admin',
  zweiterFaktorAktiv: true,
  benutzerId: KONTO,
  rechte: rechteBerechnen({ rolle: 'betriebs_admin', zweiterFaktorAktiv: true, betreiberInstanz: false }),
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
    app = buildApp({ nodeEnv: 'test', authSecret: GEHEIMNIS }, { pool, sitzungLesen: () => Promise.resolve({ sitzungVorhanden: true, zweiterFaktorAktiv: true }), zugangLesen: () => Promise.resolve(ADMIN) });
    await app.ready();
    return app.inject({ method: 'GET', url: PFAD, headers: kopf });
  }

  async function seite(kopf: Record<string, string> = {}): Promise<string> {
    const gelesen = await antwort(kopf);
    expect(gelesen.statusCode).toBe(200);
    return gelesen.body;
  }

  it('der injizierte Leser bekommt die Navigationsgruppen', async () => {
    expect(await seite()).toContain('data-merken="nav-betrieb"');
  });

  it('die Ansicht als Rolle schneidet auch den injizierten Zugang: die Seite verlangt ein Recht, das der Mitarbeiter nicht hat', async () => {
    const cookie = vorschauCookieBauen(MITARBEITER, KONTO, vorschauGeheimnisAbleiten(GEHEIMNIS), new Date());

    expect((await antwort({ cookie: `${VORSCHAU_COOKIE}=${cookie}` })).statusCode).toBe(404);
  });

  it('ein Cookie für ein anderes Konto ändert nichts', async () => {
    const cookie = vorschauCookieBauen(MITARBEITER, 'anderes-konto', vorschauGeheimnisAbleiten(GEHEIMNIS), new Date());

    expect(await seite({ cookie: `${VORSCHAU_COOKIE}=${cookie}` })).not.toContain('action="/vorschau/beenden"');
  });
});
