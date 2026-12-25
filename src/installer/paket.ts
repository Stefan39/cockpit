/**
 * Ein Modul-Paket holen und prüfen (COPI-261). Der Inhalt ist nicht vertrauenswürdig: alles bleibt im Speicher, nichts
 * wird auf die Platte entpackt, und jede Grenze greift schon beim Lesen.
 *
 * Geholt wird der Tag `v<version>`, aufgelöst zu einem Commit, und das Archiv genau dieses Commits, von GitHub (`github.ts`)
 * oder von der privaten Quelle (`forgejo.ts`). `inhaltSumme` steht für den Inhalt aller Dateien, nicht für die Bytes des Archivs.
 */
import { gunzipSync } from 'node:zlib';
import { Parser } from 'tar/core';
import { codeErlaubt, signaturPruefenModul, summeBilden, type SignaturErgebnis } from '../module/code/signatur.js';
import { genannteVorlagen, paketPfad } from '../module/modul-vorlagen.js';
import { istSemver, kernFehler, manifestAusText, type ModulManifest } from '../module/manifest/schema.js';
import { INSTALLER_ROLLE, LESER_ROLLE } from './rollen.js';
import { forgejoQuelle, type PrivaterZugang } from './forgejo.js';
import { githubQuelle } from './github.js';
import { abgelehnt, PaketFehler, type Netz, type PaketQuelle } from './netz.js';
import { istQuelle, type Quelle } from './quelle.js';

export { PaketFehler, type PaketFehlerArt, type PaketQuelle } from './netz.js';

const MB = 1024 * 1024;
export const ARCHIV_HOECHSTENS = 5 * MB;
const ENTPACKT_HOECHSTENS = 20 * MB;
const DATEIEN_HOECHSTENS = 1000;
const ZEIT_MS = 30_000;
/** Die Suche nach Versionen wartet kürzer als ein Paket: währenddessen beginnt keine Installation. */
const TAGS_ZEIT_MS = 10_000;

export const MANIFEST_DATEI = 'cockpit-modul.yaml';
/** Das Manifest wird geparst und geprüft; ein übergroßes soll den Installer nicht aufhalten. */
export const MANIFEST_HOECHSTENS = 256 * 1024;
const VORLAGE_HOECHSTENS = MB;
export const VIEW_ORDNER = 'sql/views/';
export const RECHTE_DATEI = 'sql/rechte.sql';
const SQL_DATEI = /^sql\/[^/]+$/;
const MIGRATION_DATEI = /^(\d{4})_[a-z0-9_]+\.sql$/;
/** `<schema>_modul` und `<schema>_agent` müssen in die 63 Zeichen von Postgres passen. */
export const SCHEMA_HOECHSTENS = 41;

export interface Paket {
  readonly quelle: Quelle;
  /** Die Version, deren Tag geholt wurde. */
  readonly version: string;
  readonly commit: string;
  readonly inhaltSumme: string;
  /** Nur was der Installer braucht: das Manifest und alle `*.sql`, als Text, Pfade ab der Wurzel des Repos. */
  readonly dateien: ReadonlyMap<string, string>;
  /** Der Inhalt jeder Datei; welche davon Vorlagen sind, sagt erst das geprüfte Manifest. */
  readonly roh: ReadonlyMap<string, Uint8Array>;
  /** Alle Dateien des Pakets, auch die ohne Text in `dateien`. */
  readonly pfade: readonly string[];
  /** Das gepackte Archiv, so wie geholt. */
  readonly archiv: Uint8Array;
}

/** Woher ein Paket dieser Quelle kommt; wirft `PaketFehler`, wenn zur privaten Quelle der Lizenzschlüssel fehlt. */
export function paketQuelle(quelle: Quelle, zugang?: PrivaterZugang): PaketQuelle {
  const zuGross = `Das Archiv ist größer als ${String(ARCHIV_HOECHSTENS / MB)} MB.`;
  if (quelle.art === 'github') {
    return githubQuelle(quelle, ARCHIV_HOECHSTENS, zuGross);
  }
  if (zugang?.host !== quelle.host) {
    throw abgelehnt('Für Module aus privaten Quellen fehlt der Lizenzschlüssel auf dem Server (COCKPIT_LIZENZSCHLUESSEL).');
  }
  return forgejoQuelle(quelle, zugang, ARCHIV_HOECHSTENS, zuGross);
}

