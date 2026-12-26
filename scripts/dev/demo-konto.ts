/**
 * Was ein Vorschau-Konto für die Handbuch-Bilder „Mein Konto“ und „Dashboard bearbeiten“ braucht (COPI-262): einen Passkey, zehn
 * Ersatzcodes und ein eigenes Dashboard. `handbuch-bilder.ts` spielt es ein, weil `vorschau.ts` das Konto erst beim Start anlegt.
 * Der Passkey hat keinen echten Schlüssel, die Codes kennt niemand: anmelden kann sich damit niemand. Ein weiterer Lauf ändert nichts.
 */
import { randomBytes } from 'node:crypto';
import type pg from 'pg';
import { ersatzcodesErzeugen } from '../../src/auth/ersatzcode.js';
import { passwortHashen } from '../../src/auth/passwort.js';
import { dashboardAnlegen } from '../../src/dashboard/dashboard-speicher.js';
import { plaetzeSetzen } from './demo-oberflaeche.js';

export const DEMO_EIGENES_DASHBOARD = 'Mein Überblick';

async function gibtEs(pool: pg.Pool, sql: string, werte: readonly string[]): Promise<boolean> {
  return ((await pool.query(sql, [...werte])).rowCount ?? 0) > 0;
}

export async function demoKontoEinspielen(pool: pg.Pool, benutzerId: string, jetzt: Date): Promise<void> {
  if (!(await gibtEs(pool, 'SELECT 1 FROM cockpit.passkey WHERE benutzer_id = $1', [benutzerId]))) {
    await pool.query(
      `INSERT INTO cockpit.passkey (id, benutzer_id, oeffentlicher_schluessel, name, angelegt_am) VALUES ($1, $2, $3, 'Handy', $4::timestamptz - interval '30 days')`,
      [randomBytes(16).toString('base64url'), benutzerId, randomBytes(32), jetzt],
    );
  }
  if (!(await gibtEs(pool, 'SELECT 1 FROM cockpit.ersatzcode WHERE benutzer_id = $1', [benutzerId]))) {
    const hashes = await Promise.all(ersatzcodesErzeugen().map((code) => passwortHashen(code)));
    await pool.query('INSERT INTO cockpit.ersatzcode (benutzer_id, code_hash) SELECT $1, unnest($2::text[])', [benutzerId, hashes]);
  }
  if (!(await gibtEs(pool, 'SELECT 1 FROM cockpit.dashboard WHERE besitzer_id = $1 AND titel = $2 AND geloescht_am IS NULL', [benutzerId, DEMO_EIGENES_DASHBOARD]))) {
    const dashboard = await dashboardAnlegen(pool, {
      titel: DEMO_EIGENES_DASHBOARD,
      von: benutzerId,
      besitzerId: benutzerId,
      widgets: [
        { schluessel: 'demo-anfragen.meine', groesse: '2x1' },
        { schluessel: 'kern.agenten-status', groesse: '1x1' },
        { schluessel: 'kern.meldungen-letzte', groesse: '2x1' },
      ],
    });
    await plaetzeSetzen(pool, dashboard, [
      { x: 0, y: 0, b: 8, h: 4 },
      { x: 8, y: 0, b: 4, h: 4 },
      { x: 0, y: 4, b: 12, h: 4 },
    ]);
  }
}
