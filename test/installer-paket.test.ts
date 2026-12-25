/**
 * Paket holen und prüfen (COPI-261, `src/installer/paket.ts`): ohne Netz, `fetch` ist eingesetzt und die Archive
 * entstehen im Test.
 */
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { stringify } from 'yaml';
import { describe, expect, it } from 'vitest';
import { PaketFehler, paketHolen, paketPruefen, type Paket, type PruefUmgebung } from '../src/installer/paket.js';
import { manifestPruefen } from '../src/module/manifest/schema.js';
import { tarBlock, type Eintrag } from './tar-hilfen.js';

const COMMIT = 'a'.repeat(40);
const TAG_OBJEKT = 'b'.repeat(40);
const QUELLE = { art: 'github', host: 'github.com', besitzer: 'Stefan39', repo: 'modul', fremd: false } as const;
const API = 'https://api.github.com/repos/Stefan39/modul';
const ARCHIV = `https://codeload.github.com/Stefan39/modul/tar.gz/${COMMIT}`;

const ANSICHT = {
  kennung: 'tickets',
  menuename: 'Tickets',
  ansicht: 'liste-detail',
  view: 'v_modul_tickets',
  anhaenge: 'v_modul_tickets_anhaenge',
  uebersicht: { kurztext: 'titel', verlauf: 'v_modul_tickets_verlauf' },
  spalten: [{ name: 'titel', label: 'Titel' }],
  rollen: ['betriebs_admin'],
  eingriffe: [],
  fach: { schema: 'tickets', mindestens: 2 },
};

const MANIFEST = {
  manifest: 1,
  kennung: 'tickets',
  name: 'Tickets',
  version: '1.0.0',
  lizenz: 'Apache-2.0',
  herausgeber: 'Beispiel',
  quelle: 'git+https://github.com/Stefan39/modul.git',
  kern: '>=2.8.0',
  gruppe: { kennung: 'module', name: 'Module' },
  menue: [],
  widgets: [{ kennung: 'offen', titel: 'Offen', groessen: { min: '1x1', standard: '1x1' }, quelle: { view: 'v_modul_tickets_offen' } }],
  einstellungen: [],
  rechte: [],
  agenten: [],
  ereignisse: [],
  ansicht: ANSICHT,
};

const VIEWS = ['v_modul_tickets', 'v_modul_tickets_anhaenge', 'v_modul_tickets_offen', 'v_modul_tickets_verlauf'];

function dateienStandard(manifest: object = MANIFEST): Record<string, string> {
  return {
    'cockpit-modul.yaml': stringify(manifest),
    'sql/tickets/0001_vorgang.sql': 'CREATE TABLE a ();',
    'sql/tickets/0002_frist.sql': 'CREATE TABLE b ();',
    ...Object.fromEntries(VIEWS.map((view) => [`sql/views/${view}.sql`, `CREATE VIEW ${view} AS SELECT 1;`])),
    'sql/rechte.sql': 'GRANT USAGE ON SCHEMA tickets TO x;',
  };
}

/** Wie das Archiv von GitHub: globaler PAX-Kopf, ein Ordner `<repo>-<commit>`, darin die Dateien. */
function archiv(dateien: Record<string, string | Uint8Array>, zusatz: readonly Eintrag[] = []): Buffer {
  const ordner = `modul-${COMMIT}`;
  const teile = [
    tarBlock({ path: 'pax_global_header', type: 'GlobalExtendedHeader', inhalt: `52 comment=${COMMIT}\n` }),
    tarBlock({ path: `${ordner}/`, type: 'Directory' }),
    ...Object.entries(dateien).map(([pfad, inhalt]) => tarBlock({ path: `${ordner}/${pfad}`, inhalt })),
    ...zusatz.map(tarBlock),
    Buffer.alloc(1024),
  ];
  return gzipSync(Buffer.concat(teile));
}

type Antwort = () => Response;

function json(daten: unknown, status = 200, headers: Record<string, string> = {}): Antwort {
  return () => new Response(JSON.stringify(daten), { status, headers });
}

interface Aufruf {
  readonly url: string;
  readonly init: RequestInit | undefined;
}

