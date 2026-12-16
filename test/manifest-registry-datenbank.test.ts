/**
 * `registryLesen` und die Spalte `manifest` gegen eine echte PostgreSQL (COPI-258, Migration 0061).
 *
 * Läuft nur mit `TEST_DATABASE_URL`.
 */
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { modulBlockAusText } from '../src/module/block.js';
import { manifestAusBlock } from '../src/module/manifest/aus-block.js';
import { widgetKatalog, menueEintraege, registryLesen } from '../src/module/manifest/registry.js';
import { betreuerZugriffSetzen } from '../src/module/betreuer-zugriff.js';
import type { ModulManifest } from '../src/module/manifest/schema.js';
import { aktiveModule, modulEinspielen, pruefsummeBerechnen } from '../src/module/modul-speicher.js';
import type { Zugang } from '../src/auth/berechtigung.js';
import { betreuerZugriffeAbraeumen } from './hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

const datenbankUrl = testDatenbankUrl;

function blockObjekt(kennung: string): Record<string, unknown> {
  const ergebnis = modulBlockAusText(
    ['kennung: ' + kennung, 'menuename: "Test"', 'ansicht: liste-detail', 'view: v_modul_test', 'spalten:', '  - { name: titel, label: "Titel" }', 'rollen: [betriebs_admin]', 'eingriffe: []', ''].join('\n'),
  );
  if (!ergebnis.ok) {
    throw new Error(ergebnis.grund);
  }
  return ergebnis.block as unknown as Record<string, unknown>;
}

function manifestZu(kennung: string): ReturnType<typeof manifestAusBlock> {
  const parsed = modulBlockAusText(JSON.stringify({ cockpit: blockObjekt(kennung) }));
  if (!parsed.ok) {
    throw new Error(parsed.grund);
  }
  return manifestAusBlock(parsed.block);
}

