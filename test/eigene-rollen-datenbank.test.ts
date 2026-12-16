/**
 * Eigene Rollen in der Datenbank (COPI-259, Migration 0065, `eigene-rollen-speicher.ts`): versionierter Stand, Vergabe und
 * Entzug, die Sperre für den Betreuer und das Protokoll. Läuft nur mit `TEST_DATABASE_URL`.
 */
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  eigeneRolleAnlegen,
  eigeneRolleLoeschen,
  eigeneRolleSpeichern,
  eigeneRollenLesen,
  kontoRolleEntziehen,
  kontoRolleVergeben,
  kontoRollenLesen,
} from '../src/auth/eigene-rollen-speicher.js';
import { betreuerZugriffeAbraeumen, kontenLoeschen, protokollMarke, protokollSeit } from './hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

const ADMIN = 'rollen-speicher-admin';
const MITARBEITER = 'rollen-speicher-mitarbeiter';
const BETREUER = 'rollen-speicher-betreuer';

describe.skipIf(!testDatenbankUrl)('Eigene Rollen im Speicher (echte Datenbank)', () => {
  let pool: pg.Pool;

  const konto = (id: string, rolle: string) =>
    pool.query(`INSERT INTO cockpit."user" (id, name, email, "emailVerified", rolle) VALUES ($1, $1, $2, true, $3)`, [id, `${id}@example.org`, rolle]);

  beforeAll(() => {
    pool = new pg.Pool({ connectionString: testDatenbankUrl });
  });

  beforeEach(async () => {
    await betreuerZugriffeAbraeumen(pool);
    await kontenLoeschen(pool);
    await konto(ADMIN, 'betriebs_admin');
    await konto(MITARBEITER, 'betrieb_mitarbeiter');
  });

  afterAll(async () => {
    await kontenLoeschen(pool);
    await pool.end();
  });

  const anlegen = (name = 'Vertrieb', rechte: string[] = ['einladen'], module: string[] = ['akquise']) => eigeneRolleAnlegen(pool, { name, rechte, module, von: ADMIN });

  it('Stand ist versioniert, jüngste gilt', async () => {
    const id = await anlegen();
    expect(await eigeneRolleSpeichern(pool, id, { name: 'Vertrieb 2', rechte: ['chat_nutzen'], module: [], von: ADMIN })).toBe(true);

    expect(await eigeneRollenLesen(pool)).toEqual([{ id, name: 'Vertrieb 2', rechte: ['chat_nutzen'], module: [] }]);
    expect((await pool.query('SELECT 1 FROM cockpit.eigene_rolle_stand WHERE rolle_id = $1', [id])).rowCount).toBe(2);
  });

  it('lässt einen angehängten Stand nicht nachträglich ändern', async () => {
    const id = await anlegen();
    await expect(pool.query('UPDATE cockpit.eigene_rolle_stand SET name = $1 WHERE rolle_id = $2', ['Anders', id])).rejects.toThrow('eigene_rolle_stand_bleibt');
  });

  it('Betreuer kann keine eigene Rolle bekommen', async () => {
    await betreuerZugriffeAbraeumen(pool);
    await konto(BETREUER, 'betreuer');
    const id = await anlegen();
    await expect(kontoRolleVergeben(pool, BETREUER, id, ADMIN)).rejects.toThrow('konto_eigene_rolle_kein_betreuer');
    expect(await kontoRollenLesen(pool, BETREUER)).toEqual([]);
  });

  it('vergibt eine Rolle einmal und liest sie am Konto', async () => {
    const id = await anlegen();
    expect(await kontoRolleVergeben(pool, MITARBEITER, id, ADMIN)).toBe(true);
    expect(await kontoRolleVergeben(pool, MITARBEITER, id, ADMIN)).toBe(false);
    expect(await kontoRollenLesen(pool, MITARBEITER)).toEqual([{ id, name: 'Vertrieb', rechte: ['einladen'], module: ['akquise'] }]);
    expect(await kontoRollenLesen(pool, ADMIN)).toEqual([]);
  });

  it('entzogene Rolle zählt nicht, und lässt sich erneut vergeben', async () => {
    const id = await anlegen();
    await kontoRolleVergeben(pool, MITARBEITER, id, ADMIN);
    expect(await kontoRolleEntziehen(pool, MITARBEITER, id, ADMIN)).toBe(true);
    expect(await kontoRolleEntziehen(pool, MITARBEITER, id, ADMIN)).toBe(false);
    expect(await kontoRollenLesen(pool, MITARBEITER)).toEqual([]);

    expect(await kontoRolleVergeben(pool, MITARBEITER, id, ADMIN)).toBe(true);
    expect(await kontoRollenLesen(pool, MITARBEITER)).toHaveLength(1);
  });

  it('gelöschte Rolle zählt für niemanden und lässt sich nicht mehr vergeben oder ändern', async () => {
    const id = await anlegen();
    await kontoRolleVergeben(pool, MITARBEITER, id, ADMIN);
    expect(await eigeneRolleLoeschen(pool, id, ADMIN)).toBe(true);
    expect(await eigeneRolleLoeschen(pool, id, ADMIN)).toBe(false);

    expect(await eigeneRollenLesen(pool)).toEqual([]);
    expect(await kontoRollenLesen(pool, MITARBEITER)).toEqual([]);
    expect(await kontoRolleVergeben(pool, ADMIN, id, ADMIN)).toBe(false);
    expect(await eigeneRolleSpeichern(pool, id, { name: 'X', rechte: [], module: [], von: ADMIN })).toBe(false);
  });

  it('protokolliert Anlegen, Ändern, Löschen, Vergeben und Entziehen mit Kennungen', async () => {
    const marke = await protokollMarke(pool);
    const id = await anlegen();
    await eigeneRolleSpeichern(pool, id, { name: 'V2', rechte: [], module: [], von: ADMIN });
    await kontoRolleVergeben(pool, MITARBEITER, id, ADMIN);
    await kontoRolleEntziehen(pool, MITARBEITER, id, ADMIN);
    await eigeneRolleLoeschen(pool, id, ADMIN);

    const zeilen = (await protokollSeit(pool, marke)).filter((zeile) => zeile.art.startsWith('eigene_rolle_'));
    expect(zeilen.map((zeile) => [zeile.art, zeile.akteur, zeile.ziel, zeile.einzelheiten])).toEqual([
      ['eigene_rolle_geaendert', ADMIN, null, { rolle_id: id, weg: 'angelegt' }],
      ['eigene_rolle_geaendert', ADMIN, null, { rolle_id: id, weg: 'geaendert' }],
      ['eigene_rolle_vergeben', ADMIN, MITARBEITER, { rolle_id: id }],
      ['eigene_rolle_entzogen', ADMIN, MITARBEITER, { rolle_id: id }],
      ['eigene_rolle_geaendert', ADMIN, null, { rolle_id: id, weg: 'geloescht' }],
    ]);
  });

  it('weist einen zu langen Namen ab und legt dann nichts an (Transaktion)', async () => {
    await expect(anlegen('x'.repeat(41))).rejects.toThrow();
    expect((await pool.query('SELECT 1 FROM cockpit.eigene_rolle')).rowCount).toBe(0);
  });
});