/** Ein `fetch` aus einer Tabelle Adresse → Antwort; alles andere ist 404. */
function netz(tabelle: Record<string, Antwort>): { holen: typeof fetch; aufrufe: Aufruf[] } {
  const aufrufe: Aufruf[] = [];
  const holen: typeof fetch = (eingabe, init) => {
    const url = String(eingabe instanceof Request ? eingabe.url : eingabe);
    aufrufe.push({ url, init });
    return Promise.resolve((tabelle[url] ?? json({}, 404))());
  };
  return { holen, aufrufe };
}

function standardNetz(tgz: Buffer, mehr: Record<string, Antwort> = {}): ReturnType<typeof netz> {
  return netz({
    [`${API}/git/ref/tags/v1.0.0`]: json({ object: { type: 'commit', sha: COMMIT } }),
    [ARCHIV]: () => new Response(new Uint8Array(tgz)),
    ...mehr,
  });
}

function holenAus(tgz: Buffer): Promise<Paket> {
  return paketHolen(QUELLE, '1.0.0', standardNetz(tgz).holen);
}

async function fehlerVon(versprechen: Promise<unknown>): Promise<PaketFehler> {
  const fehler = await versprechen.then(
    () => undefined,
    (grund: unknown) => grund,
  );
  expect(fehler).toBeInstanceOf(PaketFehler);
  return fehler as PaketFehler;
}

