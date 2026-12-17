/**
 * Anordnen im Bearbeiten-Modus (COPI-264, Task 3) gegen eine echte PostgreSQL: `POST /dashboard/:id/anordnung` speichert
 * die ganze Anordnung oder nichts, `POST /dashboard/:id/widget/:wid/platz` (Formular ohne Maus) setzt ein Widget, das
 * Hinzufügen nimmt die Standardgröße des Widgets, und die Bearbeiten-Seite trägt Gridstack und die Formulare.
 * Läuft nur mit `TEST_DATABASE_URL`.
 */
import type { FastifyInstance } from 'fastify';
import { Writable } from 'node:stream';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Rolle, Zugang } from '../src/auth/berechtigung.js';
import { buildApp } from '../src/server/app.js';
import { dashboardsAbraeumen, FORMULAR_KOPF } from './hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

const ICH = 'dashboard-anordnung-ich';
const ANDERE = 'dashboard-anordnung-andere';
const HERKUNFT = { host: 'localhost:3000', origin: 'http://localhost:3000' };

type Platz = readonly [number, number, number, number];

describe.skipIf(!testDatenbankUrl)('Dashboard anordnen (echte Datenbank)', () => {
  let pool: pg.Pool;
  let app: FastifyInstance;
  let rolle: Rolle;

  const holen = (pfad: string) => app.inject({ method: 'GET', url: pfad });
  const senden = (pfad: string, felder: Record<string, string>, kopf: Record<string, string> = HERKUNFT) =>
    app.inject({ method: 'POST', url: pfad, headers: { ...FORMULAR_KOPF, ...kopf }, payload: new URLSearchParams(felder).toString() });
  const anordnen = (id: number, eintraege: unknown, kopf?: Record<string, string>) =>
    senden(`/dashboard/${String(id)}/anordnung`, { anordnung: typeof eintraege === 'string' ? eintraege : JSON.stringify(eintraege) }, kopf);

  async function dashboard(werte: { besitzer?: string; rolle?: Rolle } = { besitzer: ICH }): Promise<number> {
    const ergebnis = await pool.query<{ id: string }>('INSERT INTO cockpit.dashboard (titel, besitzer_id, rolle, erstellt_von) VALUES ($1, $2, $3, $4) RETURNING id', [
      'Anordnen',
      werte.besitzer ?? null,
      werte.rolle ?? null,
      ICH,
    ]);
    return Number(ergebnis.rows[0]?.id);
  }
  async function widget(dashboardId: number, position: number, groesse = '1x1', platz?: Platz, schluessel = 'kern.agenten-status'): Promise<number> {
    const ergebnis = await pool.query<{ id: string }>(
      'INSERT INTO cockpit.dashboard_widget (dashboard_id, schluessel, position, groesse, x, y, b, h) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id',
      [dashboardId, schluessel, position, groesse, ...(platz ?? [null, null, null, null])],
    );
    return Number(ergebnis.rows[0]?.id);
  }
  async function plaetze(dashboardId: number): Promise<Record<number, Platz | null>> {
    const zeilen = await pool.query<{ id: string; x: number | null; y: number | null; b: number | null; h: number | null }>(
      'SELECT id, x, y, b, h FROM cockpit.dashboard_widget WHERE dashboard_id = $1 AND geloescht_am IS NULL',
      [dashboardId],
    );
    return Object.fromEntries(zeilen.rows.map((zeile) => [Number(zeile.id), zeile.x === null ? null : ([zeile.x, zeile.y, zeile.b, zeile.h] as Platz)]));
  }
  /** Ein Dashboard mit zwei Widgets im alten Modus (ohne gespeicherten Platz). */
  async function zweiOhnePlatz(): Promise<{ id: number; a: number; b: number }> {
    const id = await dashboard();
    return { id, a: await widget(id, 0, '2x1'), b: await widget(id, 1) };
  }

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: testDatenbankUrl });
    for (const id of [ICH, ANDERE]) {
      await pool.query(`INSERT INTO cockpit."user" (id, name, email, "emailVerified", rolle) VALUES ($1, 'Anordnen', $2, true, 'betriebs_admin') ON CONFLICT (id) DO NOTHING`, [
        id,
        `${id}@example.org`,
      ]);
    }
  });

  afterAll(async () => {
    await dashboardsAbraeumen(pool);
    await pool.query('DELETE FROM cockpit."user" WHERE id = ANY($1)', [[ICH, ANDERE]]);
    await pool.end();
  });

  beforeEach(async () => {
    await dashboardsAbraeumen(pool);
    rolle = 'betreuer';
    const zugangLesen = (): Promise<Zugang> => Promise.resolve({ angemeldet: true, rolle, zweiterFaktorAktiv: true, benutzerId: ICH });
    app = buildApp(
      { nodeEnv: 'test' },
      {
        pool,
        sitzungLesen: () => Promise.resolve({ sitzungVorhanden: true, zweiterFaktorAktiv: true }),
        zugangLesen,
        logStrom: new Writable({ write: (_t, _k, fertig) => fertig() }),
      },
    );
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  describe('POST /dashboard/:id/anordnung', () => {
    it('speichert eine gültige Anordnung für alle Widgets und führt zurück aufs Dashboard, das dann im Raster steht', async () => {
      const { id, a, b } = await zweiOhnePlatz();

      const antwort = await anordnen(id, [
        { id: a, x: 0, y: 5, b: 6, h: 5 },
        { id: b, x: 6, y: 0, b: 6, h: 4 },
      ]);

      expect(antwort.statusCode).toBe(303);
      expect(antwort.headers.location).toBe(`/dashboard/${String(id)}`);
      expect(await plaetze(id)).toEqual({ [a]: [0, 5, 6, 5], [b]: [6, 0, 6, 4] });
      const html = (await holen(`/dashboard/${String(id)}`)).body;
      expect(html).toContain('class="dashboard-gitter"');
      expect(html).toMatch(/rx-6 rb-6 ry-0 rh-4/);
      expect(html).toMatch(/rx-0 rb-6 ry-5 rh-5/);
    });

    it('ein Rollen-Dashboard führt nach dem Speichern zurück in die Verwaltung', async () => {
      rolle = 'betriebs_admin';
      const id = await dashboard({ rolle: 'betrieb_mitarbeiter' });
      const a = await widget(id, 0, '1x1', undefined, 'kern.meldungen-letzte');

      const antwort = await anordnen(id, [{ id: a, x: 2, y: 1, b: 4, h: 4 }]);

      expect(antwort.statusCode).toBe(303);
      expect(antwort.headers.location).toBe('/verwaltung/system/dashboards');
    });

    it('ohne Anordnung (Fertig ohne Skript) ändert nichts und führt zurück', async () => {
      const { id, a, b } = await zweiOhnePlatz();

      const antwort = await anordnen(id, '');

      expect(antwort.statusCode).toBe(303);
      expect(await plaetze(id)).toEqual({ [a]: null, [b]: null });
    });

    it.each([
      ['Überlappung', (a: number, b: number) => [{ id: a, x: 0, y: 0, b: 8, h: 4 }, { id: b, x: 4, y: 2, b: 4, h: 4 }], 'überlappen'],
      ['über den rechten Rand', (a: number, b: number) => [{ id: a, x: 6, y: 0, b: 8, h: 4 }, { id: b, x: 0, y: 4, b: 4, h: 4 }], '12 Spalten'],
      ['unter der Mindestgröße', (a: number, b: number) => [{ id: a, x: 0, y: 0, b: 3, h: 4 }, { id: b, x: 4, y: 0, b: 4, h: 4 }], 'Das Widget „Agenten-Status“ darf nicht kleiner'],
      ['über Zeile 200 hinaus', (a: number, b: number) => [{ id: a, x: 0, y: 197, b: 4, h: 4 }, { id: b, x: 4, y: 0, b: 4, h: 4 }], 'Zeile 200'],
      ['zu hoch', (a: number, b: number) => [{ id: a, x: 0, y: 0, b: 4, h: 17 }, { id: b, x: 4, y: 0, b: 4, h: 4 }], 'Höhe 1 bis 16'],
      ['ein Widget fehlt', (a: number) => [{ id: a, x: 0, y: 0, b: 4, h: 4 }], 'passt nicht'],
      ['ein Widget doppelt', (a: number, b: number) => [{ id: a, x: 0, y: 0, b: 4, h: 4 }, { id: a, x: 4, y: 0, b: 4, h: 4 }, { id: b, x: 8, y: 0, b: 4, h: 4 }], 'passt nicht'],
      ['ein fremdes Widget', (a: number, b: number) => [{ id: a, x: 0, y: 0, b: 4, h: 4 }, { id: b + 1000, x: 4, y: 0, b: 4, h: 4 }], 'passt nicht'],
      ['keine ganze Zahl', (a: number, b: number) => [{ id: a, x: 0.5, y: 0, b: 4, h: 4 }, { id: b, x: 4, y: 0, b: 4, h: 4 }], 'nicht lesen'],
      ['ein Feld zu viel', (a: number, b: number) => [{ id: a, x: 0, y: 0, b: 4, h: 4, z: 1 }, { id: b, x: 4, y: 0, b: 4, h: 4 }], 'nicht lesen'],
      ['ein Text statt einer Zahl', (a: number, b: number) => [{ id: a, x: '0', y: 0, b: 4, h: 4 }, { id: b, x: 4, y: 0, b: 4, h: 4 }], 'nicht lesen'],
      ['kein JSON', () => '[{', 'nicht lesen'],
      ['ein Objekt statt einer Liste', (a: number) => ({ id: a }), 'nicht lesen'],
      ['mehr als 30 Einträge', (a: number) => Array.from({ length: 31 }, (_l, i) => ({ id: a, x: 0, y: i, b: 4, h: 4 })), 'nicht lesen'],
    ])('weist ab mit 422 und Hinweis, nichts gespeichert: %s', async (_fall, anordnung, hinweis) => {
      const { id, a, b } = await zweiOhnePlatz();

      const antwort = await anordnen(id, anordnung(a, b));

      expect(antwort.statusCode).toBe(422);
      expect(antwort.body).toContain(hinweis);
      expect(antwort.body).toContain('Dashboard bearbeiten');
      expect(await plaetze(id)).toEqual({ [a]: null, [b]: null });
    });

    it('ein fremdes Dashboard gibt die neutrale 404 und speichert nichts', async () => {
      const id = await dashboard({ besitzer: ANDERE });
      const a = await widget(id, 0);

      const antwort = await anordnen(id, [{ id: a, x: 4, y: 0, b: 4, h: 4 }]);

      expect(antwort.statusCode).toBe(404);
      expect(await plaetze(id)).toEqual({ [a]: null });
    });

    it('ohne Herkunft aus dem Cockpit (CSRF) abgewiesen, nichts gespeichert', async () => {
      const { id, a, b } = await zweiOhnePlatz();
      const anordnung = [
        { id: a, x: 0, y: 4, b: 8, h: 4 },
        { id: b, x: 0, y: 0, b: 4, h: 4 },
      ];

      expect((await anordnen(id, anordnung, { host: 'localhost:3000' })).statusCode).toBe(403);
      expect((await anordnen(id, anordnung, { host: 'localhost:3000', origin: 'https://boese.example' })).statusCode).toBe(403);
      expect(await plaetze(id)).toEqual({ [a]: null, [b]: null });
    });
  });

  describe('POST /dashboard/:id/widget/:wid/platz (ohne Maus)', () => {
    it('im alten Modus: setzt das Widget (Spalte und Zeile ab 1) und speichert für die anderen ihren Platz im Fluss', async () => {
      const { id, a, b } = await zweiOhnePlatz();

      const antwort = await senden(`/dashboard/${String(id)}/widget/${String(b)}/platz`, { spalte: '1', zeile: '9', breite: '6', hoehe: '4' });

      expect(antwort.statusCode).toBe(303);
      expect(antwort.headers.location).toBe(`/dashboard/${String(id)}/bearbeiten`);
      expect(await plaetze(id)).toEqual({ [a]: [0, 0, 8, 4], [b]: [0, 8, 6, 4] });
    });

    it('im Raster: ändert nur dieses Widget; eine Überlappung mit einem anderen gibt 422 und ändert nichts', async () => {
      const id = await dashboard();
      const a = await widget(id, 0, '1x1', [0, 0, 4, 4]);
      const b = await widget(id, 1, '1x1', [4, 0, 4, 4]);

      const ueberlappt = await senden(`/dashboard/${String(id)}/widget/${String(b)}/platz`, { spalte: '3', zeile: '1', breite: '4', hoehe: '4' });
      expect(ueberlappt.statusCode).toBe(422);
      expect(ueberlappt.body).toContain('überlappen');
      expect(await plaetze(id)).toEqual({ [a]: [0, 0, 4, 4], [b]: [4, 0, 4, 4] });

      expect((await senden(`/dashboard/${String(id)}/widget/${String(b)}/platz`, { spalte: '9', zeile: '3', breite: '4', hoehe: '6' })).statusCode).toBe(303);
      expect(await plaetze(id)).toEqual({ [a]: [0, 0, 4, 4], [b]: [8, 2, 4, 6] });
    });

    it.each([
      ['eine leere Spalte', { spalte: '', zeile: '1', breite: '4', hoehe: '4' }],
      ['keine Zahl', { spalte: 'eins', zeile: '1', breite: '4', hoehe: '4' }],
      ['Spalte 0', { spalte: '0', zeile: '1', breite: '4', hoehe: '4' }],
      ['über den Rand', { spalte: '10', zeile: '1', breite: '4', hoehe: '4' }],
    ])('weist %s mit 422 ab', async (_fall, felder) => {
      const { id, a, b } = await zweiOhnePlatz();

      expect((await senden(`/dashboard/${String(id)}/widget/${String(b)}/platz`, felder)).statusCode).toBe(422);
      expect(await plaetze(id)).toEqual({ [a]: null, [b]: null });
    });

    it('ein Widget eines anderen Dashboards gibt die neutrale 404', async () => {
      const { id } = await zweiOhnePlatz();
      const fremd = await widget(await dashboard({ besitzer: ANDERE }), 0);

      expect((await senden(`/dashboard/${String(id)}/widget/${String(fremd)}/platz`, { spalte: '1', zeile: '1', breite: '4', hoehe: '4' })).statusCode).toBe(404);
    });
  });

  describe('Rechte beider Anordnungs-Routen', () => {
    const ROUTEN: [string, (id: number, wid: number) => Promise<{ statusCode: number }>][] = [
      ['/anordnung', (id, wid) => anordnen(id, [{ id: wid, x: 4, y: 0, b: 4, h: 4 }])],
      ['/widget/:wid/platz', (id, wid) => senden(`/dashboard/${String(id)}/widget/${String(wid)}/platz`, { spalte: '5', zeile: '1', breite: '4', hoehe: '4' })],
    ];

    it.each(ROUTEN)('%s: ein fremdes eigenes Dashboard gibt die neutrale 404, nichts gespeichert', async (_route, senden404) => {
      const id = await dashboard({ besitzer: ANDERE });
      const a = await widget(id, 0);
      expect((await senden404(id, a)).statusCode).toBe(404);
      expect(await plaetze(id)).toEqual({ [a]: null });
    });

    it.each(ROUTEN)('%s: ein nur mit meiner Rolle geteiltes fremdes Dashboard gibt die neutrale 404, nichts gespeichert', async (_route, senden404) => {
      const id = await dashboard({ besitzer: ANDERE });
      await pool.query('INSERT INTO cockpit.dashboard_teilen (dashboard_id, rolle, geteilt_von) VALUES ($1, $2, $3)', [id, 'betreuer', ANDERE]);
      const a = await widget(id, 0);
      expect((await senden404(id, a)).statusCode).toBe(404);
      expect(await plaetze(id)).toEqual({ [a]: null });
    });

    it.each(ROUTEN)('%s: ein Rollen-Dashboard ohne erscheinungsbild_aendern gibt die neutrale 404, nichts gespeichert', async (_route, senden404) => {
      rolle = 'betrieb_mitarbeiter';
      const id = await dashboard({ rolle: 'betrieb_mitarbeiter' });
      const a = await widget(id, 0);
      expect((await senden404(id, a)).statusCode).toBe(404);
      expect(await plaetze(id)).toEqual({ [a]: null });
    });
  });

  describe('Hinzufügen und alte Aktionen', () => {
    it('ein neues Widget bekommt die Standardgröße des Widgets, eine mitgeschickte Größe zählt nicht', async () => {
      const id = await dashboard();

      expect((await senden(`/dashboard/${String(id)}/widget`, { schluessel: 'kern.meldungen-letzte', groesse: '1x1' })).statusCode).toBe(303);

      const zeile = await pool.query<{ groesse: string }>('SELECT groesse FROM cockpit.dashboard_widget WHERE dashboard_id = $1', [id]);
      expect(zeile.rows[0]?.groesse).toBe('2x1');
    });

    it('ist unten im Raster kein Platz mehr, gibt das Hinzufügen 422 mit Hinweis', async () => {
      const id = await dashboard();
      await widget(id, 0, '1x1', [0, 196, 4, 4]);

      const antwort = await senden(`/dashboard/${String(id)}/widget`, { schluessel: 'kern.agenten-status' });

      expect(antwort.statusCode).toBe(422);
      expect(antwort.body).toContain('kein Platz mehr');
      expect(Object.keys(await plaetze(id))).toHaveLength(1);
    });

    it.each(['hoch', 'runter', 'verschieben', 'groesse'])('die alte Aktion „%s" gibt es nicht mehr (422)', async (aktion) => {
      const { id, b } = await zweiOhnePlatz();

      expect((await senden(`/dashboard/${String(id)}/widget/${String(b)}`, { aktion, nach: '0', groesse: '2x2' })).statusCode).toBe(422);
    });
  });

  describe('GET /dashboard/:id/bearbeiten', () => {
    it('trägt Gridstack, je Widget Platz und Mindestgröße, das Formular „Fertig", „Abbrechen" und die Felder ohne Maus — ohne style', async () => {
      const { id, a, b } = await zweiOhnePlatz();

      const html = (await holen(`/dashboard/${String(id)}/bearbeiten`)).body;

      expect(html).toContain('<link rel="stylesheet" href="/gridstack.css"');
      expect(html).toContain('<script src="/gridstack.js" defer></script>');
      expect(html).toContain('<script type="module" src="/dashboard-raster.js"></script>');
      expect(html).toMatch(new RegExp(`<form method="post" action="/dashboard/${String(id)}/anordnung"[^>]*data-anordnung`));
      expect(html).toContain('<input type="hidden" name="anordnung" value="" />');
      expect(html).toMatch(new RegExp(`<a href="/dashboard/${String(id)}" class="knopf knopf-sekundaer">Abbrechen</a>`));
      expect(html).toMatch(new RegExp(`gs-id="${String(a)}" gs-x="0" gs-y="0" gs-w="8" gs-h="4" gs-min-w="4" gs-min-h="4" gs-max-h="16"`));
      expect(html).toMatch(new RegExp(`gs-id="${String(b)}" gs-x="8" gs-y="0" gs-w="4" gs-h="4"`));
      expect(html).toContain(`action="/dashboard/${String(id)}/widget/${String(b)}/platz"`);
      expect(html).toContain('<details class="raster-genau" open data-raster-genau>');
      expect(html).toContain('Platz und Größe genau einstellen');
      expect(html).toContain(`name="spalte" value="9"`);
      expect(html).toContain('Anordnen mit der Maus ab einer Breite von 1024 Pixeln.');
      expect(html).not.toContain('Nach vorn');
      expect(html).not.toContain('Größe übernehmen');
      expect(html).not.toContain('id="katalog-groesse"');
      expect(html).not.toContain('data-ziehen');
      expect(html).not.toMatch(/\sstyle=/);
    });

    it('liefert Gridstack aus: Skript und Stylesheet, das Stylesheet ohne data:-Bild (CSP img-src)', async () => {
      const skript = await holen('/gridstack.js');
      const stil = await holen('/gridstack.css');

      expect(skript.statusCode).toBe(200);
      expect(skript.headers['content-type']).toContain('text/javascript');
      expect(skript.body).toContain('GridStack');
      expect(skript.body).not.toContain('sourceMappingURL');
      expect(stil.statusCode).toBe(200);
      expect(stil.headers['content-type']).toContain('text/css');
      expect(stil.body).toContain('.grid-stack');
      expect(stil.body).not.toContain('data:');
      expect((await holen('/dashboard-raster.js')).body).toContain('rasterVerdrahten');
    });
  });
});
