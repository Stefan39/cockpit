/**
 * Die Einstellungen eines Moduls (COPI-261): die reinen Regeln (`module/einstellungen.ts`) und der Speicher
 * (`module/einstellungen-speicher.ts`). Der Speicher läuft nur mit `TEST_DATABASE_URL`.
 */
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { einstellungenAnsicht, einstellungWertPruefen, fehlendePflicht, type GespeicherterWert } from '../src/module/einstellungen.js';
import { einstellungenLesen, einstellungenSpeichern, einstellungenStand, type Aenderung } from '../src/module/einstellungen-speicher.js';
import type { ManifestEinstellung } from '../src/module/manifest/schema.js';
import { protokollMarke, protokollSeit } from './hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

const feld = (typ: ManifestEinstellung['typ'], zusatz: Partial<ManifestEinstellung> = {}): ManifestEinstellung => ({ kennung: typ, label: typ, typ, ...zusatz });
const AUSWAHL = feld('auswahl', { optionen: ['rot', 'blau'] });

describe('einstellungWertPruefen', () => {
  it.each([
    [feld('text'), '  Lager Nord ', 'Lager Nord'],
    [feld('text'), 'x'.repeat(500), 'x'.repeat(500)],
    [feld('url'), 'https://lager.example/api?x=1', 'https://lager.example/api?x=1'],
    [feld('zahl'), '42', 42],
    [feld('zahl'), '-3,5', -3.5],
    [feld('zahl'), '0.125', 0.125],
    [feld('zahl'), 7, 7],
    [AUSWAHL, 'blau', 'blau'],
    [feld('schalter'), 'ja', true],
    [feld('schalter'), 'nein', false],
    [feld('schalter'), true, true],
    [feld('secret'), ' geheim-123 ', 'geheim-123'],
  ])('nimmt %o mit %o an', (einstellung, eingabe, wert) => {
    expect(einstellungWertPruefen(einstellung, eingabe)).toEqual({ ok: true, wert });
  });

  it.each([
    [feld('text'), 'x'.repeat(501)],
    [feld('text'), 'a\u0000b'],
    [feld('text'), ['a', 'b']],
    [feld('url'), 'http://lager.example'],
    [feld('url'), 'https://name:wort@lager.example'],
    [feld('url'), 'https://name@lager.example'],
    [feld('url'), 'lager.example'],
    [feld('url'), 'https:lager.example'],
    [feld('url'), `https://lager.example/${'x'.repeat(500)}`],
    [feld('zahl'), 'zwölf'],
    [feld('zahl'), '1e999'],
    [feld('zahl'), Number.POSITIVE_INFINITY],
    [feld('zahl'), Number.NaN],
    [feld('zahl'), '0x10'],
    [feld('zahl'), '1.000'],
    [AUSWAHL, 'grün'],
    [feld('schalter'), 'vielleicht'],
    [feld('secret'), 'x'.repeat(4001)],
  ])('weist %o mit %o ab', (einstellung, eingabe) => {
    const ergebnis = einstellungWertPruefen(einstellung, eingabe);

    expect(ergebnis.ok).toBe(false);
  });

  it.each(['text', 'url', 'zahl', 'auswahl', 'schalter', 'secret'] as const)('liest bei %s eine leere Eingabe als „kein Wert“', (typ) => {
    expect(einstellungWertPruefen(feld(typ, typ === 'auswahl' ? { optionen: ['a'] } : {}), '  ')).toEqual({ ok: true, wert: undefined });
  });

  it('nennt im Grund nie den Wert', () => {
    const ergebnis = einstellungWertPruefen(feld('secret'), 'streng-geheim'.repeat(400));

    expect(JSON.stringify(ergebnis)).not.toContain('streng-geheim');
  });
});

