/**
 * Die private Quelle (COPI-261): Forgejo mit Lizenzschlüssel, nachgebaut wie im Versuch gegen Forgejo 16. Der erste Teil läuft ohne
 * Datenbank, der zweite spielt ein signiertes Paket gegen eine echte PostgreSQL ein (nur mit `TEST_DATABASE_URL`).
 */
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { privaterZugangAus, type PrivaterZugang } from '../src/installer/forgejo.js';
import { laufSchritt, type LaufAbhaengigkeiten, type Log } from '../src/installer/lauf.js';
import { PaketFehler, paketHolen, paketPruefen, paketQuelle, tagsHolen, type Paket, type PruefUmgebung } from '../src/installer/paket.js';
import { pruefungAnfragen, pruefungLesen } from '../src/installer/pruefung-speicher.js';
import { herkunftText, quelleLesen, type Quelle } from '../src/installer/quelle.js';
import { manifestAusText } from '../src/module/manifest/schema.js';
import type * as Signatur from '../src/module/code/signatur.js';
import { SIGNATUR_DATEI, summeBilden } from '../src/module/code/signatur.js';
import { standLesen } from '../src/module/code/verzeichnis.js';
import { paketKarte } from '../src/status/modul-updates.js';
import { einrichtungAnlegen, KENNUNG, paketBauen, registryLeeren, type Einrichtung } from './installer-hilfen.js';
import { codeModulEintragen, codeOrdnerEntfernen, codePaket, leererOrdner, schluesselPaar, unterschreiben } from './modul-code-hilfen.js';
import { tarBlock } from './tar-hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

/** Nur für diesen Test: der Installer prüft gegen den hier erzeugten Schlüssel, wo ihm keiner mitgegeben wird. */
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
const KUNDE = 'kunde-beispiel';
/** Erst im Test erzeugt: so steht nirgends ein Wert, der wie ein echter Zugang aussieht. */
const TOKEN = randomBytes(20).toString('hex');
const ZUGANG: PrivaterZugang = { host: HOST, schluessel: `${KUNDE}:${TOKEN}` };
const ADRESSE = `https://${HOST}/herausgeber/modul`;
const API = `https://${HOST}/api/v1/repos/herausgeber/modul`;
const COMMIT = 'a'.repeat(40);
const TAG_OBJEKT = 'b'.repeat(40);
const UNERREICHBAR = 'Das Modul ist mit diesem Lizenzschlüssel nicht erreichbar. Prüfen Sie Schlüssel, Quelle und Version.';
const FEHLT = 'Für Module aus privaten Quellen fehlt der Lizenzschlüssel auf dem Server (COCKPIT_LIZENZSCHLUESSEL).';

function quelle(adresse = ADRESSE): Quelle {
  const gelesen = quelleLesen(adresse, HOST);
  if (!gelesen.ok) {
    throw new Error(gelesen.grund);
  }
  return gelesen;
}

interface Anfrage {
  readonly adresse: string;
  readonly kopf: Record<string, string>;
}

function archiv(paket: Pick<Paket, 'roh'>): Buffer {
  return gzipSync(
    Buffer.concat([
      tarBlock({ path: 'modul/', type: 'Directory' }),
      ...[...paket.roh].map(([pfad, inhalt]) => tarBlock({ path: `modul/${pfad}`, inhalt })),
      Buffer.alloc(1024),
    ]),
  );
}

/** Forgejo für genau dieses Paket; `anders` überschreibt einzelne Adressen. Alles andere ist 404. */
function forgejo(paket: Pick<Paket, 'roh' | 'version'>, anders: Record<string, () => Response> = {}) {
  const anfragen: Anfrage[] = [];
  const ref = { ref: `refs/tags/v${paket.version}`, object: { type: 'commit', sha: COMMIT } };
  const antworten: Record<string, () => Response> = {
    [`${API}/git/refs/tags/v`]: () => Response.json([ref]),
    [`${API}/git/refs/tags/v${paket.version}`]: () => Response.json([{ ref: `refs/tags/v${paket.version}-rc.1`, object: { type: 'commit', sha: 'f'.repeat(40) } }, ref]),
    [`${API}/archive/${COMMIT}.tar.gz`]: () => new Response(new Uint8Array(archiv(paket))),
    [`https://${HOST}/api/v1/repos/lizenzen/${KUNDE}/raw/lizenz.yaml`]: () => new Response(`module:\n  ${KENNUNG}: { art: kauf }\n`),
    ...anders,
  };
  const holen: typeof fetch = (eingabe, optionen) => {
    const adresse = String(eingabe);
    anfragen.push({ adresse, kopf: { ...(optionen?.headers as Record<string, string>) } });
    return Promise.resolve(antworten[adresse]?.() ?? Response.json({}, { status: 404 }));
  };
  return { holen, anfragen };
}