describe('paketHolen', () => {
  it('löst den Tag auf, holt das Archiv des Commits und streift den obersten Ordner ab', async () => {
    const { holen, aufrufe } = standardNetz(archiv({ ...dateienStandard(), 'README.md': 'Hallo', 'bild.png': new Uint8Array([0, 255, 254]) }));
    const paket = await paketHolen(QUELLE, '1.0.0', holen);
    expect(paket.commit).toBe(COMMIT);
    expect(paket.version).toBe('1.0.0');
    expect(paket.quelle).toEqual(QUELLE);
    expect([...paket.dateien.keys()].sort()).toEqual(Object.keys(dateienStandard()).sort());
    expect(paket.dateien.get('sql/tickets/0001_vorgang.sql')).toBe('CREATE TABLE a ();');
    expect([...paket.pfade].sort()).toEqual([...Object.keys(dateienStandard()), 'README.md', 'bild.png'].sort());
    expect(aufrufe.map((aufruf) => aufruf.url)).toEqual([`${API}/git/ref/tags/v1.0.0`, ARCHIV]);
    for (const { init } of aufrufe) {
      expect(init?.redirect).toBe('manual');
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      const kopf = new Headers(init?.headers);
      expect(kopf.get('user-agent')).toBe('cockpit-installer');
      expect(kopf.get('authorization')).toBeNull();
    }
  });

  it('die Summe hängt an Pfaden und Inhalten aller Dateien, nicht an ihrer Reihenfolge', async () => {
    const dateien = { b: 'zwei', a: 'eins' };
    const erste = await holenAus(archiv(dateien));
    const zweite = await holenAus(archiv({ a: 'eins', b: 'zwei' }));
    const hash = (text: string): string => createHash('sha256').update(text).digest('hex');
    expect(erste.inhaltSumme).toBe(hash(`a\0${hash('eins')}\nb\0${hash('zwei')}\n`));
    expect(zweite.inhaltSumme).toBe(erste.inhaltSumme);
    expect((await holenAus(archiv({ ...dateien, 'bild.png': 'x' }))).inhaltSumme).not.toBe(erste.inhaltSumme);
    expect((await holenAus(archiv({ a: 'zwei', b: 'eins' }))).inhaltSumme).not.toBe(erste.inhaltSumme);
  });

  it('folgt einem annotierten Tag bis zum Commit', async () => {
    const { holen, aufrufe } = standardNetz(archiv(dateienStandard()), {
      [`${API}/git/ref/tags/v1.0.0`]: json({ object: { type: 'tag', sha: TAG_OBJEKT } }),
      [`${API}/git/tags/${TAG_OBJEKT}`]: json({ object: { type: 'commit', sha: COMMIT } }),
    });
    expect((await paketHolen(QUELLE, '1.0.0', holen)).commit).toBe(COMMIT);
    expect(aufrufe).toHaveLength(3);
  });

  it.each(['1.0', 'v1.0.0', '1.0.0+bau', '1.0.0/../x', ''])('lehnt die Version „%s“ ab, ohne zu fragen', async (version) => {
    const { holen, aufrufe } = netz({});
    expect((await fehlerVon(paketHolen(QUELLE, version, holen))).art).toBe('abgelehnt');
    expect(aufrufe).toHaveLength(0);
  });

  it.each([
    ['kein Commit', { object: { type: 'tree', sha: COMMIT } }],
    ['keine Prüfsumme', { object: { type: 'commit', sha: '../x' } }],
    ['ohne object', {}],
  ])('lehnt eine Tag-Antwort ab: %s', async (_fall, antwort) => {
    const { holen } = netz({ [`${API}/git/ref/tags/v1.0.0`]: json(antwort) });
    expect((await fehlerVon(paketHolen(QUELLE, '1.0.0', holen))).art).toBe('abgelehnt');
  });

  it('meldet einen fehlenden Tag', async () => {
    const { holen } = netz({ [API]: json({}) });
    const fehler = await fehlerVon(paketHolen(QUELLE, '1.0.0', holen));
    expect(fehler).toMatchObject({ art: 'abgelehnt' });
    expect(fehler.message).toContain('Tag v1.0.0');
  });

  it('meldet ein fehlendes oder privates Repo', async () => {
    const fehler = await fehlerVon(paketHolen(QUELLE, '1.0.0', netz({}).holen));
    expect(fehler).toMatchObject({ art: 'abgelehnt' });
    expect(fehler.message).toContain('nicht gefunden oder nicht öffentlich');
  });

  it.each([
    ['403 ohne Restkontingent', json({}, 403, { 'x-ratelimit-remaining': '0' }), 'begrenzt'],
    ['429', json({}, 429), 'begrenzt'],
    ['403 mit retry-after', json({}, 403, { 'retry-after': '60' }), 'begrenzt'],
    ['500', json({}, 500), 'später erneut versuchen'],
    ['408', json({}, 408), 'Status 408'],
    ['Netzfehler', (): Response => {
      throw new TypeError('fetch failed');
    }, 'später erneut versuchen'],
    ['Zeitgrenze', (): Response => {
      throw new DOMException('zu spät', 'TimeoutError');
    }, 'später erneut versuchen'],
  ])('%s heißt: später erneut versuchen', async (_fall, antwort, text) => {
    const { holen } = netz({ [`${API}/git/ref/tags/v1.0.0`]: antwort });
    const fehler = await fehlerVon(paketHolen(QUELLE, '1.0.0', holen));
    expect(fehler.art).toBe('spaeter');
    expect(fehler.message).toContain(text);
  });

  it('folgt Weiterleitungen zwischen den beiden Hosts', async () => {
    const ziel = 'https://api.github.com/repositories/1/git/ref/tags/v1.0.0';
    const { holen } = standardNetz(archiv(dateienStandard()), {
      [`${API}/git/ref/tags/v1.0.0`]: () => new Response(null, { status: 301, headers: { location: ziel } }),
      [ziel]: json({ object: { type: 'commit', sha: COMMIT } }),
    });
    expect((await paketHolen(QUELLE, '1.0.0', holen)).commit).toBe(COMMIT);
  });

  it.each([
    'https://evil.example/x.tar.gz',
    'http://codeload.github.com/x',
    'https://codeload.github.com:8443/x',
    'https://user@codeload.github.com/x',
    'https://codeload.github.com.evil.example/x',
    'https://github.com/o/r',
    'file:///etc/passwd',
    'https://[kaputt',
  ])('folgt nicht nach %s', async (ziel) => {
    const { holen, aufrufe } = standardNetz(archiv(dateienStandard()), {
      [ARCHIV]: () => new Response(null, { status: 302, headers: { location: ziel } }),
    });
    expect((await fehlerVon(paketHolen(QUELLE, '1.0.0', holen))).art).toBe('abgelehnt');
    expect(aufrufe.map((aufruf) => aufruf.url)).not.toContain(ziel);
  });

  it('gibt nach wenigen Weiterleitungen auf', async () => {
    const { holen, aufrufe } = standardNetz(archiv(dateienStandard()), {
      [ARCHIV]: () => new Response(null, { status: 302, headers: { location: ARCHIV } }),
    });
    expect((await fehlerVon(paketHolen(QUELLE, '1.0.0', holen))).art).toBe('abgelehnt');
    expect(aufrufe.length).toBeLessThan(8);
  });

  it('bricht ein zu großes Archiv beim Lesen ab', async () => {
    let gelesen = 0;
    let abgebrochen = false;
    const endlos = new ReadableStream<Uint8Array>({
      pull(steuerung) {
        gelesen += 1024 * 1024;
        steuerung.enqueue(new Uint8Array(1024 * 1024));
      },
      cancel() {
        abgebrochen = true;
      },
    });
    const { holen } = standardNetz(Buffer.alloc(0), { [ARCHIV]: () => new Response(endlos) });
    const fehler = await fehlerVon(paketHolen(QUELLE, '1.0.0', holen));
    expect(fehler.message).toContain('5 MB');
    expect(abgebrochen).toBe(true);
    expect(gelesen).toBeLessThanOrEqual(8 * 1024 * 1024);
  });

  it('ein Fehler beim Abbrechen der Antwort verdeckt den Grund nicht', async () => {
    const kaputt = (status: number, headers: Record<string, string> = {}): Antwort => () =>
      new Response(
        new ReadableStream<Uint8Array>({
          pull(steuerung) {
            steuerung.enqueue(new Uint8Array(6 * 1024 * 1024));
          },
          cancel() {
            throw new Error('Abbruch gescheitert');
          },
        }),
        { status, headers },
      );
    const grund = async (tabelle: Record<string, Antwort>): Promise<string> => (await fehlerVon(paketHolen(QUELLE, '1.0.0', standardNetz(Buffer.alloc(0), tabelle).holen))).message;
    const tag = `${API}/git/ref/tags/v1.0.0`;
    expect(await grund({ [ARCHIV]: kaputt(200) })).toContain('5 MB');
    expect(await grund({ [ARCHIV]: kaputt(503) })).toContain('Status 503');
    expect(await grund({ [ARCHIV]: kaputt(302, { location: 'https://evil.example/x' }) })).toContain('nicht erlaubte Adresse');
    expect(await grund({ [tag]: kaputt(500) })).toContain('Status 500');
    expect(await grund({ [tag]: kaputt(404) })).toContain('nicht gefunden');
  });

  it('bricht eine Archivbombe beim Entpacken ab', async () => {
    const fehler = await fehlerVon(holenAus(gzipSync(Buffer.alloc(21 * 1024 * 1024))));
    expect(fehler).toMatchObject({ art: 'abgelehnt' });
    expect(fehler.message).toContain('20 MB');
  });

  it('lehnt mehr als 1000 Dateien ab, 1000 gehen', async () => {
    const viele = (anzahl: number): Record<string, string> => Object.fromEntries(Array.from({ length: anzahl }, (_, i) => [`d${String(i)}`, '']));
    await expect(holenAus(archiv(viele(1000)))).resolves.toHaveProperty('commit', COMMIT);
    expect((await fehlerVon(holenAus(archiv(viele(1001))))).message).toContain('1000 Dateien');
  });

  const ORDNER = `modul-${COMMIT}`;

  const nurDateien = (pfad: string, typ: string): string => `Das Paket enthält „${pfad}“ (${typ}); erlaubt sind nur Dateien und Ordner.`;
  const unzulaessig = (pfad: string): string => `Das Paket enthält den unzulässigen Pfad „${pfad}“.`;

  it.each<[string, Eintrag, string]>([
    ['Symlink', { path: `${ORDNER}/sql/rechte.sql`, type: 'SymbolicLink', linkpath: '/etc/passwd' }, nurDateien(`${ORDNER}/sql/rechte.sql`, 'SymbolicLink')],
    ['Hardlink', { path: `${ORDNER}/x`, type: 'Link', linkpath: `${ORDNER}/cockpit-modul.yaml` }, nurDateien(`${ORDNER}/x`, 'Link')],
    ['Gerät', { path: `${ORDNER}/x`, type: 'CharacterDevice' }, nurDateien(`${ORDNER}/x`, 'CharacterDevice')],
    ['FIFO', { path: `${ORDNER}/x`, type: 'FIFO' }, nurDateien(`${ORDNER}/x`, 'FIFO')],
    ['..', { path: `${ORDNER}/../x`, inhalt: 'x' }, unzulaessig(`${ORDNER}/../x`)],
    ['.. als Ordner', { path: `${ORDNER}/..`, type: 'Directory' }, unzulaessig(`${ORDNER}/..`)],
    ['absoluter Pfad', { path: '/etc/passwd', inhalt: 'x' }, unzulaessig('/etc/passwd')],
    ['Backslash', { path: `${ORDNER}/a\\..\\b`, inhalt: 'x' }, unzulaessig(`${ORDNER}/a\\..\\b`)],
    ['leeres Segment', { path: `${ORDNER}//x`, inhalt: 'x' }, unzulaessig(`${ORDNER}//x`)],
    ['zweiter oberster Ordner', { path: 'anderer/x', inhalt: 'x' }, unzulaessig('anderer/x')],
    ['Datei ohne Ordner', { path: 'x', inhalt: 'x' }, unzulaessig('x')],
    ['doppelter Pfad', { path: `${ORDNER}/cockpit-modul.yaml`, inhalt: 'x' }, 'Das Paket enthält „cockpit-modul.yaml“ doppelt.'],
  ])('lehnt ab: %s', async (_fall, eintrag, meldung) => {
    expect(await fehlerVon(holenAus(archiv(dateienStandard(), [eintrag])))).toMatchObject({ art: 'abgelehnt', message: meldung });
  });

  it.each([
    ['kein gzip', Buffer.from('kein Archiv')],
    ['kein tar', gzipSync(Buffer.from('x'.repeat(2048)))],
    ['abgeschnitten', gzipSync(tarBlock({ path: 'o/a', inhalt: 'y'.repeat(2000) }).subarray(0, 700))],
    ['leer', gzipSync(Buffer.alloc(1024))],
  ])('lehnt ein kaputtes Archiv ab: %s', async (_fall, tgz) => {
    expect(await fehlerVon(holenAus(tgz))).toMatchObject({ art: 'abgelehnt', message: 'Das Archiv ist beschädigt.' });
  });

  it.each(['cockpit-modul.yaml', 'sql/views/v_modul_x.sql'])('lehnt %s ohne gültiges UTF-8 ab', async (pfad) => {
    const fehler = await fehlerVon(holenAus(archiv({ [pfad]: new Uint8Array([0xc3, 0x28]) })));
    expect(fehler.message).toContain(pfad);
  });
});

