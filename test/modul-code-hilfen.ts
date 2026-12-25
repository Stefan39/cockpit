/** Werkzeug für die Tests der Module mit Code (COPI-261): Pakete mit `code` und Schlüssel, die erst im Test entstehen. */
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type pg from 'pg';
import { stringify } from 'yaml';
import { inTransaktion } from '../src/datenbank/transaktion.js';
import type { Paket } from '../src/installer/paket.js';
import { SIGNATUR_DATEI, summeBilden, summeOhneSignatur } from '../src/module/code/signatur.js';
import type { CodeEintrag } from '../src/module/code/verzeichnis.js';
import { manifestPruefen, type ModulManifest } from '../src/module/manifest/schema.js';
import { modulEintragen, modulPruefen } from '../src/module/modul-speicher.js';
import { COMMIT, KENNUNG, paketBauen, type PaketWunsch } from './installer-hilfen.js';
import { archivBauen } from './tar-hilfen.js';

export const CODE_KENNUNG = 'codemodul';

export const CODE = { api: 1, einstieg: 'code/index.mjs', ansichten: 'code/ansichten', stil: 'code/stil.css' };

const DATEIEN = {
  'code/index.mjs': 'export default {};\n',
  'code/ansichten/liste.eta': '<p>Liste</p>\n',
  'code/stil.css': 'p { margin: 0; }\n',
};

