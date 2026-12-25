/**
 * Die Kern-API für Modulcode (COPI-261): Datenbank mit eigenem Pool, Einstellungen, Ereignisse und Protokoll. Der Code
 * erreicht sie nur über eine Route, wie im Betrieb.
 *
 * Läuft nur mit `TEST_DATABASE_URL`. Niemals gegen eine Kundendatenbank laufen lassen.
 */
import { randomBytes } from 'node:crypto';
import { connect, createServer, type AddressInfo, type Socket } from 'node:net';
import { PassThrough } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Zugang } from '../src/auth/berechtigung.js';
import { tresorAusUmgebung } from '../src/geheimnisse/tresor.js';
import type { KernApi } from '../src/modul-api.js';
import { codePoolBauen, kernApiBauen, modulDatenbank } from '../src/module/code/kern-api.js';
import { einstellungenSpeichern, einstellungenStand, type Aenderung } from '../src/module/einstellungen-speicher.js';
import { buildApp } from '../src/server/app.js';
import { ereignisseAbraeumen, kontenLoeschen, protokollMarke, protokollSeit } from './hilfen.js';
import { CODE_KENNUNG, codeManifest, codeModulEintragen, codeOrdner, codeOrdnerEntfernen } from './modul-code-hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

const datenbankUrl = testDatenbankUrl;
const SUMME = 'a'.repeat(64);
const KONTO = 'konto-carla';
const TRESOR = tresorAusUmgebung(randomBytes(32).toString('base64'));
const GEHEIM = 'sk-sehr-geheim';

