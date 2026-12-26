/**
 * Was `scripts/handbuch-bilder.ts` vor den Aufnahmen in die Datenbank legt (COPI-262): das Gespräch im Chat, die Angaben zu „Mein
 * Konto“ und das eigene Dashboard. Ein zweiter Lauf verdoppelt nichts.
 *
 * Läuft nur mit `TEST_DATABASE_URL`. Niemals gegen eine Kundendatenbank laufen lassen.
 */
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assistentKanal, ungeleseneGesamt, verlaufLesen } from '../src/chat/nachricht-speicher.js';
import { demoChatEinspielen } from '../scripts/dev/demo-chat.js';
import { DEMO_EIGENES_DASHBOARD, demoKontoEinspielen } from '../scripts/dev/demo-konto.js';
import { zeileIdLesen } from '../scripts/handbuch-bilder.js';
import { chatLeeren, kontenLoeschen } from './hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

const KONTO = 'handbuch-bilder-test';
const JETZT = new Date('2026-12-01T09:00:00Z');

describe.skipIf(!testDatenbankUrl)('Handbuch-Bilder (echte Datenbank)', () => {
  let pool: pg.Pool;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: testDatenbankUrl });
    await pool.query(
      `INSERT INTO cockpit."user" (id, name, email, "emailVerified", rolle, aktiviert_am) VALUES ($1, 'Demo Empfang', $2, true, 'betrieb_mitarbeiter', now()) ON CONFLICT (id) DO NOTHING`,
      [KONTO, `${KONTO}@demo.invalid`],
    );
  });

  afterAll(async () => {
    await chatLeeren(pool);
    await kontenLoeschen(pool);
    await pool.end();
  });

  it('legt das Gespräch einmal an, beantwortet und gelesen', async () => {
    await demoChatEinspielen(pool, KONTO);
    await demoChatEinspielen(pool, KONTO);

    const kanal = await assistentKanal(pool, KONTO);
    const verlauf = await verlaufLesen(pool, kanal.id, { hoechstens: 50 });
    expect(verlauf.map((nachricht) => nachricht.absenderArt)).toEqual(['mensch', 'agent', 'mensch', 'agent']);
    expect(await ungeleseneGesamt(pool, KONTO)).toBe(0);
  });

  it('gibt dem Konto einmal Passkey, Ersatzcodes und ein eigenes Dashboard', async () => {
    await demoKontoEinspielen(pool, KONTO, JETZT);
    await demoKontoEinspielen(pool, KONTO, JETZT);

    const zahlen = await pool.query<{ passkeys: number; codes: number; dashboards: number }>(
      `SELECT (SELECT count(*)::int FROM cockpit.passkey WHERE benutzer_id = $1) AS passkeys,
              (SELECT count(*)::int FROM cockpit.ersatzcode WHERE benutzer_id = $1 AND verbraucht_am IS NULL) AS codes,
              (SELECT count(*)::int FROM cockpit.dashboard WHERE besitzer_id = $1 AND titel = $2 AND geloescht_am IS NULL) AS dashboards`,
      [KONTO, DEMO_EIGENES_DASHBOARD],
    );
    expect(zahlen.rows[0]).toEqual({ passkeys: 1, codes: 10, dashboards: 1 });
  });

  it('findet eine Demo-Zeile über ihren Titel, nicht über eine feste Nummer', async () => {
    await pool.query('CREATE SCHEMA IF NOT EXISTS auswahl');
    try {
      await pool.query('CREATE TABLE auswahl.treffer (id bigserial PRIMARY KEY, titel text NOT NULL)');
      await pool.query(`INSERT INTO auswahl.treffer (id, titel) VALUES (41, 'Gesucht'), (42, 'Anders')`);
      expect(await zeileIdLesen(pool, 'auswahl', 'Gesucht')).toBe('41');
      await expect(zeileIdLesen(pool, 'auswahl', 'Fehlt')).rejects.toThrow('Fehlt');
      await expect(zeileIdLesen(pool, 'unbekannt', 'Gesucht')).rejects.toThrow('unbekannt');
    } finally {
      await pool.query('DROP SCHEMA auswahl CASCADE');
    }
  });
});
