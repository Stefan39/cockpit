/**
 * `POST /intern/ereignis` (COPI-260, E5/E6) gegen eine echte PostgreSQL: ein Modul-Agent löst eine Ereignisart aus, die sein
 * aktives Manifest deklariert (Recht `modul_schreiben`). Abgelehnt mit 422 und ohne gespeicherte Zeile: unbekannte Art, ein
 * deaktiviertes Modul, `kern.*`, ein unbekanntes oder gelöschtes Konto, Freitext außer `daten.titel` (Review Focus 5).
 *
 * Läuft nur mit `TEST_DATABASE_URL`. Niemals gegen eine Kundendatenbank laufen lassen.
 */
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { apiTokenAnlegen } from '../src/intern/token-speicher.js';
import { buildApp } from '../src/server/app.js';
import { kontenLoeschen, wissenModulEinspielen } from './hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

const ANNA = 'konto-anna';
const GELOESCHT = 'konto-geloescht';
const VIEW = 'v_modul_test_intern_ereignis';

describe.skipIf(!testDatenbankUrl)('POST /intern/ereignis (echte Datenbank)', () => {
  let pool: pg.Pool;
  let app: FastifyInstance;
  let schreiben: string;
  let lesen: string;

  async function ausloesen(rumpf: unknown, mit = schreiben) {
    const antwort = await app.inject({
      method: 'POST',
      url: '/intern/ereignis',
      headers: { authorization: `Bearer ${mit}`, 'content-type': 'application/json' },
      payload: typeof rumpf === 'string' ? rumpf : JSON.stringify(rumpf),
    });
    return { status: antwort.statusCode, json: antwort.json() as Record<string, unknown> };
  }

  async function gespeichert(): Promise<{ id: string; schluessel: string; schwere: string; betrifft: string | null; daten: Record<string, unknown> }[]> {
    return (await pool.query('SELECT id::text AS id, schluessel, schwere, betrifft, daten FROM cockpit.ereignis ORDER BY id')).rows;
  }

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: testDatenbankUrl });
    await pool.query(`
      DROP VIEW IF EXISTS cockpit.${VIEW};
      DROP TABLE IF EXISTS cockpit.intern_ereignis_quelle;
      CREATE TABLE cockpit.intern_ereignis_quelle (id text PRIMARY KEY, titel text NOT NULL, status text NOT NULL, aktualisiert_am timestamptz NOT NULL DEFAULT now());
      CREATE VIEW cockpit.${VIEW} AS SELECT id, titel, status, aktualisiert_am FROM cockpit.intern_ereignis_quelle;
    `);
    app = buildApp({ nodeEnv: 'test' }, { pool });
    await app.ready();
  });

  beforeEach(async () => {
    await kontenLoeschen(pool);
    await pool.query('DELETE FROM cockpit.api_token');
    await pool.query('DELETE FROM cockpit.modul');
    for (const [id, geloescht] of [[ANNA, false], [GELOESCHT, true]] as const) {
      await pool.query(`INSERT INTO cockpit."user" (id, name, email, "emailVerified", rolle) VALUES ($1, $1, $2, true, 'betrieb_mitarbeiter')`, [id, `${id}@example.org`]);
      if (geloescht) {
        await pool.query(`UPDATE cockpit."user" SET geloescht_am = now(), geloescht_von = $1, geloescht_email = email, email = 'geloescht-' || id || '@geloescht.invalid' WHERE id = $1`, [id]);
      }
    }
    await wissenModulEinspielen(pool, VIEW);
    schreiben = (await apiTokenAnlegen(pool, { name: 'wissen-schreiben', scopes: ['modul_schreiben'] })).token;
    lesen = (await apiTokenAnlegen(pool, { name: 'wissen-lesen', scopes: ['vorgang_lesen'] })).token;
  });

  afterAll(async () => {
    await app.close();
    await kontenLoeschen(pool);
    await pool.query('DELETE FROM cockpit.api_token');
    await pool.query('DELETE FROM cockpit.modul');
    await pool.query(`DROP VIEW IF EXISTS cockpit.${VIEW}; DROP TABLE IF EXISTS cockpit.intern_ereignis_quelle;`);
    await pool.end();
  });

  it('löst eine deklarierte Ereignisart aus: 201 mit der Nummer, Schwere aus dem Manifest, Titel unverändert gespeichert', async () => {
    const { status, json } = await ausloesen({ schluessel: 'wissen.idee-neu', betrifft: ANNA, daten: { titel: '  Neue <b>Idee</b> & mehr  ', idee: 'idee-42', anzahl: 3, neu: true } });

    expect(status).toBe(201);
    const zeilen = await gespeichert();
    expect(zeilen).toEqual([{ id: json.id, schluessel: 'wissen.idee-neu', schwere: 'achtung', betrifft: ANNA, daten: { titel: 'Neue <b>Idee</b> & mehr', idee: 'idee-42', anzahl: 3, neu: true } }]);
  });

  it('nimmt ein Ereignis ohne betrifft und ohne daten an', async () => {
    expect((await ausloesen({ schluessel: 'wissen.notiz' })).status).toBe(201);
    expect(await gespeichert()).toHaveLength(1);
  });

  it.each([
    ['eine unbekannte Ereignisart', { schluessel: 'wissen.gibtsnicht' }, 'schluessel_unbekannt'],
    ['ein unbekanntes Modul', { schluessel: 'fremd.idee-neu' }, 'schluessel_unbekannt'],
    ['ein Kern-Ereignis', { schluessel: 'kern.anmeldung-neu', betrifft: ANNA }, 'schluessel_kern'],
    ['ein Kern-Ereignis ohne Sicherheit', { schluessel: 'kern.freigabe-offen', daten: { anzahl: 1 } }, 'schluessel_kern'],
    ['ein unbekanntes Konto', { schluessel: 'wissen.idee-neu', betrifft: 'konto-gibtsnicht' }, 'konto_unbekannt'],
    ['ein gelöschtes Konto', { schluessel: 'wissen.idee-neu', betrifft: GELOESCHT }, 'konto_unbekannt'],
    ['ein Konto, das keine Kennung ist', { schluessel: 'wissen.idee-neu', betrifft: 'anna@example.org' }, 'konto_unbekannt'],
    ['Freitext außer titel', { schluessel: 'wissen.idee-neu', daten: { beschreibung: 'Ein Satz mit Leerzeichen' } }, 'daten_ungueltig'],
    ['einen leeren Titel', { schluessel: 'wissen.idee-neu', daten: { titel: '   ' } }, 'daten_ungueltig'],
    ['einen Titel mit 121 Zeichen', { schluessel: 'wissen.idee-neu', daten: { titel: 'x'.repeat(121) } }, 'daten_ungueltig'],
    ['einen Titel mit U+0000', { schluessel: 'wissen.idee-neu', daten: { titel: 'a\u0000b' } }, 'daten_ungueltig'],
    ['einen Titel als Zahl', { schluessel: 'wissen.idee-neu', daten: { titel: 5 } }, 'daten_ungueltig'],
    ['mehr als 20 Felder', { schluessel: 'wissen.idee-neu', daten: Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`f${String(i)}`, i])) }, 'daten_ungueltig'],
    ['einen ungültigen Feldnamen', { schluessel: 'wissen.idee-neu', daten: { 'Kein Name': 1 } }, 'daten_ungueltig'],
  ])('lehnt %s mit 422 ab und speichert nichts', async (_fall, rumpf, fehler) => {
    const { status, json } = await ausloesen(rumpf);

    expect(status).toBe(422);
    expect(json).toEqual({ fehler });
    expect(await gespeichert()).toEqual([]);
  });

  it('nimmt einen Titel mit genau 120 Zeichen an', async () => {
    expect((await ausloesen({ schluessel: 'wissen.idee-neu', daten: { titel: 'ä'.repeat(120) } })).status).toBe(201);
  });

  it('lehnt ein Ereignis eines deaktivierten Moduls ab (Review Focus 5)', async () => {
    await pool.query('UPDATE cockpit.modul SET aktiv = false, aktiv_seit = NULL');

    expect(await ausloesen({ schluessel: 'wissen.idee-neu' })).toEqual({ status: 422, json: { fehler: 'schluessel_unbekannt' } });
    expect(await gespeichert()).toEqual([]);
  });

  it('400 für ein unbekanntes Feld im Rumpf, verschachtelte Daten oder fehlenden Schlüssel; nichts gespeichert', async () => {
    expect((await ausloesen({ schluessel: 'wissen.idee-neu', schwere: 'sicherheit' })).status).toBe(400);
    expect((await ausloesen({ schluessel: 'wissen.idee-neu', daten: { titel: { html: '<b>' } } })).status).toBe(400);
    expect((await ausloesen({ betrifft: ANNA })).status).toBe(400);
    expect(await gespeichert()).toEqual([]);
  });

  it('403 ohne das Recht modul_schreiben, 401 ohne Token', async () => {
    expect((await ausloesen({ schluessel: 'wissen.idee-neu' }, lesen)).status).toBe(403);
    expect((await app.inject({ method: 'POST', url: '/intern/ereignis', payload: { schluessel: 'wissen.idee-neu' } })).statusCode).toBe(401);
    expect(await gespeichert()).toEqual([]);
  });
});