describe.skipIf(!datenbankUrl)('Modulcode: Kern-API (echte Datenbank)', () => {
  let pool: pg.Pool;
  let modulPool: pg.Pool;
  let app: FastifyInstance;
  let ohneTresor: FastifyInstance;
  let log: string;
  let auftrag: (kern: KernApi) => Promise<unknown>;

  /** Führt `arbeit` im Handler einer Route aus und gibt Ergebnis oder Fehler zurück. */
  async function imModul<T>(arbeit: (kern: KernApi) => Promise<T>, ziel = app): Promise<T> {
    let ergebnis: { readonly wert: T } | { readonly fehler: unknown } | undefined;
    auftrag = async (kern) => {
      try {
        ergebnis = { wert: await arbeit(kern) };
      } catch (fehler) {
        ergebnis = { fehler };
      }
    };
    await ziel.inject({ method: 'GET', url: `/module/${CODE_KENNUNG}/seiten` });
    if (ergebnis === undefined) {
      throw new Error('Der Handler lief nicht');
    }
    if ('fehler' in ergebnis) {
      throw ergebnis.fehler;
    }
    return ergebnis.wert;
  }

  async function speichern(aenderungen: readonly Aenderung[], kennung = CODE_KENNUNG): Promise<void> {
    expect(await einstellungenSpeichern(pool, { modul: kennung, konto: KONTO, stand: await einstellungenStand(pool, kennung), aenderungen })).toBe(true);
  }

  const geheimnis = (): Aenderung => ({ einstellung: 'schluessel', geheimnis: TRESOR?.verschluesseln(GEHEIM) ?? Buffer.alloc(0) });

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: datenbankUrl });
    modulPool = codePoolBauen(datenbankUrl ?? '');
    await modulPool.query('DROP TABLE IF EXISTS public.codemodul_zeile');
    await modulPool.query('CREATE TABLE public.codemodul_zeile (titel text NOT NULL)');
    const strom = new PassThrough();
    strom.on('data', (stueck: Buffer) => {
      log += stueck.toString();
    });
    const bauen = (tresor: typeof TRESOR): FastifyInstance =>
      buildApp(
        { nodeEnv: 'test' },
        {
          pool,
          sitzungLesen: () => Promise.resolve({ sitzungVorhanden: true, zweiterFaktorAktiv: true }),
          zugangLesen: (): Promise<Zugang> => Promise.resolve({ angemeldet: true, rolle: 'betriebs_admin', zweiterFaktorAktiv: true, benutzerId: KONTO }),
          logStrom: strom,
          ...(tresor ? { tresor } : {}),
          codeModule: [
            {
              manifest: codeManifest(),
              ordner: codeOrdner({}),
              pool: modulPool,
              summe: SUMME,
              routen: [
                {
                  methode: 'GET',
                  pfad: '/',
                  bearbeiten: async (_anfrage, kern) => {
                    await auftrag(kern);
                    return { art: 'nicht-gefunden' };
                  },
                },
              ],
            },
          ],
        },
      );
    app = bauen(TRESOR);
    ohneTresor = bauen(undefined);
    await app.ready();
    await ohneTresor.ready();
  });

  beforeEach(async () => {
    log = '';
    await ereignisseAbraeumen(pool);
    await kontenLoeschen(pool);
    await pool.query('DELETE FROM cockpit.modul');
    await pool.query('TRUNCATE cockpit.modul_einstellung');
    await pool.query('TRUNCATE public.codemodul_zeile');
    await pool.query(`INSERT INTO cockpit."user" (id, name, email, "emailVerified", rolle) VALUES ($1, 'Carla', 'carla@example.org', true, 'betriebs_admin')`, [KONTO]);
    await codeModulEintragen(pool, codeManifest(), SUMME);
  });

  afterAll(async () => {
    await app.close();
    await ohneTresor.close();
    await ereignisseAbraeumen(pool);
    await kontenLoeschen(pool);
    await pool.query('DELETE FROM cockpit.modul');
    await pool.query('TRUNCATE cockpit.modul_einstellung');
    await modulPool.query('DROP TABLE public.codemodul_zeile');
    await modulPool.end();
    await pool.end();
    codeOrdnerEntfernen();
  });

  describe('db', () => {
    const titel = async (): Promise<string[]> => (await pool.query<{ titel: string }>('SELECT titel FROM public.codemodul_zeile ORDER BY titel')).rows.map((zeile) => zeile.titel);
    const einfuegen = 'INSERT INTO public.codemodul_zeile (titel) VALUES ($1)';

    it('fragt mit dem Pool des Moduls und gibt nur die Zeilen', async () => {
      const antwort = await imModul((kern) => kern.db.query<{ grenze: string }>(`SELECT current_setting('statement_timeout') AS grenze`));
      expect(antwort).toEqual({ rows: [{ grenze: '10s' }] });
      expect(modulPool.options.max).toBe(3);
    });

    it('schreibt eine Transaktion ganz', async () => {
      const wert = await imModul((kern) =>
        kern.db.transaktion(async (db) => {
          await db.query(einfuegen, ['a']);
          await db.query(einfuegen, ['b']);
          return 2;
        }),
      );
      expect(wert).toBe(2);
      expect(await titel()).toEqual(['a', 'b']);
    });

    it('gilt auch ohne Rückgabewert', async () => {
      await imModul((kern) =>
        kern.db.transaktion(async (db) => {
          await db.query(einfuegen, ['a']);
        }),
      );
      expect(await titel()).toEqual(['a']);
    });

    it('nimmt sie zurück, wenn die Arbeit wirft, und gibt die Verbindung frei', async () => {
      for (let lauf = 0; lauf < 4; lauf += 1) {
        await expect(
          imModul((kern) =>
            kern.db.transaktion(async (db) => {
              await db.query(einfuegen, ['a']);
              throw new Error('abbrechen');
            }),
          ),
        ).rejects.toThrow('abbrechen');
      }
      expect(await titel()).toEqual([]);
      expect(modulPool.idleCount).toBe(modulPool.totalCount);
    });

    it('lässt nach dem Ende der Transaktion nichts mehr über ihre Verbindung laufen', async () => {
      await imModul(async (kern) => {
        const spaeter = await kern.db.transaktion((db) => Promise.resolve(db));
        await expect(spaeter.query(einfuegen, ['a'])).rejects.toThrow('beendet');
      });
      expect(await titel()).toEqual([]);
    });
  });

  describe('hängende und gescheiterte Transaktionen', () => {
    const KURZ = 200;
    const warten = (ms: number): Promise<void> => new Promise((los) => setTimeout(los, ms));

    async function mitPool(hoechstensMs: number, arbeit: (kurz: pg.Pool) => Promise<void>): Promise<void> {
      const kurz = codePoolBauen(datenbankUrl ?? '', hoechstensMs);
      try {
        await arbeit(kurz);
      } finally {
        await kurz.end();
      }
    }

    it('übersteht, dass Postgres die Verbindung mitten in der Transaktion beendet', async () => {
      await mitPool(KURZ, async (kurz) => {
        const db = modulDatenbank(kurz, 5_000);
        await expect(
          db.transaktion(async (tx) => {
            await tx.query('SELECT 1');
            await warten(3 * KURZ);
          }),
        ).rejects.toMatchObject({ code: '25P03' });
        expect(await db.query('SELECT 1 AS eins')).toEqual({ rows: [{ eins: 1 }] });
      });
    });

    it('gibt die Verbindung frei, wenn die Arbeit nie endet', async () => {
      await mitPool(5_000, async (kurz) => {
        const db = modulDatenbank(kurz, KURZ);
        for (let lauf = 0; lauf < 4; lauf += 1) {
          await expect(db.transaktion(() => new Promise<never>(() => undefined))).rejects.toThrow('zu lange');
        }
        expect(kurz.totalCount).toBe(0);
        expect(await db.query('SELECT 1 AS eins')).toEqual({ rows: [{ eins: 1 }] });
      });
    });

    it('bricht auch ein COMMIT ab, das auf nie abgewartete Abfragen wartet, und nennt den Ausgang unbekannt', async () => {
      const db = modulDatenbank(modulPool, 500);
      const beginn = Date.now();
      await expect(
        db.transaktion(async (tx) => {
          await tx.query('INSERT INTO public.codemodul_zeile (titel) VALUES ($1)', ['a']);
          for (let lauf = 0; lauf < 5; lauf += 1) {
            void tx.query('SELECT pg_sleep(0.8)');
          }
        }),
      ).rejects.toThrow('nicht bekannt');
      expect(Date.now() - beginn).toBeLessThan(2_000);
      expect(modulPool.totalCount).toBe(modulPool.idleCount);
      await warten(1_000);
      expect((await pool.query('SELECT 1 FROM public.codemodul_zeile')).rowCount).toBe(0);
    });

    /** Ein Pool mit einer Verbindung, bei der die genannte Anweisung nie beantwortet wird. */
    function stumm(anweisung: string) {
      const release = vi.fn();
      const query = (sql: string): Promise<unknown> => (sql === anweisung ? new Promise(() => undefined) : Promise.resolve({ rows: [] }));
      const client = { query, on: vi.fn(), off: vi.fn(), release };
      return { release, db: modulDatenbank({ connect: () => Promise.resolve(client) } as unknown as pg.Pool, KURZ) };
    }

    it.each([
      ['BEGIN', 'zu lange'],
      ['COMMIT', 'nicht bekannt'],
    ])('wartet nicht ewig auf %s', async (anweisung, meldung) => {
      const { db, release } = stumm(anweisung);
      await expect(db.transaktion(() => Promise.resolve(1))).rejects.toThrow(meldung);
      expect(release).toHaveBeenCalledWith(expect.any(Error));
    });

    it('wartet nicht ewig auf ROLLBACK und behält den ursprünglichen Fehler', async () => {
      const { db, release } = stumm('ROLLBACK');
      await expect(db.transaktion(() => Promise.reject(new Error('der eigentliche Grund')))).rejects.toThrow('der eigentliche Grund');
      expect(release).toHaveBeenCalledWith(expect.any(Error));
    });

    it('wartet bei totem Netzweg nicht ewig auf eine Abfrage', async () => {
      const ziel = new URL(datenbankUrl ?? '');
      let tot = false;
      const verbindungen: Socket[] = [];
      // Ein Zwischenstück, das ab `tot` nichts mehr an Postgres weiterreicht.
      const weiche = createServer((von) => {
        const nach = connect(Number(ziel.port || 5432), ziel.hostname);
        verbindungen.push(von, nach);
        von.on('data', (daten) => {
          if (!tot) {
            nach.write(daten);
          }
        });
        nach.pipe(von);
        von.on('error', () => undefined);
        nach.on('error', () => undefined);
      });
      await new Promise<void>((los) => weiche.listen(0, '127.0.0.1', los));
      const umweg = new URL(ziel);
      umweg.hostname = '127.0.0.1';
      umweg.port = String((weiche.address() as AddressInfo).port);
      const kurz = codePoolBauen(umweg.toString(), KURZ);
      try {
        await kurz.query('SELECT 1');
        tot = true;
        await expect(modulDatenbank(kurz).query('SELECT 1')).rejects.toThrow('timeout');
        expect(Number(kurz.options.query_timeout)).toBeGreaterThan(Number(kurz.options.statement_timeout));
      } finally {
        verbindungen.forEach((verbindung) => verbindung.destroy());
        await kurz.end();
        weiche.close();
      }
    });

    it('wartet nicht ewig auf eine freie Verbindung', async () => {
      await mitPool(KURZ, async (kurz) => {
        const belegt = await Promise.all([kurz.connect(), kurz.connect(), kurz.connect()]);
        await expect(kurz.query('SELECT 1')).rejects.toThrow(/timeout/i);
        belegt.forEach((client) => client.release());
      });
    });

    it('wirft, wenn der Code einen Abfragefehler in der Transaktion abfängt', async () => {
      const db = modulDatenbank(modulPool);
      await expect(
        db.transaktion(async (tx) => {
          await tx.query('INSERT INTO public.codemodul_zeile (titel) VALUES ($1)', ['a']);
          await tx.query('SELECT * FROM gibt_es_nicht').catch(() => undefined);
        }),
      ).rejects.toThrow('zurückgenommen');
      expect((await pool.query('SELECT 1 FROM public.codemodul_zeile')).rowCount).toBe(0);
    });

    it('verdeckt den ursprünglichen Fehler nicht, wenn auch das Zurücknehmen scheitert, und verwirft die Verbindung', async () => {
      const gescheitert = new Error('Zurücknehmen gescheitert');
      const release = vi.fn();
      const client = { query: (sql: string) => (sql === 'ROLLBACK' ? Promise.reject(gescheitert) : Promise.resolve({ rows: [] })), on: vi.fn(), off: vi.fn(), release };
      const db = modulDatenbank({ connect: () => Promise.resolve(client) } as unknown as pg.Pool);

      await expect(db.transaktion(() => Promise.reject(new Error('der eigentliche Grund')))).rejects.toThrow('der eigentliche Grund');
      expect(release).toHaveBeenCalledWith(gescheitert);
    });
  });

  describe('vergessenes await', () => {
    it('lässt keinen Aufruf der Kern-API als unbehandelte Ablehnung zurück', async () => {
      const unbehandelt: unknown[] = [];
      const merken = (grund: unknown): void => {
        unbehandelt.push(grund);
      };
      const tot = new pg.Pool({ connectionString: datenbankUrl });
      await tot.end();
      const log = { warn: () => undefined, error: () => undefined };
      const kern = kernApiBauen({ manifest: codeManifest(), pool: modulPool }, { pool: tot, tresor: undefined, mail: false, betreiberInstanz: false })(KONTO, log);
      process.on('unhandledRejection', merken);
      try {
        void kern.protokoll('x'.repeat(201));
        void kern.ereignis('neu', {});
        void kern.einstellungen();
        void kern.db.query('SELECT * FROM gibt_es_nicht');
        void kern.db.transaktion(() => Promise.reject(new Error('x')));
        await kern.db.transaktion(async (tx) => {
          void tx.query('SELECT * FROM gibt_es_nicht');
        }).catch(() => undefined);
        const spaeter = await kern.db.transaktion((tx) => Promise.resolve(tx));
        void spaeter.query('SELECT 1');
        await new Promise((los) => setTimeout(los, 500));
      } finally {
        process.off('unhandledRejection', merken);
      }
      expect(unbehandelt).toEqual([]);
    });
  });

  describe('einstellungen', () => {
    it('liefert Werte, Standardwerte und entschlüsselte Secrets nur dieses Moduls', async () => {
      await speichern([{ einstellung: 'adresse', wert: 'https://beispiel.example.org' }, geheimnis()]);
      await pool.query(`INSERT INTO cockpit.modul_einstellung (modul_kennung, einstellung, wert, gesetzt_von) VALUES ('anderes', 'anzahl', '99', $1)`, [KONTO]);

      expect(await imModul((kern) => kern.einstellungen())).toEqual({ adresse: 'https://beispiel.example.org', anzahl: 5, schluessel: GEHEIM });
    });

    it('lässt Ungesetztes weg und ohne Tresor auch das Secret', async () => {
      expect(await imModul((kern) => kern.einstellungen())).toEqual({ anzahl: 5 });
      await speichern([geheimnis()]);
      expect(await imModul((kern) => kern.einstellungen(), ohneTresor)).toEqual({ anzahl: 5 });
    });

    it('behandelt ein nicht lesbares Secret als nicht gesetzt', async () => {
      await speichern([{ einstellung: 'schluessel', geheimnis: Buffer.from('kaputt') }]);
      expect(await imModul((kern) => kern.einstellungen())).toEqual({ anzahl: 5 });
      expect(log).toContain('Secret nicht lesbar');
    });

    it('schreibt ein Secret nie ins Log, ins Protokoll oder in ein Ereignis', async () => {
      await speichern([geheimnis()]);
      const marke = await protokollMarke(pool);
      await imModul(async (kern) => {
        await kern.einstellungen();
        await expect(kern.protokoll(`Schlüssel ${GEHEIM} benutzt`)).rejects.toThrow('Secret');
        await expect(kern.ereignis('neu', { titel: `mit ${GEHEIM}` })).rejects.toThrow('Secret');
      });
      // Auch ein späterer Aufruf, der die Einstellungen nicht noch einmal liest.
      await expect(imModul((kern) => kern.protokoll(GEHEIM))).rejects.toThrow('Secret');

      expect(await protokollSeit(pool, marke)).toEqual([]);
      expect((await pool.query('SELECT 1 FROM cockpit.ereignis')).rowCount).toBe(0);
      expect(log).not.toContain(GEHEIM);
    });
  });

  describe('ereignis', () => {
    it('speichert eine deklarierte Ereignisart des eigenen Moduls', async () => {
      await imModul((kern) => kern.ereignis('neu', { nummer: 7, titel: ' Neue Zeile ' }));

      expect((await pool.query('SELECT schluessel, schwere, daten FROM cockpit.ereignis')).rows).toEqual([{ schluessel: 'codemodul.neu', schwere: 'info', daten: { nummer: 7, titel: 'Neue Zeile' } }]);
    });

    it.each([
      ['nicht deklarierte Art', 'fehlt', {}],
      ['Art des Kerns', 'kern.update-verfuegbar', {}],
      ['Freitext', 'neu', { grund: 'ein ganzer Satz' }],
    ])('wirft bei %s', async (_name, kennung, daten) => {
      await expect(imModul((kern) => kern.ereignis(kennung, daten))).rejects.toThrow('Ereignis');
      expect((await pool.query('SELECT 1 FROM cockpit.ereignis')).rowCount).toBe(0);
    });
  });

  describe('protokoll', () => {
    it('trägt Modul und Konto, die der Code nicht setzt', async () => {
      const marke = await protokollMarke(pool);
      await imModul((kern) => kern.protokoll('Liste neu geladen (3 Zeilen).'));

      expect((await protokollSeit(pool, marke)).map(({ art, akteur, einzelheiten }) => ({ art, akteur, einzelheiten }))).toEqual([
        { art: 'modul_meldung', akteur: KONTO, einzelheiten: { modul: CODE_KENNUNG, text: 'Liste neu geladen (3 Zeilen).' } },
      ]);
    });

    it.each([
      ['leer', '  '],
      ['länger als 200 Zeichen', 'x'.repeat(201)],
      ['mehrzeilig', 'a\nb'],
      ['kein Text', 7 as unknown as string],
    ])('wirft bei: %s', async (_name, text) => {
      const marke = await protokollMarke(pool);
      await expect(imModul((kern) => kern.protokoll(text))).rejects.toThrow('abgewiesen');
      expect(await protokollSeit(pool, marke)).toEqual([]);
    });
  });
});