const PAKET = paketBauen('inst_privat', { manifest: { quelle: ADRESSE } });

async function fehlerVon(arbeit: Promise<unknown>): Promise<PaketFehler> {
  const fehler = await arbeit.then(() => undefined, (grund: unknown) => grund);
  expect(fehler).toBeInstanceOf(PaketFehler);
  return fehler as PaketFehler;
}

/** Alles, was an einer Ausnahme hängt. */
const alles = (wert: unknown): string => `${String(wert)} ${JSON.stringify(wert, Object.getOwnPropertyNames(wert as object))}`;

describe('COCKPIT_LIZENZSCHLUESSEL', () => {
  it('nimmt beide Werte oder keinen', () => {
    expect(privaterZugangAus(undefined, undefined)).toBeUndefined();
    expect(privaterZugangAus(' ', '')).toBeUndefined();
    expect(privaterZugangAus(`https://${HOST}`, ` ${KUNDE}:${TOKEN} `)).toEqual(ZUGANG);
  });

  it.each([
    [`https://${HOST}`, undefined],
    [undefined, `${KUNDE}:${TOKEN}`],
  ])('hält bei nur einem Wert an (%s)', (adresse, schluessel) => {
    expect(() => privaterZugangAus(adresse, schluessel)).toThrow('COCKPIT_PRIVATE_QUELLE und COCKPIT_LIZENZSCHLUESSEL gehören zusammen');
  });

  it.each([
    TOKEN,
    `:${TOKEN}`,
    `${KUNDE}:`,
    `${KUNDE}:${TOKEN}:mehr`,
    `..:${TOKEN}`,
    `kunde/x:${TOKEN}`,
    `${KUNDE}:${TOKEN} mehr`,
    `${KUNDE}:${TOKEN}\r\nx: y`,
    `${KUNDE}:zugangÄ${TOKEN}`,
  ])('lehnt eine falsche Form ab, ohne den Wert zu nennen (%j)', (schluessel) => {
    let meldung = '';
    try {
      privaterZugangAus(`https://${HOST}`, schluessel);
    } catch (fehler) {
      meldung = (fehler as Error).message;
    }
    expect(meldung).toContain('COCKPIT_LIZENZSCHLUESSEL ist ungültig');
    expect(meldung).not.toContain(TOKEN);
  });
});

