/**
 * Ein Modul-Paket holen und prüfen (COPI-261). Der Inhalt ist nicht vertrauenswürdig: alles bleibt im Speicher, nichts
 * wird auf die Platte entpackt, und jede Grenze greift schon beim Lesen.
 *
 * Geholt wird der Tag `v<version>`, aufgelöst zu einem Commit (api.github.com), und das Archiv genau dieses Commits
 * (codeload.github.com). `inhaltSumme` steht für den Inhalt aller Dateien, nicht für die Bytes des Archivs.
 */
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { Parser } from 'tar/core';
import { genannteVorlagen, paketPfad } from '../module/modul-vorlagen.js';
import { istSemver, kernFehler, manifestAusText, type ModulManifest } from '../module/manifest/schema.js';
import { INSTALLER_ROLLE, LESER_ROLLE } from './rollen.js';
import { istQuelle, type Quelle } from './quelle.js';

const API = 'https://api.github.com';
const ARCHIV = 'https://codeload.github.com';
const ERLAUBTE_HOSTS: readonly string[] = [new URL(API).hostname, new URL(ARCHIV).hostname];
/** Kein Token, keine Angaben zur Instanz. */
const KOPF = { 'user-agent': 'cockpit-installer' };

const MB = 1024 * 1024;
const ARCHIV_HOECHSTENS = 5 * MB;
const ENTPACKT_HOECHSTENS = 20 * MB;
const ANTWORT_HOECHSTENS = MB;
const DATEIEN_HOECHSTENS = 1000;
const ZEIT_MS = 30_000;
const WEITERLEITUNGEN_HOECHSTENS = 3;
/** So viele Tags dürfen aufeinander zeigen, bis ein Commit kommen muss. */
const TAGS_HOECHSTENS = 5;

export const MANIFEST_DATEI = 'cockpit-modul.yaml';
/** Das Manifest wird geparst und geprüft; ein übergroßes soll den Installer nicht aufhalten. */
const MANIFEST_HOECHSTENS = 256 * 1024;
const VORLAGE_HOECHSTENS = MB;
export const VIEW_ORDNER = 'sql/views/';
export const RECHTE_DATEI = 'sql/rechte.sql';
const SQL_DATEI = /^sql\/[^/]+$/;
const MIGRATION_DATEI = /^(\d{4})_[a-z0-9_]+\.sql$/;
/** `<schema>_modul` und `<schema>_agent` müssen in die 63 Zeichen von Postgres passen. */
export const SCHEMA_HOECHSTENS = 41;

/** `abgelehnt`: das Paket oder die Angabe passt nicht. `spaeter`: derselbe Versuch kann später gelingen. */
export type PaketFehlerArt = 'abgelehnt' | 'spaeter';

export class PaketFehler extends Error {
  readonly art: PaketFehlerArt;

  constructor(art: PaketFehlerArt, meldung: string) {
    super(meldung);
    this.name = 'PaketFehler';
    this.art = art;
  }
}

function abgelehnt(meldung: string): PaketFehler {
  return new PaketFehler('abgelehnt', meldung);
}

function spaeter(meldung: string): PaketFehler {
  return new PaketFehler('spaeter', `${meldung} Bitte später erneut versuchen.`);
}

const NICHT_ERREICHBAR = 'GitHub ist nicht erreichbar oder antwortet nicht rechtzeitig.';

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
}

interface Netz {
  readonly holen: typeof fetch;
  readonly signal: AbortSignal;
}

/** Bricht das Lesen ab. Scheitert das, bleibt der Grund für den Abbruch der, der zählt. */
async function verwerfen(strom: { cancel(): Promise<void> } | null): Promise<void> {
  await strom?.cancel().catch(() => undefined);
}

function zielPruefen(ziel: string, von: URL): URL {
  const adresse = URL.canParse(ziel, von) ? new URL(ziel, von) : undefined;
  if (adresse?.protocol !== 'https:' || !ERLAUBTE_HOSTS.includes(adresse.hostname) || adresse.port !== '' || adresse.username !== '' || adresse.password !== '') {
    throw abgelehnt('GitHub leitet auf eine nicht erlaubte Adresse weiter.');
  }
  return adresse;
}

/** Folgt Weiterleitungen selbst, damit jedes Ziel geprüft wird. */
async function abrufen(netz: Netz, url: string): Promise<Response> {
  let adresse = new URL(url);
  for (let schritt = 0; schritt <= WEITERLEITUNGEN_HOECHSTENS; schritt += 1) {
    let antwort: Response;
    try {
      antwort = await netz.holen(adresse.href, { headers: KOPF, redirect: 'manual', signal: netz.signal });
    } catch {
      throw spaeter(NICHT_ERREICHBAR);
    }
    const ziel = antwort.headers.get('location');
    if (antwort.status < 300 || antwort.status >= 400 || ziel === null) {
      return antwort;
    }
    await verwerfen(antwort.body);
    adresse = zielPruefen(ziel, adresse);
  }
  throw abgelehnt('GitHub leitet zu oft weiter.');
}

function statusFehler(antwort: Response): PaketFehler {
  const { status, headers } = antwort;
  if (status === 429 || (status === 403 && (headers.get('x-ratelimit-remaining') === '0' || headers.has('retry-after')))) {
    return spaeter('GitHub begrenzt gerade die Zahl der Anfragen.');
  }
  return status >= 500 || status === 408 ? spaeter(`GitHub antwortet mit Status ${String(status)}.`) : abgelehnt(`GitHub antwortet mit Status ${String(status)}.`);
}