describe.skipIf(!datenbankUrl)('Registry liest Manifeste (echte Datenbank)', () => {
  let pool: pg.Pool;

  /** Am Speicher vorbei, wie ein Fehler in der Datenbank es täte. */
  async function einfuegen(kennung: string, block: unknown, manifest: unknown): Promise<void> {
    const roh = `roh ${kennung}`;
    await pool.query(
      `INSERT INTO cockpit.modul (kennung, version, block, manifest, block_roh, pruefsumme, eingespielt_von, aktiv, aktiv_seit)
       VALUES ($1, 1, $2::jsonb, $3::jsonb, $4, $5, 'test', true, now())`,
      [kennung, JSON.stringify(block), manifest === null ? null : JSON.stringify(manifest), roh, pruefsummeBerechnen(roh)],
    );
  }

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: datenbankUrl });
    await pool.query(
      `CREATE OR REPLACE VIEW cockpit.v_modul_registry_test AS
         SELECT '1'::text AS id, 'Titel'::text AS titel, 'offen'::text AS status, now() AS aktualisiert_am`,
    );
  });
  afterAll(async () => {
    await betreuerZugriffeAbraeumen(pool);
    await pool.query('DELETE FROM cockpit.modul');
    await pool.query('DROP VIEW IF EXISTS cockpit.v_modul_registry_test');
    await pool.end();
  });
  beforeEach(async () => {
    await betreuerZugriffeAbraeumen(pool);
    await pool.query('DELETE FROM cockpit.modul');
  });

  it('Bestandszeile ohne manifest wird abgeleitet, ausBestand true', async () => {
    await einfuegen('alt', blockObjekt('alt'), null);
    const stand = await registryLesen(pool);
    expect(stand.fehlerhafte).toEqual([]);
    expect(stand.module).toHaveLength(1);
    const [eintrag] = stand.module;
    expect(eintrag?.ausBestand).toBe(true);
    expect(eintrag?.manifest.kennung).toBe('alt');
    expect(eintrag?.manifest.version).toBe('0.0.0');
    expect(eintrag?.betreuerZugriff).toBe('aus');
    expect(eintrag?.block.kennung).toBe('alt');
  });

  it('Zeile mit manifest wird so gelesen, ausBestand false', async () => {
    await einfuegen('neu', blockObjekt('neu'), { ...manifestZu('neu'), version: '1.2.3', lizenz: 'MIT', herausgeber: 'Test' });
    const stand = await registryLesen(pool);
    expect(stand.fehlerhafte).toEqual([]);
    expect(stand.module[0]?.ausBestand).toBe(false);
    expect(stand.module[0]?.manifest.version).toBe('1.2.3');
    expect((await aktiveModule(pool))[0]?.manifest?.version).toBe('1.2.3');
  });

  it('kaputtes manifest in der DB landet in fehlerhafte, übrige Module bleiben', async () => {
    await einfuegen('gut', blockObjekt('gut'), null);
    await einfuegen('kaputt', blockObjekt('kaputt'), { manifest: 1, kennung: 'kaputt', unbekannt: true });
    await einfuegen('fremd', blockObjekt('fremd'), manifestZu('anders'));
    await einfuegen('blockfehler', { kennung: 'blockfehler' }, null);
    const stand = await registryLesen(pool);
    expect(stand.module.map((m) => m.kennung)).toEqual(['gut']);
    expect(stand.fehlerhafte.map((f) => f.kennung).sort()).toEqual(['blockfehler', 'fremd', 'kaputt']);
    expect(stand.fehlerhafte.find((f) => f.kennung === 'kaputt')?.grund).toContain('unbekannt');
    await expect(aktiveModule(pool)).rejects.toThrow();
  });

  it('eine Zeile mit der Kennung kern landet in fehlerhafte', async () => {
    await einfuegen('kern', blockObjekt('kern'), null);
    const stand = await registryLesen(pool);
    expect(stand.module).toEqual([]);
    expect(stand.fehlerhafte).toEqual([{ kennung: 'kern', grund: expect.stringContaining('gehört dem Kern') }]);
  });

  it('aktiveModule liefert ein Modul mit ungültigem Manifest ohne manifest, statt zu werfen', async () => {
    await einfuegen('defekt', blockObjekt('defekt'), { manifest: 1, kennung: 'defekt', unbekannt: true });
    const module = await aktiveModule(pool);
    expect(module.map((m) => m.kennung)).toEqual(['defekt']);
    expect(module[0]?.manifest).toBeUndefined();
    expect(module[0]?.block.kennung).toBe('defekt');
  });

  it('manifest einer eingespielten Zeile ist unveränderlich', async () => {
    await einfuegen('fest', blockObjekt('fest'), null);
    await expect(pool.query(`UPDATE cockpit.modul SET manifest = '{}'::jsonb WHERE kennung = 'fest'`)).rejects.toThrow(/modul_unveraenderlich/);
  });

  it('manifest muss ein Objekt sein', async () => {
    await expect(einfuegen('liste', blockObjekt('liste'), [])).rejects.toThrow(/modul_manifest_objekt/);
  });

  const BLOCK_TEXT = [
    'kennung: einspiel',
    'menuename: "Einspiel"',
    'ansicht: liste-detail',
    'view: v_modul_registry_test',
    'spalten:',
    '  - { name: titel, label: "Titel" }',
    'rollen: [betriebs_admin]',
    'eingriffe: []',
    '',
  ].join('\n');

  const zugang = (rolle: Zugang['rolle']): Zugang => ({ angemeldet: true, rolle, zweiterFaktorAktiv: true, benutzerId: 'k1' });

  it('abgelehntes Manifest lässt Vorversion aktiv', async () => {
    const erst = await modulEinspielen(pool, { rohtext: BLOCK_TEXT, akteur: 'test' });
    expect(erst).toMatchObject({ ok: true, status: 'neu', version: 1 });
    const vorher = await registryLesen(pool);

    const ungueltig = { manifest: 1, kennung: 'einspiel', unbekannt: true } as unknown as ModulManifest;
    const abgelehnt = await modulEinspielen(pool, { rohtext: 'manifest: 1', akteur: 'test', manifest: ungueltig });

    expect(abgelehnt.ok).toBe(false);
    const nachher = await registryLesen(pool);
    expect(nachher.module.map((m) => [m.kennung, m.version])).toEqual(vorher.module.map((m) => [m.kennung, m.version]));
    expect(nachher.module[0]?.version).toBe(1);
  });

  it('identischer Neu-Import legt keine Zeile an', async () => {
    await modulEinspielen(pool, { rohtext: BLOCK_TEXT, akteur: 'test' });
    const zweit = await modulEinspielen(pool, { rohtext: BLOCK_TEXT, akteur: 'test' });

    expect(zweit).toMatchObject({ ok: true, status: 'unveraendert', version: 1 });
    const zeilen = await pool.query(`SELECT 1 FROM cockpit.modul WHERE kennung = 'einspiel'`);
    expect(zeilen.rowCount).toBe(1);
  });

  it('Betreuer mit Freigabe lesen sieht das Menü eines Fachmoduls', async () => {
    await modulEinspielen(pool, { rohtext: BLOCK_TEXT, akteur: 'test' });
    const ohne = menueEintraege(await registryLesen(pool), zugang('betreuer'));
    expect(ohne.map((e) => e.modul)).not.toContain('einspiel');

    await betreuerZugriffSetzen(pool, { kennung: 'einspiel', stufe: 'lesen' });
    const mit = menueEintraege(await registryLesen(pool), zugang('betreuer'));
    expect(mit.map((e) => e.modul)).toContain('einspiel');
  });

  it('betriebs_admin-Katalog enthält keine Widgets mit technik_sehen', async () => {
    const katalog = widgetKatalog(await registryLesen(pool), zugang('betriebs_admin')).map((w) => w.schluessel);
    expect(katalog).toEqual(expect.arrayContaining(['kern.agenten-status']));
    for (const technik of ['kern.ki-verbrauch', 'kern.server-zustand', 'kern.freigaben-offen', 'kern.zustand', 'kern.woche']) {
      expect(katalog).not.toContain(technik);
    }
  });

  it('aktiveModule enthält keine kern-Zeile', async () => {
    await einfuegen('kern', blockObjekt('kern'), null);
    await einfuegen('gut', blockObjekt('gut'), null);
    expect((await aktiveModule(pool)).map((m) => m.kennung)).toEqual(['gut']);
  });
});
