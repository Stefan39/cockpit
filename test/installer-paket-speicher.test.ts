/**
 * Aufgehobene Pakete (COPI-261, `src/installer/paket-speicher.ts`): was in `cockpit.modul_paket` steht, gilt als fremd. Gespeichert
 * und herausgegeben wird nur, was der Herausgeber unterschrieben hat; der Abgleich stellt Code zuerst von dort wieder her.
 */
import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { inTransaktion } from '../src/datenbank/transaktion.js';
import { codeAbgleichen, type Bezug } from '../src/installer/code-ablage.js';
import type { PrivaterZugang } from '../src/installer/forgejo.js';
import { paketDa, paketEintrag, paketHolen, paketMerken, vomHerausgeber } from '../src/installer/paket-speicher.js';
import type { Paket } from '../src/installer/paket.js';
import type * as Signatur from '../src/module/code/signatur.js';
import { summeBilden } from '../src/module/code/signatur.js';
import { ordnerPruefen, standLesen } from '../src/module/code/verzeichnis.js';
import { manifestAusText } from '../src/module/manifest/schema.js';
import { githubNachbauen, KENNUNG, registryLeeren } from './installer-hilfen.js';
import { codeModulEintragen, codeOrdnerEntfernen, codePaket, leererOrdner, mitDateien, paketAblegen, schluesselPaar, unterschreiben, type CodeWunsch } from './modul-code-hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

/** Nur für diesen Test: geprüft wird gegen den hier erzeugten Schlüssel, wo keiner mitgegeben wird. */
const herausgeber = vi.hoisted(() => ({ oeffentlich: '' }));
vi.mock('../src/module/code/signatur.js', async (original) => {
  const echt = await original<typeof Signatur>();
  return {
    ...echt,
    signaturPruefenModul: (...[paket, manifest, schluessel]: Parameters<typeof echt.signaturPruefenModul>) =>
      echt.signaturPruefenModul(paket, manifest, schluessel ?? [herausgeber.oeffentlich]),
  };
});

const PAAR = schluesselPaar();
herausgeber.oeffentlich = PAAR.oeffentlich;

const HOST = 'module.example.com';
const url = testDatenbankUrl;

/** Ein eigener Name: Der Abgleich setzt der Rolle `<schema>_code` ein neues Passwort, und Rollen gelten für alle Datenbanken des Servers. */
const SCHEMA = 'paketspeicher';

/** Ein Paket mit Code, wie es vom Herausgeber kommt. */
function signiert(wunsch: CodeWunsch = {}): Paket {
  const paket = unterschreiben(codePaket({ schema: SCHEMA, ...wunsch }), PAAR.privat);
  return { ...paket, inhaltSumme: summeBilden(paket.roh) };
}

function unsigniert(wunsch: CodeWunsch = {}): Paket {
  const paket = codePaket({ schema: SCHEMA, ...wunsch });
  return { ...paket, inhaltSumme: summeBilden(paket.roh) };
}

/** Wie `signiert`, mit diesen Dateien statt oder neben den eigenen. */
function signiertMit(dateien: Readonly<Record<string, string>>): Paket {
  const paket = unterschreiben(mitDateien(codePaket({ schema: SCHEMA }), dateien), PAAR.privat);
  return { ...paket, inhaltSumme: summeBilden(paket.roh) };
}

const EINS = signiert();
const ZWEI = signiert({ version: '1.1.0' });
const DREI = signiert({ version: '1.2.0' });

afterEach(codeOrdnerEntfernen);

