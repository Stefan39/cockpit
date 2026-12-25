/**
 * Die Lizenzdatei (COPI-261, `src/installer/lizenz.ts`): Lesen und Prüfen ohne Datenbank; Speichern, Takt und die Pflicht zum
 * Eintrag gegen eine echte PostgreSQL (nur mit `TEST_DATABASE_URL`). Der Zugang entsteht erst im Test.
 */
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { installerDienst } from '../src/installer/dienst.js';
import type { PrivaterZugang } from '../src/installer/forgejo.js';
import type { Log } from '../src/installer/lauf.js';
import { lizenzDateiLesen, lizenzLesen, lizenzSchritt, lizenzVerlangen } from '../src/installer/lizenz.js';
import { PaketFehler } from '../src/installer/netz.js';
import { einrichtungAnlegen, type Einrichtung } from './installer-hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

const HOST = 'module.example.com';
const KUNDE = 'kunde-beispiel';
const TOKEN = randomBytes(20).toString('hex');
const ZUGANG: PrivaterZugang = { host: HOST, schluessel: `${KUNDE}:${TOKEN}` };
const ADRESSE = `https://${HOST}/api/v1/repos/lizenzen/${KUNDE}/raw/lizenz.yaml`;
const DATEI = 'module:\n  lager: { art: kauf }\n  buchung: { art: miete }\n  kasse: { art: miete, bis: 2027-03-31 }\n';

describe('lizenzDateiLesen', () => {
  it('liest Kauf, laufende und gekündigte Miete', () => {
    expect([...lizenzDateiLesen(DATEI)]).toEqual([
      ['lager', { art: 'kauf', bis: undefined }],
      ['buchung', { art: 'miete', bis: undefined }],
      ['kasse', { art: 'miete', bis: '2027-03-31' }],
    ]);
    expect([...lizenzDateiLesen('module: {}\n')]).toEqual([]);
  });

  it.each([
    ['kein YAML', 'module: ['],
    ['leer', ''],
    ['ohne module', 'lager: { art: kauf }'],
    ['mit weiterem Schlüssel', 'module: {}\nkunde: beispiel'],
    ['module als Liste', 'module: [lager]'],
    ['unbekannte Art', 'module:\n  lager: { art: leihe }'],
    ['ohne Art', 'module:\n  lager: {}'],
    ['Kauf mit Ende', 'module:\n  lager: { art: kauf, bis: 2027-03-31 }'],
    ['Datum, das es nicht gibt', 'module:\n  lager: { art: miete, bis: 2027-02-30 }'],
    ['Datum in falscher Form', 'module:\n  lager: { art: miete, bis: 31.03.2027 }'],
    ['bis ohne Wert', 'module:\n  lager: { art: miete, bis: }'],
    ['Tippfehler im Feld', 'module:\n  lager: { art: miete, bsi: 2027-03-31 }'],
    ['keine Modul-Kennung', 'module:\n  Lager: { art: kauf }'],
    ['Modul doppelt', 'module:\n  lager: { art: kauf }\n  lager: { art: miete }'],
  ])('lehnt ab: %s', (_fall, text) => {
    expect(() => lizenzDateiLesen(text)).toThrow(PaketFehler);
    expect(() => lizenzDateiLesen(text)).toThrow('Die Lizenzdatei ist ungültig.');
  });
});

