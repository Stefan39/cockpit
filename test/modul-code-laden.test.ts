/**
 * Module mit Code aus dem Modulverzeichnis laden (COPI-261), mit echten Ordnern: Was nicht genau so geprüft ist, wird nie
 * ausgeführt, und ein Modul, das nicht lädt, hält die übrigen nicht auf. Eine Datenbank braucht das nicht: der Pool eines Moduls
 * verbindet sich erst bei der ersten Abfrage.
 */
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Paket } from '../src/installer/paket.js';
import { adresseAlsRolle, InstallationsFehler } from '../src/installer/rollen.js';
import { codeAbgeschaltet, codeModuleLaden, type CodeErgebnis, type LadeUmgebung } from '../src/module/code/laden.js';
import { LEERER_STAND, ordnerPruefen, standLesen, standSchreiben, zugaengeLesen, zugaengeSchreiben, type CodeEintrag } from '../src/module/code/verzeichnis.js';
import { KENNUNG } from './installer-hilfen.js';
import { codeOrdnerEntfernen, codePaket, leererOrdner, mitDateien, paketAblegen, schluesselPaar, unterschreiben } from './modul-code-hilfen.js';

const EINSTIEG = 'code/index.mjs';
const PASSWORT = 'geheim-im-zugang';
const ADRESSE_UNGEEIGNET = 'Die Adresse der Datenbank nimmt Rolle und Passwort des Moduls nicht an. Der Rechner gehört darin vor den Namen der Datenbank, nicht in einen Parameter.';
const EIGENE = { art: 'github', host: 'github.com', besitzer: 'Stefan39', repo: 'modul', fremd: false } as const;
/** Ein Modul, das lädt; `modul()` gibt die Beschreibung nur weiter. */
const GUT = `import { titel } from './teil.mjs';
export default { routen: [{ methode: 'GET', pfad: '/', bearbeiten: async () => ({ art: 'seite', titel, ansicht: 'liste' }) }] };
`;
const TEIL = "export const titel = 'Vorschläge';\n";

const ergebnisse: CodeErgebnis[] = [];

afterEach(async () => {
  for (const { geladen } of ergebnisse.splice(0)) {
    await Promise.all(geladen.map(({ pool }) => pool?.end()));
  }
  codeOrdnerEntfernen();
});

function gutesPaket(manifest: Readonly<Record<string, unknown>> = {}, schema = 'codemodul'): Paket {
  return mitDateien(codePaket({ schema, manifest }), { [EINSTIEG]: GUT, 'code/teil.mjs': TEIL });
}

function zweitesPaket(): Paket {
  const ansicht = { menuename: 'Zweites', ansicht: 'liste-detail', view: 'v_modul_liste', spalten: [{ name: 'titel', label: 'Titel' }], rollen: ['betriebs_admin'], eingriffe: [] };
  return gutesPaket({ kennung: 'zweites', ansicht: { ...ansicht, kennung: 'zweites', fach: { schema: 'zweites', mindestens: 1 } } });
}

async function laden(verzeichnis: string, module: readonly CodeEintrag[], zusatz: Partial<LadeUmgebung> = {}): Promise<CodeErgebnis> {
  const ergebnis = await codeModuleLaden(
    verzeichnis,
    { nummer: randomUUID(), module },
    { databaseUrl: 'postgres://kern:kern-passwort@localhost:5432/cockpit', fremderCode: ['beispiel/modul'], kern: '2.10.0', anmelden: () => Promise.resolve(), ...zusatz },
  );
  ergebnisse.push(ergebnis);
  return ergebnis;
}

async function zugaengeAnlegen(verzeichnis: string): Promise<void> {
  await zugaengeSchreiben(
    verzeichnis,
    new Map([
      [KENNUNG, { rolle: 'codemodul_code', passwort: PASSWORT }],
      ['zweites', { rolle: 'zweites_code', passwort: PASSWORT }],
    ]),
  );
}