describe('die private Quelle', () => {
  it('holt Tag, Commit und Archiv und schickt nur den Zugang, nur im Kopf', async () => {
    const { holen, anfragen } = forgejo(PAKET);

    const paket = await paketHolen(quelle(), '1.0.0', holen, ZUGANG);

    expect(paket.commit).toBe(COMMIT);
    expect([...paket.roh.keys()].sort()).toEqual([...PAKET.roh.keys()].sort());
    expect(anfragen.map((anfrage) => anfrage.adresse)).toEqual([`${API}/git/refs/tags/v1.0.0`, `${API}/archive/${COMMIT}.tar.gz`]);
    for (const { adresse, kopf } of anfragen) {
      expect(kopf).toEqual({ 'user-agent': 'cockpit-installer', authorization: `token ${TOKEN}` });
      expect(adresse).not.toContain(TOKEN);
      expect(adresse).not.toContain(KUNDE);
    }
  });

  it('löst einen annotierten Tag bis zum Commit auf', async () => {
    const { holen } = forgejo(PAKET, {
      [`${API}/git/refs/tags/v1.0.0`]: () => Response.json([{ ref: 'refs/tags/v1.0.0', object: { type: 'tag', sha: TAG_OBJEKT } }]),
      [`${API}/git/tags/${TAG_OBJEKT}`]: () => Response.json({ object: { type: 'commit', sha: COMMIT } }),
    });

    expect((await paketHolen(quelle(), '1.0.0', holen, ZUGANG)).commit).toBe(COMMIT);
  });

  it('nennt die Tags für die Suche nach neuen Versionen', async () => {
    const { holen, anfragen } = forgejo(PAKET);

    expect(await tagsHolen(quelle(), holen, undefined, ZUGANG)).toEqual(['v1.0.0']);
    expect(anfragen[0]?.kopf.authorization).toBe(`token ${TOKEN}`);
  });

  it.each([401, 403, 404])('nennt bei Status %i nur den festen Satz', async (status) => {
    const antwort = (): Response => new Response(`FREMDTEXT ${TOKEN}`, { status });
    const { holen } = forgejo(PAKET, { [`${API}/git/refs/tags/v1.0.0`]: antwort, [`${API}/git/refs/tags/v`]: antwort });

    for (const arbeit of [paketHolen(quelle(), '1.0.0', holen, ZUGANG), tagsHolen(quelle(), holen, undefined, ZUGANG)]) {
      expect(await fehlerVon(arbeit)).toMatchObject({ art: 'abgelehnt', message: UNERREICHBAR });
    }
  });

  it('nennt denselben Satz, wenn es nur Tags mit gleichem Anfang gibt', async () => {
    const { holen } = forgejo(PAKET, { [`${API}/git/refs/tags/v1.0.0`]: () => Response.json([{ ref: 'refs/tags/v1.0.0-rc.1', object: { type: 'commit', sha: COMMIT } }]) });

    expect(await fehlerVon(paketHolen(quelle(), '1.0.0', holen, ZUGANG))).toMatchObject({ art: 'abgelehnt', message: UNERREICHBAR });
  });

  it.each([408, 429, 500, 503])('versucht es nach Status %i später', async (status) => {
    const { holen } = forgejo(PAKET, { [`${API}/git/refs/tags/v1.0.0`]: () => new Response('FREMDTEXT', { status }) });

    const fehler = await fehlerVon(paketHolen(quelle(), '1.0.0', holen, ZUGANG));

    expect(fehler.art).toBe('spaeter');
    expect(fehler.message).not.toContain('FREMDTEXT');
  });

  it('schleppt eine Ausnahme von fetch nicht mit', async () => {
    const holen: typeof fetch = () => Promise.reject(new TypeError(`Headers.append: "token ${TOKEN}" is an invalid header value.`, { cause: ZUGANG }));

    const fehler = await fehlerVon(paketHolen(quelle(), '1.0.0', holen, ZUGANG));

    expect(fehler.message).toBe('Die private Quelle ist nicht erreichbar oder antwortet nicht rechtzeitig. Bitte später erneut versuchen.');
    expect(fehler.cause).toBeUndefined();
    expect(alles(fehler)).not.toContain(TOKEN);
  });

  it.each([
    `https://boese.example.org/herausgeber/modul/archive/${COMMIT}.tar.gz`,
    'https://api.github.com/repos/x',
    `https://${HOST}.boese.example.org/x`,
    `https://sub.${HOST}/x`,
    `https://${HOST}:8443/x`,
    `http://${HOST}/x`,
    `https://user@${HOST}/x`,
    `//boese.example.org/x`,
  ])('folgt keiner Weiterleitung nach %s', async (ziel) => {
    const { holen, anfragen } = forgejo(PAKET, { [`${API}/archive/${COMMIT}.tar.gz`]: () => new Response(null, { status: 302, headers: { location: ziel } }) });

    const fehler = await fehlerVon(paketHolen(quelle(), '1.0.0', holen, ZUGANG));

    expect(fehler).toMatchObject({ art: 'abgelehnt', message: 'Die private Quelle leitet auf eine nicht erlaubte Adresse weiter.' });
    expect(anfragen).toHaveLength(2);
  });

  it('folgt auf demselben Host und schickt den Zugang wieder mit', async () => {
    const ziel = `${API}-neu/archive/${COMMIT}.tar.gz`;
    const { holen, anfragen } = forgejo(PAKET, {
      [`${API}/archive/${COMMIT}.tar.gz`]: () => new Response(null, { status: 301, headers: { location: new URL(ziel).pathname } }),
      [ziel]: () => new Response(new Uint8Array(archiv(PAKET))),
    });

    await paketHolen(quelle(), '1.0.0', holen, ZUGANG);

    expect(anfragen.at(-1)).toEqual({ adresse: ziel, kopf: { 'user-agent': 'cockpit-installer', authorization: `token ${TOKEN}` } });
  });

  it('schickt an GitHub nie einen Zugang, auch nicht nach einer Weiterleitung auf die private Quelle', async () => {
    const gelesen = quelleLesen('https://github.com/beispiel/modul', HOST);
    const anfragen: Anfrage[] = [];
    const holen: typeof fetch = (eingabe, optionen) => {
      anfragen.push({ adresse: String(eingabe), kopf: { ...(optionen?.headers as Record<string, string>) } });
      return Promise.resolve(new Response(null, { status: 302, headers: { location: `${API}/git/refs/tags/v1.0.0` } }));
    };

    await fehlerVon(paketHolen(gelesen as Quelle, '1.0.0', holen, ZUGANG));

    expect(anfragen).toEqual([{ adresse: 'https://api.github.com/repos/beispiel/modul/git/ref/tags/v1.0.0', kopf: { 'user-agent': 'cockpit-installer' } }]);
  });

  it.each([undefined, { host: 'andere.example.com', schluessel: ZUGANG.schluessel }])('verlangt den Lizenzschlüssel zu diesem Server', async (zugang) => {
    const { holen, anfragen } = forgejo(PAKET);

    expect(() => paketQuelle(quelle(), zugang)).toThrow(FEHLT);
    expect(await fehlerVon(paketHolen(quelle(), '1.0.0', holen, zugang))).toMatchObject({ art: 'abgelehnt', message: FEHLT });
    expect(anfragen).toEqual([]);
  });

  it.each([
    [`${HOST}/herausgeber/modul`, []],
    ['github.com/beispiel/modul', ['Fremde Quelle: Installieren kann das nur ein Betriebs-Admin.']],
  ])('gilt auf der Update-Karte nicht als fremd (%s)', (herkunft, hinweise) => {
    const stand = { kennung: 'modul', installiert: '1.0.0', quelle: herkunft, neueste: '1.1.0', geprueftAm: undefined, fehler: undefined, antragOffen: false };
    expect(paketKarte(stand, 'Modul', 'verbunden', new Date()).hinweise).toEqual(hinweise);
  });

  it('schreibt die Herkunft mit ihrem Host, die von GitHub wie bisher', () => {
    expect(herkunftText(quelle(), '1.0.0', COMMIT)).toBe(`${HOST}/herausgeber/modul@${COMMIT}`);
    expect(herkunftText(quelleLesen('https://github.com/Stefan39/Modul') as Quelle, '1.0.0', COMMIT)).toBe(`github.com/Stefan39/Modul@${COMMIT}`);
  });
});

