/**
 * `kern-update` (COPI-261, Etappe 4d): die Befehle, mit denen ein Skript auf dem Server einen freigegebenen Antrag der Art
 * `cockpit-image` ausführt, und das Ereignis `kern.update-fehlgeschlagen`, gleich ob der Fehlschlag über das Kommando oder
 * über die Agenten-API gemeldet wird.
 *
 * Die Datenbank-Tests laufen nur mit `TEST_DATABASE_URL` und räumen dort `cockpit.eingriff`, `cockpit.instanz`,
 * `cockpit.api_token` und die Ereignisse dazu ab.
 */
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { befehlLesen, cliAusfuehren } from '../src/cli/befehle.js';
import { poolEinstellungen } from '../src/cli/kern-update.js';
import { apiTokenAnlegen } from '../src/intern/token-speicher.js';
import { buildApp } from '../src/server/app.js';
import type { EingriffStatus } from '../src/status/eingriff.js';
import { updateFehlschlaegeMelden } from '../src/status/update-fehlschlag-melden.js';
import { eingriffIn, protokollMarke, protokollSeit } from './hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

const ZIEL = `sha256:${'b'.repeat(64)}`;
const STATUS: readonly EingriffStatus[] = ['beantragt', 'freigegeben', 'laeuft', 'erledigt', 'fehlgeschlagen', 'zurueckgezogen'];
const GRUENDE = [
  ['platz', 'Auf dem Server ist nicht genug Platz.'],
  ['sicherung', 'Die Sicherung vor dem Update ist gescheitert.'],
  ['laden', 'Das neue Image ließ sich nicht laden.'],
  ['version', 'Die Version im Image passt nicht zum Antrag.'],
  ['migration', 'Die Migration der Datenbank ist gescheitert.'],
  ['start', 'Das Cockpit ist mit dem neuen Image nicht gestartet.'],
] as const;

describe('kern-update: die Bedienung', () => {
  it.each([
    [['kern-update', 'naechster'], { befehl: 'kern-update', aktion: 'naechster' }],
    [['kern-update', 'start', '7'], { befehl: 'kern-update', aktion: 'start', id: 7 }],
    [['kern-update', 'status', '7'], { befehl: 'kern-update', aktion: 'status', id: 7 }],
    [['kern-update', 'fehlgeschlagen', '7', 'platz'], { befehl: 'kern-update', aktion: 'fehlgeschlagen', id: 7, grund: 'platz' }],
  ])('liest %j', (argumente, erwartet) => {
    expect(befehlLesen(argumente)).toEqual(erwartet);
  });

  it.each([
    ['ohne Aktion', ['kern-update']],
    ['mit unbekannter Aktion', ['kern-update', 'erledigt', '7']],
    ['naechster mit Nummer', ['kern-update', 'naechster', '7']],
    ['start ohne Nummer', ['kern-update', 'start']],
    ['start mit zu viel', ['kern-update', 'start', '7', 'platz']],
    ['status mit keiner Nummer', ['kern-update', 'status', '07']],
    ['status mit zu großer Nummer', ['kern-update', 'status', '2147483648']],
    ['fehlgeschlagen ohne Grund', ['kern-update', 'fehlgeschlagen', '7']],
    ['fehlgeschlagen mit freiem Grund', ['kern-update', 'fehlgeschlagen', '7', 'irgendwas']],
    ['fehlgeschlagen mit einer Eigenschaft von Object', ['kern-update', 'fehlgeschlagen', '7', 'toString']],
    ['mit fremder Option', ['kern-update', 'naechster', '--id', '7']],
  ])('lehnt ab: %s', (_name, argumente) => {
    expect(befehlLesen(argumente)).toHaveProperty('fehler');
  });
});

describe('kern-update: die Zeitgrenzen der Datenbankverbindung', () => {
  it('gelten nur für kern-update, nie für andere Befehle wie migrieren', () => {
    expect(poolEinstellungen('kern-update', 'postgres://x')).toEqual({
      connectionString: 'postgres://x',
      connectionTimeoutMillis: 5_000,
      lock_timeout: 5_000,
      statement_timeout: 8_000,
      query_timeout: 10_000,
    });
    expect(poolEinstellungen('migrieren', 'postgres://x')).toEqual({ connectionString: 'postgres://x' });
    expect(poolEinstellungen(undefined, undefined)).toEqual({});
  });
});