/** Lädt das Paket neben einem zweiten, das in Ordnung ist, und nennt den Grund, aus dem das erste fehlt. */
async function grundNebenGutem(paket: Paket, aendern: (ordner: string, verzeichnis: string) => void = () => undefined, zusatz: Partial<LadeUmgebung> = {}, geladene = ['zweites']): Promise<string> {
  const verzeichnis = leererOrdner();
  await zugaengeAnlegen(verzeichnis);
  const eintrag = paketAblegen(verzeichnis, paket);
  const zweites = paketAblegen(verzeichnis, zweitesPaket(), 'zweites');
  aendern(path.join(verzeichnis, KENNUNG, eintrag.inhaltSumme), verzeichnis);

  const { geladen, gescheitert } = await laden(verzeichnis, [eintrag, zweites], zusatz);

  expect(geladen.map((modul) => modul.manifest.kennung)).toEqual(geladene);
  expect(gescheitert.map((eintrag) => eintrag.kennung)).toEqual([KENNUNG, 'zweites'].filter((kennung) => !geladene.includes(kennung)));
  expect(gescheitert[0]?.grund).not.toContain(PASSWORT);
  return gescheitert[0]?.grund ?? '';
}

const ausgefuehrt = (): unknown => (globalThis as { modulcodeGelaufen?: unknown }).modulcodeGelaufen;

