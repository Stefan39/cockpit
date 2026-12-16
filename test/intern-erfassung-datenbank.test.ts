/**
 * Die Agenten-API zu `erfassen` (COPI-260, E3, E5) gegen eine echte PostgreSQL: `GET /intern/vorgaenge/erfassungen`
 * (Recht `vorgang_lesen`, offene Erfassungen, älteste zuerst) und `POST /intern/vorgaenge/erfassungen/:id/uebernommen`
 * (Recht `modul_schreiben`; zweimal 409, fremdes Modul 404, gleichzeitig nur eine; Review Focus 4).
 *
 * Läuft nur mit `TEST_DATABASE_URL`. Niemals gegen eine Kundendatenbank laufen lassen.
 */
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { apiTokenAnlegen } from '../src/intern/token-speicher.js';
import { modulEinspielen } from '../src/module/modul-speicher.js';
import { buildApp } from '../src/server/app.js';
import { kontenLoeschen, protokollMarke, protokollSeit } from './hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

const datenbankUrl = testDatenbankUrl;

const ANNA = { id: 'konto-anna', name: 'Anna Albers' };

function block(kennung: string, mitErfassen: boolean): string {
  return [
    `kennung: ${kennung}`,
    `menuename: "${kennung}"`,
    'ansicht: liste-detail',
    'view: v_modul_test_intern_erfassung',
    'spalten:',
    '  - { name: titel, label: "Titel" }',
    'rollen: [betriebs_admin, betrieb_mitarbeiter]',
    ...(mitErfassen
      ? ['eingriffe: [erfassen]', 'erfassen:', '  titel: "Neue Idee"', '  knopf: "Erfassen"', '  felder:', '    - { name: titel, label: "Titel", typ: text }']
      : ['eingriffe: []']),
    '',
  ].join('\n');
}