describe.skipIf(!testDatenbankUrl)('kern-update und das Ereignis zum Fehlschlag (echte Datenbank)', () => {
  let pool: pg.Pool;

  async function abraeumen(): Promise<void> {
    await pool.query(`DELETE FROM cockpit.ereignis_zustellung WHERE ereignis_id IN (SELECT id FROM cockpit.ereignis WHERE schluessel = 'kern.update-fehlgeschlagen')`);
    await pool.query(`DELETE FROM cockpit.ereignis WHERE schluessel = 'kern.update-fehlgeschlagen'`);
    await pool.query('DELETE FROM cockpit.eingriff');
    await pool.query('DELETE FROM cockpit.instanz');
    await pool.query('DELETE FROM cockpit.api_token');
  }

  beforeAll(() => {
    pool = new pg.Pool({ connectionString: testDatenbankUrl });
  });

  beforeEach(abraeumen);

  afterAll(async () => {
    await abraeumen();
    await pool.end();
  });

  async function laufen(db: pg.Pool, ...argumente: string[]): Promise<{ code: number; stdout: string[]; stderr: string }> {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const code = await cliAusfuehren(['kern-update', ...argumente], {
      pool: db,
      basisUrl: 'http://localhost:3000',
      ausgabe: (text) => stdout.push(text),
      fehlerausgabe: (text) => stderr.push(text),
    });
    return { code, stdout, stderr: stderr.join('\n') };
  }

  async function zeile(id: number): Promise<{ status: string; fehler_grund: string | null } | undefined> {
    const ergebnis = await pool.query<{ status: string; fehler_grund: string | null }>('SELECT status, fehler_grund FROM cockpit.eingriff WHERE id = $1', [id]);
    return ergebnis.rows[0];
  }

  async function modulAntrag(): Promise<number> {
    const ergebnis = await pool.query<{ id: number }>(
      `INSERT INTO cockpit.eingriff (art, modul_kennung, ziel_commit, herkunft_vorher, beantragt_von)
       VALUES ('modul', 'lager', '8d41e07', 'agent-blueprints@1111111:module/lager.cockpit.yaml', 'konto-1') RETURNING id::int AS id`,
    );
    return ergebnis.rows[0]?.id ?? 0;
  }

  async function ereignisse(): Promise<{ schwere: string; daten: unknown }[]> {
    const ergebnis = await pool.query<{ schwere: string; daten: unknown }>(`SELECT schwere, daten FROM cockpit.ereignis WHERE schluessel = 'kern.update-fehlgeschlagen' ORDER BY id`);
    return ergebnis.rows;
  }

  function melden(jetzt = new Date()): Promise<void> {
    return updateFehlschlaegeMelden({ pool, versand: undefined, jetzt, log: { error: vi.fn() }, betreiberInstanz: false });
  }

  describe('naechster', () => {
    it('nennt den freigegebenen Antrag als „<id> <version> <digest>"', async () => {
      const id = await eingriffIn(pool, 'freigegeben', { ziel: ZIEL, zielVersion: '2.13.0' });

      expect(await laufen(pool, 'naechster')).toEqual({ code: 0, stdout: [`${String(id)} 2.13.0 ${ZIEL}`], stderr: '' });
    });

    it.each(STATUS.filter((status) => status !== 'freigegeben'))('gibt nichts aus, wenn der Antrag „%s" ist', async (status) => {
      await eingriffIn(pool, status);

      expect(await laufen(pool, 'naechster')).toEqual({ code: 0, stdout: [], stderr: '' });
    });

    it('sieht keine Anträge anderer Arten', async () => {
      const id = await modulAntrag();
      await pool.query(`UPDATE cockpit.eingriff SET status = 'freigegeben' WHERE id = $1`, [id]);

      expect(await laufen(pool, 'naechster')).toEqual({ code: 0, stdout: [], stderr: '' });
    });
  });

  describe('status', () => {
    it.each(STATUS)('nennt „%s"', async (status) => {
      const id = await eingriffIn(pool, status);

      expect(await laufen(pool, 'status', String(id))).toEqual({ code: 0, stdout: [status], stderr: '' });
    });
  });

  describe('start', () => {
    it('setzt einen freigegebenen Antrag auf „laeuft" und protokolliert die Konsole', async () => {
      const id = await eingriffIn(pool, 'freigegeben');
      const marke = await protokollMarke(pool);

      expect(await laufen(pool, 'start', String(id))).toEqual({ code: 0, stdout: [], stderr: '' });
      expect((await zeile(id))?.status).toBe('laeuft');
      expect(await protokollSeit(pool, marke)).toEqual([{ art: 'update_gestartet', akteur: 'konsole', ziel: null, einzelheiten: { eingriff_id: id } }]);
    });

    it.each(STATUS.filter((status) => status !== 'freigegeben'))('endet mit Exit 3, wenn der Antrag „%s" ist, und ändert nichts', async (status) => {
      const id = await eingriffIn(pool, status);
      const marke = await protokollMarke(pool);

      const lauf = await laufen(pool, 'start', String(id));

      expect(lauf).toMatchObject({ code: 3, stdout: [] });
      expect((await zeile(id))?.status).toBe(status);
      expect(await protokollSeit(pool, marke)).toEqual([]);
    });
  });

  describe('fehlgeschlagen', () => {
    it.each(GRUENDE)('speichert zum Grund %s einen lesbaren Satz', async (grund, satz) => {
      const id = await eingriffIn(pool, 'laeuft');

      expect(await laufen(pool, 'fehlgeschlagen', String(id), grund)).toEqual({ code: 0, stdout: [], stderr: '' });
      expect(await zeile(id)).toEqual({ status: 'fehlgeschlagen', fehler_grund: satz });
    });

    it.each(STATUS.filter((status) => status !== 'laeuft'))('endet mit Exit 3, wenn der Antrag „%s" ist, und ändert nichts', async (status) => {
      const id = await eingriffIn(pool, status);
      const vorher = await zeile(id);

      const lauf = await laufen(pool, 'fehlgeschlagen', String(id), 'start');

      expect(lauf).toMatchObject({ code: 3, stdout: [] });
      expect(await zeile(id)).toEqual(vorher);
    });
  });

  describe('Den Antrag gibt es nicht: Exit 4. Alles andere heißt „unbekannt": Exit 1', () => {
    const AUFRUFE = [
      ['status', ['status', '999999']],
      ['start', ['start', '999999']],
      ['fehlgeschlagen', ['fehlgeschlagen', '999999', 'start']],
    ] as const;

    it.each(AUFRUFE)('%s: diesen Antrag gibt es nicht', async (_name, argumente) => {
      expect(await laufen(pool, ...argumente)).toMatchObject({ code: 4, stdout: [] });
    });

    it('ein Antrag einer anderen Art ist für diesen Befehl keiner', async () => {
      const id = await modulAntrag();

      for (const argumente of [['status'], ['start'], ['fehlgeschlagen']]) {
        const zusatz = argumente[0] === 'fehlgeschlagen' ? ['start'] : [];
        expect(await laufen(pool, ...argumente, String(id), ...zusatz)).toMatchObject({ code: 4, stdout: [] });
      }
      expect((await zeile(id))?.status).toBe('beantragt');
    });

    it('eine fremde Sperre auf dem Antrag endet mit Exit 1 statt zu warten, und der Antrag bleibt, wie er ist', async () => {
      const id = await eingriffIn(pool, 'freigegeben');
      const begrenzt = new pg.Pool({ ...poolEinstellungen('kern-update', testDatenbankUrl), lock_timeout: 200 });
      const fremd = await pool.connect();
      try {
        await fremd.query('BEGIN');
        await fremd.query('SELECT 1 FROM cockpit.eingriff WHERE id = $1 FOR UPDATE', [id]);

        expect(await laufen(begrenzt, 'start', String(id))).toMatchObject({ code: 1, stdout: [] });
      } finally {
        await fremd.query('ROLLBACK');
        fremd.release();
        await begrenzt.end();
      }
      expect((await zeile(id))?.status).toBe('freigegeben');
    });

    it.each([['naechster', ['naechster']], ...AUFRUFE] as const)('%s: die Datenbank antwortet nicht', async (_name, argumente) => {
      const kaputt = new pg.Pool({ connectionString: 'postgres://niemand@127.0.0.1:1/nichts' });
      try {
        expect(await laufen(kaputt, ...argumente)).toMatchObject({ code: 1, stdout: [] });
      } finally {
        await kaputt.end();
      }
    });
  });

  describe('Ereignis kern.update-fehlgeschlagen', () => {
    it('entsteht nach dem Fehlschlag über das Kommando genau einmal, Schwere Störung', async () => {
      const id = await eingriffIn(pool, 'laeuft');
      await melden();
      expect(await ereignisse()).toEqual([]);

      await laufen(pool, 'fehlgeschlagen', String(id), 'start');
      await laufen(pool, 'fehlgeschlagen', String(id), 'start');
      await melden();
      await melden();

      expect(await ereignisse()).toEqual([{ schwere: 'stoerung', daten: { eingriff: id, art: 'cockpit-image' } }]);
    });

    it.each(['cockpit-image', 'modul'] as const)('entsteht nach dem Fehlschlag über die Agenten-API genau einmal (%s)', async (art) => {
      const id = art === 'modul' ? await modulAntrag() : await eingriffIn(pool, 'laeuft');
      if (art === 'modul') {
        await pool.query(`UPDATE cockpit.eingriff SET status = 'freigegeben' WHERE id = $1`, [id]);
        await pool.query(`UPDATE cockpit.eingriff SET status = 'laeuft' WHERE id = $1`, [id]);
      }
      const { token } = await apiTokenAnlegen(pool, { name: 'admin-agent', scopes: ['eingriff_verwalten'] });
      const app = buildApp({ nodeEnv: 'test' }, { pool });
      const schalten = () =>
        app.inject({
          method: 'POST',
          url: `/intern/eingriffe/${String(id)}/status`,
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          payload: JSON.stringify({ status: 'fehlgeschlagen', grund: 'Fachmigration 0005 fehlt' }),
        });
      try {
        expect((await schalten()).statusCode).toBe(200);
        expect((await schalten()).statusCode).toBe(409);
      } finally {
        await app.close();
      }
      await melden();
      await melden();

      expect(await ereignisse()).toEqual([{ schwere: 'stoerung', daten: { eingriff: id, art } }]);
    });

    it('meldet keinen Fehlschlag, der älter ist als die Glocke zurückreicht', async () => {
      await eingriffIn(pool, 'fehlgeschlagen');

      await melden(new Date(Date.now() + 8 * 86_400_000));

      expect(await ereignisse()).toEqual([]);
    });
  });
});