describe('codeModuleLaden', () => {
  it('lädt ein geprüftes Paket mit Routen, Ordner, Summe und dem Pool seiner Rolle', async () => {
    const verzeichnis = leererOrdner();
    await zugaengeAnlegen(verzeichnis);
    const eintrag = paketAblegen(verzeichnis, gutesPaket());

    const { geladen, gescheitert } = await laden(verzeichnis, [eintrag]);

    expect(gescheitert).toEqual([]);
    const [modul] = geladen;
    expect(modul?.manifest.kennung).toBe(KENNUNG);
    expect(modul?.summe).toBe(eintrag.inhaltSumme);
    expect(modul?.ordner).toBe(path.join(verzeichnis, KENNUNG, eintrag.inhaltSumme));
    expect(modul?.routen.map((route) => `${route.methode} ${route.pfad}`)).toEqual(['GET /']);
    const adresse = new URL(modul?.pool?.options.connectionString ?? '');
    expect([adresse.username, adresse.password, adresse.pathname]).toEqual(['codemodul_code', PASSWORT, '/cockpit']);
  });

  it('lädt ein Modul aus der privaten Quelle nur mit Signatur und nur, wenn der Server die Quelle nennt', async () => {
    const { privat, oeffentlich } = schluesselPaar();
    const quelle = 'https://module.example.com/herausgeber/modul';
    const unsigniert = mitDateien(codePaket({ manifest: { quelle } }), { [EINSTIEG]: GUT, 'code/teil.mjs': TEIL });
    const signiert = unterschreiben(unsigniert, privat);
    const umgebung = { schluessel: [oeffentlich], privateQuelle: 'module.example.com' };
    const verzeichnis = leererOrdner();
    await zugaengeAnlegen(verzeichnis);

    expect((await laden(verzeichnis, [paketAblegen(verzeichnis, signiert)], umgebung)).geladen).toHaveLength(1);
    expect(await grundNebenGutem(unsigniert, undefined, umgebung)).toContain('gültige Signatur');
    expect(await grundNebenGutem(signiert, undefined, { schluessel: [oeffentlich] })).toContain('github.com');
  });

  it('lädt ein eigenes Modul nur mit gültiger Signatur', async () => {
    const { privat, oeffentlich } = schluesselPaar();
    const unsigniert = mitDateien(codePaket({ quelle: EIGENE }), { [EINSTIEG]: GUT, 'code/teil.mjs': TEIL });
    const verzeichnis = leererOrdner();
    await zugaengeAnlegen(verzeichnis);
    const eintrag = paketAblegen(verzeichnis, unterschreiben(unsigniert, privat));

    expect((await laden(verzeichnis, [eintrag], { schluessel: [oeffentlich] })).geladen).toHaveLength(1);
    expect(await grundNebenGutem(unsigniert, undefined, { schluessel: [oeffentlich] })).toContain('gültige Signatur');
    expect(await grundNebenGutem(unterschreiben(unsigniert, schluesselPaar().privat), undefined, { schluessel: [oeffentlich] })).toContain('gültige Signatur');
  });

  it.each<[string, (ordner: string) => void]>([
    ['eine geänderte Datei', (ordner) => writeFileSync(path.join(ordner, 'code/teil.mjs'), 'globalThis.modulcodeGelaufen = true; export const titel = 1;')],
    ['eine zusätzliche Datei', (ordner) => writeFileSync(path.join(ordner, 'code/mehr.mjs'), '')],
    ['eine fehlende Datei', (ordner) => rmSync(path.join(ordner, 'code/stil.css'))],
  ])('weist ab: %s, und führt nichts davon aus', async (_name, aendern) => {
    expect(await grundNebenGutem(gutesPaket(), aendern)).toBe('Der Inhalt des Ordners passt nicht zur Prüfsumme des Pakets.');
    expect(ausgefuehrt()).toBeUndefined();
  });

  it('weist eine Verknüpfung ab, auch wenn ihr Ziel denselben Inhalt hat', async () => {
    const grund = await grundNebenGutem(gutesPaket(), (ordner, verzeichnis) => {
      writeFileSync(path.join(verzeichnis, 'teil.mjs'), TEIL);
      rmSync(path.join(ordner, 'code/teil.mjs'));
      symlinkSync(path.join(verzeichnis, 'teil.mjs'), path.join(ordner, 'code/teil.mjs'));
    });

    expect(grund).toBe('Der Ordner des Pakets enthält etwas anderes als Dateien und Ordner: code/teil.mjs.');
  });

  it('lädt einen Eintrag nicht, zu dem der Installer einen Grund nennt, und meldet genau den', async () => {
    const verzeichnis = leererOrdner();
    await zugaengeAnlegen(verzeichnis);
    const eintrag = { ...paketAblegen(verzeichnis, gutesPaket()), grund: 'Die Quelle ist weg.' };
    await standSchreiben(verzeichnis, { nummer: randomUUID(), module: [eintrag] });

    const { geladen, gescheitert } = await laden(verzeichnis, (await standLesen(verzeichnis)).module);

    expect([geladen, gescheitert]).toEqual([[], [{ kennung: KENNUNG, grund: 'Die Quelle ist weg.' }]]);
  });

  it('weist einen Ordner ab, der selbst eine Verknüpfung ist, und einen fehlenden', async () => {
    const verknuepft = await grundNebenGutem(gutesPaket(), (ordner, verzeichnis) => {
      const anderswo = path.join(verzeichnis, 'anderswo');
      paketAblegen(anderswo, gutesPaket());
      rmSync(ordner, { recursive: true });
      symlinkSync(path.join(anderswo, KENNUNG, path.basename(ordner)), ordner);
    });
    const fehlend = await grundNebenGutem(gutesPaket(), (ordner) => rmSync(ordner, { recursive: true }));

    expect(verknuepft).toBe('Der Ordner des Pakets fehlt im Modulverzeichnis.');
    expect(fehlend).toBe('Der Ordner des Pakets fehlt im Modulverzeichnis.');
  });

  it('weist ein Modul ab, das ein anderes Cockpit braucht', async () => {
    expect(await grundNebenGutem(gutesPaket({ kern: '>=3.0.0' }))).toBe(`Das Modul ${KENNUNG} braucht Cockpit >=3.0.0, installiert ist 2.10.0.`);
  });

  it('weist fremden Code ab, den der Server nicht erlaubt', async () => {
    const verzeichnis = leererOrdner();
    await zugaengeAnlegen(verzeichnis);

    const { geladen, gescheitert } = await laden(verzeichnis, [paketAblegen(verzeichnis, gutesPaket())], { fremderCode: [] });

    expect(geladen).toEqual([]);
    expect(gescheitert[0]?.grund).toContain('COCKPIT_FREMDER_CODE');
  });

  it('weist ein Paket ab, das nicht zum Eintrag im Stand passt', async () => {
    const verzeichnis = leererOrdner();
    await zugaengeAnlegen(verzeichnis);
    const eintrag = paketAblegen(verzeichnis, gutesPaket());
    const unterAnderemNamen = paketAblegen(verzeichnis, gutesPaket(), 'zweites');

    const { gescheitert } = await laden(verzeichnis, [{ ...eintrag, version: '9.9.9' }, unterAnderemNamen]);

    expect(gescheitert.map(({ grund }) => grund)).toEqual(Array(2).fill('Das Manifest im Ordner passt nicht zum Eintrag in stand.json.'));
  });

  it.each<[string, string, string]>([
    ['throw beim Import', "throw new TypeError('geheim-im-zugang');", 'Der Code ließ sich nicht laden (TypeError).'],
    ['geworfener Text', "throw 'geheim-im-zugang';", 'Der Code ließ sich nicht laden (string).'],
    ['fehlendes modul()', 'export const routen = [];', 'Der Einstieg exportiert kein modul({ routen }) als default.'],
    ['Ausnahme beim Lesen der Beschreibung', "export default { get routen() { throw new Error('geheim-im-zugang'); } };", 'Der Einstieg exportiert kein modul({ routen }) als default.'],
    ['unzulässige Route', "export default { routen: [{ methode: 'PUT', pfad: '/' }] };", 'Route 1: die Methode muss GET oder POST sein.'],
  ])('nennt den Grund: %s', async (_name, quelltext, grund) => {
    expect(await grundNebenGutem(mitDateien(gutesPaket(), { [EINSTIEG]: quelltext }))).toBe(grund);
  });

  it('wartet nicht auf einen Import, der hängt', async () => {
    const paket = mitDateien(gutesPaket(), { [EINSTIEG]: 'await new Promise(() => setInterval(() => undefined, 60_000).unref());\nexport default { routen: [] };' });

    expect(await grundNebenGutem(paket, undefined, { hoechstensMs: 100 })).toBe('Der Code war nach 0,1 Sekunden noch nicht geladen.');
  });

  it('nennt einen fehlenden Zugang und nimmt keine fremde Rolle an, beides vor dem Import', async () => {
    const paket = mitDateien(gutesPaket(), { [EINSTIEG]: 'globalThis.modulcodeGelaufen = true;' });
    const verzeichnis = leererOrdner();
    const eintrag = paketAblegen(verzeichnis, paket);

    expect((await laden(verzeichnis, [eintrag])).gescheitert[0]?.grund).toBe('Der Datenbankzugang des Moduls fehlt in zugaenge.json.');
    await zugaengeSchreiben(verzeichnis, new Map([[KENNUNG, { rolle: 'cockpit_installer', passwort: PASSWORT }]]));
    expect((await laden(verzeichnis, [eintrag])).gescheitert[0]?.grund).toBe('Der Datenbankzugang in zugaenge.json gehört nicht zur Rolle codemodul_code.');
    expect(ausgefuehrt()).toBeUndefined();
  });

  describe('Anmeldung vor dem Import', () => {
    const KENNZEICHEN = mitDateien(gutesPaket(), { [EINSTIEG]: 'globalThis.modulcodeGelaufen = true;' });
    const scheitertMit = (code: string) => () => Promise.reject(Object.assign(new Error(`role ${PASSWORT}`), { code }));

    it.each(['28P01', '28000'])('lehnt die Datenbank sie ab (%s), läuft keine Zeile, und der Grund ist als solcher erkennbar', async (code) => {
      const verzeichnis = leererOrdner();
      await zugaengeAnlegen(verzeichnis);

      const { gescheitert } = await laden(verzeichnis, [paketAblegen(verzeichnis, KENNZEICHEN)], { anmelden: scheitertMit(code) });

      expect(gescheitert).toEqual([{ kennung: KENNUNG, grund: 'Die Datenbank lehnt die Anmeldung als Rolle codemodul_code ab.', anmeldungAbgelehnt: true }]);
      expect(ausgefuehrt()).toBeUndefined();
    });

    it.each(['ECONNREFUSED', '57P03', '53300', '3D000'])('jeder andere Fehler (%s) hält das Modul nicht auf', async (code) => {
      const verzeichnis = leererOrdner();
      await zugaengeAnlegen(verzeichnis);

      expect((await laden(verzeichnis, [paketAblegen(verzeichnis, gutesPaket())], { anmelden: scheitertMit(code) })).geladen).toHaveLength(1);
    });

    it.each([
      ['ohne Rechner', 'postgres:///cockpit?host=127.0.0.1&port=1&user=kern&password=kern-passwort'],
      ['ohne Rechner vor dem @', 'postgres://kern:kern-passwort@/cockpit?host=127.0.0.1&port=1'],
      ['als Socket', 'socket:/gibt/es/nicht?db=cockpit&user=kern&password=kern-passwort'],
    ])('nimmt eine Adresse die Rolle des Moduls nicht an (%s), lädt es nicht mit der aus PGUSER', async (_name, databaseUrl) => {
      vi.stubEnv('PGUSER', 'kern');
      vi.stubEnv('PGPASSWORD', 'kern-passwort');
      try {
        const verzeichnis = leererOrdner();
        await zugaengeAnlegen(verzeichnis);

        const { geladen, gescheitert } = await laden(verzeichnis, [paketAblegen(verzeichnis, KENNZEICHEN)], { databaseUrl, anmelden: undefined });

        expect(geladen).toEqual([]);
        expect(gescheitert).toEqual([{ kennung: KENNUNG, grund: ADRESSE_UNGEEIGNET }]);
        expect(ausgefuehrt()).toBeUndefined();
        expect(() => adresseAlsRolle(databaseUrl, 'codemodul_code', PASSWORT)).toThrow(new InstallationsFehler(ADRESSE_UNGEEIGNET));
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it('eine unerreichbare Datenbank hält es auch mit der echten Anmeldung nicht auf', async () => {
      const verzeichnis = leererOrdner();
      await zugaengeAnlegen(verzeichnis);
      const umgebung = { databaseUrl: 'postgres://kern:x@127.0.0.1:1/cockpit', anmelden: undefined };

      expect((await laden(verzeichnis, [paketAblegen(verzeichnis, gutesPaket())], umgebung)).geladen).toHaveLength(1);
    });
  });

  it('nennt einen Namen aus dem Ordner nur einzeilig und gekürzt', async () => {
    const grund = await grundNebenGutem(gutesPaket(), (ordner) => symlinkSync('/etc', path.join(ordner, `a\n${'x'.repeat(200)}`)));
    expect(grund).toMatch(/^Der Ordner des Pakets enthält .*: a x+\.$/);
  });

  it.each([['{"geheim-im-zugang"', 'zugaenge.json ist nicht lesbar (kein gültiges JSON).'], ['[]', 'zugaenge.json hat nicht die erwartete Form.']])('nennt eine unlesbare zugaenge.json als eigenen Grund: %s', async (inhalt, grund) => {
    expect(await grundNebenGutem(gutesPaket(), (_ordner, verzeichnis) => writeFileSync(path.join(verzeichnis, 'zugaenge.json'), inhalt), {}, [])).toBe(grund);
  });

  it('meldet sich vor jedem Modul, bevor dessen Code läuft', async () => {
    const verzeichnis = leererOrdner();
    await zugaengeAnlegen(verzeichnis);
    const eintraege = [paketAblegen(verzeichnis, mitDateien(gutesPaket(), { [EINSTIEG]: 'globalThis.modulcodeGelaufen = true;' })), paketAblegen(verzeichnis, zweitesPaket(), 'zweites')];
    const gelaufen: unknown[] = [];

    try {
      await laden(verzeichnis, eintraege, { vorModul: () => Promise.resolve(void gelaufen.push(ausgefuehrt())) });
    } finally {
      delete (globalThis as { modulcodeGelaufen?: unknown }).modulcodeGelaufen;
    }

    expect(gelaufen).toEqual([undefined, true]);
  });

  it('nennt für jedes Modul denselben Grund, wenn der Code abgeschaltet ist', () => {
    const eintrag = { kennung: KENNUNG, version: '1.0.0', inhaltSumme: 'a'.repeat(64) };

    expect(codeAbgeschaltet({ nummer: randomUUID(), module: [eintrag] }, 'server')).toEqual({
      geladen: [],
      gescheitert: [{ kennung: KENNUNG, grund: 'Der Code ist auf dem Server abgeschaltet (COCKPIT_CODE_AUS).' }],
      abgeschaltet: 'server',
    });
  });
});

describe('Modulverzeichnis', () => {
  const EINTRAG = { kennung: 'lager', version: '1.0.0', inhaltSumme: 'a'.repeat(64) };

  it('liest, was geschrieben wurde, und lässt keine halbe Datei liegen', async () => {
    const ordner = leererOrdner();
    const stand = { nummer: randomUUID(), module: [EINTRAG] };
    await standSchreiben(ordner, { nummer: randomUUID(), module: [] });
    await standSchreiben(ordner, stand);

    expect(await standLesen(ordner)).toEqual(stand);
    expect(readdirSync(ordner)).toEqual(['stand.json']);
  });

  it('ist ohne Datei leer, ohne etwas zu melden', async () => {
    const meldungen: string[] = [];

    expect(await standLesen(path.join(leererOrdner(), 'fehlt'), (text) => meldungen.push(text))).toEqual(LEERER_STAND);
    expect(meldungen).toEqual([]);
  });

  it.each([['{"nummer": "geheim'], ['null'], ['[]'], ['{"nummer":"1","module":[]}'], [`{"nummer":"${randomUUID()}"}`]])('gilt bei %s als leer und meldet es ohne Inhalt', async (inhalt) => {
    const ordner = leererOrdner();
    writeFileSync(path.join(ordner, 'stand.json'), inhalt);
    const meldungen: string[] = [];

    expect(await standLesen(ordner, (text) => meldungen.push(text))).toEqual(LEERER_STAND);
    expect(meldungen).toEqual([expect.stringContaining('stand.json')]);
    expect(meldungen[0]).not.toContain('geheim');
  });

  it.each([
    ['Kennung mit Pfad', { ...EINTRAG, kennung: '../lager' }],
    ['Summe mit Pfad', { ...EINTRAG, inhaltSumme: '../../etc' }],
    ['kein Objekt', 7],
    ['doppelte Kennung', { ...EINTRAG, inhaltSumme: 'b'.repeat(64) }],
  ])('lässt einen Eintrag weg: %s', async (_name, falsch) => {
    const ordner = leererOrdner();
    writeFileSync(path.join(ordner, 'stand.json'), JSON.stringify({ nummer: randomUUID(), module: [EINTRAG, falsch] }));
    const meldungen: string[] = [];

    expect((await standLesen(ordner, (text) => meldungen.push(text))).module).toEqual([EINTRAG]);
    expect(meldungen).toHaveLength(1);
  });

  it('prüft einen Ordner gegen seinen Eintrag und folgt keiner Kennung aus dem Verzeichnis hinaus', async () => {
    const ordner = leererOrdner();
    const eintrag = paketAblegen(ordner, gutesPaket());

    expect(await ordnerPruefen(ordner, eintrag)).toBe(true);
    expect(await ordnerPruefen(path.join(ordner, 'x'), { ...eintrag, kennung: `../${KENNUNG}` })).toBe(false);
    writeFileSync(path.join(ordner, KENNUNG, eintrag.inhaltSumme, 'neu.txt'), '');
    expect(await ordnerPruefen(ordner, eintrag)).toBe(false);
  });

  it('hält die Zugänge nur für den eigenen Benutzer lesbar', async () => {
    const ordner = leererOrdner();
    const zugaenge = new Map([['constructor', { rolle: 'lager_code', passwort: PASSWORT }]]);
    await zugaengeSchreiben(ordner, zugaenge);

    expect(statSync(path.join(ordner, 'zugaenge.json')).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(path.join(ordner, 'zugaenge.json'), 'utf8'))).toEqual({ constructor: { rolle: 'lager_code', passwort: PASSWORT } });
    expect(await zugaengeLesen(ordner)).toEqual(zugaenge);
  });

  it.each(['{"lager": {"rolle": "x"', '[]', '{"lager": {"rolle": 1, "passwort": "x"}}'])('kennt bei %s keinen Zugang', async (inhalt) => {
    const ordner = leererOrdner();
    writeFileSync(path.join(ordner, 'zugaenge.json'), inhalt);

    expect(await zugaengeLesen(ordner)).toEqual(new Map());
  });
});