/** Liest den Körper und bricht ab, sobald er die Grenze überschreitet. */
async function inhaltLesen(antwort: Response, grenze: number, zuGross: string): Promise<Buffer> {
  const leser = antwort.body?.getReader();
  const teile: Uint8Array[] = [];
  let laenge = 0;
  while (leser !== undefined) {
    const stueck = await leser.read().catch(() => {
      throw spaeter(NICHT_ERREICHBAR);
    });
    if (stueck.done) {
      break;
    }
    laenge += stueck.value.length;
    if (laenge > grenze) {
      await verwerfen(leser);
      throw abgelehnt(zuGross);
    }
    teile.push(stueck.value);
  }
  return Buffer.concat(teile);
}

/** Die JSON-Antwort der API; `undefined` bei 404. */
async function apiLesen(netz: Netz, url: string): Promise<unknown> {
  const antwort = await abrufen(netz, url);
  if (antwort.status === 404) {
    await verwerfen(antwort.body);
    return undefined;
  }
  if (!antwort.ok) {
    await verwerfen(antwort.body);
    throw statusFehler(antwort);
  }
  const text = (await inhaltLesen(antwort, ANTWORT_HOECHSTENS, 'Die Antwort von GitHub ist zu groß.')).toString('utf8');
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw spaeter('Die Antwort von GitHub ist nicht lesbar.');
  }
}

/** Worauf ein Ref oder ein Tag-Objekt zeigt. */
function zeigtAuf(daten: unknown): { readonly type: unknown; readonly sha: string } | undefined {
  const ziel = (daten as { object?: { type?: unknown; sha?: unknown } } | null | undefined)?.object;
  return typeof ziel?.sha === 'string' && /^[0-9a-f]{40}$/.test(ziel.sha) ? { type: ziel.type, sha: ziel.sha } : undefined;
}

async function commitAufloesen(netz: Netz, quelle: Quelle, version: string): Promise<string> {
  const repo = `${API}/repos/${quelle.besitzer}/${quelle.repo}`;
  let daten = await apiLesen(netz, `${repo}/git/ref/tags/v${version}`);
  if (daten === undefined) {
    throw abgelehnt(
      (await apiLesen(netz, repo)) === undefined
        ? `Das Repo ${quelle.besitzer}/${quelle.repo} wurde nicht gefunden oder nicht öffentlich.`
        : `Den Tag v${version} gibt es im Repo ${quelle.besitzer}/${quelle.repo} nicht.`,
    );
  }
  for (let stufe = 0; stufe < TAGS_HOECHSTENS; stufe += 1) {
    const ziel = zeigtAuf(daten);
    if (ziel?.type === 'commit') {
      return ziel.sha;
    }
    if (ziel?.type !== 'tag') {
      break;
    }
    daten = await apiLesen(netz, `${repo}/git/tags/${ziel.sha}`);
  }
  throw abgelehnt(`Der Tag v${version} zeigt auf keinen Commit.`);
}

async function archivHolen(netz: Netz, quelle: Quelle, commit: string): Promise<Buffer> {
  const antwort = await abrufen(netz, `${ARCHIV}/${quelle.besitzer}/${quelle.repo}/tar.gz/${commit}`);
  if (!antwort.ok) {
    await verwerfen(antwort.body);
    throw statusFehler(antwort);
  }
  return inhaltLesen(antwort, ARCHIV_HOECHSTENS, `Das Archiv ist größer als ${String(ARCHIV_HOECHSTENS / MB)} MB.`);
}

function auspacken(gepackt: Buffer): Buffer {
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

function archivLesen(tar: Buffer): ReadonlyMap<string, Buffer> {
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

function sha256(daten: string | Buffer): string {
  return createHash('sha256').update(daten).digest('hex');
}

function summeBilden(dateien: ReadonlyMap<string, Buffer>): string {
  const zeilen = [...dateien.keys()].sort().map((pfad) => `${pfad}\0${sha256(dateien.get(pfad) ?? '')}\n`);
  return sha256(zeilen.join(''));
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
export async function paketHolen(quelle: Quelle, version: string, holen: typeof fetch): Promise<Paket> {
  if (!istSemver(version)) {
    throw abgelehnt('Die Version muss eine SemVer-Version wie „1.0.0“ sein.');
  }
  const netz: Netz = { holen, signal: AbortSignal.timeout(ZEIT_MS) };
  const commit = await commitAufloesen(netz, quelle, version);
  const dateien = archivLesen(auspacken(await archivHolen(netz, quelle, commit)));
  return { quelle, version, commit, inhaltSumme: summeBilden(dateien), dateien: alsText(dateien), roh: dateien, pfade: [...dateien.keys()] };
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
  return /_(?:modul|agent)$/.test(schema) || ROLLENNAMEN.includes(schema) || rollen.has(schema);
}

/** Ein installiertes Modul braucht ein eigenes Schema; die reservierten Namen weist schon das Manifest ab. */
function fachPruefen(manifest: ModulManifest, { belegteSchemata, rollen }: PruefUmgebung): Fach {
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

function inhaltPruefen(paket: Paket, umgebung: PruefUmgebung): PaketInhalt {
  const manifest = manifestLesen(paket, umgebung.kernVersion);
  quellePruefen(manifest.quelle, paket.quelle);
  const fach = fachPruefen(manifest, umgebung);
  const migrationen = migrationenSammeln(paket, manifest.migrationen ?? `sql/${fach.schema}`);
  sqlOrdnerPruefen(paket, migrationen);
  if (fach.mindestens > migrationen.length) {
    throw abgelehnt(`ansicht.fach verlangt Migration ${nummerText(fach.mindestens)}, das Paket reicht nur bis ${nummerText(migrationen.length)}.`);
  }
  const rechte = paket.dateien.get(RECHTE_DATEI);
  return { manifest, migrationen, views: viewsSammeln(paket, manifest), vorlagen: vorlagenSammeln(paket, manifest), ...(rechte === undefined ? {} : { rechte }) };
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
