/**
 * Persönliche Manifest-Widgets mit Verweis (COPI-260) gegen eine echte PostgreSQL: `quelle.konto` begrenzt die Zeilen auf
 * die E-Mail des angemeldeten Kontos, `quelle.verweis` verlinkt eine Zeile auf die Detailseite des eigenen Moduls. Läuft
 * nur mit `TEST_DATABASE_URL`; legt eine eigene Test-Tabelle samt View an.
 */
import { Writable } from 'node:stream';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Zugang } from '../src/auth/berechtigung.js';
import { VORSCHAU_COOKIE, vorschauCookieBauen, vorschauGeheimnisAbleiten } from '../src/auth/vorschau.js';
import { buildApp } from '../src/server/app.js';
import { DASHBOARD_TEST_VIEW, dashboardModulEinfuegen, kontenLoeschen } from './hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

const ICH = 'widget-persoenlich-ich';
const ANDERE = 'widget-persoenlich-andere';
const GELOESCHT = 'widget-persoenlich-geloescht';
const MEINE_MAIL = 'Ich.Selbst@example.org';
const FREMDE_MAIL = 'andere@example.org';
const GEHEIMNIS = 'test-geheimnis-mit-mehr-als-32-zeichen-laenge';
const JETZT = new Date('2026-12-15T09:00:00.000Z');
const PLATZHALTER_MAIL = `geloescht-${GELOESCHT}@geloescht.invalid`;

interface Zeile {
  readonly id?: string | null;
  readonly titel: string;
  readonly email?: string | null;
}