const UMGEBUNG: PruefUmgebung = { kernVersion: '2.8.0', belegteSchemata: new Map(), rollen: new Set(['dienst']) };

/** Wie `paketHolen`: Text gibt es nur zum Manifest und zu `*.sql`, Pfade zu allem. */
function paket(dateien: Record<string, string> = dateienStandard()): Paket {
  const texte = Object.entries(dateien).filter(([pfad]) => pfad === 'cockpit-modul.yaml' || pfad.endsWith('.sql'));
  return { quelle: QUELLE, version: '1.0.0', commit: COMMIT, inhaltSumme: 'c'.repeat(64), dateien: new Map(texte), roh: new Map(Object.entries(dateien).map(([pfad, text]) => [pfad, Buffer.from(text)])), pfade: Object.keys(dateien), archiv: new Uint8Array() };
}

function mit(aenderung: object): Paket {
  return paket(dateienStandard({ ...MANIFEST, ...aenderung }));
}

function ansicht(aenderung: object): Paket {
  return mit({ ansicht: { ...ANSICHT, ...aenderung } });
}

function dateienOhne(pfade: readonly string[], manifest?: object): Record<string, string> {
  return Object.fromEntries(Object.entries(dateienStandard(manifest)).filter(([pfad]) => !pfade.includes(pfad)));
}