/** Die Namen aller Tags, die mit `v` beginnen; wirft `PaketFehler`. Welche davon Versionen sind, sagt `neuesteVersion`. */
export async function tagsHolen(quelle: Quelle, holen: typeof fetch, zeitMs: number = TAGS_ZEIT_MS, zugang?: PrivaterZugang): Promise<string[]> {
  return paketQuelle(quelle, zugang).tags({ holen, signal: AbortSignal.timeout(zeitMs) });
}

function auspacken(gepackt: Uint8Array): Buffer {
  try {
    return gunzipSync(gepackt, { maxOutputLength: ENTPACKT_HOECHSTENS });
  } catch (fehler) {
    throw abgelehnt(
      (fehler as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE'
        ? `Das Paket ist entpackt größer als ${String(ENTPACKT_HOECHSTENS / MB)} MB.`
        : 'Das Archiv ist beschädigt.',
    );
  }
}

/** Sammelt die Dateien des Archivs: nur Dateien und Ordner, alle unter demselben obersten Ordner, der wegfällt. */
class Sammlung {
  readonly dateien = new Map<string, Buffer>();
  private ordner: string | undefined;
  private offen: { readonly pfad: string; readonly teile: Uint8Array[] } | undefined;

  eintrag(typ: string, pfad: string): void {
    const istOrdner = typ === 'Directory';
    if (!istOrdner && typ !== 'File' && typ !== 'OldFile') {
      throw abgelehnt(`Das Paket enthält „${pfad}“ (${typ}); erlaubt sind nur Dateien und Ordner.`);
    }
    const [oben, ...rest] = (istOrdner ? pfad.replace(/\/$/, '') : pfad).split('/');
    this.ordner ??= oben;
    const unsicher = pfad.includes('\\') || [oben, ...rest].some((teil) => teil === '' || teil === '.' || teil === '..');
    if (unsicher || oben !== this.ordner || (!istOrdner && rest.length === 0)) {
      throw abgelehnt(`Das Paket enthält den unzulässigen Pfad „${pfad}“.`);
    }
    if (!istOrdner) {
      this.dateiBeginnen(rest.join('/'));
    }
  }

  private dateiBeginnen(pfad: string): void {
    if (this.dateien.has(pfad)) {
      throw abgelehnt(`Das Paket enthält „${pfad}“ doppelt.`);
    }
    if (this.dateien.size >= DATEIEN_HOECHSTENS) {
      throw abgelehnt(`Das Paket hat mehr als ${String(DATEIEN_HOECHSTENS)} Dateien.`);
    }
    this.offen = { pfad, teile: [] };
  }

  inhalt(daten: Uint8Array): void {
    this.offen?.teile.push(daten);
  }

  ende(): void {
    if (this.offen !== undefined) {
      this.dateien.set(this.offen.pfad, Buffer.concat(this.offen.teile));
      this.offen = undefined;
    }
  }
}

export function archivLesen(tar: Buffer): ReadonlyMap<string, Buffer> {
  const sammlung = new Sammlung();
  const parser = new Parser({ strict: true });
  parser.push(tar);
  parser.end();
  try {
    for (let ereignis = parser.next(); ereignis !== undefined; ereignis = parser.next()) {
      if (ereignis.type === 'entry') {
        sammlung.eintrag(ereignis.entry.type, ereignis.entry.path);
      } else if (ereignis.type === 'body') {
        sammlung.inhalt(ereignis.data);
      } else if (ereignis.type === 'entryEnd') {
        sammlung.ende();
      }
    }
  } catch (fehler) {
    throw fehler instanceof PaketFehler ? fehler : abgelehnt('Das Archiv ist beschädigt.');
  }
  return sammlung.dateien;
}

/** Die Dateien eines gepackten Archivs, mit allen Grenzen; wirft `PaketFehler`. */
export function archivEntpacken(gepackt: Uint8Array): ReadonlyMap<string, Buffer> {
  return archivLesen(auspacken(gepackt));
}

function alsText(dateien: ReadonlyMap<string, Buffer>): ReadonlyMap<string, string> {
  const utf8 = new TextDecoder('utf-8', { fatal: true });
  const texte = new Map<string, string>();
  for (const [pfad, inhalt] of dateien) {
    if (pfad !== MANIFEST_DATEI && !pfad.endsWith('.sql')) {
      continue;
    }
    try {
      texte.set(pfad, utf8.decode(inhalt));
    } catch {
      throw abgelehnt(`${pfad} ist kein gültiges UTF-8.`);
    }
  }
  return texte;
}

/** Holt das Paket zum Tag `v<version>`; wirft `PaketFehler`. Die Zeitgrenze gilt für alle Anfragen zusammen. */
export async function paketHolen(quelle: Quelle, version: string, holen: typeof fetch, zugang?: PrivaterZugang): Promise<Paket> {
  if (!istSemver(version)) {
    throw abgelehnt('Die Version muss eine SemVer-Version wie „1.0.0“ sein.');
  }
  const netz: Netz = { holen, signal: AbortSignal.timeout(ZEIT_MS) };
  const herkunft = paketQuelle(quelle, zugang);
  const commit = await herkunft.commit(netz, `v${version}`);
  return paketAusArchiv(quelle, version, commit, await herkunft.archiv(netz, commit));
}

/** Das Paket zu einem Archiv, ob eben geholt oder aufgehoben; wirft `PaketFehler`. */
export function paketAusArchiv(quelle: Quelle, version: string, commit: string, archiv: Uint8Array): Paket {
  const dateien = archivEntpacken(archiv);
  return { quelle, version, commit, inhaltSumme: summeBilden(dateien), dateien: alsText(dateien), roh: dateien, pfade: [...dateien.keys()], archiv };
}

export interface Migration {
  readonly nummer: number;
  /** Pfad im Paket. */
  readonly datei: string;
  readonly sql: string;
}

export interface ViewDatei {
  readonly name: string;
  readonly sql: string;
}

export interface PruefUmgebung {
  readonly kernVersion: string;
  /** Schema → Kennung des Moduls, dem es gehört. */
  readonly belegteSchemata: ReadonlyMap<string, string>;
  /** Alle Rollen des Datenbankservers (`pg_roles`). */
  readonly rollen: ReadonlySet<string>;
  /** `COCKPIT_FREMDER_CODE`; ohne Angabe keines. */
  readonly fremderCode?: readonly string[];
  /** Die Kennungen der aktiven Module mit `code`; ohne Angabe keine. */
  readonly mitCodeInstalliert?: ReadonlySet<string>;
  /** Ohne Angabe `HERAUSGEBER_SCHLUESSEL`; nur für Tests. */
  readonly herausgeberSchluessel?: readonly string[];
}

export interface PaketInhalt {
  readonly manifest: ModulManifest;
  /** Nach Nummer, ab 0001 ohne Lücke. */
  readonly migrationen: Migration[];
  /** Nach Name. */
  readonly views: ViewDatei[];
  readonly rechte?: string;
  /** Pfad im Paket → Text, nur was die Agenten im Manifest nennen. */
  readonly vorlagen: ReadonlyMap<string, string>;
  /** Nur bei einem Modul mit `code`, und nur, wenn er erlaubt ist. */
  readonly code?: { readonly signatur: Exclude<SignaturErgebnis, 'ungueltig'> };
}

export type PaketErgebnis = ({ readonly ok: true } & PaketInhalt) | { readonly ok: false; readonly grund: string };

type Ansicht = NonNullable<ModulManifest['ansicht']>;
type Fach = NonNullable<Ansicht['fach']>;

function manifestLesen(paket: Paket, kern: string): ModulManifest {
  const text = paket.dateien.get(MANIFEST_DATEI);
  if (text === undefined) {
    throw abgelehnt(`${MANIFEST_DATEI} fehlt im Wurzelverzeichnis des Repos.`);
  }
  if (Buffer.byteLength(text) > MANIFEST_HOECHSTENS) {
    throw abgelehnt(`${MANIFEST_DATEI} ist größer als ${String(MANIFEST_HOECHSTENS / 1024)} KB.`);
  }
  const ergebnis = manifestAusText(text);
  if (!ergebnis.ok) {
    throw abgelehnt(ergebnis.grund);
  }
  const { manifest } = ergebnis;
  if (manifest.version !== paket.version) {
    throw abgelehnt(`Das Manifest nennt Version ${manifest.version}, geholt wurde der Tag v${paket.version}.`);
  }
  const unpassend = kernFehler(manifest, kern);
  if (unpassend !== undefined) {
    throw abgelehnt(unpassend);
  }
  return manifest;
}

/** Pflicht in einem Paket: an der Quelle erkennt der Installer, ob eine neue Version ein vorhandenes Modul ersetzen darf. */
function quellePruefen(genannt: string | undefined, geholt: Quelle): void {
  if (genannt === undefined) {
    throw abgelehnt('Im Manifest fehlt quelle: ein installierbares Modul nennt das Repo, aus dem es stammt.');
  }
  if (!istQuelle(genannt, geholt)) {
    throw abgelehnt(`Die quelle im Manifest (${genannt}) ist nicht das Repo, aus dem das Paket stammt (${geholt.besitzer}/${geholt.repo}).`);
  }
}

/** Namen, die Rollen gehören oder gehören werden, auch wenn es sie auf diesem Server gerade nicht gibt. */
const ROLLENNAMEN: readonly string[] = ['postgres', INSTALLER_ROLLE, LESER_ROLLE];

/**
 * Ob ein Schema wie eine Rolle heißt. PostgreSQL sucht unqualifizierte Namen zuerst im Schema, das wie die angemeldete Rolle heißt
 * (`"$user"`): ein Modul mit so einem Schema bekäme seine Funktionen in jeder Sitzung dieser Rolle ausgeführt.
 */
export function heisstWieRolle(schema: string, rollen: ReadonlySet<string> = new Set()): boolean {
  return /_(?:modul|agent|code)$/.test(schema) || ROLLENNAMEN.includes(schema) || rollen.has(schema);
}

/**
 * Ein installiertes Modul mit `ansicht` braucht ein eigenes Schema; die reservierten Namen weist schon das Manifest ab. Ohne `ansicht`
 * kommt nur ein Modul mit `code` (COPI-261, H5): `undefined`, es hat kein Schema.
 */
function fachPruefen(manifest: ModulManifest, { belegteSchemata, rollen }: PruefUmgebung): Fach | undefined {
  if (manifest.ansicht === undefined && manifest.code !== undefined) {
    return undefined;
  }
  const fach = manifest.ansicht?.fach;
  if (fach === undefined) {
    throw abgelehnt('Ein installierbares Modul braucht eine ansicht mit eigenem Schema (ansicht.fach).');
  }
  if (fach.schema.length > SCHEMA_HOECHSTENS) {
    throw abgelehnt(`Das Schema „${fach.schema}“ ist zu lang: höchstens ${String(SCHEMA_HOECHSTENS)} Zeichen.`);
  }
  if (heisstWieRolle(fach.schema, rollen)) {
    throw abgelehnt(`Das Schema „${fach.schema}“ heißt wie eine Datenbankrolle. Das Modul braucht einen anderen Schemanamen.`);
  }
  const besitzer = belegteSchemata.get(fach.schema);
  if (besitzer !== undefined && besitzer !== manifest.kennung) {
    throw abgelehnt(`Das Schema „${fach.schema}“ gehört schon dem Modul „${besitzer}“.`);
  }
  return fach;
}

function nummerText(nummer: number): string {
  return String(nummer).padStart(4, '0');
}

/**
 * Alles im Ordner, nummeriert ab 0001 ohne Lücke und ohne Dopplung. Was keine Migration ist, wird abgelehnt statt übergangen: es ist
 * meist eine mit falschem Namen. Nur `rechte.sql` und die Views dürfen darin liegen, falls der Ordner `sql` heißt.
 */
function migrationenSammeln({ dateien, pfade }: Paket, angabe: string): Migration[] {
  const pfad = paketPfad(angabe);
  if (pfad === '') {
    throw abgelehnt('Die Migrationen brauchen einen eigenen Ordner, nicht das Wurzelverzeichnis (migrationen im Manifest).');
  }
  const ordner = `${pfad}/`;
  const migrationen: Migration[] = [];
  for (const datei of pfade.filter((pfad) => pfad.startsWith(ordner) && pfad !== RECHTE_DATEI && !pfad.startsWith(VIEW_ORDNER)).sort()) {
    const nummer = Number(MIGRATION_DATEI.exec(datei.slice(ordner.length))?.[1]);
    const sql = dateien.get(datei);
    if (Number.isNaN(nummer) || sql === undefined) {
      throw abgelehnt(`${datei} ist keine Migration: erwartet NNNN_name.sql in Kleinbuchstaben, direkt in ${ordner}`);
    }
    const erwartet = migrationen.length + 1;
    if (nummer < erwartet) {
      throw abgelehnt(`Die Migration ${nummerText(nummer)} ist doppelt oder ungültig: ${datei}.`);
    }
    if (nummer > erwartet) {
      throw abgelehnt(`Die Migration ${nummerText(erwartet)} fehlt: die Nummern müssen ab 0001 ohne Lücke laufen.`);
    }
    migrationen.push({ nummer, datei, sql });
  }
  return migrationen;
}

/** Jede View, die das Manifest nennt. */
export function genannteViews(manifest: ModulManifest): string[] {
  const { ansicht, widgets } = manifest;
  const namen = [ansicht?.view, ansicht?.hinweise, ansicht?.anhaenge, ansicht?.uebersicht?.verlauf, ...widgets.map((widget) => widget.quelle.view)];
  return [...new Set(namen.filter((name): name is string => name !== undefined))].sort();
}

/** Genau eine Datei je genannter View, keine weitere. */
function viewsSammeln({ dateien, pfade }: Paket, manifest: ModulManifest): ViewDatei[] {
  const views = genannteViews(manifest).map((name) => {
    const sql = dateien.get(`${VIEW_ORDNER}${name}.sql`);
    if (sql === undefined) {
      throw abgelehnt(`${VIEW_ORDNER}${name}.sql fehlt: das Manifest nennt die View ${name}.`);
    }
    return { name, sql };
  });
  const genannt = new Set(views.map((view) => `${VIEW_ORDNER}${view.name}.sql`));
  const fremd = pfade.find((datei) => datei.startsWith(VIEW_ORDNER) && !genannt.has(datei));
  if (fremd !== undefined) {
    throw abgelehnt(`${fremd} gehört zu keiner View, die das Manifest nennt.`);
  }
  return views;
}

/** Was eine `ansicht` mit eigenem Schema mitbringt: Migrationen, Rechte und Views. */
function datenbankTeile(paket: Paket, manifest: ModulManifest, fach: Fach | undefined): Pick<PaketInhalt, 'migrationen' | 'views' | 'rechte'> {
  if (fach === undefined) {
    const datei = paket.pfade.find((pfad) => pfad.startsWith('sql/'));
    if (datei !== undefined) {
      throw abgelehnt(`${datei} ist hier nicht vorgesehen: ein Modul ohne ansicht hat kein Datenbankschema.`);
    }
    return { migrationen: [], views: [] };
  }
  const migrationen = migrationenSammeln(paket, manifest.migrationen ?? `sql/${fach.schema}`);
  sqlOrdnerPruefen(paket, migrationen);
  if (fach.mindestens > migrationen.length) {
    throw abgelehnt(`ansicht.fach verlangt Migration ${nummerText(fach.mindestens)}, das Paket reicht nur bis ${nummerText(migrationen.length)}.`);
  }
  const rechte = paket.dateien.get(RECHTE_DATEI);
  return { migrationen, views: viewsSammeln(paket, manifest), ...(rechte === undefined ? {} : { rechte }) };
}

/** Direkt in `sql/` liegen nur `rechte.sql` und dort abgelegte Migrationen: eine `Rechte.sql` bliebe sonst still ohne Wirkung. */
function sqlOrdnerPruefen({ pfade }: Paket, migrationen: readonly Migration[]): void {
  const fremd = pfade.find((datei) => SQL_DATEI.test(datei) && datei !== RECHTE_DATEI && !migrationen.some((migration) => migration.datei === datei));
  if (fremd !== undefined) {
    throw abgelehnt(`${fremd} ist hier nicht vorgesehen: direkt in sql/ liegt nur rechte.sql, genau so geschrieben.`);
  }
}

/**
 * Die Vorlagen, die die Agenten nennen. Gespeichert werden sie als Text; damit der Download dieselben Bytes liefert, bleibt ein BOM
 * stehen, und was Postgres nicht als Text aufnimmt, wird abgelehnt (S2).
 */
function vorlagenSammeln({ roh }: Paket, manifest: ModulManifest): ReadonlyMap<string, string> {
  const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  const vorlagen = new Map<string, string>();
  for (const pfad of genannteVorlagen(manifest.agenten)) {
    const inhalt = roh.get(pfad);
    if (inhalt === undefined) {
      throw abgelehnt(`Die Vorlage „${pfad}“ fehlt: das Manifest nennt sie bei einem Agenten.`);
    }
    if (inhalt.length > VORLAGE_HOECHSTENS) {
      throw abgelehnt(`Die Vorlage „${pfad}“ ist größer als ${String(VORLAGE_HOECHSTENS / MB)} MB.`);
    }
    if (inhalt.includes(0)) {
      throw abgelehnt(`Die Vorlage „${pfad}“ ist keine Textdatei: sie enthält U+0000.`);
    }
    try {
      vorlagen.set(pfad, utf8.decode(inhalt));
    } catch {
      throw abgelehnt(`Die Vorlage „${pfad}“ ist kein gültiges UTF-8.`);
    }
  }
  return vorlagen;
}

/** Jede Datei, die `code` nennt, liegt im Paket. */
function codeDateienPruefen({ roh, pfade }: Paket, code: NonNullable<ModulManifest['code']>): void {
  for (const datei of [code.einstieg, code.stil]) {
    if (datei !== undefined && !roh.has(datei)) {
      throw abgelehnt(`Die Datei „${datei}“ fehlt: das Manifest nennt sie unter code.`);
    }
  }
  const { ansichten } = code;
  if (ansichten !== undefined && !pfade.some((pfad) => pfad.startsWith(`${ansichten}/`))) {
    throw abgelehnt(`Der Ordner „${ansichten}“ fehlt: das Manifest nennt ihn unter code.`);
  }
}

function codePruefen(paket: Paket, manifest: ModulManifest, { fremderCode = [], mitCodeInstalliert, herausgeberSchluessel }: PruefUmgebung): Pick<PaketInhalt, 'code'> {
  const signatur = signaturPruefenModul(paket, manifest, herausgeberSchluessel);
  // Was aus der privaten Quelle kommt, ist gekauft: auch ohne Code zählt nur, was der Herausgeber unterschrieben hat.
  if (paket.quelle.art === 'privat' && signatur !== 'gueltig') {
    throw abgelehnt('Module aus einer privaten Quelle brauchen eine gültige Signatur des Herausgebers.');
  }
  if (manifest.code === undefined) {
    // Sonst nähme ein unsigniertes Paket einem eigenen Modul den Code und ersetzte dabei Views und Migrationen.
    if (!paket.quelle.fremd && mitCodeInstalliert?.has(manifest.kennung) === true && signatur !== 'gueltig') {
      throw abgelehnt('Die installierte Version dieses Moduls hat eigenen Code. Auch ein Update ohne Code braucht deshalb eine gültige Signatur des Herausgebers.');
    }
    return {};
  }
  codeDateienPruefen(paket, manifest.code);
  const erlaubnis = codeErlaubt(paket.quelle, signatur, fremderCode);
  if (!erlaubnis.ok) {
    throw abgelehnt(erlaubnis.grund);
  }
  // Eine ungültige Signatur erlaubt `codeErlaubt` nie.
  return { code: { signatur: signatur === 'gueltig' ? 'gueltig' : 'keine' } };
}

function inhaltPruefen(paket: Paket, umgebung: PruefUmgebung): PaketInhalt {
  const manifest = manifestLesen(paket, umgebung.kernVersion);
  quellePruefen(manifest.quelle, paket.quelle);
  const teile = datenbankTeile(paket, manifest, fachPruefen(manifest, umgebung));
  const vorlagen = vorlagenSammeln(paket, manifest);
  return { manifest, ...teile, vorlagen, ...codePruefen(paket, manifest, umgebung) };
}

export function paketPruefen(paket: Paket, umgebung: PruefUmgebung): PaketErgebnis {
  try {
    return { ok: true, ...inhaltPruefen(paket, umgebung) };
  } catch (fehler) {
    if (fehler instanceof PaketFehler) {
      return { ok: false, grund: fehler.message };
    }
    throw fehler;
  }
}