describe.skipIf(!testDatenbankUrl)('Persönliche Manifest-Widgets (echte Datenbank)', () => {
  let pool: pg.Pool;
  let log: string;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: testDatenbankUrl });
    await kontenLoeschen(pool);
    await pool.query(DASHBOARD_TEST_VIEW);
    await pool.query(`
      CREATE TABLE cockpit.modul_persoenlich_test_quelle (nr serial, id text, titel text NOT NULL, email text);
      CREATE VIEW cockpit.v_modul_test_persoenlich AS
        SELECT titel, 1 AS wert, ''::text AS einheit, ''::text AS hinweis, NULL::timestamptz AS stand, id AS ticket, email AS bearbeiter
          FROM cockpit.modul_persoenlich_test_quelle ORDER BY nr;
    `);
    for (const [id, email] of [[ICH, MEINE_MAIL], [ANDERE, FREMDE_MAIL], [GELOESCHT, 'weg@example.org']]) {
      await pool.query(`INSERT INTO cockpit."user" (id, name, email, "emailVerified", rolle) VALUES ($1, 'Widget', $2, true, 'betriebs_admin') ON CONFLICT (id) DO NOTHING`, [id, email]);
    }
    await pool.query(
      `UPDATE cockpit."user" SET geloescht_am = now(), geloescht_von = 'system', geloescht_email = email, email = $2 WHERE id = $1`,
      [GELOESCHT, PLATZHALTER_MAIL],
    );
  });

  afterAll(async () => {
    await pool.query('DELETE FROM cockpit.modul');
    await pool.query(`
      DROP VIEW IF EXISTS cockpit.v_modul_test_persoenlich, cockpit.v_modul_dash_test;
      DROP TABLE IF EXISTS cockpit.modul_persoenlich_test_quelle;
    `);
    await kontenLoeschen(pool);
    await pool.end();
  });

  beforeEach(async () => {
    log = '';
    await pool.query('DELETE FROM cockpit.modul');
    await pool.query('DELETE FROM cockpit.modul_persoenlich_test_quelle');
  });

  async function modul(quelle: Record<string, string> = { konto: 'bearbeiter', verweis: 'ticket' }, rollen = 'betriebs_admin'): Promise<void> {
    await dashboardModulEinfuegen(pool, 'tickets', 'fach', rollen, { view: 'v_modul_test_persoenlich', ...quelle });
  }

  async function zeilen(...liste: readonly Zeile[]): Promise<void> {
    for (const zeile of liste) {
      await pool.query('INSERT INTO cockpit.modul_persoenlich_test_quelle (id, titel, email) VALUES ($1, $2, $3)', [zeile.id ?? null, zeile.titel, zeile.email ?? null]);
    }
  }

  async function widget(benutzerId: string | undefined, vorschau = false) {
    const zugang: Zugang = { angemeldet: true, rolle: 'betriebs_admin', zweiterFaktorAktiv: true, benutzerId };
    const app = buildApp(
      { nodeEnv: 'test', authSecret: GEHEIMNIS },
      {
        pool,
        jetzt: () => JETZT,
        sitzungLesen: () => Promise.resolve({ sitzungVorhanden: true, zweiterFaktorAktiv: true }),
        zugangLesen: () => Promise.resolve(zugang),
        logStrom: new Writable({
          write: (teil: Buffer, _kodierung, fertig) => {
            log += teil.toString();
            fertig();
          },
        }),
      },
    );
    const cookie = vorschau
      ? `${VORSCHAU_COOKIE}=${vorschauCookieBauen({ art: 'grundrolle', rolle: 'betrieb_mitarbeiter' }, benutzerId ?? '', vorschauGeheimnisAbleiten(GEHEIMNIS), JETZT)}`
      : '';
    try {
      const antwort = await app.inject({ method: 'GET', url: '/widget/tickets.zahlen', headers: { cookie } });
      return { html: antwort.body, status: antwort.statusCode };
    } finally {
      await app.close();
    }
  }

  const titel = (html: string): readonly string[] => [...html.matchAll(/Ticket-[a-z0-9]+/g)].map((treffer) => treffer[0]);

  it('zeigt nur die eigenen Zeilen, ohne Groß- und Kleinschreibung, auch wenn sechs fremde davor stehen', async () => {
    await modul();
    await zeilen(
      ...[1, 2, 3, 4, 5, 6].map((n) => ({ id: `f${String(n)}`, titel: `Ticket-fremd${String(n)}`, email: FREMDE_MAIL })),
      { id: 'm1', titel: 'Ticket-mein', email: MEINE_MAIL.toUpperCase() },
    );

    const { html } = await widget(ICH);

    expect(titel(html)).toEqual(['Ticket-mein']);
    expect(html.toLowerCase()).not.toContain('@example.org');
    expect(log.toLowerCase()).not.toContain(MEINE_MAIL.toLowerCase());
  });

  it.each([
    ['ein Konto ohne passende Zeilen', ICH],
    ['einen Zugang ohne Konto', undefined],
    ['ein gelöschtes Konto', GELOESCHT],
    ['ein unbekanntes Konto', 'gibt-es-nicht'],
  ])('zeigt den Leerzustand für %s, nie die Zeilen anderer', async (_name, benutzerId) => {
    await modul();
    await zeilen(
      { titel: 'Ticket-fremd', email: FREMDE_MAIL },
      { titel: 'Ticket-leer', email: '' },
      { titel: 'Ticket-null', email: null },
      { titel: 'Ticket-weg', email: 'weg@example.org' },
      { titel: 'Ticket-platzhalter', email: PLATZHALTER_MAIL },
    );

    const { html, status } = await widget(benutzerId);

    expect(status).toBe(200);
    expect(titel(html)).toEqual([]);
    expect(html).toContain('Keine Einträge für Sie.');
    expect(html).not.toContain('data-widget-fehler');
  });

  it('zeigt in der Ansicht als Rolle nur die eigenen Zeilen des Betrachters', async () => {
    await modul(undefined, 'betriebs_admin, betrieb_mitarbeiter');
    await zeilen({ titel: 'Ticket-fremd', email: FREMDE_MAIL }, { titel: 'Ticket-mein', email: MEINE_MAIL });

    const { html, status } = await widget(ICH, true);

    expect(status).toBe(200);
    expect(titel(html)).toEqual(['Ticket-mein']);

    // Gegenprobe, dass die Vorschau wirklich gilt: ein Modul nur für den Betriebs-Admin sieht der Betrachter darin nicht.
    await pool.query('DELETE FROM cockpit.modul');
    await modul();
    expect((await widget(ICH, true)).status).toBe(404);
  });

  it('verlinkt eine Zeile auf die Detailseite des eigenen Moduls, die ID kodiert und maskiert', async () => {
    await modul();
    await zeilen({ id: '../../x?a=1&b="><i>', titel: 'Ticket-<b>', email: MEINE_MAIL });

    const { html } = await widget(ICH);

    expect(html).toContain(`href="/module/tickets/${encodeURIComponent('../../x?a=1&b="><i>').replaceAll("'", '&#39;')}"`);
    expect(html).toContain('Ticket-&lt;b&gt;');
    expect(html).not.toContain('<i>');
    expect(html).not.toContain('<b>');
  });

  it.each([
    ['leer', ''],
    ['NULL', null],
    ['ein Punkt', '.'],
    ['zwei Punkte', '..'],
    ['länger als 200 Zeichen', 'x'.repeat(201)],
  ])('verlinkt nicht, wenn die ID %s ist', async (_name, id) => {
    await modul();
    await zeilen({ id, titel: 'Ticket-ohne', email: MEINE_MAIL });

    const { html } = await widget(ICH);

    expect(titel(html)).toEqual(['Ticket-ohne']);
    expect(html).not.toContain('<a href="/module');
  });

  it('verlinkt eine ID mit genau 200 Zeichen', async () => {
    await modul();
    await zeilen({ id: 'x'.repeat(200), titel: 'Ticket-lang', email: MEINE_MAIL });

    expect((await widget(ICH)).html).toContain(`href="/module/tickets/${'x'.repeat(200)}"`);
    expect((await widget(ICH)).html).toContain('class="kennzahl-link"');
  });

  it('ohne die neuen Felder: alle Zeilen, kein Link, der bisherige Leerzustand', async () => {
    await modul({});
    expect((await widget(ICH)).html).toContain('Noch keine Werte.');

    await zeilen({ id: 'a', titel: 'Ticket-mein', email: MEINE_MAIL }, { id: 'b', titel: 'Ticket-fremd', email: FREMDE_MAIL });
    const { html } = await widget(ICH);

    expect(titel(html)).toEqual(['Ticket-mein', 'Ticket-fremd']);
    expect(html).not.toContain('<a href="/module');
    expect(html).toContain('<li class="kennzahl">');
  });

  it('zeigt den Fehlerzustand, wenn die View die Spalte nicht hat, nie ungefilterte Zeilen', async () => {
    await modul({ konto: 'gibt_es_nicht' });
    await zeilen({ titel: 'Ticket-fremd', email: FREMDE_MAIL });

    const { html } = await widget(ICH);

    expect(html).toContain('data-widget-fehler');
    expect(titel(html)).toEqual([]);
  });
});