function ohne(pfad: string, dazu: Record<string, string> = {}): Paket {
  return paket({ ...dateienOhne([pfad]), ...dazu });
}

function grundVon(geprueft: Paket, umgebung: PruefUmgebung = UMGEBUNG): string {
  const ergebnis = paketPruefen(geprueft, umgebung);
  if (ergebnis.ok) {
    throw new Error('erwartet: abgelehnt');
  }
  return ergebnis.grund;
}

describe('paketPruefen', () => {
  it('liefert Manifest, Migrationen in Reihenfolge, Views und Rechte', () => {
    const ergebnis = paketPruefen(paket(), UMGEBUNG);
    expect(ergebnis).toMatchObject({
      ok: true,
      manifest: { kennung: 'tickets' },
      migrationen: [
        { nummer: 1, datei: 'sql/tickets/0001_vorgang.sql', sql: 'CREATE TABLE a ();' },
        { nummer: 2, datei: 'sql/tickets/0002_frist.sql', sql: 'CREATE TABLE b ();' },
      ],
      views: VIEWS.map((name) => ({ name, sql: `CREATE VIEW ${name} AS SELECT 1;` })),
      rechte: 'GRANT USAGE ON SCHEMA tickets TO x;',
    });
  });

  it('rechte.sql ist optional; der Ordner der Migrationen lässt sich benennen', () => {
    const rest = dateienOhne(['sql/rechte.sql', 'sql/tickets/0001_vorgang.sql', 'sql/tickets/0002_frist.sql'], { ...MANIFEST, migrationen: './db/neu/' });
    const ergebnis = paketPruefen(paket({ ...rest, 'db/neu/0001_a.sql': '', 'db/neu/0002_b.sql': '' }), UMGEBUNG);
    expect(ergebnis).toMatchObject({ ok: true, migrationen: [{ datei: 'db/neu/0001_a.sql' }, { datei: 'db/neu/0002_b.sql' }] });
    expect(ergebnis).not.toHaveProperty('rechte');
  });

  it('Migrationen direkt unter sql/ vertragen sich mit rechte.sql und den Views', () => {
    const rest = dateienOhne(['sql/tickets/0001_vorgang.sql', 'sql/tickets/0002_frist.sql'], { ...MANIFEST, migrationen: 'sql' });
    expect(paketPruefen(paket({ ...rest, 'sql/0001_a.sql': '', 'sql/0002_b.sql': '' }), UMGEBUNG)).toMatchObject({ ok: true, migrationen: [{ datei: 'sql/0001_a.sql' }, { datei: 'sql/0002_b.sql' }] });
  });

  it('dasselbe Modul darf sein Schema behalten, die Quelle zählt ohne Groß- und Kleinschreibung', () => {
    const umgebung = { ...UMGEBUNG, belegteSchemata: new Map([['tickets', 'tickets']]) };
    expect(paketPruefen(mit({ quelle: 'https://github.com/stefan39/Modul' }), umgebung).ok).toBe(true);
  });

  it('eine Vorabversion des Kerns erfüllt den Bereich wie beim Einspielen', () => {
    expect(paketPruefen(paket(), { ...UMGEBUNG, kernVersion: '2.9.0-rc.1' }).ok).toBe(true);
  });

  it.each<[string, Paket, string]>([
    ['ohne Manifest', ohne('cockpit-modul.yaml'), 'cockpit-modul.yaml fehlt'],
    ['kein YAML', paket({ 'cockpit-modul.yaml': 'a: [' }), 'Kein gültiges YAML'],
    ['Manifest zu groß', paket({ 'cockpit-modul.yaml': `# ${'x'.repeat(300_000)}` }), 'größer als'],
    ['Version ungleich Tag', mit({ version: '1.0.1' }), 'Tag v1.0.0'],
    ['Kernversion passt nicht', mit({ kern: '>=3.0.0' }), 'braucht Cockpit >=3.0.0'],
    ['ohne quelle', mit({ quelle: undefined }), 'fehlt quelle'],
    ['fremde quelle', mit({ quelle: 'https://github.com/andere/modul' }), 'quelle'],
    ['quelle anderswo', mit({ quelle: 'https://example.org/modul' }), 'quelle'],
    ['code in falscher Form', mit({ code: 'index.js' }), 'code: falscher Typ, erwartet: object.'],
    ['ohne ansicht', mit({ ansicht: undefined }), 'ansicht'],
    ['ohne fach', ansicht({ fach: undefined }), 'ansicht.fach'],
    ['Schema zu lang', ansicht({ fach: { schema: 'a'.repeat(42), mindestens: 1 } }), '41 Zeichen'],
    ['Schema cockpit', ansicht({ fach: { schema: 'cockpit', mindestens: 1 } }), 'kein Fachschema'],
    ['Schema public', ansicht({ fach: { schema: 'public', mindestens: 1 } }), 'kein Fachschema'],
    ['Schema information_schema', ansicht({ fach: { schema: 'information_schema', mindestens: 1 } }), 'kein Fachschema'],
    ['Schema pg_*', ansicht({ fach: { schema: 'pg_toast', mindestens: 1 } }), 'kein Fachschema'],
    ['Schema heißt wie eine Rolle', ansicht({ fach: { schema: 'dienst', mindestens: 1 } }), 'heißt wie eine Datenbankrolle'],
    ...['x_modul', 'x_agent', 'x_code', 'postgres', 'cockpit_installer', 'cockpit_leser'].map((schema): [string, Paket, string] => [`Schema ${schema}`, ansicht({ fach: { schema, mindestens: 1 } }), 'heißt wie eine Datenbankrolle']),
    ['Lücke in den Nummern', ohne('sql/tickets/0002_frist.sql', { 'sql/tickets/0003_frist.sql': '' }), '0002 fehlt'],
    ['erste Nummer fehlt', ohne('sql/tickets/0001_vorgang.sql'), '0001 fehlt'],
    ['Nummer doppelt', paket({ ...dateienStandard(), 'sql/tickets/0002_b.sql': '' }), 'doppelt'],
    ['falscher Name', paket({ ...dateienStandard(), 'sql/tickets/3_b.sql': '' }), 'sql/tickets/3_b.sql'],
    ['mindestens zu hoch', ansicht({ fach: { schema: 'tickets', mindestens: 3 } }), '0003'],
    ['View ohne Datei', ohne('sql/views/v_modul_tickets.sql'), 'sql/views/v_modul_tickets.sql fehlt'],
    ['Verlauf ohne Datei', ohne('sql/views/v_modul_tickets_verlauf.sql'), 'v_modul_tickets_verlauf.sql fehlt'],
    ['Anhänge ohne Datei', ohne('sql/views/v_modul_tickets_anhaenge.sql'), 'v_modul_tickets_anhaenge.sql fehlt'],
    ['Widget ohne Datei', ohne('sql/views/v_modul_tickets_offen.sql'), 'v_modul_tickets_offen.sql fehlt'],
    ['Hinweise ohne Datei', mit({ widgets: [], ansicht: { kennung: 'tickets', menuename: 'T', ansicht: 'kennzahlen', view: 'v_modul_tickets', hinweise: 'v_modul_tickets_hinweise', spalten: [{ name: 'wert', label: 'W' }], rollen: ['betriebs_admin'], eingriffe: [], fach: { schema: 'tickets', mindestens: 1 } } }), 'v_modul_tickets_hinweise.sql fehlt'],
    ...['sql/tickets/0003_x.SQL', 'sql/tickets/0003_X.sql', 'sql/tickets/liesmich.md', 'sql/tickets/.gitkeep', 'sql/tickets/alt/0003_x.sql'].map((pfad): [string, Paket, string] => [
      `Migrationen mit ${pfad}`,
      paket({ ...dateienStandard(), [pfad]: '' }),
      `${pfad} ist keine Migration`,
    ]),
    ...['v_modul_heimlich.sql', 'v_modul_tickets.SQL', 'V_modul_tickets.sql', 'liesmich.md', 'alt/v_modul_tickets.sql'].map((name): [string, Paket, string] => [
      `Views mit ${name}`,
      paket({ ...dateienStandard(), [`sql/views/${name}`]: '' }),
      `sql/views/${name} gehört zu keiner View`,
    ]),
    ...['Rechte.sql', 'rechte.SQL', 'rechte.sql.bak', 'README.md', '0001_vorgang.sql'].map((name): [string, Paket, string] => [
      `sql/ mit ${name}`,
      paket({ ...dateienStandard(), [`sql/${name}`]: '' }),
      `sql/${name} ist hier nicht vorgesehen`,
    ]),
    ['Rechte.sql neben Migrationen in sql/', paket({ ...dateienOhne(['sql/tickets/0001_vorgang.sql', 'sql/tickets/0002_frist.sql'], { ...MANIFEST, migrationen: 'sql' }), 'sql/0001_a.sql': '', 'sql/Rechte.sql': '' }), 'sql/Rechte.sql ist keine Migration'],
    ['Migrationen im Wurzelverzeichnis', mit({ migrationen: './' }), 'eigenen Ordner'],
  ])('lehnt ab: %s', (_fall, geprueft, text) => {
    expect(grundVon(geprueft)).toContain(text);
  });

  it('lehnt das Schema eines anderen Moduls ab', () => {
    expect(grundVon(paket(), { ...UMGEBUNG, belegteSchemata: new Map([['tickets', 'post']]) })).toContain('„post“');
  });
});

describe('agenten[].datenbank', () => {
  const agent = (kennung: string, datenbank?: boolean): object => ({ kennung, name: 'A', zweck: 'Z', ...(datenbank === undefined ? {} : { datenbank }) });

  it('darf höchstens ein Agent je Modul setzen', () => {
    expect(manifestPruefen({ ...MANIFEST, agenten: [agent('a', true), agent('b', false), agent('c')] }).ok).toBe(true);
    const zwei = manifestPruefen({ ...MANIFEST, agenten: [agent('a', true), agent('b', true)] });
    expect(zwei).toMatchObject({ ok: false, grund: expect.stringContaining('agenten.1.datenbank') });
  });
});
