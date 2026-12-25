/**
 * `modul-einspielen` mit einem Manifest (COPI-258) und die Spalte `Format` in `module-auflisten`, gegen eine echte
 * PostgreSQL. Aufbau wie `cli-modul-datenbank.test.ts`.
 *
 * Läuft nur mit `TEST_DATABASE_URL`.
 */
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MANIFEST_OHNE_ANSICHT } from '../src/module/modul-speicher.js';
import { cliAusfuehren } from '../src/cli/befehle.js';
import type { ModulManifest } from '../src/module/manifest/schema.js';
import { modulEinspielen } from '../src/module/modul-speicher.js';
import { testDatenbankUrl } from './testdatenbank.js';

const ANSICHT = [
  'ansicht:',
  '  kennung: manifest-modul',
  '  menuename: "Manifest-Modul"',
  '  ansicht: liste-detail',
  '  view: v_modul_manifest_ok',
  '  spalten:',
  '    - { name: titel, label: "Titel" }',
  '  rollen: [betriebs_admin]',
  '  eingriffe: []',
];

function manifestBauen(optionen: { readonly kern?: string; readonly version?: string; readonly ansicht?: boolean; readonly zusatz?: readonly string[] } = {}): string {
  return [
    'manifest: 1',
    'kennung: manifest-modul',
    'name: Manifest-Modul',
    `version: ${optionen.version ?? '1.0.0'}`,
    'lizenz: Apache-2.0',
    'herausgeber: Beispiel GmbH',
    `kern: "${optionen.kern ?? '>=1.8.0'}"`,
    'gruppe: { kennung: manifest-modul, name: Manifest-Modul }',
    'menue: []',
    'widgets: []',
    'einstellungen: []',
    'rechte: []',
    'agenten: []',
    'ereignisse: []',
    ...(optionen.ansicht === false ? [] : ANSICHT),
    ...(optionen.zusatz ?? []),
    '',
  ].join('\n');
}

const BLOCK = [
  'kennung: block-modul',
  'menuename: "Block-Modul"',
  'ansicht: liste-detail',
  'view: v_modul_manifest_ok',
  'spalten:',
  '  - { name: titel, label: "Titel" }',
  'rollen: [betriebs_admin]',
  'eingriffe: []',
  '',
].join('\n');

