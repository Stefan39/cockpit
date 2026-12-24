/**
 * Vorlagen der Agenten in einem Paket (COPI-261): welche der Installer annimmt und dass er sie bytegenau ablegt.
 * Der zweite Teil läuft nur mit `TEST_DATABASE_URL`.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { modulInstallieren } from '../src/installer/einspielen.js';
import { paketHolen, paketPruefen, type Paket, type PruefUmgebung } from '../src/installer/paket.js';
import { vorlageLesen, vorlagenPfade } from '../src/module/modul-vorlagen.js';
import { antragAnlegen, einrichtungAnlegen, githubNachbauen, paketBauen, registryLeeren, type Einrichtung } from './installer-hilfen.js';
import { testDatenbankUrl } from './testdatenbank.js';

const SCHEMA = 'vorlagentest';
const UMGEBUNG: PruefUmgebung = { kernVersion: '2.10.0', belegteSchemata: new Map(), rollen: new Set() };
const MB = 1024 * 1024;
/** Mit BOM, CRLF und ohne Zeilenende am Schluss: nichts davon darf sich ändern. */
const INHALT = Buffer.from('\uFEFF{\r\n  "name": "Abläufe 🗂"\r\n}');

function agenten(...vorlagen: string[][]): object[] {
  return vorlagen.map((pfade, stelle) => ({ kennung: `helfer-${String(stelle)}`, name: 'Helfer', zweck: 'Hilft.', vorlagen: pfade }));
}

function mitVorlagen(pfade: string[][], dateien: Record<string, Buffer>, schema = SCHEMA): Paket {
  return paketBauen(schema, { manifest: { agenten: agenten(...pfade) }, vorlagen: dateien });
}

function grundVon(paket: Paket): string {
  const ergebnis = paketPruefen(paket, UMGEBUNG);
  return ergebnis.ok ? 'angenommen' : ergebnis.grund;
}

describe('Vorlagen im Paket', () => {
  it('nimmt nur die genannten Dateien mit, jede einmal und unter ihrem Pfad im Paket', () => {
    const paket = mitVorlagen([['./n8n/ablauf.n8n.json', 'n8n//ablauf.n8n.json'], ['n8n/ablauf.n8n.json', 'prompt.md']], {
      'n8n/ablauf.n8n.json': INHALT,
      'prompt.md': Buffer.from('Text'),
      'geheim.txt': Buffer.from('nicht genannt'),
    });
    const ergebnis = paketPruefen(paket, UMGEBUNG);

    expect(ergebnis.ok && [...ergebnis.vorlagen].map(([pfad, text]) => [pfad, Buffer.from(text)])).toEqual([
      ['n8n/ablauf.n8n.json', INHALT],
      ['prompt.md', Buffer.from('Text')],
    ]);
  });

  it('kommt ohne Vorlagen aus', () => {
    expect(paketPruefen(paketBauen(SCHEMA), UMGEBUNG)).toMatchObject({ ok: true, vorlagen: new Map() });
  });

  it('lehnt eine fehlende Vorlage mit ihrem Pfad ab, auch bei anderer Schreibweise', () => {
    expect(grundVon(mitVorlagen([['n8n/fehlt.json']], {}))).toMatch(/n8n\/fehlt\.json/);
    expect(grundVon(mitVorlagen([['N8N/a.json']], { 'n8n/a.json': INHALT }))).toMatch(/N8N\/a\.json/);
    expect(grundVon(mitVorlagen([['n8n/']], { 'n8n/a.json': INHALT }))).toMatch(/fehlt/);
    expect(grundVon(mitVorlagen([['./']], {}))).toMatch(/fehlt/);
  });

  it('nimmt genau 1 MB und lehnt ein Byte mehr ab', () => {
    expect(grundVon(mitVorlagen([['a.md']], { 'a.md': Buffer.alloc(MB, 'a') }))).toBe('angenommen');
    expect(grundVon(mitVorlagen([['a.md']], { 'a.md': Buffer.alloc(MB + 1, 'a') }))).toMatch(/a\.md.*1 MB/);
  });

  it.each([
    ['kein UTF-8', Buffer.from([0xc3, 0x28])],
    ['UTF-16', Buffer.from([0xff, 0xfe, 0x41, 0x00])],
    ['U+0000', Buffer.from('a\0b')],
  ])('lehnt %s ab', (_name, inhalt) => {
    expect(grundVon(mitVorlagen([['a.md']], { 'a.md': inhalt }))).toMatch(/a\.md/);
  });

  it('kommt aus dem Archiv mit denselben Bytes an', async () => {
    const paket = mitVorlagen([['n8n/ablauf.n8n.json']], { 'n8n/ablauf.n8n.json': INHALT });
    const geholt = await paketHolen(paket.quelle, paket.version, githubNachbauen([paket]));
    const ergebnis = paketPruefen(geholt, UMGEBUNG);

    expect(ergebnis.ok && Buffer.from(ergebnis.vorlagen.get('n8n/ablauf.n8n.json') ?? '')).toEqual(INHALT);
  });
});

describe.skipIf(!testDatenbankUrl)('Vorlagen einer Installation (echte Datenbank)', () => {
  let e: Einrichtung;

  beforeAll(async () => {
    e = await einrichtungAnlegen(testDatenbankUrl ?? '');
    await e.einrichten();
  });
  beforeEach(async () => {
    await registryLeeren(e.pool);
    await e.schemaEntfernen();
    await e.pool.query('DELETE FROM cockpit.modul_vorlage');
  });
  afterAll(async () => {
    await registryLeeren(e.pool);
    await e.pool.query('DELETE FROM cockpit.modul_vorlage');
    await e.abbauen();
  });

  const paket = (): Paket => mitVorlagen([['n8n/ablauf.n8n.json']], { 'n8n/ablauf.n8n.json': INHALT, 'andere.md': Buffer.from('x') }, e.schema);
  const installieren = async (p: Paket) => modulInstallieren(e.zugaenge, p, await antragAnlegen(e.pool, p));

  it('legt die genannten Vorlagen bytegenau ab, nur einmal je Inhalt', async () => {
    const p = paket();
    expect(await installieren(p)).toEqual({ ok: true });

    expect(await vorlagenPfade(e.pool, p.inhaltSumme)).toEqual(new Set(['n8n/ablauf.n8n.json']));
    expect(Buffer.from((await vorlageLesen(e.pool, p.inhaltSumme, 'n8n/ablauf.n8n.json')) ?? '')).toEqual(INHALT);
    expect(await installieren(p)).toEqual({ ok: true });
  });

  it('trägt sie beim erneuten Installieren desselben Inhalts nach', async () => {
    const p = paket();
    await installieren(p);
    await e.pool.query('DELETE FROM cockpit.modul_vorlage');
    expect(await installieren(p)).toEqual({ ok: true });

    expect((await vorlagenPfade(e.pool, p.inhaltSumme)).size).toBe(1);
  });

  it('installiert ein Paket ohne die genannte Vorlage nicht', async () => {
    const p = mitVorlagen([['fehlt.md']], {}, e.schema);
    expect(await installieren(p)).toMatchObject({ ok: false, grund: expect.stringContaining('fehlt.md') as string });

    expect((await e.pool.query(`SELECT 1 FROM cockpit.modul WHERE inhalt_summe = $1`, [p.inhaltSumme])).rowCount).toBe(0);
    expect((await vorlagenPfade(e.pool, p.inhaltSumme)).size).toBe(0);
  });
});
