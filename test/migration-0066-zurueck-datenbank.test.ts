/**
 * Die Rücknahme von 0066 (weitere Betreuer, COPI-259) befördert nie (Review I3): weitere Betreuer, aktive wie gesperrte, werden
 * nicht Betriebs-Admin, sondern als gelöscht markiert (nie löschen), ihre Sitzungen enden. Der Hauptbetreuer bleibt Betreuer.
 *
 * Läuft nur mit `TEST_DATABASE_URL`, auf einer eigenen, wegwerfbaren Datenbank.
 */
import type pg from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrationenAnwenden, migrationZuruecknehmen } from '../src/datenbank/migrationen.js';
import { leereDatenbankAnlegen, type LeereDatenbank, LEERE_DATENBANK_TIMEOUT_MS } from './leere-datenbank.js';
import { testDatenbankUrl } from './testdatenbank.js';

describe.skipIf(!testDatenbankUrl)('Rücknahme von 0066 mit weiteren Betreuern', { timeout: LEERE_DATENBANK_TIMEOUT_MS }, () => {
  let datenbank: LeereDatenbank;
  let pool: pg.Pool;

  beforeEach(async () => {
    datenbank = await leereDatenbankAnlegen(testDatenbankUrl ?? '');
    pool = datenbank.neuerPool();
  });

  afterEach(async () => {
    await datenbank.aufraeumen();
  });

  async function konto(id: string, rolle: string, art: string | null): Promise<void> {
    await pool.query(
      `INSERT INTO cockpit."user" (id, name, email, "emailVerified", "createdAt", "updatedAt", rolle, betreuer_art, aktiviert_am)
       VALUES ($1, $1, $1 || '@example.org', true, now(), now(), $2, $3, now())`,
      [id, rolle, art],
    );
  }

  it('markiert aktive und gesperrte weitere Betreuer als gelöscht und befördert niemanden', async () => {
    await migrationenAnwenden(pool);
    await konto('haupt', 'betreuer', 'haupt');
    await konto('admin', 'betriebs_admin', null);
    for (const id of ['w-aktiv', 'w-gesperrt']) {
      await konto(id, 'betreuer', 'weitere');
      await pool.query('INSERT INTO cockpit.betreuer_person (benutzer_id, eingeladen_von) VALUES ($1, $2)', [id, 'haupt']);
    }
    await pool.query(`UPDATE cockpit.betreuer_person SET gesperrt_am = now(), gesperrt_von = 'admin' WHERE benutzer_id = 'w-gesperrt'`);
    await pool.query(`INSERT INTO cockpit.session (id, token, "userId", "expiresAt", "createdAt", "updatedAt") VALUES ('s1', 't1', 'w-aktiv', now() + interval '1 day', now(), now())`);

    for (;;) {
      const id = await migrationZuruecknehmen(pool);
      if (id === undefined || id.startsWith('0066_')) {
        break;
      }
    }

    const konten = await pool.query<{ id: string; rolle: string; geloescht: boolean; email: string; geloescht_email: string | null }>(
      `SELECT id, rolle, geloescht_am IS NOT NULL AS geloescht, email, geloescht_email FROM cockpit."user" ORDER BY id`,
    );
    expect(konten.rows).toEqual([
      { id: 'admin', rolle: 'betriebs_admin', geloescht: false, email: 'admin@example.org', geloescht_email: null },
      { id: 'haupt', rolle: 'betreuer', geloescht: false, email: 'haupt@example.org', geloescht_email: null },
      { id: 'w-aktiv', rolle: 'betrieb_mitarbeiter', geloescht: true, email: 'geloescht-w-aktiv@geloescht.invalid', geloescht_email: 'w-aktiv@example.org' },
      { id: 'w-gesperrt', rolle: 'betrieb_mitarbeiter', geloescht: true, email: 'geloescht-w-gesperrt@geloescht.invalid', geloescht_email: 'w-gesperrt@example.org' },
    ]);
    expect((await pool.query(`SELECT 1 FROM cockpit.session WHERE "userId" = 'w-aktiv'`)).rowCount).toBe(0);
  });
});