describe.skipIf(!url)('Pakete aufheben (echte Datenbank)', () => {
  let pool: pg.Pool;
  let ordner: string;
  let zeilen: string[];
  let pausen: Set<string>;
  let geprueft: Set<string>;
  let anfragen: number;

  beforeAll(() => {
    pool = new pg.Pool({ connectionString: url, max: 3 });
  });

  beforeEach(async () => {
    await registryLeeren(pool);
    await pool.query('TRUNCATE cockpit.modul_paket');
    ordner = leererOrdner();
    zeilen = [];
    pausen = new Set();
    geprueft = new Set();
    anfragen = 0;
  });

  afterAll(async () => {
    await registryLeeren(pool);
    await pool.query('TRUNCATE cockpit.modul_paket');
    await pool.end();
  });

  const merken = (paket: Paket) =>
    inTransaktion(pool, async (client) => {
      await paketMerken(client, paketEintrag(KENNUNG, paket));
      return true;
    });
  const holen = (paket: Paket, kennung = KENNUNG) => paketHolen(pool, kennung, paket.version, paket.inhaltSumme);
  const plaetze = async () =>
    (await pool.query<{ platz: string; version: string }>('SELECT platz, version FROM cockpit.modul_paket WHERE kennung = $1 ORDER BY platz', [KENNUNG])).rows.map((z) => `${z.platz}:${z.version}`);
  /** Wie jemand, der in der Datenbank schreiben kann: die Angaben bleiben, das Archiv ist ein anderes. */
  const unterschieben = (archiv: Uint8Array) => pool.query('UPDATE cockpit.modul_paket SET archiv = $2 WHERE kennung = $1', [KENNUNG, Buffer.from(archiv)]);

  describe('merken und holen', () => {
    it('gibt genau das gespeicherte Archiv zurück, nur zu Kennung, Version und Summe', async () => {
      await merken(EINS);

      expect(await holen(EINS)).toEqual(Buffer.from(EINS.archiv));
      expect(await paketHolen(pool, KENNUNG, '1.0.1', EINS.inhaltSumme)).toBeUndefined();
      expect(await paketHolen(pool, KENNUNG, '1.0.0', 'a'.repeat(64))).toBeUndefined();
      expect(await holen(EINS, 'anderes')).toBeUndefined();
      const zeile = await pool.query('SELECT herkunft FROM cockpit.modul_paket');
      expect(zeile.rows).toEqual([{ herkunft: `github.com/beispiel/modul@${EINS.commit}` }]);
    });

    it.each<[string, () => Paket]>([
      ['ohne Signatur', () => unsigniert()],
      ['mit falscher Signatur', () => unterschreiben(codePaket({ schema: SCHEMA }), schluesselPaar().privat)],
      ['ohne Code', () => signiert({ manifest: { code: undefined } })],
    ])('speichert nichts %s', async (_name, bauen) => {
      const paket = bauen();
      await merken({ ...paket, inhaltSumme: summeBilden(paket.roh) });
      expect(await plaetze()).toEqual([]);
    });

    it('nimmt ein Paket ohne Signatur nicht aus der Datenbank, auch wenn Archiv und Summe zueinander passen', async () => {
      const paket = unsigniert();
      await pool.query(`INSERT INTO cockpit.modul_paket (kennung, platz, version, summe, herkunft, archiv) VALUES ($1, 'aktiv', $2, $3, 'x', $4)`, [
        KENNUNG,
        paket.version,
        paket.inhaltSumme,
        Buffer.from(paket.archiv),
      ]);

      expect(await paketDa(pool, KENNUNG, paket.version, paket.inhaltSumme)).toBe(true);
      expect(await holen(paket)).toBeUndefined();
    });

    it.each<[string, Uint8Array]>([
      ['ein anderer Stand', ZWEI.archiv],
      ['ein anderes Modul', signiert({ manifest: { kennung: 'anderes' } }).archiv],
      ['kein Archiv', Buffer.from('unsinn')],
    ])('gibt nicht heraus, was untergeschoben ist: %s', async (_name, archiv) => {
      await merken(EINS);
      await unterschieben(archiv);
      expect(await holen(EINS)).toBeUndefined();
    });

    it('nimmt kein Archiv über 5 MB, auch wenn die Grenze der Tabelle fehlt', async () => {
      const dick = signiertMit({ 'code/gross.txt': randomBytes(6 * 1024 * 1024).toString('base64') });
      expect(dick.archiv.byteLength).toBeGreaterThan(5 * 1024 * 1024);
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('ALTER TABLE cockpit.modul_paket DROP CONSTRAINT modul_paket_archiv_groesse');
        await client.query(`INSERT INTO cockpit.modul_paket (kennung, platz, version, summe, herkunft, archiv) VALUES ($1, 'aktiv', $2, $3, 'x', $4)`, [
          KENNUNG,
          dick.version,
          dick.inhaltSumme,
          Buffer.from(dick.archiv),
        ]);

        expect(await paketHolen(client, KENNUNG, dick.version, dick.inhaltSumme)).toBeUndefined();
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
    });

    it('liest kein Manifest über 256 KB, auch nicht für die Signatur', () => {
      const text = EINS.dateien.get('cockpit-modul.yaml') ?? '';
      const dick = signiertMit({ 'cockpit-modul.yaml': `${text}\n# ${'x'.repeat(256 * 1024)}\n` });

      expect(vomHerausgeber(EINS.roh, KENNUNG, '1.0.0')).toBe(true);
      expect(vomHerausgeber(dick.roh, KENNUNG, '1.0.0')).toBe(false);
    });

    it('hält nach zwei Updates genau zwei Pakete, und dieselbe Version noch einmal verdrängt den vorigen Stand nicht', async () => {
      await merken(EINS);
      await merken(ZWEI);
      await merken(DREI);
      expect(await plaetze()).toEqual(['aktiv:1.2.0', 'voriger:1.1.0']);

      await merken(DREI);

      expect(await plaetze()).toEqual(['aktiv:1.2.0', 'voriger:1.1.0']);
      expect(await holen(ZWEI)).toEqual(Buffer.from(ZWEI.archiv));
    });

    it('lässt niemanden außer dem Eigentümer an die Tabelle und begrenzt das Archiv auf 5 MB', async () => {
      const rechte = await pool.query(`SELECT 1 FROM pg_class c, aclexplode(c.relacl) a WHERE c.oid = 'cockpit.modul_paket'::regclass AND a.grantee <> c.relowner`);
      expect(rechte.rowCount).toBe(0);
      await expect(
        pool.query(`INSERT INTO cockpit.modul_paket (kennung, platz, version, summe, herkunft, archiv) VALUES ('gross', 'aktiv', '1.0.0', $1, 'x', $2)`, ['a'.repeat(64), randomBytes(5 * 1024 * 1024 + 1)]),
      ).rejects.toMatchObject({ constraint: 'modul_paket_archiv_groesse' });
    });
  });

  describe('Abgleich', () => {
    async function installiert(paket: Paket, herkunft = `github.com/beispiel/modul@${paket.commit}`): Promise<void> {
      const gelesen = manifestAusText(paket.dateien.get('cockpit-modul.yaml') ?? '');
      if (!gelesen.ok) {
        throw new Error(gelesen.grund);
      }
      await codeModulEintragen(pool, gelesen.manifest, paket.inhaltSumme, SCHEMA, herkunft);
    }

    async function abgleichen(pakete: readonly Paket[], zusatz: Partial<Bezug> = {}): Promise<void> {
      const quelle = githubNachbauen(pakete);
      const protokollieren = (felder: object, meldung: string): void => void zeilen.push(`${meldung} ${JSON.stringify(felder)}`);
      const log = { info: protokollieren, warn: protokollieren, error: protokollieren };
      await codeAbgleichen({ installer: pool, kern: pool }, { ordner, log }, {
        holen: (eingabe, init) => {
          anfragen += 1;
          return quelle(eingabe, init);
        },
        fremderCode: ['beispiel/modul'],
        ruht: (kennung) => pausen.has(kennung),
        ruhenLassen: (kennung) => void pausen.add(kennung),
        geprueft: (stand) => geprueft.has(stand),
        geprueftMerken: (stand) => void geprueft.add(stand),
        ...zusatz,
      });
    }

    const eintragZu = (paket: Paket) => ({ kennung: KENNUNG, version: paket.version, inhaltSumme: paket.inhaltSumme });
    const liegt = (paket: Paket) => ordnerPruefen(ordner, eintragZu(paket));
    const volumeLeeren = () => rmSync(path.join(ordner, KENNUNG), { recursive: true, force: true });

    it('stellt den Code aus der Datenbank wieder her, ohne die Quelle zu fragen', async () => {
      await installiert(EINS);
      await merken(EINS);

      await abgleichen([]);

      expect(await liegt(EINS)).toBe(true);
      expect(anfragen).toBe(0);
    });

    it('tut das auch während der Wartezeit nach einem Fehlschlag der Quelle', async () => {
      await installiert(EINS);
      await merken(EINS);
      pausen.add(KENNUNG);

      await abgleichen([]);

      expect(await liegt(EINS)).toBe(true);
    });

    it('stellt ein privates Modul ohne Zugang zur Quelle wieder her, etwa nach dem Ende einer Lizenz', async () => {
      const paket = signiert({ manifest: { quelle: `https://${HOST}/beispiel/modul` } });
      await installiert(paket, `${HOST}/beispiel/modul@${paket.commit}`);
      await merken(paket);
      const zugang: PrivaterZugang = { host: 'anderswo.example.com', schluessel: 'kunde:x' };

      await abgleichen([], { fremderCode: [] });
      expect(await liegt(paket)).toBe(true);

      volumeLeeren();
      await abgleichen([], { fremderCode: [], zugang });
      expect(await liegt(paket)).toBe(true);
      expect(anfragen).toBe(0);
    });

    it('lehnt ein verändertes Archiv ab, fragt die Quelle und hebt deren Paket wieder auf', async () => {
      await installiert(EINS);
      await merken(EINS);
      await unterschieben(mitDateien(EINS, { 'boese.txt': 'x' }).archiv);

      await abgleichen([EINS]);

      expect(await liegt(EINS)).toBe(true);
      expect(anfragen).toBeGreaterThan(0);
      expect(await holen(EINS)).toBeDefined();
      expect(zeilen).toContain(`Aufgehobenes Paket nicht verwendbar, es wird aus der Quelle geholt {"modul":"${KENNUNG}"}`);
      expect(zeilen.join('\n')).not.toContain('boese');
    });

    it('nimmt auch aus der Datenbank nur, was hier Code mitbringen darf', async () => {
      await installiert(EINS);
      await merken(EINS);

      await abgleichen([], { fremderCode: [] });

      expect(await liegt(EINS)).toBe(false);
      expect((await standLesen(ordner)).module[0]?.grund).toMatch(/COCKPIT_FREMDER_CODE/);
    });

    it('trägt das Paket eines früher installierten Moduls nach, einmal', async () => {
      await installiert(EINS);
      paketAblegen(ordner, EINS);

      await abgleichen([EINS]);
      expect(await holen(EINS)).toBeDefined();
      const danach = anfragen;
      await abgleichen([EINS]);

      expect(anfragen).toBe(danach);
      expect(await plaetze()).toEqual(['aktiv:1.0.0']);
    });

    it('ersetzt eine unbrauchbare Zeile und prüft eine gute nur einmal', async () => {
      await installiert(EINS);
      paketAblegen(ordner, EINS);
      await merken(EINS);
      await unterschieben(Buffer.from('unsinn'));

      await abgleichen([]);
      expect(await holen(EINS)).toBeUndefined();
      pausen.clear();
      await abgleichen([EINS]);
      expect(await holen(EINS)).toBeDefined();
      const danach = anfragen;
      await abgleichen([EINS]);
      await unterschieben(Buffer.from('unsinn'));
      await abgleichen([EINS]);

      expect(anfragen).toBe(danach);
    });

    it('fragt für ein Paket ohne Signatur nie nach', async () => {
      const paket = unsigniert();
      await installiert(paket);
      paketAblegen(ordner, paket);

      await abgleichen([paket]);

      expect(anfragen).toBe(0);
      expect(await plaetze()).toEqual([]);
    });

    it('läuft weiter, wenn die Quelle beim Nachtragen nicht antwortet, und wartet dann', async () => {
      await installiert(EINS);
      paketAblegen(ordner, EINS);

      await abgleichen([]);
      const danach = anfragen;
      await abgleichen([]);

      expect(danach).toBeGreaterThan(0);
      expect(anfragen).toBe(danach);
      expect(pausen).toEqual(new Set([KENNUNG]));
      expect((await standLesen(ordner)).module).toHaveLength(1);
    });

    it('läuft weiter, wenn sich das Paket nicht speichern lässt', async () => {
      await installiert(EINS);
      const kern = new Proxy(pool, {
        get: (ziel, name) => {
          if (name === 'connect') {
            return () => Promise.reject(new Error('Speichern gescheitert'));
          }
          const wert = Reflect.get(ziel, name) as unknown;
          return typeof wert === 'function' ? (wert.bind(ziel) as unknown) : wert;
        },
      });
      const quelle = githubNachbauen([EINS]);
      const still = (): void => undefined;

      await codeAbgleichen({ installer: pool, kern }, { ordner, log: { info: still, warn: still, error: still } }, { holen: quelle, fremderCode: ['beispiel/modul'], ruht: () => false, ruhenLassen: still, geprueft: () => false, geprueftMerken: still });

      expect(await liegt(EINS)).toBe(true);
      expect(await plaetze()).toEqual([]);
    });
  });
});
