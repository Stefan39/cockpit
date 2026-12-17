/**
 * Raster der Dashboard-Widgets (COPI-264, Migration 0076) gegen eine echte PostgreSQL: Bedingungen der Spalten, Rücknahme,
 * Lesen mit berechnetem Platz, Speichern der Anordnung und Hinzufügen. Läuft nur mit `TEST_DATABASE_URL`.
 */
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AnordnungUngueltig, flussAnordnung } from '../src/dashboard/anordnung.js';
import { anordnungSpeichern, dashboardAnlegen, dashboardLesen, widgetGroesseSetzen, widgetHinzufuegen, widgetsOrdnen } from '../src/dashboard/dashboard-speicher.js';
import { migrationenAnwenden, migrationZuruecknehmen } from '../src/datenbank/migrationen.js';
import { dashboardsAbraeumen } from './hilfen.js';
import { leereDatenbankAnlegen, LEERE_DATENBANK_TIMEOUT_MS } from './leere-datenbank.js';
import { testDatenbankUrl } from './testdatenbank.js';

const OHNE_MINDEST = new Map<number, { minB: number; minH: number }>();
const ICH = 'dash-anordnung-ich';

describe.skipIf(!testDatenbankUrl)('Dashboard-Raster (echte Datenbank)', () => {
  let pool: pg.Pool;

  async function dashboard(): Promise<number> {
    const ergebnis = await pool.query<{ id: string }>(`INSERT INTO cockpit.dashboard (titel, besitzer_id, erstellt_von) VALUES ('Raster', $1, $1) RETURNING id`, [ICH]);
    return Number(ergebnis.rows[0]?.id);
  }
  async function widget(dashboardId: number, position: number, groesse: string, platz?: [number, number, number, number]): Promise<number> {
    const ergebnis = await pool.query<{ id: string }>(
      `INSERT INTO cockpit.dashboard_widget (dashboard_id, schluessel, position, groesse, x, y, b, h) VALUES ($1, 'kern.zustand', $2, $3, $4, $5, $6, $7) RETURNING id`,
      [dashboardId, position, groesse, ...(platz ?? [null, null, null, null])],
    );
    return Number(ergebnis.rows[0]?.id);
  }
  const plaetze = async (id: number) => (await dashboardLesen(pool, id))?.widgets.map((w) => w.platz);
  const gespeichert = async (id: number) =>
    (await pool.query(`SELECT x, y, b, h, groesse, position FROM cockpit.dashboard_widget WHERE dashboard_id = $1 AND geloescht_am IS NULL ORDER BY id`, [id])).rows;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: testDatenbankUrl });
    await pool.query(`INSERT INTO cockpit."user" (id, name, email, "emailVerified", rolle) VALUES ($1, 'Raster', $2, true, 'betriebs_admin') ON CONFLICT (id) DO NOTHING`, [
      ICH,
      `${ICH}@example.org`,
    ]);
  });
  afterAll(async () => {
    await dashboardsAbraeumen(pool);
    await pool.query('DELETE FROM cockpit."user" WHERE id = $1', [ICH]);
    await pool.end();
  });
  beforeEach(async () => {
    await dashboardsAbraeumen(pool);
  });

  describe('Bedingungen', () => {
    it.each([
      ['nur ein Teil des Platzes', [0, null, 4, 4]],
      ['x + b > 12', [9, 0, 4, 4]],
      ['x > 11', [12, 0, 1, 4]],
      ['b = 0', [0, 0, 0, 4]],
      ['y > 199', [0, 200, 4, 4]],
      ['h > 16', [0, 0, 4, 17]],
      ['h = 0', [0, 0, 4, 0]],
    ])('weist ab: %s', async (_name, p) => {
      const id = await dashboard();
      await expect(
        pool.query(`INSERT INTO cockpit.dashboard_widget (dashboard_id, schluessel, position, groesse, x, y, b, h) VALUES ($1, 'kern.zustand', 0, '1x1', $2, $3, $4, $5)`, [
          id,
          ...p,
        ]),
      ).rejects.toMatchObject({ code: '23514' });
    });

    it('nimmt alle vier oder keins an', async () => {
      const id = await dashboard();
      await widget(id, 0, '1x1');
      await widget(id, 1, '3x2', [0, 199, 12, 16]);
      expect(await gespeichert(id)).toHaveLength(2);
    });
  });

  describe('Lesen', () => {
    it('berechnet den Platz ohne gespeicherten aus dem Fluss', async () => {
      const id = await dashboard();
      await widget(id, 0, '1x1');
      await widget(id, 1, '2x1');
      await widget(id, 2, '1x1');
      expect(await plaetze(id)).toEqual([
        { x: 0, y: 0, b: 4, h: 4 },
        { x: 4, y: 0, b: 8, h: 4 },
        { x: 0, y: 4, b: 4, h: 4 },
      ]);
    });

    it('liest gespeicherte Plätze und legt die ohne Platz danach aus', async () => {
      const id = await dashboard();
      await widget(id, 0, '1x1');
      await widget(id, 1, '1x1', [0, 0, 12, 4]);
      expect(await plaetze(id)).toEqual([
        { x: 0, y: 4, b: 4, h: 4 },
        { x: 0, y: 0, b: 12, h: 4 },
      ]);
    });

    it('lässt die Lücke eines entfernten Widgets stehen', async () => {
      const id = await dashboard();
      const erstes = await widget(id, 0, '1x1', [0, 0, 4, 4]);
      await widget(id, 1, '1x1', [4, 0, 4, 4]);
      await pool.query(`UPDATE cockpit.dashboard_widget SET geloescht_am = now(), geloescht_von = $2 WHERE id = $1`, [erstes, ICH]);
      expect(await plaetze(id)).toEqual([{ x: 4, y: 0, b: 4, h: 4 }]);
    });
  });

  describe('anordnungSpeichern', () => {
    it('schreibt Platz, Größe und Position nach (y, x) in einem Zug', async () => {
      const id = await dashboard();
      const a = await widget(id, 0, '1x1');
      const b = await widget(id, 1, '1x1');
      await anordnungSpeichern(
        pool,
        id,
        [
          { id: a, x: 6, y: 0, b: 6, h: 8 },
          { id: b, x: 0, y: 0, b: 6, h: 4 },
        ],
        OHNE_MINDEST,
      );
      expect(await gespeichert(id)).toEqual([
        { x: 6, y: 0, b: 6, h: 8, groesse: '2x2', position: 1 },
        { x: 0, y: 0, b: 6, h: 4, groesse: '2x1', position: 0 },
      ]);
    });

    it('wirft bei Überlappung und ändert nichts', async () => {
      const id = await dashboard();
      const a = await widget(id, 0, '1x1');
      const b = await widget(id, 1, '1x1');
      await expect(
        anordnungSpeichern(
          pool,
          id,
          [
            { id: a, x: 0, y: 0, b: 6, h: 4 },
            { id: b, x: 3, y: 0, b: 6, h: 4 },
          ],
          OHNE_MINDEST,
        ),
      ).rejects.toBeInstanceOf(AnordnungUngueltig);
      expect(await gespeichert(id)).toEqual([
        { x: null, y: null, b: null, h: null, groesse: '1x1', position: 0 },
        { x: null, y: null, b: null, h: null, groesse: '1x1', position: 1 },
      ]);
    });

    it('wirft bei fremder ID, unterhalb der Mindestgröße und nimmt nicht gelistete Widgets mit ihrem Platz', async () => {
      const id = await dashboard();
      const anderes = await dashboard();
      const a = await widget(id, 0, '1x1', [0, 0, 4, 4]);
      const fremd = await widget(anderes, 0, '1x1');
      const unsichtbar = await widget(id, 1, '1x1', [4, 0, 4, 4]);
      await expect(anordnungSpeichern(pool, id, [{ id: fremd, x: 0, y: 0, b: 4, h: 4 }], OHNE_MINDEST)).rejects.toBeInstanceOf(AnordnungUngueltig);
      await expect(anordnungSpeichern(pool, id, [{ id: a, x: 0, y: 0, b: 2, h: 4 }], new Map([[a, { minB: 4, minH: 4 }]]))).rejects.toBeInstanceOf(AnordnungUngueltig);
      await expect(anordnungSpeichern(pool, id, [{ id: a, x: 3, y: 0, b: 4, h: 4 }], OHNE_MINDEST)).rejects.toBeInstanceOf(AnordnungUngueltig);
      await anordnungSpeichern(pool, id, [{ id: a, x: 0, y: 4, b: 4, h: 4 }], OHNE_MINDEST);
      expect((await gespeichert(id)).map((z) => [z.x, z.y])).toEqual([
        [0, 4],
        [4, 0],
      ]);
      expect(unsichtbar).toBeGreaterThan(0);
    });
  });

  describe('widgetHinzufuegen', () => {
    it('setzt das neue Widget links unter alle anderen', async () => {
      const id = await dashboard();
      await widget(id, 0, '1x1', [0, 0, 4, 4]);
      await widget(id, 1, '1x1', [4, 2, 8, 8]);
      await widgetHinzufuegen(pool, id, 'kern.agenten-status', '2x1');
      expect((await gespeichert(id))[2]).toEqual({
        x: 0,
        y: 10,
        b: 8,
        h: 4,
        groesse: '2x1',
        position: 2,
      });
    });

    it('legt beim Anlegen die Widgets im Fluss aus statt sie zu stapeln', async () => {
      const widgets = [
        { schluessel: 'kern.freigaben-offen', groesse: '1x1' as const },
        { schluessel: 'kern.zustand', groesse: '2x1' as const },
        { schluessel: 'kern.ki-verbrauch', groesse: '1x1' as const },
      ];
      const id = await dashboardAnlegen(pool, {
        titel: 'Kopie',
        besitzerId: ICH,
        von: ICH,
        widgets,
      });
      expect((await gespeichert(id)).every((z) => z.x === null)).toBe(true);
      const erwartet = flussAnordnung(
        widgets.map((w, position) => ({
          id: position,
          position,
          groesse: w.groesse,
        })),
      );
      expect(await plaetze(id)).toEqual([0, 1, 2].map((i) => erwartet.get(i)));
    });

    it('lässt auf einem Dashboard ohne gespeicherten Platz auch das neue Widget ohne Platz', async () => {
      const id = await dashboard();
      await widgetHinzufuegen(pool, id, 'kern.zustand', '1x1');
      expect((await gespeichert(id))[0]).toMatchObject({ x: null, y: null, b: null, h: null });
      const ohne = await dashboard();
      await widget(ohne, 0, '3x2');
      await widgetHinzufuegen(pool, ohne, 'kern.zustand', '1x1');
      expect((await gespeichert(ohne))[1]).toMatchObject({ x: null, y: null, b: null, h: null, position: 1 });
    });

    it('zählt mit gespeicherten Plätzen auch berechnete mit und beginnt unterhalb', async () => {
      const id = await dashboard();
      await widget(id, 0, '3x2', [0, 0, 12, 8]);
      await widget(id, 1, '1x1');
      await widgetHinzufuegen(pool, id, 'kern.zustand', '1x1');
      expect((await gespeichert(id))[2]).toMatchObject({ x: 0, b: 4, h: 4 });
      expect((await gespeichert(id))[2]?.y).toBeGreaterThanOrEqual(8);
    });

    it('ohne gespeicherten Platz bleibt das Dashboard im alten Modus, mit einem gespeicherten gilt das Raster', async () => {
      const alt = await dashboard();
      await widget(alt, 0, '1x1');
      await widgetHinzufuegen(pool, alt, 'kern.zustand', '2x1');
      expect((await dashboardLesen(pool, alt))?.rasterGespeichert).toBe(false);

      const neu = await dashboard();
      await widget(neu, 0, '1x1', [0, 0, 4, 4]);
      await widget(neu, 1, '1x1');
      expect((await dashboardLesen(pool, neu))?.rasterGespeichert).toBe(true);
    });
  });

  describe('widgetsOrdnen und widgetGroesseSetzen', () => {
    it('löschen die Plätze des Dashboards, damit der Fluss gilt', async () => {
      const id = await dashboard();
      const a = await widget(id, 0, '1x1', [0, 0, 4, 4]);
      const b = await widget(id, 1, '1x1', [4, 0, 4, 4]);
      await widgetsOrdnen(pool, id, [b, a]);
      expect((await gespeichert(id)).every((z) => z.x === null)).toBe(true);
      await anordnungSpeichern(
        pool,
        id,
        [
          { id: a, x: 0, y: 0, b: 4, h: 4 },
          { id: b, x: 4, y: 0, b: 4, h: 4 },
        ],
        OHNE_MINDEST,
      );
      await widgetGroesseSetzen(pool, a, '2x1');
      expect((await gespeichert(id)).every((z) => z.x === null)).toBe(true);
    });
  });
});

