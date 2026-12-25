/**
 * Das Modulverzeichnis (COPI-261, `COCKPIT_MODULVERZEICHNIS`): das Volume, in das nur der Installer schreibt und aus dem das Cockpit
 * Modulcode lädt.
 *
 *   stand.json                    welche Pakete gelten; jedes Umschalten bekommt eine neue `nummer`
 *   zugaenge.json                 je Modul Rolle und Passwort seines Codes, nur für den eigenen Benutzer lesbar
 *   <kennung>/<inhaltSumme>/…     der entpackte Inhalt eines Pakets
 *
 * Beide Dateien werden als neue Datei geschrieben und umbenannt: wer liest, sieht nie eine halbe. Meldungen nennen nie den Inhalt.
 */
import { randomUUID } from 'node:crypto';
import { lstat, open, readdir, readFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { summeBilden } from './signatur.js';

const STAND_DATEI = 'stand.json';
const ZUGAENGE_DATEI = 'zugaenge.json';

/** Wie im Manifest; Kennung und Summe werden zu einem Pfad. */
const KENNUNG = /^[a-z0-9][a-z0-9-]{0,62}$/;
export const SUMME = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export interface CodeEintrag {
  readonly kennung: string;
  readonly version: string;
  readonly inhaltSumme: string;
  /** Warum der Installer den Code nicht ablegen konnte; das Cockpit lädt ihn dann nicht und meldet diesen Grund. */
  readonly grund?: string;
  /** Die Nummer des Stands, unter dem die Datenbank die Anmeldung zuletzt ablehnte und der Installer deshalb ein neues Passwort vergab. */
  readonly zugangErneuertNach?: string;
}

export interface CodeStand {
  /** Eine UUID je Umschalten; leer, solange es keinen Stand gibt. */
  readonly nummer: string;
  readonly module: readonly CodeEintrag[];
}

export const LEERER_STAND: CodeStand = { nummer: '', module: [] };

export interface CodeZugang {
  readonly rolle: string;
  readonly passwort: string;
}

type Melden = (text: string) => void;

function istObjekt(wert: unknown): wert is Record<string, unknown> {
  return typeof wert === 'object' && wert !== null && !Array.isArray(wert);
}

function fehlerCode(fehler: unknown): string | undefined {
  return (fehler as NodeJS.ErrnoException).code;
}

/** `undefined` ohne Datei. Eine unlesbare wird gemeldet, ohne den Text der Ausnahme: `JSON.parse` zitiert darin den Inhalt. */
async function jsonLesen(ordner: string, name: string, melden: Melden): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path.join(ordner, name), 'utf8')) as unknown;
  } catch (fehler) {
    const code = fehlerCode(fehler);
    if (code !== 'ENOENT') {
      melden(`${name} ist nicht lesbar (${code ?? 'kein gültiges JSON'}).`);
    }
    return undefined;
  }
}

async function jsonSchreiben(ordner: string, name: string, daten: unknown): Promise<void> {
  const neu = path.join(ordner, `${name}.${randomUUID()}.neu`);
  try {
    const datei = await open(neu, 'wx', 0o600);
    try {
      await datei.writeFile(`${JSON.stringify(daten, null, 2)}\n`);
      await datei.sync();
    } finally {
      await datei.close();
    }
    await rename(neu, path.join(ordner, name));
  } catch (fehler) {
    await rm(neu, { force: true });
    throw fehler;
  }
}

function eintragLesen(roh: unknown): CodeEintrag | undefined {
  if (!istObjekt(roh)) {
    return undefined;
  }
  const { kennung, version, inhaltSumme, grund, zugangErneuertNach } = roh;
  const gueltig = typeof kennung === 'string' && KENNUNG.test(kennung) && typeof version === 'string' && typeof inhaltSumme === 'string' && SUMME.test(inhaltSumme);
  const text = (wert: unknown): wert is string | undefined => wert === undefined || typeof wert === 'string';
  if (!gueltig || !text(grund) || !text(zugangErneuertNach)) {
    return undefined;
  }
  return { kennung, version, inhaltSumme, ...(grund === undefined ? {} : { grund }), ...(zugangErneuertNach === undefined ? {} : { zugangErneuertNach }) };
}

/** Ob Kennung und Prüfsumme die Form haben, aus der ein Pfad werden darf; alles andere nimmt `stand.json` nicht auf. */
export function eintragGueltig(eintrag: CodeEintrag): boolean {
  return eintragLesen(eintrag) !== undefined;
}