describe.skipIf(!testDatenbankUrl)('Server-Kommando: Manifeste (echte Datenbank)', () => {
  let pool: pg.Pool;

  async function laufen(argumente: string[], eingabe = ''): Promise<{ code: number; stdout: string; stderr: string }> {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const code = await cliAusfuehren(argumente, {
      pool,
      basisUrl: 'http://localhost:3000',
      ausgabe: (zeile) => stdout.push(zeile),
      fehlerausgabe: (zeile) => stderr.push(zeile),
      eingabeLesen: () => Promise.resolve(eingabe),
    });
    return { code, stdout: stdout.join('\n'), stderr: stderr.join('\n') };
  }

  async function zeilen(): Promise<readonly { version: number; aktiv: boolean; manifest: unknown }[]> {
    const ergebnis = await pool.query<{ version: number; aktiv: boolean; manifest: unknown }>(
      `SELECT version::int AS version, aktiv, manifest FROM cockpit.modul ORDER BY kennung, version`,
    );
    return ergebnis.rows;
  }

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: testDatenbankUrl });
    await pool.query(`
      CREATE TABLE IF NOT EXISTS cockpit.modul_manifest_quelle (
        id              bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        titel           text        NOT NULL,
        status          text        NOT NULL,
        aktualisiert_am timestamptz NOT NULL DEFAULT now()
      );
      CREATE OR REPLACE VIEW cockpit.v_modul_manifest_ok AS
        SELECT id::text AS id, titel, status, aktualisiert_am FROM cockpit.modul_manifest_quelle;
    `);
  });

  beforeEach(async () => {
    await pool.query('DELETE FROM cockpit.modul');
  });

  afterAll(async () => {
    await pool.query('DELETE FROM cockpit.modul');
    await pool.query(`DROP VIEW IF EXISTS cockpit.v_modul_manifest_ok; DROP TABLE IF EXISTS cockpit.modul_manifest_quelle;`);
    await pool.end();
  });

  it('spielt ein Manifest ein und markiert es als aktiv', async () => {
    const lauf = await laufen(['modul-einspielen'], manifestBauen());

    expect(lauf.stderr).toBe('');
    expect(lauf.code).toBe(0);
    expect(lauf.stdout).toContain('manifest-modul');
    const [zeile] = await zeilen();
    expect(zeile?.aktiv).toBe(true);
    expect(zeile?.manifest).not.toBeNull();
    expect(zeile?.manifest).toMatchObject({ kennung: 'manifest-modul', version: '1.0.0' });
  });

  it('neue Version einer Bestandskennung als Manifest', async () => {
    const bestand = BLOCK.replace('block-modul', 'manifest-modul');
    expect((await laufen(['modul-einspielen'], bestand)).code).toBe(0);

    const lauf = await laufen(['modul-einspielen'], manifestBauen());

    expect(lauf.code).toBe(0);
    expect(lauf.stdout).toContain('Version:    2');
    const alle = await zeilen();
    expect(alle.map((z) => [z.version, z.aktiv])).toEqual([[1, false], [2, true]]);
    expect(alle[0]?.manifest).toBeNull();
    expect(alle[1]?.manifest).not.toBeNull();
  });

  it('lehnt ein Manifest für einen neueren Kern ab', async () => {
    const lauf = await laufen(['modul-einspielen'], manifestBauen({ kern: '>=99.0.0' }));

    expect(lauf.code).toBe(1);
    expect(lauf.stderr).toContain('Das Modul manifest-modul braucht Cockpit >=99.0.0, installiert ist ');
    expect(lauf.stderr).toMatch(/installiert ist \d+\.\d+\.\d+/);
    expect(await zeilen()).toEqual([]);
  });

  it('lehnt ein Manifest ohne ansicht ab', async () => {
    const lauf = await laufen(['modul-einspielen'], manifestBauen({ ansicht: false }));

    expect(lauf.code).toBe(1);
    expect(lauf.stderr).toContain(MANIFEST_OHNE_ANSICHT);
    expect(await zeilen()).toEqual([]);
  });

  it('lehnt ein Manifest mit code ab', async () => {
    const lauf = await laufen(['modul-einspielen'], manifestBauen({ zusatz: ['code: { api: 1, einstieg: code/index.mjs }'] }));

    expect(lauf.code).toBe(1);
    expect(lauf.stderr).toContain('Module mit Code spielt nur der Installer ein.');
    expect(await zeilen()).toEqual([]);
  });

  it('meldet ein unbekanntes Manifest-Format statt Blockfehlern', async () => {
    const lauf = await laufen(['modul-einspielen'], manifestBauen().replace('manifest: 1', 'manifest: 2'));

    expect(lauf.code).toBe(1);
    expect(lauf.stderr).toBe('Manifest-Format 2 kennt dieser Kern nicht.');
    expect(await zeilen()).toEqual([]);
  });

  it('lehnt einen Block mit der Kennung kern ab, ohne zu schreiben', async () => {
    const lauf = await laufen(['modul-einspielen'], BLOCK.replace('block-modul', 'kern'));

    expect(lauf.code).toBe(1);
    expect(lauf.stderr).toContain('gehört dem Kern');
    expect(await zeilen()).toEqual([]);
  });

  it('modulEinspielen prüft ein übergebenes Manifest erneut', async () => {
    const ergebnis = await modulEinspielen(pool, { rohtext: 'manifest: 1', akteur: 'test', manifest: { manifest: 1, kennung: 'manifest-modul' } as unknown as ModulManifest });

    expect(ergebnis.ok).toBe(false);
    expect(!ergebnis.ok && ergebnis.grund).toContain('Modul-Manifest ungültig');
    expect(await zeilen()).toEqual([]);
  });

  it('module-auflisten zeigt Format', async () => {
    await laufen(['modul-einspielen'], BLOCK);
    await laufen(['modul-einspielen'], manifestBauen({ version: '2.3.4' }));

    const lauf = await laufen(['module-auflisten']);

    expect(lauf.stdout).toMatch(/block-modul .*Format: Block/);
    expect(lauf.stdout).toMatch(/manifest-modul .*Format: Manifest 2\.3\.4/);
  });

  it('ein Block wird weiterhin eingespielt wie bisher', async () => {
    const lauf = await laufen(['modul-einspielen'], BLOCK);

    expect(lauf.code).toBe(0);
    expect(lauf.stdout).toContain('block-modul');
    expect((await zeilen())[0]?.manifest).toBeNull();
  });
});