describe.skipIf(!testDatenbankUrl)('Migration 0076 hoch und runter', { timeout: LEERE_DATENBANK_TIMEOUT_MS }, () => {
  it('fügt die Spalten hinzu und nimmt sie wieder weg', async () => {
    const datenbank = await leereDatenbankAnlegen(testDatenbankUrl ?? '');
    try {
      const pool = datenbank.neuerPool();
      await migrationenAnwenden(pool);
      const spalten = async () =>
        (
          await pool.query(
            `SELECT column_name FROM information_schema.columns WHERE table_schema = 'cockpit' AND table_name = 'dashboard_widget' AND column_name IN ('x','y','b','h') ORDER BY 1`,
          )
        ).rows.map((z) => z.column_name);
      expect(await spalten()).toEqual(['b', 'h', 'x', 'y']);
      for (;;) {
        const id = await migrationZuruecknehmen(pool);
        if (id === undefined || id.startsWith('0076_')) {
          break;
        }
      }
      expect(await spalten()).toEqual([]);
      await migrationenAnwenden(pool);
      expect(await spalten()).toEqual(['b', 'h', 'x', 'y']);
    } finally {
      await datenbank.aufraeumen();
    }
  });
});

describe.skipIf(!testDatenbankUrl)('Migration 0076 mit vorhandenen Zeilen', { timeout: LEERE_DATENBANK_TIMEOUT_MS }, () => {
  it('lässt bestehende Widgets ohne Platz hoch, behält beim Zurücknehmen Größe und Reihenfolge und verwirft nur die Plätze', async () => {
    const datenbank = await leereDatenbankAnlegen(testDatenbankUrl ?? '');
    try {
      const pool = datenbank.neuerPool();
      await migrationenAnwenden(pool);
      for (;;) {
        const id = await migrationZuruecknehmen(pool);
        if (id === undefined || id.startsWith('0076_')) {
          break;
        }
      }
      await pool.query(`INSERT INTO cockpit."user" (id, name, email, "emailVerified", rolle) VALUES ('mig-0076', 'Mig', 'mig-0076@example.org', true, 'betriebs_admin')`);
      const angelegt = await pool.query<{ id: string }>(`INSERT INTO cockpit.dashboard (titel, besitzer_id, erstellt_von) VALUES ('Alt', 'mig-0076', 'mig-0076') RETURNING id`);
      const dashboardId = Number(angelegt.rows[0]?.id);
      await pool.query(
        `INSERT INTO cockpit.dashboard_widget (dashboard_id, schluessel, position, groesse) VALUES ($1, 'kern.zustand', 0, '2x1'), ($1, 'kern.agenten-status', 1, '1x1')`,
        [dashboardId],
      );

      await migrationenAnwenden(pool);
      const gelesen = () =>
        pool.query(`SELECT schluessel, position, groesse, x, y, b, h FROM cockpit.dashboard_widget WHERE dashboard_id = $1 ORDER BY position`, [dashboardId]);
      expect((await gelesen()).rows).toEqual([
        { schluessel: 'kern.zustand', position: 0, groesse: '2x1', x: null, y: null, b: null, h: null },
        { schluessel: 'kern.agenten-status', position: 1, groesse: '1x1', x: null, y: null, b: null, h: null },
      ]);

      await pool.query(`UPDATE cockpit.dashboard_widget SET x = 4, y = 8, b = 8, h = 4, groesse = '2x1' WHERE dashboard_id = $1 AND position = 1`, [dashboardId]);
      for (;;) {
        const id = await migrationZuruecknehmen(pool);
        if (id === undefined || id.startsWith('0076_')) {
          break;
        }
      }
      expect((await pool.query(`SELECT schluessel, position, groesse FROM cockpit.dashboard_widget WHERE dashboard_id = $1 ORDER BY position`, [dashboardId])).rows).toEqual([
        { schluessel: 'kern.zustand', position: 0, groesse: '2x1' },
        { schluessel: 'kern.agenten-status', position: 1, groesse: '2x1' },
      ]);
    } finally {
      await datenbank.aufraeumen();
    }
  });
});