describe.skipIf(!datenbankUrl)('Agenten-API zu erfassen (echte Datenbank)', () => {
  let pool: pg.Pool;
  let app: FastifyInstance;
  let lesen: string;
  let schreiben: string;
  let schreibenId: number;

  async function anlegen(titel: string, modul = 'ideen', erfasstAm = 'now()'): Promise<string> {
    const ergebnis = await pool.query<{ id: string }>(
      `INSERT INTO cockpit.erfassung (modul_kennung, werte, erfasst_von, erfasst_am) VALUES ($1, $2::jsonb, $3, ${erfasstAm}) RETURNING id::text AS id`,
      [modul, JSON.stringify({ titel }), ANNA.id],
    );
    return ergebnis.rows[0]?.id ?? '';
  }

  async function liste(query: string, mit = lesen) {
    const antwort = await app.inject({ method: 'GET', url: `/intern/vorgaenge/erfassungen${query}`, headers: { authorization: `Bearer ${mit}` } });
    return { status: antwort.statusCode, json: antwort.json() as Record<string, unknown> };
  }

  async function quittieren(id: string, rumpf: unknown, modul = 'ideen', mit = schreiben) {
    const antwort = await app.inject({
      method: 'POST',
      url: `/intern/vorgaenge/erfassungen/${id}/uebernommen?modul=${modul}`,
      headers: { authorization: `Bearer ${mit}`, 'content-type': 'application/json' },
      payload: JSON.stringify(rumpf),
    });
    return { status: antwort.statusCode, json: antwort.json() as Record<string, unknown> };
  }

  async function quittungen(): Promise<{ id: string; vorgang_id: string | null }[]> {
    return (await pool.query('SELECT id::text AS id, vorgang_id FROM cockpit.erfassung WHERE uebernommen_am IS NOT NULL ORDER BY id')).rows;
  }

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: datenbankUrl });
    await pool.query(`
      DROP VIEW IF EXISTS cockpit.v_modul_test_intern_erfassung;
      DROP TABLE IF EXISTS cockpit.intern_erfassung_quelle;
      CREATE TABLE cockpit.intern_erfassung_quelle (id text PRIMARY KEY, titel text NOT NULL, status text NOT NULL, aktualisiert_am timestamptz NOT NULL DEFAULT now());
      CREATE VIEW cockpit.v_modul_test_intern_erfassung AS SELECT id, titel, status, aktualisiert_am FROM cockpit.intern_erfassung_quelle;
    `);
    app = buildApp({ nodeEnv: 'test' }, { pool });
    await app.ready();
  });

  beforeEach(async () => {
    await kontenLoeschen(pool);
    await pool.query('DELETE FROM cockpit.api_token');
    await pool.query('DELETE FROM cockpit.modul');
    await pool.query(`INSERT INTO cockpit."user" (id, name, email, "emailVerified", rolle) VALUES ($1, $2, 'anna@example.org', true, 'betrieb_mitarbeiter')`, [ANNA.id, ANNA.name]);
    for (const [kennung, mit] of [['ideen', true], ['andere', true], ['ohne', false]] as const) {
      const eingespielt = await modulEinspielen(pool, { rohtext: block(kennung, mit), akteur: 'konsole' });
      if (!eingespielt.ok) {
        throw new Error(eingespielt.grund);
      }
    }
    lesen = (await apiTokenAnlegen(pool, { name: 'wissen-lesen', scopes: ['vorgang_lesen'] })).token;
    const zugang = await apiTokenAnlegen(pool, { name: 'wissen-schreiben', scopes: ['modul_schreiben'] });
    schreiben = zugang.token;
    schreibenId = zugang.id;
  });

  afterAll(async () => {
    await app.close();
    await kontenLoeschen(pool);
    await pool.query('DELETE FROM cockpit.api_token');
    await pool.query('DELETE FROM cockpit.modul');
    await pool.query('DROP VIEW IF EXISTS cockpit.v_modul_test_intern_erfassung; DROP TABLE IF EXISTS cockpit.intern_erfassung_quelle;');
    await pool.end();
  });

  describe('GET /intern/vorgaenge/erfassungen', () => {
    it('liefert die offenen Erfassungen des Moduls, älteste zuerst, ohne übernommene, verworfene und fremde', async () => {
      const jung = await anlegen('Jüngere <b>Idee</b>');
      const alt = await anlegen('Ältere Idee', 'ideen', "now() - interval '1 hour'");
      const uebernommen = await anlegen('Übernommen');
      await pool.query(`UPDATE cockpit.erfassung SET uebernommen_am = now(), vorgang_id = 'x' WHERE id = $1`, [uebernommen]);
      const verworfen = await anlegen('Verworfen');
      await pool.query(`UPDATE cockpit.erfassung SET geloescht_am = now(), geloescht_von = $2 WHERE id = $1`, [verworfen, ANNA.id]);
      await anlegen('Fremd', 'andere');

      const { status, json } = await liste('?modul=ideen');

      expect(status).toBe(200);
      expect(json).toEqual({
        erfassungen: [
          { id: alt, werte: { titel: 'Ältere Idee' }, von: { id: ANNA.id, name: ANNA.name }, am: expect.stringMatching(/Z$/) as string },
          { id: jung, werte: { titel: 'Jüngere <b>Idee</b>' }, von: { id: ANNA.id, name: ANNA.name }, am: expect.stringMatching(/Z$/) as string },
        ],
      });
    });

    it('404 für ein unbekanntes Modul und eines ohne den Eingriff; 400 ohne Modul; 403 ohne das Recht', async () => {
      expect((await liste('?modul=gibtsnicht')).status).toBe(404);
      expect((await liste('?modul=ohne')).status).toBe(404);
      expect((await liste('')).status).toBe(400);
      expect((await liste('?modul=ideen', schreiben)).status).toBe(403);
    });
  });

  describe('POST /intern/vorgaenge/erfassungen/:id/uebernommen', () => {
    it('quittiert einmal: Vorgangs-ID gespeichert, protokolliert, danach nicht mehr in der Liste', async () => {
      const id = await anlegen('Idee');
      const marke = await protokollMarke(pool);

      const antwort = await quittieren(id, { vorgang_id: 'ideen/wissensbasis.md' });

      expect(antwort).toMatchObject({ status: 200, json: { id, vorgang_id: 'ideen/wissensbasis.md' } });
      expect(await quittungen()).toEqual([{ id, vorgang_id: 'ideen/wissensbasis.md' }]);
      expect(await protokollSeit(pool, marke)).toEqual([{ art: 'erfassung_uebernommen', akteur: `api_token_${String(schreibenId)}`, ziel: null, einzelheiten: { erfassung_id: Number(id) } }]);
      expect((await liste('?modul=ideen')).json).toEqual({ erfassungen: [] });
    });

    it('ein zweites Mal: 409, die erste Quittung bleibt', async () => {
      const id = await anlegen('Idee');
      await quittieren(id, { vorgang_id: 'a' });

      expect(await quittieren(id, { vorgang_id: 'b' })).toMatchObject({ status: 409, json: { fehler: 'schon_uebernommen' } });
      expect(await quittungen()).toEqual([{ id, vorgang_id: 'a' }]);
    });

    it('eine verworfene Erfassung: 409', async () => {
      const id = await anlegen('Idee');
      await pool.query(`UPDATE cockpit.erfassung SET geloescht_am = now(), geloescht_von = $2 WHERE id = $1`, [id, ANNA.id]);

      expect(await quittieren(id, { vorgang_id: 'a' })).toMatchObject({ status: 409, json: { fehler: 'verworfen' } });
      expect(await quittungen()).toEqual([]);
    });

    it('gleichzeitig zweimal: genau eine gelingt', async () => {
      const id = await anlegen('Idee');

      const antworten = await Promise.all([quittieren(id, { vorgang_id: 'a' }), quittieren(id, { vorgang_id: 'b' })]);

      expect(antworten.map((antwort) => antwort.status).sort()).toEqual([200, 409]);
      expect(await quittungen()).toHaveLength(1);
    });

    it('fremdes Modul, unbekannte Nummer, Modul ohne Eingriff: 404, nichts geändert', async () => {
      const fremd = await anlegen('Idee', 'andere');

      expect((await quittieren(fremd, { vorgang_id: 'a' }, 'ideen')).status).toBe(404);
      expect((await quittieren('999999', { vorgang_id: 'a' })).status).toBe(404);
      expect((await quittieren(fremd, { vorgang_id: 'a' }, 'ohne')).status).toBe(404);
      expect(await quittungen()).toEqual([]);
    });

    it.each([
      ['leer', { vorgang_id: '' }],
      ['201 Zeichen', { vorgang_id: 'x'.repeat(201) }],
      ['mit U+0000', { vorgang_id: 'a\u0000b' }],
      ['ohne vorgang_id', {}],
      ['mit weiterem Feld', { vorgang_id: 'a', titel: 'x' }],
    ])('weist eine Vorgangs-ID %s ab: 400', async (_name, rumpf) => {
      const id = await anlegen('Idee');

      expect((await quittieren(id, rumpf)).status).toBe(400);
      expect((await quittieren('abc', { vorgang_id: 'a' })).status).toBe(400);
      expect(await quittungen()).toEqual([]);
    });

    it('nur mit dem Recht modul_schreiben: 403 mit vorgang_lesen', async () => {
      const id = await anlegen('Idee');

      expect((await quittieren(id, { vorgang_id: 'a' }, 'ideen', lesen)).status).toBe(403);
      expect(await quittungen()).toEqual([]);
    });
  });
});