export function schluesselPaar(): { readonly privat: string; readonly oeffentlich: string } {
  const paar = generateKeyPairSync('ed25519', { publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
  return { privat: paar.privateKey, oeffentlich: paar.publicKey };
}

export interface CodeWunsch extends PaketWunsch {
  readonly quelle?: Paket['quelle'];
  readonly ohne?: string;
  readonly schema?: string;
}

export function codePaket({ quelle, ohne, schema = 'codemodul', ...wunsch }: CodeWunsch = {}): Paket {
  const vorlagen = Object.fromEntries(Object.entries(DATEIEN).filter(([pfad]) => pfad !== ohne).map(([pfad, text]) => [pfad, Buffer.from(text)]));
  const adresse = quelle === undefined ? {} : { quelle: `https://github.com/${quelle.besitzer}/${quelle.repo}` };
  const paket = paketBauen(schema, { ...wunsch, vorlagen, manifest: { code: CODE, ...adresse, ...wunsch.manifest } });
  return quelle === undefined ? paket : { ...paket, quelle };
}

/** Ein Paket mit Code, aber ohne `ansicht`: kein Schema, keine Migration, keine View. `kennung` ist die der Installer-Tests. */
export function paketOhneAnsicht({ version = '1.0.0', rollen = ['betriebs_admin'], manifest: zusatz = {}, dateien = {} }: OhneAnsichtWunsch = {}): Paket {
  const manifest = {
    manifest: 1,
    kennung: KENNUNG,
    name: 'Installermodul',
    version,
    lizenz: 'Apache-2.0',
    herausgeber: 'Beispiel',
    quelle: 'https://github.com/beispiel/modul',
    kern: '>=2.0.0',
    gruppe: { kennung: 'module', name: 'Module' },
    menue: [],
    widgets: [],
    einstellungen: [],
    rechte: [],
    agenten: [],
    ereignisse: [],
    code: { ...CODE, rollen },
    ...zusatz,
  };
  // Anders als `DATEIEN` mit einem Einstieg, den das Cockpit auch lädt.
  const texte = { 'cockpit-modul.yaml': stringify(manifest), ...DATEIEN, 'code/index.mjs': "export default { routen: [{ methode: 'GET', pfad: '/', bearbeiten: () => ({ art: 'nicht-gefunden' }) }] };\n", ...dateien };
  const roh = new Map(Object.entries(texte).map(([pfad, text]) => [pfad, Buffer.from(text)] as const));
  return {
    quelle: { art: 'github', host: 'github.com', besitzer: 'beispiel', repo: 'modul', fremd: true },
    version,
    commit: COMMIT,
    inhaltSumme: createHash('sha256').update(JSON.stringify([...roh])).digest('hex'),
    dateien: new Map(Object.entries(texte)),
    roh,
    pfade: [...roh.keys()],
    archiv: archivBauen(roh),
  };
}

export interface OhneAnsichtWunsch {
  readonly version?: string;
  readonly rollen?: readonly string[];
  readonly manifest?: Readonly<Record<string, unknown>>;
  readonly dateien?: Readonly<Record<string, string>>;
}

function mitInhalt(paket: Paket, roh: ReadonlyMap<string, Uint8Array>): Paket {
  return { ...paket, roh, pfade: [...roh.keys()], archiv: archivBauen(roh) };
}

/** Legt `cockpit-modul.sig` in das Paket, wie `modul-signieren` sie erzeugt. */
export function unterschreiben(paket: Paket, privat: string, text = `cockpit-modul\n${KENNUNG}\n${paket.version}\n${summeOhneSignatur(paket.roh)}`): Paket {
  const inhalt = Buffer.from(`${sign(null, Buffer.from(text), privat).toString('base64')}\n`);
  const roh = new Map([...paket.roh, [SIGNATUR_DATEI, inhalt]]);
  return mitInhalt(paket, roh);
}

/** Dasselbe Paket mit diesen Dateien statt oder neben den eigenen. */
export function mitDateien(paket: Paket, dateien: Readonly<Record<string, string>>): Paket {
  const roh = new Map([...paket.roh, ...Object.entries(dateien).map(([pfad, text]) => [pfad, Buffer.from(text)] as const)]);
  return mitInhalt(paket, roh);
}

/** Legt das Paket in das Modulverzeichnis, wie es der Installer tut, und nennt den Eintrag für `stand.json`. */
export function paketAblegen(verzeichnis: string, paket: Paket, kennung = KENNUNG): CodeEintrag {
  const inhaltSumme = summeBilden(paket.roh);
  for (const [pfad, inhalt] of paket.roh) {
    const datei = path.join(verzeichnis, kennung, inhaltSumme, pfad);
    mkdirSync(path.dirname(datei), { recursive: true });
    writeFileSync(datei, inhalt);
  }
  return { kennung, version: paket.version, inhaltSumme };
}

/** Ein geprüftes Manifest eines Moduls mit Code, mit zwei Rechten, Einstellungen und Ereignis. */
export function codeManifest(zusatz: Readonly<Record<string, unknown>> = {}): ModulManifest {
  const geprueft = manifestPruefen({
    manifest: 1,
    kennung: CODE_KENNUNG,
    name: 'Codemodul',
    version: '1.0.0',
    lizenz: 'Apache-2.0',
    herausgeber: 'Beispiel',
    kern: '>=2.0.0',
    gruppe: { kennung: 'module', name: 'Module' },
    menue: [],
    widgets: [],
    einstellungen: [
      { kennung: 'adresse', label: 'Adresse', typ: 'url' },
      { kennung: 'anzahl', label: 'Anzahl', typ: 'zahl', standard: 5 },
      { kennung: 'schluessel', label: 'Schlüssel', typ: 'secret' },
    ],
    rechte: [
      { kennung: 'pflegen', name: 'Pflegen', beschreibung: 'Zeilen pflegen.' },
      { kennung: 'sehen', name: 'Sehen', beschreibung: 'Zeilen sehen.' },
    ],
    agenten: [],
    ereignisse: [{ kennung: 'neu', name: 'Neue Zeile', schwere: 'info' }],
    ansicht: {
      kennung: CODE_KENNUNG,
      menuename: 'Codemodul',
      ansicht: 'liste-detail',
      view: 'v_modul_liste',
      spalten: [{ name: 'titel', label: 'Titel' }],
      rollen: ['betriebs_admin', 'betrieb_mitarbeiter'],
      eingriffe: [],
    },
    code: CODE,
    ...zusatz,
  });
  if (!geprueft.ok) {
    throw new Error(geprueft.grund);
  }
  return geprueft.manifest;
}

/** Trägt das Modul als installiertes Paket mit dieser Inhaltssumme in die Registry ein. */
export async function codeModulEintragen(pool: pg.Pool, manifest: ModulManifest, summe: string, viewSchema: string | null = 'codemodul', herkunft?: string): Promise<void> {
  const geprueft = modulPruefen({ rohtext: stringify(manifest), manifest });
  if (!geprueft.ok) {
    throw new Error(geprueft.grund);
  }
  await inTransaktion(pool, async (client) => modulEintragen(client, geprueft.modul, { akteur: 'konsole', herkunft, paket: { version: manifest.version, inhaltSumme: summe, viewSchema } }));
}

const ordnerListe: string[] = [];

/** Entfernt die Ordner, die `codeOrdner` in diesem Lauf angelegt hat. */
export function codeOrdnerEntfernen(): void {
  for (const ordner of ordnerListe.splice(0)) {
    rmSync(ordner, { recursive: true, force: true });
  }
}

/** Ein leerer Ordner, den `codeOrdnerEntfernen` wieder entfernt. */
export function leererOrdner(): string {
  const ordner = mkdtempSync(path.join(tmpdir(), 'codemodul-'));
  ordnerListe.push(ordner);
  return ordner;
}

/** Ein Ordner wie ein entpacktes Modul: `code/ansichten/<name>.eta` und `code/stil.css`. */
export function codeOrdner(ansichten: Readonly<Record<string, string>>): string {
  const ordner = leererOrdner();
  mkdirSync(path.join(ordner, 'code', 'ansichten'), { recursive: true });
  for (const [name, inhalt] of Object.entries(ansichten)) {
    writeFileSync(path.join(ordner, 'code', 'ansichten', `${name}.eta`), inhalt);
  }
  writeFileSync(path.join(ordner, 'code', 'stil.css'), DATEIEN['code/stil.css']);
  return ordner;
}

/** Die versteckten Felder des ersten Formulars, dessen `action` so lautet. */
export function formularFelder(html: string, action: string): Record<string, string> {
  const inhalt = html.split(`action="${action}"`)[1]?.split('</form>')[0];
  if (inhalt === undefined) {
    throw new Error(`Kein Formular ${action}`);
  }
  return Object.fromEntries([...inhalt.matchAll(/<input type="hidden" name="([a-z_]+)" value="([^"]*)">/g)].map((treffer) => [treffer[1] ?? '', treffer[2] ?? '']));
}