/** Der geltende Stand. Ohne Datei oder mit einer unlesbaren ist er leer; ein ungültiger Eintrag bleibt weg. `melden` sagt, was nicht stimmt. */
export async function standLesen(ordner: string, melden: Melden = () => undefined): Promise<CodeStand> {
  const daten = await jsonLesen(ordner, STAND_DATEI, melden);
  if (daten === undefined) {
    return LEERER_STAND;
  }
  if (!istObjekt(daten) || typeof daten.nummer !== 'string' || !UUID.test(daten.nummer) || !Array.isArray(daten.module)) {
    melden(`${STAND_DATEI} hat nicht die erwartete Form.`);
    return LEERER_STAND;
  }
  const module: CodeEintrag[] = [];
  for (const [stelle, roh] of (daten.module as unknown[]).entries()) {
    const eintrag = eintragLesen(roh);
    if (eintrag === undefined || module.some(({ kennung }) => kennung === eintrag.kennung)) {
      melden(`${STAND_DATEI}: Eintrag ${String(stelle + 1)} ist ungültig oder doppelt und bleibt weg.`);
      continue;
    }
    module.push(eintrag);
  }
  return { nummer: daten.nummer, module };
}

export function standSchreiben(ordner: string, stand: CodeStand): Promise<void> {
  return jsonSchreiben(ordner, STAND_DATEI, stand);
}

/** Die Zugänge nach Kennung; was fehlt oder unlesbar ist, fehlt auch hier. `melden` sagt, warum die ganze Datei nichts nützt. */
export async function zugaengeLesen(ordner: string, melden: Melden = () => undefined): Promise<ReadonlyMap<string, CodeZugang>> {
  const daten = await jsonLesen(ordner, ZUGAENGE_DATEI, melden);
  if (daten !== undefined && !istObjekt(daten)) {
    melden(`${ZUGAENGE_DATEI} hat nicht die erwartete Form.`);
  }
  const zugaenge = new Map<string, CodeZugang>();
  for (const [kennung, zugang] of istObjekt(daten) ? Object.entries(daten) : []) {
    if (istObjekt(zugang) && typeof zugang.rolle === 'string' && typeof zugang.passwort === 'string') {
      zugaenge.set(kennung, { rolle: zugang.rolle, passwort: zugang.passwort });
    }
  }
  return zugaenge;
}

export function zugaengeSchreiben(ordner: string, zugaenge: ReadonlyMap<string, CodeZugang>): Promise<void> {
  return jsonSchreiben(ordner, ZUGAENGE_DATEI, Object.fromEntries(zugaenge));
}

export type OrdnerErgebnis =
  | { readonly ok: true; readonly ordner: string; readonly dateien: ReadonlyMap<string, Uint8Array> }
  | { readonly ok: false; readonly grund: string };

async function istOrdner(pfad: string): Promise<boolean> {
  try {
    return (await lstat(pfad)).isDirectory();
  } catch (fehler) {
    if (fehlerCode(fehler) === 'ENOENT') {
      return false;
    }
    throw fehler;
  }
}

/** Sammelt alle Dateien unter `ordner`; gibt den Pfad zurück, der weder Datei noch Ordner ist. */
async function sammeln(ordner: string, vorsatz: string, dateien: Map<string, Uint8Array>): Promise<string | undefined> {
  for (const eintrag of await readdir(path.join(ordner, vorsatz), { withFileTypes: true })) {
    const pfad = `${vorsatz}${eintrag.name}`;
    if (eintrag.isDirectory()) {
      const fremd = await sammeln(ordner, `${pfad}/`, dateien);
      if (fremd !== undefined) {
        return fremd;
      }
    } else if (eintrag.isFile()) {
      dateien.set(pfad, await readFile(path.join(ordner, pfad)));
    } else {
      return pfad;
    }
  }
  return undefined;
}

/** Der Inhalt eines Pakets im Verzeichnis, wenn er genau der ist, den die Summe des Eintrags nennt. */
export async function ordnerLesen(verzeichnis: string, eintrag: CodeEintrag): Promise<OrdnerErgebnis> {
  if (!eintragGueltig(eintrag)) {
    return { ok: false, grund: 'Der Eintrag nennt keine gültige Kennung oder Prüfsumme.' };
  }
  const oben = path.join(verzeichnis, eintrag.kennung);
  const ordner = path.join(oben, eintrag.inhaltSumme);
  try {
    if (!(await istOrdner(oben)) || !(await istOrdner(ordner))) {
      return { ok: false, grund: 'Der Ordner des Pakets fehlt im Modulverzeichnis.' };
    }
    const dateien = new Map<string, Uint8Array>();
    const fremd = await sammeln(ordner, '', dateien);
    if (fremd !== undefined) {
      return { ok: false, grund: `Der Ordner des Pakets enthält etwas anderes als Dateien und Ordner: ${fremd}.` };
    }
    return summeBilden(dateien) === eintrag.inhaltSumme
      ? { ok: true, ordner, dateien }
      : { ok: false, grund: 'Der Inhalt des Ordners passt nicht zur Prüfsumme des Pakets.' };
  } catch (fehler) {
    return { ok: false, grund: `Der Ordner des Pakets ist nicht lesbar (${fehlerCode(fehler) ?? 'unbekannt'}).` };
  }
}

export async function ordnerPruefen(verzeichnis: string, eintrag: CodeEintrag): Promise<boolean> {
  return (await ordnerLesen(verzeichnis, eintrag)).ok;
}
