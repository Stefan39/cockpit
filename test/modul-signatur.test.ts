/** Die Signatur eines Moduls (COPI-261) und `modul-signieren`. Schlüssel entstehen im Test, ein echtes Repo im Temp-Ordner. */
import { execFileSync } from 'node:child_process';
import { createHash, createPrivateKey } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { gzipSync } from 'node:zlib';
import { stringify } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { befehlLesen, cliAusfuehren, type CliUmgebung } from '../src/cli/befehle.js';
import { passphraseVomTerminal } from '../src/cli/modul-signieren.js';
import { paketHolen, type Paket } from '../src/installer/paket.js';
import { HERAUSGEBER_SCHLUESSEL, SIGNATUR_DATEI, signaturPruefenModul, summeOhneSignatur } from '../src/module/code/signatur.js';
import { manifestAusText, type ModulManifest } from '../src/module/manifest/schema.js';
import { codePaket, schluesselPaar, unterschreiben } from './modul-code-hilfen.js';

const paar = schluesselPaar();
const anderes = schluesselPaar();

function manifestVon(paket: Paket): ModulManifest {
  const ergebnis = manifestAusText(paket.dateien.get('cockpit-modul.yaml') ?? '');
  if (!ergebnis.ok) {
    throw new Error(ergebnis.grund);
  }
  return ergebnis.manifest;
}

function mitDateien(paket: Paket, aendern: (roh: Map<string, Uint8Array>) => void): Paket {
  const roh = new Map(paket.roh);
  aendern(roh);
  return { ...paket, roh, pfade: [...roh.keys()] };
}

describe('signaturPruefenModul', () => {
  const paket = unterschreiben(codePaket(), paar.privat);
  const manifest = manifestVon(paket);
  const pruefen = (p: Paket, m = manifest): string => signaturPruefenModul(p, m, [paar.oeffentlich]);

  it('erkennt die gültige Signatur, auch mit einem von mehreren Schlüsseln', () => {
    expect(pruefen(paket)).toBe('gueltig');
    expect(signaturPruefenModul(paket, manifest, [anderes.oeffentlich, paar.oeffentlich])).toBe('gueltig');
  });

  it('meldet „keine“ ohne Datei', () => {
    expect(pruefen(codePaket())).toBe('keine');
  });

  it('meldet „ungueltig“ für einen fremden Schlüssel und ohne hinterlegten Schlüssel', () => {
    expect(signaturPruefenModul(paket, manifest, [anderes.oeffentlich])).toBe('ungueltig');
    expect(HERAUSGEBER_SCHLUESSEL).toEqual([]);
    expect(signaturPruefenModul(paket, manifest)).toBe('ungueltig');
  });

  it.each<[string, (roh: Map<string, Uint8Array>) => void]>([
    ['ein geändertes Byte', (roh) => roh.set('code/index.mjs', Buffer.from('export default {} \n'))],
    ['eine umbenannte Datei', (roh) => {
      roh.set('code/stil2.css', roh.get('code/stil.css') ?? Buffer.alloc(0));
      roh.delete('code/stil.css');
    }],
    ['kein Base64', (roh) => roh.set(SIGNATUR_DATEI, Buffer.from('unsinn'))],
  ])('meldet „ungueltig“ für %s', (_fall, aendern) => {
    expect(pruefen(mitDateien(paket, aendern))).toBe('ungueltig');
  });

  it.each([{ version: '1.0.1' }, { kennung: 'anderes' }])('meldet „ungueltig“ für %j', (abweichung) => {
    expect(pruefen(paket, { ...manifest, ...abweichung })).toBe('ungueltig');
  });

  it('bildet die Summe über Pfade und Inhalte ohne die Signaturdatei', () => {
    const sha = (text: string): string => createHash('sha256').update(text).digest('hex');
    const dateien = new Map([['b', Buffer.from('2')], [SIGNATUR_DATEI, Buffer.from('x')], ['a', Buffer.from('1')]]);

    expect(summeOhneSignatur(dateien)).toBe(sha(`a\0${sha('1')}\nb\0${sha('2')}\n`));
  });
});