describe('einstellungenAnsicht und fehlendePflicht', () => {
  const ansicht = (felder: ManifestEinstellung[], gespeichert: Record<string, GespeicherterWert> = {}) =>
    einstellungenAnsicht(felder, new Map(Object.entries(gespeichert)));
  const nur = (einstellung: ManifestEinstellung, wert?: GespeicherterWert) => ansicht([einstellung], wert === undefined ? {} : { [einstellung.kennung]: wert })[0];

  it('nimmt den gespeicherten Wert vor dem Standard', () => {
    const zahl = feld('zahl', { standard: 3 });

    expect(nur(zahl, { wert: 5 })).toEqual({ feld: zahl, wert: 5, herkunft: 'gesetzt' });
    expect(nur(zahl)).toEqual({ feld: zahl, wert: 3, herkunft: 'standard' });
    expect(nur(feld('zahl'))).toEqual({ feld: feld('zahl'), herkunft: 'fehlt' });
    expect(nur(feld('schalter', { standard: true }), { wert: false })).toMatchObject({ wert: false, herkunft: 'gesetzt' });
  });

  it.each([
    ['Auswahl entfernt', AUSWAHL, { wert: 'grün' }],
    ['Zahl war Text', feld('zahl'), { wert: '5' }],
    ['Text war Zahl', feld('text'), { wert: 5 }],
    ['Schalter war Text', feld('schalter'), { wert: 'ja' }],
    ['Adresse ohne https', feld('url'), { wert: 'http://lager.example' }],
    ['Secret war Klartext', feld('secret'), { wert: 'offen' }],
    ['Text war Secret', feld('text'), { geheim: true }],
  ] as const)('zählt einen unpassenden Wert als nicht gesetzt: %s', (_fall, einstellung, gespeichert) => {
    expect(nur(einstellung, gespeichert)).toEqual({ feld: einstellung, herkunft: 'fehlt' });
  });

  it('greift bei unpassendem Wert auf den Standard zurück und nimmt nur einen passenden Standard', () => {
    expect(nur(feld('zahl', { standard: 2 }), { wert: 'zwei' })).toMatchObject({ wert: 2, herkunft: 'standard' });
    expect(nur(feld('zahl', { standard: 'zwei' }))).toMatchObject({ herkunft: 'fehlt' });
  });

  it('nennt bei einem Secret nie einen Wert', () => {
    expect(nur(feld('secret'), { geheim: true })).toEqual({ feld: feld('secret'), herkunft: 'gesetzt' });
  });

  it('nennt die Kennungen der fehlenden Pflichtwerte, auch von Secrets', () => {
    const felder = [
      feld('text', { pflicht: true }),
      feld('url', { pflicht: true, standard: 'https://lager.example' }),
      feld('secret', { pflicht: true }),
      feld('zahl'),
      feld('schalter', { pflicht: true }),
    ];

    expect(fehlendePflicht(ansicht(felder, { schalter: { wert: false } }))).toEqual(['text', 'secret']);
  });
});