describe.skipIf(!testDatenbankUrl)('Lizenz im Installer (echte Datenbank)', () => {
  let e: Einrichtung;
  let zeilen: string[];
  let anfragen: { adresse: string; kopf: Record<string, string> }[];

  const merken = (felder: object, meldung: string): void => void zeilen.push(`${meldung} ${JSON.stringify(felder)}`);
  const log: Log = { info: merken, warn: merken, error: merken };

  /** Die private Quelle: liefert für die Lizenzdatei `antwort`, sonst 404. */
  const quelle = (antwort: () => Response = () => new Response(DATEI)): typeof fetch => (eingabe, optionen) => {
    anfragen.push({ adresse: String(eingabe), kopf: { ...(optionen?.headers as Record<string, string>) } });
    return Promise.resolve(String(eingabe) === ADRESSE ? antwort() : Response.json({}, { status: 404 }));
  };

  const abhaengigkeiten = (holen: typeof fetch = quelle(), zugang: PrivaterZugang | undefined = ZUGANG) => ({ zugaenge: e.zugaenge, holen, zugang, log, pausen: new Map<string, number>() });

  const stand = async (): Promise<{ modul_kennung: string; art: string; bis: string | null; gelesen_am: Date }[]> =>
    (await e.pool.query<{ modul_kennung: string; art: string; bis: string | null; gelesen_am: Date }>('SELECT modul_kennung, art, bis::text, gelesen_am FROM cockpit.modul_lizenz ORDER BY modul_kennung')).rows;

  const pruefung = async (): Promise<{ versucht_am: Date | null; gelesen_am: Date | null; genannt: string[]; fehler: string | null }> =>
    (await e.pool.query('SELECT versucht_am, gelesen_am, genannt, fehler FROM cockpit.lizenz_pruefung')).rows[0];

  beforeAll(async () => {
    e = await einrichtungAnlegen(testDatenbankUrl ?? '');
    await e.einrichten();
  });

  beforeEach(async () => {
    zeilen = [];
    anfragen = [];
    await e.pool.query('TRUNCATE cockpit.modul_lizenz, cockpit.lizenz_pruefung');
    await e.pool.query('DELETE FROM cockpit.installer');
  });

  afterAll(async () => {
    await e.pool.query('TRUNCATE cockpit.modul_lizenz, cockpit.lizenz_pruefung');
    await e.pool.query('DELETE FROM cockpit.installer');
    await e.abbauen();
  });

  it('holt die Datei des Kunden mit dem Zugang nur im Kopf und speichert jeden Eintrag', async () => {
    await lizenzLesen(e.pool, ZUGANG, quelle());

    expect(anfragen).toEqual([{ adresse: ADRESSE, kopf: { 'user-agent': 'cockpit-installer', authorization: `token ${TOKEN}` } }]);
    expect((await stand()).map(({ modul_kennung, art, bis }) => [modul_kennung, art, bis])).toEqual([
      ['buchung', 'miete', null],
      ['kasse', 'miete', '2027-03-31'],
      ['lager', 'kauf', null],
    ]);
    expect(await pruefung()).toMatchObject({ genannt: ['lager', 'buchung', 'kasse'], fehler: null });
  });

  it.each<[string, () => Response]>([
    ['401', () => new Response(`FREMDTEXT ${TOKEN}`, { status: 401 })],
    ['403', () => new Response('FREMDTEXT', { status: 403 })],
    ['404', () => new Response('FREMDTEXT', { status: 404 })],
    ['500', () => new Response('FREMDTEXT', { status: 500 })],
    ['kaputte Datei', () => new Response('module: [FREMDTEXT')],
    ['zu große Datei', () => new Response('#'.repeat(70_000))],
    [
      'Netzfehler',
      () => {
        throw new TypeError(`FREMDTEXT ${TOKEN}`);
      },
    ],
  ])('lässt bei einer Störung den Stand stehen: %s', async (_fall, antwort) => {
    await lizenzLesen(e.pool, ZUGANG, quelle());
    const vorher = await stand();
    const gelesenVorher = (await pruefung()).gelesen_am;

    await expect(lizenzLesen(e.pool, ZUGANG, quelle(antwort))).rejects.toBeInstanceOf(PaketFehler);

    expect(await stand()).toEqual(vorher);
    const nachher = await pruefung();
    expect(nachher.gelesen_am).toEqual(gelesenVorher);
    expect(nachher.versucht_am?.getTime()).toBeGreaterThan(gelesenVorher?.getTime() ?? 0);
    expect(nachher.fehler).toBeTruthy();
    for (const geheim of [TOKEN, KUNDE, 'FREMDTEXT']) {
      expect(nachher.fehler).not.toContain(geheim);
    }
  });

  it('rückt nur für genannte Module vor; ein nicht mehr genanntes behält seinen Stand', async () => {
    await lizenzLesen(e.pool, ZUGANG, quelle());
    const vorher = await stand();

    await lizenzLesen(e.pool, ZUGANG, quelle(() => new Response('module:\n  buchung: { art: miete, bis: 2027-06-30 }\n')));

    const nachher = await stand();
    expect(nachher[0]).toMatchObject({ modul_kennung: 'buchung', bis: '2027-06-30' });
    expect(nachher[0]?.gelesen_am.getTime()).toBeGreaterThan(vorher[0]?.gelesen_am.getTime() ?? 0);
    expect(nachher.slice(1)).toEqual(vorher.slice(1));
    expect((await pruefung()).genannt).toEqual(['buchung']);
  });

  it('liest beim Start, dann erst nach sechs Stunden oder auf „Jetzt prüfen“', async () => {
    const abh = abhaengigkeiten();
    const schritt = async (): Promise<number> => {
      await lizenzSchritt(abh, new Date());
      return anfragen.length;
    };
    const altern = async (spanne: string): Promise<void> => void (await e.pool.query(`UPDATE cockpit.lizenz_pruefung SET versucht_am = versucht_am - $1::interval`, [spanne]));

    expect(await schritt()).toBe(1);
    expect(await schritt()).toBe(1);
    await altern('5 hours 59 minutes');
    expect(await schritt()).toBe(1);
    await altern('1 minute');
    expect(await schritt()).toBe(2);
    await e.pool.query('UPDATE cockpit.lizenz_pruefung SET angefordert_am = clock_timestamp()');
    expect(await schritt()).toBe(3);
    expect(await schritt()).toBe(3);
    // Ein neuer Start liest sofort.
    await lizenzSchritt(abhaengigkeiten(), new Date());
    expect(anfragen).toHaveLength(4);
  });

  const versuchAltern = async (spanne: string): Promise<void> => void (await e.pool.query(`UPDATE cockpit.lizenz_pruefung SET versucht_am = versucht_am - $1::interval, gelesen_am = gelesen_am - $1::interval`, [spanne]));

  it('wiederholt nach einer Störung alle 5 Minuten, nach einer Stunde stündlich, und nach dem Erfolg wieder alle 6 Stunden', async () => {
    let kaputt = false;
    const abh = abhaengigkeiten(quelle(() => (kaputt ? new Response('', { status: 503 }) : new Response(DATEI))));
    const schritt = async (spanne: string): Promise<number> => {
      await versuchAltern(spanne);
      const vorher = anfragen.length;
      await lizenzSchritt(abh, new Date());
      return anfragen.length - vorher;
    };
    await lizenzSchritt(abh, new Date());
    kaputt = true;
    expect(await schritt('6 hours')).toBe(1);
    for (let versuch = 2; versuch <= 12; versuch += 1) {
      expect(await schritt('4 minutes')).toBe(0);
      expect(await schritt('1 minute')).toBe(1);
    }
    expect(await schritt('59 minutes')).toBe(0);
    expect(await schritt('1 minute')).toBe(1);
    kaputt = false;
    expect(await schritt('1 hour')).toBe(1);
    expect(await schritt('5 hours')).toBe(0);
  });

  it.each(['versucht_am', 'gelesen_am', 'angefordert_am'])('hält ein Zeitpunkt in der Zukunft den Takt nicht an und flutet nicht (%s)', async (spalte) => {
    const abh = abhaengigkeiten();
    await lizenzSchritt(abh, new Date());
    await e.pool.query(`UPDATE cockpit.lizenz_pruefung SET versucht_am = now() - interval '10 minutes'`);
    await e.pool.query(`UPDATE cockpit.lizenz_pruefung SET ${spalte} = now() + interval '30 days'`);

    for (let takt = 0; takt < 3; takt += 1) {
      await lizenzSchritt(abh, new Date());
    }

    // `angefordert_am` in der Zukunft stammt nicht von einem Knopfdruck eben: es löst nichts aus.
    expect(anfragen).toHaveLength(spalte === 'angefordert_am' ? 1 : 2);
  });

  it('ruft bei einem „Jetzt prüfen“ kurz in der Zukunft erst ab, wenn die Zeit erreicht ist, und dann einmal', async () => {
    const abh = abhaengigkeiten();
    const takte = async (): Promise<number> => {
      for (let takt = 0; takt < 3; takt += 1) {
        await lizenzSchritt(abh, new Date());
      }
      return anfragen.length;
    };
    await lizenzSchritt(abh, new Date());
    await e.pool.query(`UPDATE cockpit.lizenz_pruefung SET angefordert_am = now() + interval '2 minutes'`);
    expect(await takte()).toBe(1);

    // Drei Minuten später.
    await e.pool.query(`UPDATE cockpit.lizenz_pruefung SET versucht_am = versucht_am - interval '3 minutes', angefordert_am = angefordert_am - interval '3 minutes'`);
    expect(await takte()).toBe(2);
  });

  it('hält eine Uhr, die bei einer Störung der Datenbank vorging, nicht an', async () => {
    const abh = abhaengigkeiten();
    abh.pausen.set('lizenz', Date.now() + 30 * 24 * 60 * 60_000);

    await lizenzSchritt(abh, new Date());

    expect(anfragen).toHaveLength(1);
  });

  it('tut ohne private Quelle nichts und meldet eine Störung nur als Warnung, ohne Kunde und Schlüssel', async () => {
    await lizenzSchritt({ ...abhaengigkeiten(), zugang: undefined }, new Date());
    expect(anfragen).toEqual([]);
    expect(await pruefung()).toBeUndefined();

    await lizenzSchritt(abhaengigkeiten(quelle(() => new Response(TOKEN, { status: 404 }))), new Date());
    expect(zeilen.join('\n')).toContain('Lizenzdatei');
    expect(zeilen.join('\n')).not.toContain(TOKEN);
    expect(zeilen.join('\n')).not.toContain(KUNDE);
  });

  describe('Pflicht zum Eintrag bei Installation und Update', () => {
    const verlangen = async (kennung: string, datei = DATEI): Promise<void> => lizenzVerlangen(abhaengigkeiten(quelle(() => new Response(datei))), { kennung, herausgeber: 'Beispiel' }, new Date('2027-05-01T12:00:00Z'));

    it.each(['lager', 'buchung'])('lässt ein genanntes Modul durch (%s)', async (kennung) => {
      await expect(verlangen(kennung)).resolves.toBeUndefined();
    });

    it('lehnt ein Modul ohne Eintrag ab, auch wenn früher einer da war', async () => {
      await verlangen('lager');
      await expect(verlangen('lager', 'module: {}')).rejects.toMatchObject({ art: 'abgelehnt', message: 'Für dieses Modul steht keine Lizenz in Ihrer Lizenzdatei.' });
    });

    it('lehnt ein ruhendes Modul ab, in der Nachfrist noch nicht', async () => {
      await expect(verlangen('kasse')).rejects.toMatchObject({ art: 'abgelehnt', message: expect.stringContaining('Die Mietzeit dieses Moduls ist am 31.03.2027 abgelaufen.') });
      await expect(lizenzVerlangen(abhaengigkeiten(), { kennung: 'kasse', herausgeber: 'Beispiel' }, new Date('2027-04-14T12:00:00Z'))).resolves.toBeUndefined();
    });

    it('lässt ohne Antwort der Quelle nichts durch', async () => {
      await expect(lizenzVerlangen(abhaengigkeiten(quelle(() => new Response('', { status: 503 }))), { kennung: 'lager', herausgeber: 'Beispiel' }, new Date())).rejects.toMatchObject({ art: 'spaeter' });
    });
  });

  it('liest im Dienst die Lizenz auch auf einer neueren Datenbank', async () => {
    await e.pool.query(`INSERT INTO cockpit.schema_migrations (id) VALUES ('9999_aus_der_zukunft')`);
    const stopp = new AbortController();
    const dienst = installerDienst({
      installerUrl: e.installerUrl,
      kernUrl: testDatenbankUrl ?? '',
      leserRolle: e.leserRolle,
      holen: quelle(),
      log,
      version: '2.13.0',
      signal: stopp.signal,
      taktMs: 20,
      zugang: ZUGANG,
    });
    try {
      for (let i = 0; i < 200 && !(await pruefung())?.gelesen_am || !zeilen.join('').includes('angehalten'); i += 1) {
        await new Promise((weiter) => setTimeout(weiter, 25));
      }
      expect((await stand()).length).toBe(3);
      expect(zeilen.join('\n')).toContain('Installer angehalten');
    } finally {
      stopp.abort();
      await dienst;
      await e.pool.query(`DELETE FROM cockpit.schema_migrations WHERE id = '9999_aus_der_zukunft'`);
    }
  });
});