describe('die Signatur bei einem Paket aus der privaten Quelle', () => {
  const umgebung: PruefUmgebung = { kernVersion: '2.13.0', belegteSchemata: new Map(), rollen: new Set(), herausgeberSchluessel: [PAAR.oeffentlich] };
  const holen = async (paket: Paket): Promise<Paket> => paketHolen(quelle(), '1.0.0', forgejo(paket).holen, ZUGANG);
  const ABGELEHNT = { ok: false, grund: 'Module aus einer privaten Quelle brauchen eine gültige Signatur des Herausgebers.' };

  it('nimmt ein gültig signiertes Paket ohne Code', async () => {
    expect(paketPruefen(await holen(unterschreiben(PAKET, PAAR.privat)), umgebung)).toMatchObject({ ok: true });
  });

  it.each<[string, () => Paket]>([
    ['unsigniert', () => PAKET],
    ['mit fremdem Schlüssel signiert', () => unterschreiben(PAKET, schluesselPaar().privat)],
    ['mit unbrauchbarer Signatur', () => ({ ...PAKET, roh: new Map([...PAKET.roh, [SIGNATUR_DATEI, Buffer.from('unsinn')]]) })],
  ])('lehnt ein Paket ohne Code ab: %s', async (_fall, paket) => {
    expect(paketPruefen(await holen(paket()), umgebung)).toEqual(ABGELEHNT);
  });
});