describe.skipIf(!testDatenbankUrl)('Speicher der Einstellungen (echte Datenbank)', () => {
  const MODUL = 'einstellungen-speicher';
  const LANG = 'k'.repeat(63);
  let pool: pg.Pool;

  const MODULE = [MODUL, 'anderes-modul', LANG];

  async function abraeumen(): Promise<void> {
    await pool.query('DELETE FROM cockpit.modul_einstellung');
    await pool.query('DELETE FROM cockpit.modul WHERE kennung = ANY($1)', [MODULE]);
  }

  const speichern = async (modul: string, aenderungen: Aenderung[], stand?: string): Promise<boolean> =>
    einstellungenSpeichern(pool, { modul, konto: 'konto-1', stand: stand ?? (await einstellungenStand(pool, modul)), aenderungen });

  beforeAll(() => {
    pool = new pg.Pool({ connectionString: testDatenbankUrl });
  });
  beforeEach(async () => {
    await abraeumen();
    for (const kennung of MODULE) {
      await pool.query(
        `INSERT INTO cockpit.modul (kennung, version, block, block_roh, pruefsumme, eingespielt_von, aktiv, aktiv_seit)
         VALUES ($1, 1, '{}'::jsonb, 'roh', $2, 'test', true, now())`,
        [kennung, 'c'.repeat(64)],
      );
    }
  });
  afterAll(async () => {
    await abraeumen();
    await pool.end();
  });

  it('liest je Einstellung die jüngste Zeile, Secrets ohne Inhalt, Zurückgesetztes gar nicht', async () => {
    await speichern(MODUL, [{ einstellung: 'a', wert: 1 }, { einstellung: 'b', wert: 'x' }, { einstellung: 'c', geheimnis: Buffer.from('chiffrat') }]);
    await speichern(MODUL, [{ einstellung: 'a', wert: 2 }, { einstellung: 'b', wert: null }]);
    await speichern('anderes-modul', [{ einstellung: 'd', wert: true }]);

    expect([...(await einstellungenLesen(pool, MODUL))]).toEqual([
      ['a', { wert: 2 }],
      ['c', { geheim: true }],
    ]);
    const zeile = await pool.query('SELECT wert, geheimnis FROM cockpit.modul_einstellung WHERE einstellung = $1', ['c']);
    expect(zeile.rows).toEqual([{ wert: null, geheimnis: Buffer.from('chiffrat') }]);
  });

  it('protokolliert Modul und Kennung, nie den Wert, auch bei langen Kennungen', async () => {
    const marke = await protokollMarke(pool);

    await speichern(LANG, [{ einstellung: LANG, wert: 'nicht-ins-protokoll' }]);

    expect(await protokollSeit(pool, marke)).toEqual([{ art: 'modul_einstellung_geaendert', akteur: 'konto-1', ziel: null, einzelheiten: { modul: LANG, einstellung: LANG } }]);
  });

  it('speichert nichts, wenn eine Änderung scheitert', async () => {
    const marke = await protokollMarke(pool);

    await expect(speichern(MODUL, [{ einstellung: 'a', wert: 1 }, { einstellung: 'Nicht Gültig', wert: 2 }])).rejects.toThrow();

    expect((await einstellungenLesen(pool, MODUL)).size).toBe(0);
    expect(await protokollSeit(pool, marke)).toEqual([]);
  });

  it('speichert nichts bei einem veralteten Stand, auch nicht ohne aktives Modul', async () => {
    const alt = await einstellungenStand(pool, MODUL);
    expect(await speichern(MODUL, [{ einstellung: 'a', wert: 1 }], alt)).toBe(true);

    expect(await speichern(MODUL, [{ einstellung: 'a', wert: 2 }], alt)).toBe(false);
    expect(await speichern(MODUL, [], alt)).toBe(false);
    await pool.query('UPDATE cockpit.modul SET aktiv = false, aktiv_seit = NULL WHERE kennung = $1', [MODUL]);
    expect(await speichern(MODUL, [{ einstellung: 'a', wert: 3 }])).toBe(false);

    expect([...(await einstellungenLesen(pool, MODUL))]).toEqual([['a', { wert: 1 }]]);
  });

  it('stellt gleichzeitige Speichern eines Moduls hintereinander: nur eines gelingt', async () => {
    const stand = await einstellungenStand(pool, MODUL);
    const sperre = await pool.connect();
    await sperre.query('BEGIN');
    await sperre.query('SELECT 1 FROM cockpit.modul WHERE kennung = $1 AND aktiv FOR UPDATE', [MODUL]);
    const beide = Promise.all([1, 2].map((wert) => speichern(MODUL, [{ einstellung: 'a', wert }], stand)));
    await new Promise((fertig) => setTimeout(fertig, 200));
    const vorher = (await einstellungenLesen(pool, MODUL)).size;
    await sperre.query('COMMIT');
    sperre.release();

    expect(vorher).toBe(0);
    expect((await beide).sort()).toEqual([false, true]);
  });
});
