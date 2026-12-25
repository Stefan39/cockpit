/**
 * `modul-signieren` (COPI-261): läuft beim Herausgeber eines Moduls, nie auf einer Instanz nötig. Passphrase und privater
 * Schlüssel stehen weder in der Ausgabe noch in einer Meldung.
 */
import { execFileSync } from 'node:child_process';
import { createPrivateKey, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { archivLesen, MANIFEST_DATEI } from '../installer/paket.js';
import { SIGNATUR_DATEI, signaturText } from '../module/code/signatur.js';
import { manifestAusText } from '../module/manifest/schema.js';

export type PassphraseLesen = (frage: string) => Promise<string>;

/** Fragt am Terminal ohne Echo; die Frage geht nach `aus`, die Eingabe nirgendwohin. */
export async function passphraseVomTerminal(
  frage: string,
  ein: NodeJS.ReadableStream & { readonly isTTY?: boolean } = process.stdin,
  aus: NodeJS.WritableStream = process.stderr,
): Promise<string> {
  if (ein.isTTY !== true) {
    throw new Error('Die Passphrase wird nur am Terminal abgefragt.');
  }
  const stumm = new Writable({ write: (_teil, _kodierung, fertig) => fertig() });
  const zeile = createInterface({ input: ein, output: stumm, terminal: true });
  const abbruch = new AbortController();
  zeile.once('SIGINT', () => abbruch.abort());
  aus.write(frage);
  try {
    return await zeile.question('', { signal: abbruch.signal });
  } finally {
    zeile.close();
    aus.write('\n');
  }
}

/** Legt `datei` (privat, AES-256 mit Passphrase, 0600) und `datei.pub` an und überschreibt nie. */
export async function schluesselErzeugen(datei: string, lesen: PassphraseLesen): Promise<void> {
  const oeffentlich = `${datei}.pub`;
  if (existsSync(datei) || existsSync(oeffentlich)) {
    throw new Error(`${datei} oder ${oeffentlich} gibt es schon; überschrieben wird nichts.`);
  }
  const passphrase = await lesen('Passphrase für den neuen Schlüssel: ');
  if (passphrase === '') {
    throw new Error('Die Passphrase darf nicht leer sein.');
  }
  if ((await lesen('Passphrase wiederholen: ')) !== passphrase) {
    throw new Error('Die beiden Eingaben der Passphrase sind verschieden.');
  }
  const paar = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase },
  });
  writeFileSync(datei, paar.privateKey, { flag: 'wx', mode: 0o600 });
  writeFileSync(oeffentlich, paar.publicKey, { flag: 'wx' });
}

function git(ordner: string, ...argumente: string[]): Buffer {
  // Ohne Umwandlung der Zeilenenden: die Bytes müssen die sein, die GitHub ausliefert.
  return execFileSync('git', ['-C', ordner, '-c', 'core.autocrlf=false', '-c', 'core.eol=lf', '-c', 'core.attributesFile=/dev/null', ...argumente], {
    env: { ...process.env, GIT_ATTR_NOSYSTEM: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 64 * 1024 * 1024,
  });
}

/** Attribute, mit denen `git archive` andere Bytes liefern kann als GitHub. */
function attributePruefen(ordner: string): void {
  // Gilt nur auf diesem Rechner; `--git-path` findet die Datei auch aus einem Worktree.
  const lokal = resolve(ordner, git(ordner, 'rev-parse', '--git-path', 'info/attributes').toString().trim());
  if (existsSync(lokal) && readFileSync(lokal, 'utf8').trim() !== '') {
    throw new Error(`${lokal} hat Einträge, die GitHub nicht kennt. Leeren Sie die Datei zum Unterschreiben.`);
  }
  const dateien = git(ordner, 'ls-tree', '-r', '-z', '--name-only', 'HEAD').toString().split('\0');
  for (const datei of dateien.filter((pfad) => pfad.split('/').at(-1) === '.gitattributes')) {
    const zeilen = git(ordner, 'show', `HEAD:${datei}`).toString().split('\n');
    const attribute = zeilen.filter((zeile) => !zeile.trimStart().startsWith('#')).flatMap((zeile) => zeile.trim().split(/\s+/).slice(1));
    const verboten = attribute.find((attribut) => attribut === 'export-subst' || attribut.startsWith('filter='));
    if (verboten !== undefined) {
      throw new Error(`${datei} nutzt ${verboten}: damit kann GitHub andere Bytes ausliefern, als unterschrieben würden.`);
    }
  }
}

/** Die Dateien von `HEAD`, gelesen wie der Installer das Archiv liest. */
function standLesen(ordner: string): ReadonlyMap<string, Uint8Array> {
  if (git(ordner, 'rev-parse', '--show-prefix').toString().trim() !== '') {
    throw new Error('Der Ordner muss die Wurzel des Repos sein.');
  }
  if (git(ordner, 'status', '--porcelain', '--untracked-files=all', '--', '.', `:(exclude)${SIGNATUR_DATEI}`).length > 0) {
    throw new Error('Das Repo hat nicht committete Änderungen. Unterschrieben wird nur der Stand von HEAD.');
  }
  attributePruefen(ordner);
  return archivLesen(git(ordner, 'archive', '--format=tar', '--prefix=modul/', 'HEAD'));
}

function privatLesen(datei: string, passphrase: string): KeyObject {
  const inhalt = readFileSync(datei);
  let schluessel: KeyObject;
  try {
    schluessel = createPrivateKey({ key: inhalt, passphrase });
  } catch {
    throw new Error('Der Schlüssel lässt sich nicht lesen: falsche Passphrase oder keine Schlüsseldatei.');
  }
  if (schluessel.asymmetricKeyType !== 'ed25519') {
    throw new Error('Der Schlüssel ist kein Ed25519-Schlüssel (modul-signieren schluessel erzeugt einen).');
  }
  return schluessel;
}

/** Schreibt `cockpit-modul.sig` in den Ordner. */
export async function ordnerSignieren(ordner: string, schluesselDatei: string, lesen: PassphraseLesen): Promise<void> {
  const dateien = standLesen(ordner);
  const manifest = manifestAusText(Buffer.from(dateien.get(MANIFEST_DATEI) ?? '').toString('utf8'));
  if (!manifest.ok) {
    throw new Error(`${MANIFEST_DATEI}: ${manifest.grund}`);
  }
  const privat = privatLesen(schluesselDatei, await lesen('Passphrase: '));
  writeFileSync(join(ordner, SIGNATUR_DATEI), `${sign(null, signaturText(manifest.manifest, dateien), privat).toString('base64')}\n`);
}