describe.skipIf(!testDatenbankUrl)('Installer mit privater Quelle (echte Datenbank)', () => {
  let e: Einrichtung;
  let zeilen: string[];

  beforeAll(async () => {
    e = await einrichtungAnlegen(testDatenbankUrl ?? '');
    await e.einrichten();
  });

  beforeEach(async () => {
    zeilen = [];
    await registryLeeren(e.pool);
    await e.pool.query('DELETE FROM cockpit.installer');
    await e.schemaEntfernen();
  });

  afterAll(async () => {
    codeOrdnerEntfernen();
    await registryLeeren(e.pool);
    await e.pool.query('DELETE FROM cockpit.installer');
    await e.abbauen();
  });

  const merken = (felder: object, meldung: string): void => void zeilen.push(`${meldung} ${JSON.stringify(felder)}`);
  const log: Log = { info: merken, warn: merken, error: merken };

  const abhaengigkeiten = (holen: typeof fetch, zugang: PrivaterZugang | undefined = ZUGANG): LaufAbhaengigkeiten => ({
    zugaenge: e.zugaenge,
    holen,
    log,
    version: '2.13.0',
    pausen: new Map(),
    zugang,
  });

  const signiert = (): Paket => unterschreiben(paketBauen(e.schema, { manifest: { quelle: ADRESSE } }), PAAR.privat);

  /** Alles, was der Installer in die Datenbank geschrieben hat, als Text. */
  async function datenbankText(): Promise<string> {
    const tabellen = ['modul_pruefung', 'eingriff', 'modul', 'modul_quelle_stand', 'protokoll', 'installer'];
    const inhalte = await Promise.all(tabellen.map(async (tabelle) => (await e.pool.query(`SELECT to_jsonb(t)::text AS zeile FROM cockpit.${tabelle} t`)).rows));
    return JSON.stringify(inhalte);
  }

  it('prüft, installiert mit der Herkunft der privaten Quelle und sucht dort nach neuen Versionen, ohne den Schlüssel irgendwo abzulegen', async () => {
    const paket = signiert();
    const { holen } = forgejo(paket);
    const abh = abhaengigkeiten(holen);
    const pruefung = await pruefungAnfragen(e.pool, { quelle: ADRESSE, version: '1.0.0', konto: 'konto-1' });

    expect(await laufSchritt(abh, new Date())).toBe('geprueft');
    expect(await pruefungLesen(e.pool, pruefung)).toMatchObject({ status: 'geprueft', fremd: false, commit: COMMIT });
    const antrag = await e.pool.query<{ id: number }>(
      `INSERT INTO cockpit.eingriff (art, modul_kennung, pruefung_id, beantragt_von) VALUES ('modul-installieren', $1, $2, 'konto-1') RETURNING id::int AS id`,
      [KENNUNG, pruefung],
    );
    await e.pool.query(`UPDATE cockpit.eingriff SET status = 'freigegeben' WHERE id = $1`, [antrag.rows[0]?.id]);
    expect(await laufSchritt(abh, new Date())).toBe('installiert');

    const zeile = await e.pool.query('SELECT herkunft FROM cockpit.modul WHERE kennung = $1 AND aktiv', [KENNUNG]);
    expect(zeile.rows).toEqual([{ herkunft: `${HOST}/herausgeber/modul@${COMMIT}` }]);
    expect(await laufSchritt(abh, new Date())).toBe('versionen');
    const stand = await e.pool.query('SELECT quelle, fehler FROM cockpit.modul_quelle_stand');
    expect(stand.rows).toEqual([{ quelle: `${HOST}/herausgeber/modul`, fehler: null }]);
    expect(`${zeilen.join('\n')} ${await datenbankText()}`).not.toContain(TOKEN);
  });

  it('verlangt ohne beide Werte den Lizenzschlüssel, beim Prüfen und Installieren, ohne etwas abzurufen', async () => {
    const holen = vi.fn<typeof fetch>();
    const ohne: LaufAbhaengigkeiten = { ...abhaengigkeiten(holen), zugang: undefined };
    const pruefung = await pruefungAnfragen(e.pool, { quelle: ADRESSE, version: '1.0.0', konto: 'konto-1' });

    expect(await laufSchritt(ohne, new Date())).toBe('fehlgeschlagen');
    expect((await pruefungLesen(e.pool, pruefung))?.grund).toBe(FEHLT);

    const geprueft = await pruefungAnfragen(e.pool, { quelle: ADRESSE, version: '1.0.0', konto: 'konto-1' });
    expect(await laufSchritt(abhaengigkeiten(forgejo(signiert()).holen), new Date())).toBe('geprueft');
    const antrag = await e.pool.query<{ id: number }>(
      `INSERT INTO cockpit.eingriff (art, modul_kennung, pruefung_id, beantragt_von) VALUES ('modul-installieren', $1, $2, 'konto-1') RETURNING id::int AS id`,
      [KENNUNG, geprueft],
    );
    await e.pool.query(`UPDATE cockpit.eingriff SET status = 'freigegeben' WHERE id = $1`, [antrag.rows[0]?.id]);

    expect(await laufSchritt(ohne, new Date())).toBe('fehlgeschlagen');
    const eingriff = await e.pool.query<{ zeile: string }>('SELECT to_jsonb(t)::text AS zeile FROM cockpit.eingriff t WHERE id = $1', [antrag.rows[0]?.id]);
    expect(eingriff.rows[0]?.zeile).toContain(FEHLT);
    expect(holen).not.toHaveBeenCalled();
  });

  it.each([
    ['ohne Eintrag', 'module: {}', 'Für dieses Modul steht keine Lizenz in Ihrer Lizenzdatei.'],
    ['bei beendeter Miete', `module:\n  ${KENNUNG}: { art: miete, bis: 2020-01-31 }\n`, 'Die Mietzeit dieses Moduls ist am 31.01.2020 abgelaufen.'],
  ])('lehnt %s die Prüfung ab und ebenso den Antrag zu einer früheren Prüfung', async (_fall, datei, grund) => {
    const paket = signiert();
    const ohne = abhaengigkeiten(forgejo(paket, { [`https://${HOST}/api/v1/repos/lizenzen/${KUNDE}/raw/lizenz.yaml`]: () => new Response(datei) }).holen);
    const abgelehnt = await pruefungAnfragen(e.pool, { quelle: ADRESSE, version: '1.0.0', konto: 'konto-1' });

    expect(await laufSchritt(ohne, new Date())).toBe('fehlgeschlagen');
    expect((await pruefungLesen(e.pool, abgelehnt))?.grund).toContain(grund);

    const geprueft = await pruefungAnfragen(e.pool, { quelle: ADRESSE, version: '1.0.0', konto: 'konto-1' });
    expect(await laufSchritt(abhaengigkeiten(forgejo(paket).holen), new Date())).toBe('geprueft');
    const antrag = await e.pool.query<{ id: number }>(
      `INSERT INTO cockpit.eingriff (art, modul_kennung, pruefung_id, beantragt_von) VALUES ('modul-installieren', $1, $2, 'konto-1') RETURNING id::int AS id`,
      [KENNUNG, geprueft],
    );
    await e.pool.query(`UPDATE cockpit.eingriff SET status = 'freigegeben' WHERE id = $1`, [antrag.rows[0]?.id]);

    expect(await laufSchritt(ohne, new Date())).toBe('fehlgeschlagen');
    const eingriff = await e.pool.query<{ zeile: string }>('SELECT to_jsonb(t)::text AS zeile FROM cockpit.eingriff t WHERE id = $1', [antrag.rows[0]?.id]);
    expect(eingriff.rows[0]?.zeile).toContain(grund);
    expect((await e.pool.query('SELECT 1 FROM cockpit.modul WHERE kennung = $1', [KENNUNG])).rowCount).toBe(0);
  });

  it.each([
    'https://module.example.com:8443/herausgeber/modul',
    'http://module.example.com/herausgeber/modul',
    'https://name@module.example.com/herausgeber/modul',
    'https://module.example.com/herausgeber/modul/tree/main',
    'https://localhost/herausgeber/modul',
    'https://127.0.0.1/herausgeber/modul',
    'https://github.com/heraus.geber/modul',
    'https://www.github.com/herausgeber/modul',
  ])('nennt ohne beide Werte bei %s weiter nur GitHub und ruft nichts ab', async (adresse) => {
    const holen = vi.fn<typeof fetch>();
    const pruefung = await pruefungAnfragen(e.pool, { quelle: adresse, version: '1.0.0', konto: 'konto-1' });

    expect(await laufSchritt({ ...abhaengigkeiten(holen), zugang: undefined }, new Date())).toBe('fehlgeschlagen');

    expect((await pruefungLesen(e.pool, pruefung))?.grund).toBe('Die Quelle muss ein öffentliches Repo auf github.com sein: https://github.com/<besitzer>/<repo>.');
    expect(holen).not.toHaveBeenCalled();
  });

  /** Ein installiertes Modul mit Code aus der privaten Quelle, dessen Ordner fehlt, etwa nach dem Zurückspielen einer Sicherung. */
  async function ohneOrdner(paket: Paket) {
    const gelesen = manifestAusText(paket.dateien.get('cockpit-modul.yaml') ?? '');
    if (!gelesen.ok) {
      throw new Error(gelesen.grund);
    }
    const inhaltSumme = summeBilden(paket.roh);
    await codeModulEintragen(e.pool, gelesen.manifest, inhaltSumme, e.schema, `${HOST}/herausgeber/modul@${COMMIT}`);
    const ordner = leererOrdner();
    const { holen, anfragen } = forgejo(paket);
    await laufSchritt({ ...abhaengigkeiten(holen), code: { ordner, log } }, new Date());
    return { anfragen, ablage: path.join(ordner, KENNUNG, inhaltSumme), eintrag: (await standLesen(ordner)).module[0] };
  }

  const mitCode = (): Paket => codePaket({ schema: e.schema, manifest: { quelle: ADRESSE } });

  it('holt beim Abgleich den fehlenden Code mit dem Zugang von der privaten Quelle', async () => {
    const { anfragen, ablage } = await ohneOrdner(unterschreiben(mitCode(), PAAR.privat));

    expect(existsSync(path.join(ablage, 'code/index.mjs'))).toBe(true);
    expect(anfragen[0]).toEqual({ adresse: `${API}/git/refs/tags/v1.0.0`, kopf: { 'user-agent': 'cockpit-installer', authorization: `token ${TOKEN}` } });
  });

  it('legt beim Abgleich kein unsigniertes Paket aus der privaten Quelle ab', async () => {
    const { ablage, eintrag } = await ohneOrdner(mitCode());

    expect(eintrag?.grund).toContain('gültige Signatur');
    expect(existsSync(ablage)).toBe(false);
  });

  it('nennt den Schlüssel weder im Grund der Prüfung noch im Log', async () => {
    const holen: typeof fetch = () => Promise.reject(new TypeError(`ungültiger Kopf: token ${TOKEN}`));
    const abgewiesen: typeof fetch = () => Promise.resolve(new Response(`nein, ${TOKEN}`, { status: 401 }));
    const gruende: string[] = [];
    for (const antwort of [holen, abgewiesen]) {
      const id = await pruefungAnfragen(e.pool, { quelle: ADRESSE, version: '1.0.0', konto: 'konto-1' });
      expect(await laufSchritt(abhaengigkeiten(antwort), new Date())).toBe('fehlgeschlagen');
      gruende.push((await pruefungLesen(e.pool, id))?.grund ?? '');
    }

    expect(gruende[1]).toBe(UNERREICHBAR);
    expect(`${gruende.join(' ')} ${zeilen.join('\n')} ${await datenbankText()}`).not.toContain(TOKEN);
  });
});