describe('modul-signieren', () => {
  const PASSPHRASE = 'nur-im-test-erzeugt';
  let ordner: string;
  let repo: string;
  let schluessel: string;

  async function laufen(argumente: string[], antworten: string[] = [PASSPHRASE, PASSPHRASE]): Promise<{ code: number; stdout: string; stderr: string }> {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const rest = [...antworten];
    const umgebung = {
      ausgabe: (zeile: string) => stdout.push(zeile),
      fehlerausgabe: (zeile: string) => stderr.push(zeile),
      passphraseLesen: () => Promise.resolve(rest.shift() ?? ''),
    } as unknown as CliUmgebung;
    const code = await cliAusfuehren(argumente, umgebung);
    return { code, stdout: stdout.join('\n'), stderr: stderr.join('\n') };
  }

  const git = (...argumente: string[]): Buffer => execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgsign=false', ...argumente]);

  const committen = (): void => {
    git('add', '-A');
    git('commit', '-q', '-m', 'stand');
  };

  beforeAll(() => {
    ordner = mkdtempSync(join(tmpdir(), 'modul-signieren-'));
    repo = join(ordner, 'repo');
    schluessel = join(ordner, 'herausgeber.pem');
    mkdirSync(join(repo, 'code'), { recursive: true });
    const manifest = manifestVon(codePaket());
    writeFileSync(join(repo, 'cockpit-modul.yaml'), stringify({ ...manifest, ansicht: undefined }));
    writeFileSync(join(repo, 'code/index.mjs'), 'export default {};\n');
    git('init', '-q');
    committen();
  });

  afterAll(() => rmSync(ordner, { recursive: true, force: true }));

  it('liest die beiden Aufrufe und weist halbe ab', () => {
    expect(befehlLesen(['modul-signieren', 'schluessel', 'k.pem'])).toEqual({ befehl: 'modul-signieren-schluessel', datei: 'k.pem' });
    expect(befehlLesen(['modul-signieren', 'ordner', '--schluessel', 'k.pem'])).toEqual({ befehl: 'modul-signieren', ordner: 'ordner', schluessel: 'k.pem' });
    for (const falsch of [['modul-signieren'], ['modul-signieren', 'ordner'], ['modul-signieren', 'schluessel'], ['modul-signieren', 'a', 'b', '--schluessel', 'k'], ['erststart', '--schluessel', 'k']]) {
      expect(befehlLesen(falsch)).toHaveProperty('fehler');
    }
  });

  it('erzeugt ein Paar mit Passphrase, ohne Schlüssel oder Passphrase auszugeben, und überschreibt nichts', async () => {
    expect(await laufen(['modul-signieren', 'schluessel', schluessel], [PASSPHRASE, 'vertippt'])).toMatchObject({ code: 1, stdout: '' });
    expect(await laufen(['modul-signieren', 'schluessel', schluessel], ['', ''])).toMatchObject({ code: 1, stdout: '' });
    expect(() => statSync(schluessel)).toThrow();

    const ergebnis = await laufen(['modul-signieren', 'schluessel', schluessel]);

    expect(ergebnis).toMatchObject({ code: 0, stderr: '' });
    expect(ergebnis.stdout).not.toContain(PASSPHRASE);
    expect(ergebnis.stdout).not.toContain('KEY');
    const privat = readFileSync(schluessel, 'utf8');
    expect(privat).toContain('BEGIN ENCRYPTED PRIVATE KEY');
    expect(statSync(schluessel).mode & 0o777).toBe(0o600);
    expect(createPrivateKey({ key: privat, passphrase: PASSPHRASE }).asymmetricKeyType).toBe('ed25519');
    expect(readFileSync(`${schluessel}.pub`, 'utf8')).toContain('BEGIN PUBLIC KEY');

    expect(await laufen(['modul-signieren', 'schluessel', schluessel])).toMatchObject({ code: 1, stdout: '' });
    expect(readFileSync(schluessel, 'utf8')).toBe(privat);
  });

  it('unterschreibt den Inhalt von HEAD so, wie der Installer das geholte Paket prüft, auch ein zweites Mal', async () => {
    const aufruf = ['modul-signieren', repo, '--schluessel', schluessel];
    expect(await laufen(aufruf)).toMatchObject({ code: 0, stderr: '' });
    expect(await laufen(aufruf)).toMatchObject({ code: 0, stderr: '' });
    committen();

    const archiv = gzipSync(git('archive', '--format=tar', '--prefix=repo-abc/', 'HEAD'));
    const holen: typeof fetch = (eingabe) =>
      Promise.resolve(String(eingabe).includes('codeload') ? new Response(new Uint8Array(archiv)) : Response.json({ object: { type: 'commit', sha: 'a'.repeat(40) } }));
    const paket = await paketHolen({ besitzer: 'beispiel', repo: 'modul', fremd: true }, '1.0.0', holen);

    expect(paket.roh.has(SIGNATUR_DATEI)).toBe(true);
    expect(signaturPruefenModul(paket, manifestVon(paket), [readFileSync(`${schluessel}.pub`, 'utf8')])).toBe('gueltig');
  });

  it('weigert sich bei uncommitteten Änderungen, in einem Unterordner und bei falscher Passphrase', async () => {
    const aufruf = ['modul-signieren', repo, '--schluessel', schluessel];
    expect(await laufen(['modul-signieren', join(repo, 'code'), '--schluessel', schluessel])).toMatchObject({ code: 1, stdout: '', stderr: expect.stringContaining('Wurzel') as string });
    const falsch = await laufen(aufruf, ['falsche-passphrase']);
    expect(falsch).toMatchObject({ code: 1, stdout: '', stderr: expect.stringContaining('Passphrase') as string });
    expect(falsch.stderr).not.toContain('falsche-passphrase');

    writeFileSync(join(repo, 'neu.txt'), 'neu');
    expect(await laufen(aufruf)).toMatchObject({ code: 1, stdout: '', stderr: expect.stringContaining('nicht committete') as string });
    rmSync(join(repo, 'neu.txt'));
  });

  it('liest die Passphrase vom Terminal, ohne sie anzuzeigen', async () => {
    const ein = Object.assign(new PassThrough(), { isTTY: true, setRawMode: () => undefined });
    const aus = new PassThrough();
    const gesehen: Buffer[] = [];
    aus.on('data', (teil: Buffer) => gesehen.push(teil));

    const gelesen = passphraseVomTerminal('Passphrase: ', ein, aus);
    ein.write('streng-geheim\r');

    expect(await gelesen).toBe('streng-geheim');
    expect(Buffer.concat(gesehen).toString()).toBe('Passphrase: \n');
  });

  it('liest ohne Terminal keine Passphrase', async () => {
    await expect(passphraseVomTerminal('Passphrase: ', new PassThrough(), new PassThrough())).rejects.toThrowError(/Terminal/);
  });
});
