/**
 * Die Update-Prüfung (COPI-261): der Schritt des Installers (`src/installer/lauf.ts`) und die Meldung des Cockpits
 * (`src/status/modul-update-melden.ts`) gegen eine echte PostgreSQL, ohne Netz. Läuft nur mit `TEST_DATABASE_URL`.
 */
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { MeldeUmgebung } from '../src/ereignisse/melden.js';
import type { Zugaenge } from '../src/installer/einspielen.js';
import { laufSchritt, type LaufAbhaengigkeiten, type Log } from '../src/installer/lauf.js';
import { PaketFehler } from '../src/installer/paket.js';
import { modulUpdatesMelden } from '../src/status/modul-update-melden.js';
import { testDatenbankUrl } from './testdatenbank.js';

const url = testDatenbankUrl;
const STUMM: Log = { info: () => undefined, warn: () => undefined, error: () => undefined };
const COMMIT = 'd'.repeat(40);

interface Stand {
  readonly quelle: string | null;
  readonly neueste_version: string | null;
  readonly geprueft_am: Date | null;
  readonly versucht_am: Date | null;
  readonly fehler: string | null;
  readonly gemeldete_version: string | null;
}

describe.skipIf(!url)('Update-Prüfung (echte Datenbank)', () => {
  let pool: pg.Pool;
  let anfragen: string[];
  /** Repo → Tags oder Status; ein fehlendes Repo ist 404. */
  let github: Map<string, readonly string[] | number>;

  const holen: typeof fetch = (eingabe) => {
    const adresse = String(eingabe);
    anfragen.push(adresse);
    const repo = /\/repos\/beispiel\/([^/]+)\/git\/matching-refs\/tags\/v$/.exec(adresse)?.[1] ?? '';
    const antwort = github.get(repo) ?? 404;
    return Promise.resolve(
      typeof antwort === 'number' ? new Response('FREMDTEXT', { status: antwort }) : Response.json(antwort.map((tag) => ({ ref: `refs/tags/${tag}` }))),
    );
  };

  const abhaengigkeiten = (): LaufAbhaengigkeiten => ({ zugaenge: { kern: pool } as Zugaenge, holen, log: STUMM, version: '2.10.0', pausen: new Map() });
  const schritt = () => laufSchritt(abhaengigkeiten(), new Date());

  async function aufraeumen(): Promise<void> {
    await pool.query('DELETE FROM cockpit.eingriff');
    await pool.query('DELETE FROM cockpit.modul_pruefung');
    await pool.query('DELETE FROM cockpit.modul');
    await pool.query('DELETE FROM cockpit.modul_quelle_stand');
    await pool.query('DELETE FROM cockpit.ereignis_zustellung');
    await pool.query('DELETE FROM cockpit.ereignis');
    await pool.query('DELETE FROM cockpit.installer');
  }

  beforeAll(() => {
    pool = new pg.Pool({ connectionString: url, max: 4 });
  });

  beforeEach(async () => {
    await aufraeumen();
    anfragen = [];
    github = new Map();
  });

  afterAll(async () => {
    await aufraeumen();
    await pool.end();
  });

  interface Modul {
    readonly version?: string | null;
    readonly herkunft?: string | null;
    readonly aktiv?: boolean;
  }

  /** Eine Zeile der Registry, wie sie der Installer schreibt; eine vorhandene wird abgelöst. */
  async function modul(kennung: string, { version = '1.0.0', herkunft = `github.com/beispiel/${kennung}@${COMMIT}`, aktiv = true }: Modul = {}): Promise<void> {
    await pool.query('UPDATE cockpit.modul SET aktiv = false, aktiv_seit = NULL WHERE kennung = $1 AND aktiv', [kennung]);
    await pool.query(
      `INSERT INTO cockpit.modul (kennung, version, block, block_roh, pruefsumme, herkunft, eingespielt_von, aktiv, aktiv_seit, paket_version, view_schema)
       SELECT $1, coalesce(max(version), 0) + 1, '{}'::jsonb, '', $2, $3, 'installer', $4, CASE WHEN $4 THEN now() END, $5, CASE WHEN $5::text IS NOT NULL THEN 'paket' END FROM cockpit.modul WHERE kennung = $1`,
      [kennung, 'a'.repeat(64), herkunft, aktiv, version],
    );
  }

  const stand = async (kennung = 'lager'): Promise<Stand | undefined> => (await pool.query<Stand>('SELECT * FROM cockpit.modul_quelle_stand WHERE modul_kennung = $1', [kennung])).rows[0];

  /** Schiebt alle Zeitpunkte zurück, als wäre so viel Zeit vergangen. */
  async function vergehen(dauer: string): Promise<void> {
    await pool.query('UPDATE cockpit.modul_quelle_stand SET geprueft_am = geprueft_am - $1::interval, versucht_am = versucht_am - $1::interval, angefordert_am = angefordert_am - $1::interval', [dauer]);
  }

  const anfordern = () => pool.query('UPDATE cockpit.modul_quelle_stand SET angefordert_am = now()');

  describe('der Schritt des Installers', () => {
    it('nimmt Pakete aus der privaten Quelle auf und fragt sie mit dem Lizenzschlüssel', async () => {
      const kopf: unknown[] = [];
      const privat: typeof fetch = (eingabe, optionen) => {
        anfragen.push(String(eingabe));
        kopf.push(optionen?.headers);
        return Promise.resolve(Response.json([{ ref: 'refs/tags/v1.2.0' }]));
      };
      await modul('lager', { herkunft: `module.example.com/herausgeber/lager@${COMMIT}` });
      const zugang = { host: 'module.example.com', schluessel: 'kunde:probewert' };

      expect(await laufSchritt({ ...abhaengigkeiten(), holen: privat, zugang }, new Date())).toBe('versionen');

      expect(anfragen).toEqual(['https://module.example.com/api/v1/repos/herausgeber/lager/git/refs/tags/v']);
      expect(kopf).toEqual([{ 'user-agent': 'cockpit-installer', authorization: 'token probewert' }]);
      expect(await stand()).toMatchObject({ quelle: 'module.example.com/herausgeber/lager', neueste_version: '1.2.0', fehler: null });
    });

    it('nennt ohne Lizenzschlüssel, warum es ein privates Paket nicht fragt', async () => {
      await modul('lager', { herkunft: `module.example.com/herausgeber/lager@${COMMIT}` });

      expect(await schritt()).toBe('versionen');

      expect(anfragen).toEqual([]);
      expect(await stand()).toMatchObject({ fehler: 'Für Module aus privaten Quellen fehlt der Lizenzschlüssel auf dem Server (COCKPIT_LIZENZSCHLUESSEL).' });
    });

    it('findet die neueste Version und hält Quelle und Zeitpunkte fest', async () => {
      await modul('lager', { version: '0.9.0' });
      github.set('lager', ['v0.9.0', 'v0.10.0', 'v1', 'vorlage-1', 'v2.0.0-rc.1']);

      expect(await schritt()).toBe('versionen');

      expect(anfragen).toEqual(['https://api.github.com/repos/beispiel/lager/git/matching-refs/tags/v']);
      const jetzt = await stand();
      expect(jetzt).toMatchObject({ quelle: 'github.com/beispiel/lager', neueste_version: '0.10.0', fehler: null });
      expect(jetzt?.geprueft_am?.getTime()).toBeGreaterThanOrEqual(jetzt?.versucht_am?.getTime() ?? Infinity);
    });

    it('nimmt ein Repo ohne Tags als erfolgreiche Prüfung ohne neue Version', async () => {
      await modul('lager');
      github.set('lager', []);

      expect(await schritt()).toBe('versionen');

      expect(await stand()).toMatchObject({ neueste_version: null, fehler: null, geprueft_am: expect.any(Date) as Date });
    });

    it('fragt nach einem Erfolg erst nach 6 Stunden wieder, auch nach einem Neustart', async () => {
      await modul('lager');
      github.set('lager', []);
      await schritt();

      await vergehen('5 hours 59 minutes');
      expect(await schritt()).toBe('nichts');
      await vergehen('2 minutes');
      expect(await schritt()).toBe('versionen');
      expect(anfragen).toHaveLength(2);
    });

    it('behält bei einem Fehler Version und Zeitpunkt, nennt den Grund und versucht es nach einer Stunde', async () => {
      await modul('lager');
      github.set('lager', ['v1.1.0']);
      await schritt();
      await vergehen('6 hours 1 minute');
      const vorher = await stand();
      github.delete('lager');

      expect(await schritt()).toBe('versionen');

      expect(await stand()).toMatchObject({ neueste_version: '1.1.0', geprueft_am: vorher?.geprueft_am, fehler: 'Das Repo beispiel/lager wurde nicht gefunden oder nicht öffentlich.' });
      await vergehen('59 minutes');
      expect(await schritt()).toBe('nichts');
      await vergehen('2 minutes');
      github.set('lager', ['v1.2.0']);
      expect(await schritt()).toBe('versionen');
      expect(await stand()).toMatchObject({ neueste_version: '1.2.0', fehler: null });
    });

    it('prüft sofort, wenn das nach dem letzten Versuch angefordert wurde, und nur einmal', async () => {
      await modul('lager');
      github.set('lager', []);
      await schritt();
      await anfordern();

      expect(await schritt()).toBe('versionen');
      expect(await schritt()).toBe('nichts');
    });

    it('kürzt den Grund für Seite und Log', async () => {
      await modul('lager');
      const zeilen: object[] = [];
      const fehler = new PaketFehler('spaeter', `Zeile 1\nZeile 2 ${'x'.repeat(900)}`);

      await laufSchritt({ ...abhaengigkeiten(), holen: () => Promise.resolve({ ok: true, status: 200, headers: new Headers(), get body(): never { throw fehler; } } as unknown as Response), log: { ...STUMM, warn: (felder) => zeilen.push(felder) } }, new Date());

      const grund = (await stand())?.fehler;
      expect(grund).toMatch(/^Zeile 1 Zeile 2 x+…$/);
      expect(grund?.length).toBeLessThanOrEqual(300);
      expect(zeilen).toEqual([{ modul: 'lager', grund }]);
    });

    it('schreibt den Versuch vor der Anfrage, damit ein Abbruch mitten darin nicht zur Schleife wird', async () => {
      await modul('lager');
      const haengt = new Promise<void>((erreicht) => {
        void laufSchritt({ ...abhaengigkeiten(), holen: () => (erreicht(), new Promise<Response>(() => undefined)) }, new Date());
      });
      await haengt;

      expect((await stand())?.versucht_am).toBeInstanceOf(Date);
      expect(await schritt()).toBe('nichts');
      await vergehen('61 minutes');
      expect(await schritt()).toBe('versionen');
    });

    it('fragt je Schritt höchstens ein Modul, das am längsten nicht versuchte zuerst', async () => {
      await modul('b');
      await modul('a');
      await modul('c');
      github.set('b', []);
      github.set('c', []);
      const gefragt = () => anfragen.map((adresse) => adresse.split('/')[5]);

      // `a` scheitert (404) und kommt trotzdem nicht vor den anderen wieder dran.
      await schritt();
      await schritt();
      await schritt();
      expect(await schritt()).toBe('nichts');
      expect(gefragt()).toEqual(['a', 'b', 'c']);

      await vergehen('7 hours');
      await schritt();
      expect(gefragt()).toEqual(['a', 'b', 'c', 'a']);
    });

    it('fragt nie nach Blueprint-Modulen, Modulen ohne Quelle, von Hand eingespielten oder abgeschalteten', async () => {
      await modul('blueprint', { version: null, herkunft: `agent-blueprints@${COMMIT}:agents/a.yaml` });
      await modul('ohne', { herkunft: null });
      await modul('hand', { version: null });
      await modul('aus', { aktiv: false });

      expect(await schritt()).toBe('nichts');
      expect(anfragen).toEqual([]);
    });

    it('lässt einen offenen Antrag vorgehen, auch während er nach einer Störung ruht', async () => {
      await modul('lager');
      const pruefung = await pool.query<{ id: number }>(`INSERT INTO cockpit.modul_pruefung (quelle, version, angefragt_von) VALUES ('github.com/beispiel/lager', '1.1.0', 'konto-1') RETURNING id::int AS id`);
      await pool.query(`UPDATE cockpit.modul_pruefung SET status = 'geprueft', "commit" = $2, inhalt_summe = $3, manifest = '{"kennung":"lager"}', schritte = '{}', fremd = true WHERE id = $1`, [
        pruefung.rows[0]?.id,
        COMMIT,
        'b'.repeat(64),
      ]);
      const antrag = await pool.query<{ id: number }>(`INSERT INTO cockpit.eingriff (art, modul_kennung, pruefung_id, beantragt_von) VALUES ('modul-installieren', 'lager', $1, 'konto-1') RETURNING id::int AS id`, [pruefung.rows[0]?.id]);
      await pool.query(`UPDATE cockpit.eingriff SET status = 'freigegeben' WHERE id = $1`, [antrag.rows[0]?.id]);
      await pool.query(`UPDATE cockpit.eingriff SET status = 'laeuft' WHERE id = $1`, [antrag.rows[0]?.id]);
      const abh = abhaengigkeiten();
      abh.pausen.set(`antrag:${String(antrag.rows[0]?.id)}`, Date.now() + 60_000);

      expect(await laufSchritt(abh, new Date())).toBe('nichts');
      expect(anfragen).toEqual([]);
    });

    it('lässt eine offene Prüfung vorgehen, auch während sie ruht', async () => {
      await modul('lager');
      const offen = await pool.query<{ id: number }>(`INSERT INTO cockpit.modul_pruefung (quelle, version, angefragt_von) VALUES ('github.com/beispiel/lager', '1.1.0', 'konto-1') RETURNING id::int AS id`);
      const abh = abhaengigkeiten();
      abh.pausen.set(`pruefung:${String(offen.rows[0]?.id)}`, Date.now() + 60_000);

      expect(await laufSchritt(abh, new Date())).toBe('nichts');
      expect(anfragen).toEqual([]);
    });
  });

  describe('die Meldung des Cockpits', () => {
    const umgebung = (): MeldeUmgebung => ({ pool, versand: undefined, jetzt: new Date(), log: STUMM, betreiberInstanz: false });
    const ereignisse = async (): Promise<{ schluessel: string; daten: unknown }[]> => (await pool.query<{ schluessel: string; daten: unknown }>('SELECT schluessel, daten FROM cockpit.ereignis ORDER BY id')).rows;

    async function gefunden(tags: readonly string[], kennung = 'lager'): Promise<void> {
      github.set(kennung, tags);
      await pool.query('UPDATE cockpit.modul_quelle_stand SET versucht_am = NULL WHERE modul_kennung = $1', [kennung]);
      expect(await schritt()).toBe('versionen');
    }

    it('löst je Modul und Version genau ein Ereignis aus, auch bei zwei Cockpit-Prozessen zugleich', async () => {
      await modul('lager');
      await gefunden(['v1.1.0']);

      await Promise.all([modulUpdatesMelden(umgebung()), modulUpdatesMelden(umgebung()), modulUpdatesMelden(umgebung())]);
      await gefunden(['v1.1.0']);
      await modulUpdatesMelden(umgebung());

      expect(await ereignisse()).toEqual([{ schluessel: 'kern.modul-update', daten: { modul: 'lager', version: '1_1_0', installiert: '1_0_0' } }]);
      expect((await stand())?.gemeldete_version).toBe('1.1.0');

      await gefunden(['v1.2.0-rc.1', 'v1.2.0']);
      await modulUpdatesMelden(umgebung());
      expect(await ereignisse()).toHaveLength(2);
    });

    it('kürzt lange Kennungen und Versionen auf eine Kennung', async () => {
      const kennung = 'k'.repeat(60);
      await modul(kennung, { version: '1.0.0-rc.1' });
      await gefunden([`v1.0.0-rc.${'9'.repeat(60)}`], kennung);

      await modulUpdatesMelden(umgebung());

      expect(await ereignisse()).toEqual([{ schluessel: 'kern.modul-update', daten: { modul: 'k'.repeat(40), version: `1_0_0-rc_${'9'.repeat(31)}`, installiert: '1_0_0-rc_1' } }]);
    });

    /** Lässt beim Modul `a` genau diesen Schreibvorgang scheitern, nur solange `arbeit` läuft. */
    async function scheitert(tabelle: string, wann: string, bedingung: string, arbeit: () => Promise<void>): Promise<void> {
      await pool.query(`CREATE FUNCTION cockpit.test_scheitert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'absichtlich'; END $$;
        CREATE TRIGGER test_scheitert BEFORE ${wann} ON cockpit.${tabelle} FOR EACH ROW WHEN (${bedingung}) EXECUTE FUNCTION cockpit.test_scheitert()`);
      try {
        await arbeit();
      } finally {
        await pool.query(`DROP TRIGGER test_scheitert ON cockpit.${tabelle}; DROP FUNCTION cockpit.test_scheitert()`);
      }
    }

    async function zweiGefunden(): Promise<void> {
      await modul('a');
      await modul('b');
      await gefunden(['v1.1.0'], 'a');
      await gefunden(['v1.1.0'], 'b');
    }

    it('meldet die übrigen, wenn die Meldung eines Moduls scheitert', async () => {
      await zweiGefunden();
      const fehler: unknown[] = [];

      await scheitert('modul_quelle_stand', 'UPDATE', `NEW.modul_kennung = 'a' AND NEW.gemeldete_version IS NOT NULL`, () =>
        modulUpdatesMelden({ ...umgebung(), log: { error: (objekt: unknown) => fehler.push(objekt) } }),
      );

      expect(await ereignisse()).toMatchObject([{ daten: { modul: 'b' } }]);
      expect(fehler).toEqual([{ modul: 'a', grund: 'error' }]);
    });

    it('merkt nichts als gemeldet vor, wenn das Ereignis nicht gespeichert wird', async () => {
      await zweiGefunden();

      await scheitert('ereignis', 'INSERT', `NEW.daten->>'modul' = 'a'`, () => modulUpdatesMelden(umgebung()));

      expect((await stand('a'))?.gemeldete_version).toBeNull();
      expect((await stand('b'))?.gemeldete_version).toBe('1.1.0');
    });

    it('meldet nichts, was schon installiert ist, auch vor der nächsten Prüfung', async () => {
      await modul('lager');
      await gefunden(['v1.1.0']);
      await modul('lager', { version: '1.1.0' });

      await modulUpdatesMelden(umgebung());

      expect(await ereignisse()).toEqual([]);
    });

    it('meldet nichts aus einer früheren Quelle und prüft die neue sofort', async () => {
      await modul('lager');
      await gefunden(['v1.1.0']);
      await modulUpdatesMelden(umgebung());
      await modul('lager', { herkunft: `github.com/beispiel/neu@${COMMIT}` });
      await pool.query(`UPDATE cockpit.modul_quelle_stand SET gemeldete_version = NULL`);

      await modulUpdatesMelden(umgebung());
      expect(await ereignisse()).toHaveLength(1);

      await pool.query(`UPDATE cockpit.modul_quelle_stand SET gemeldete_version = '1.1.0'`);
      expect(await schritt()).toBe('versionen');
      expect(await stand()).toMatchObject({ quelle: 'github.com/beispiel/neu', neueste_version: null, geprueft_am: null, gemeldete_version: null });
    });

    it('sieht Groß- und Kleinschreibung der Quelle nicht als Wechsel', async () => {
      await modul('lager');
      await gefunden(['v1.1.0']);
      await modul('lager', { herkunft: `github.com/Beispiel/Lager@${COMMIT}` });

      expect(await schritt()).toBe('nichts');
      await modulUpdatesMelden(umgebung());
      expect(await ereignisse()).toHaveLength(1);
    });

    it('meldet nichts für abgeschaltete Module', async () => {
      await modul('lager');
      await gefunden(['v1.1.0']);
      await pool.query('UPDATE cockpit.modul SET aktiv = false, aktiv_seit = NULL');

      await modulUpdatesMelden(umgebung());

      expect(await ereignisse()).toEqual([]);
    });
  });
});
