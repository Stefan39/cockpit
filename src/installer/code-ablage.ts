/**
 * Der Code installierter Module im Modulverzeichnis (COPI-261, `COCKPIT_MODULVERZEICHNIS`): ablegen, umschalten, auf die Meldung des
 * Cockpits warten, zurücknehmen und abgleichen. Nur der Installer schreibt dort; das Cockpit lädt, was `stand.json` nennt, und startet
 * bei jeder neuen `nummer` neu (`server/aufseher.ts`).
 *
 * Die Wahrheit ist `cockpit.modul`, das Verzeichnis ist ein Zwischenspeicher: Der vorige Stand steht deshalb nirgends extra, er ergibt
 * sich aus der Registry, auch nach einem Abbruch mitten im Lauf. Passwörter stehen nur in `zugaenge.json`, in keiner Meldung.
 *
 * Alte Ordner bleiben liegen; aufgeräumt wird hier nicht.
 */
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as warten } from 'node:timers/promises';
import type pg from 'pg';
import type { Abfrager } from '../auth/protokoll.js';
import { startsLesen } from '../module/code/meldung-speicher.js';
import { codeErlaubt, signaturPruefenModul } from '../module/code/signatur.js';
import { ordnerLesen, ordnerPruefen, standLesen, standSchreiben, zugaengeLesen, zugaengeSchreiben, type CodeEintrag, type CodeStand, type CodeZugang } from '../module/code/verzeichnis.js';
import { manifestAusText } from '../module/manifest/schema.js';
import { INSTALLATION_ART } from '../status/eingriff.js';
import type { Log } from './lauf.js';
import { MANIFEST_DATEI, PaketFehler, paketHolen, type Paket } from './paket.js';
import { quelleLesen } from './quelle.js';
import { codeRolleSperren, codeRolleZu, codeZugangErneuern, InstallationsFehler } from './rollen.js';

export interface Wartezeiten {
  /** So lange darf es dauern, bis das Cockpit mit dem neuen Stand lauscht. */
  readonly fristMs: number;
  /** So lange danach darf es nicht noch einmal starten. */
  readonly beobachtenMs: number;
  readonly taktMs?: number;
}

const WARTEZEITEN: Wartezeiten = { fristMs: 120_000, beobachtenMs: 20_000 };
const TAKT_MS = 1_000;

export interface CodeUmgebung {
  /** Das Modulverzeichnis. */
  readonly ordner: string;
  readonly log: Log;
  /** Bricht ab, sobald der Installer seine Sperre abgibt: danach schreibt nur noch der nächste. */
  readonly abbruch?: AbortSignal;
  /** Nur für Tests. */
  readonly zeiten?: Wartezeiten;
}

interface CodeDatenbank {
  readonly installer: pg.Pool;
  readonly kern: pg.Pool;
}

export async function verzeichnisBeschreibbar(ordner: string): Promise<boolean> {
  try {
    await access(ordner, constants.W_OK | constants.X_OK);
    return (await stat(ordner)).isDirectory();
  } catch {
    return false;
  }
}

/** Ein Fehler des Dateisystems beendet den Antrag mit seinem Code; der Text der Ausnahme nennt den Pfad und bleibt weg. */
async function imVerzeichnis<T>(arbeit: () => Promise<T>): Promise<T> {
  try {
    return await arbeit();
  } catch (fehler) {
    const code = (fehler as NodeJS.ErrnoException).code;
    if (typeof code !== 'string') {
      throw fehler;
    }
    throw new InstallationsFehler(`Das Modulverzeichnis ließ sich nicht beschreiben (${code}).`, { cause: fehler });
  }
}

/** Legt den Inhalt des Pakets unter `<kennung>/<inhaltSumme>` ab, erst in einen Ordner mit der Endung `.neu`. Die Pfade hat `archivLesen` geprüft. */
export async function codeAblegen(ordner: string, paket: Paket, kennung: string): Promise<void> {
  const { version, inhaltSumme } = paket;
  const eintrag = { kennung, version, inhaltSumme };
  if (await ordnerPruefen(ordner, eintrag)) {
    return;
  }
  const ziel = path.join(ordner, kennung, inhaltSumme);
  const neu = `${ziel}.neu`;
  await imVerzeichnis(async () => {
    await rm(neu, { recursive: true, force: true });
    await mkdir(neu, { recursive: true });
    for (const [pfad, inhalt] of paket.roh) {
      const datei = path.join(neu, pfad);
      await mkdir(path.dirname(datei), { recursive: true });
      await writeFile(datei, inhalt, { flag: 'wx' });
    }
    await rm(ziel, { recursive: true, force: true });
    await rename(neu, ziel);
  });
  const abgelegt = await ordnerLesen(ordner, eintrag);
  if (!abgelegt.ok) {
    throw new InstallationsFehler(abgelegt.grund);
  }
}

/** Schreibt einen Stand mit neuer Nummer: Der Aufseher startet das Cockpit damit neu. */
async function standSetzen(ordner: string, module: readonly CodeEintrag[], abbruch?: AbortSignal): Promise<CodeStand> {
  const stand = { nummer: randomUUID(), module };
  abbruch?.throwIfAborted();
  await imVerzeichnis(() => standSchreiben(ordner, stand));
  return stand;
}

function beschaedigt(grund: string): never {
  throw new InstallationsFehler(`${grund} Der Installer stellt die Datei wieder her, bitte danach neu beantragen.`);
}

/** Ändert den Stand unter einer neuen Nummer. Auf einem beschädigten baut er nicht auf, sonst fielen die anderen Module heraus. */
export async function standUmschalten(ordner: string, aendern: (stand: CodeStand) => CodeStand, abbruch?: AbortSignal): Promise<{ vorher: CodeStand; nachher: CodeStand }> {
  const vorher = await standLesen(ordner, beschaedigt);
  return { vorher, nachher: await standSetzen(ordner, aendern(vorher).module, abbruch) };
}

/** Der Stand mit diesem Eintrag für das Modul, ohne `eintrag` ohne das Modul. */
function mitEintrag(kennung: string, eintrag: CodeEintrag | undefined): (stand: CodeStand) => CodeStand {
  return ({ nummer, module }) => ({ nummer, module: [...module.filter((anderer) => anderer.kennung !== kennung), ...(eintrag === undefined ? [] : [eintrag])] });
}

export type WarteErgebnis = { readonly ok: true } | { readonly ok: false; readonly grund: string };

export interface WarteOptionen extends Wartezeiten {
  /** Das Modul, das geladen sein muss; ohne Angabe reicht es, dass das Cockpit läuft. Andere Module zählen nicht. */
  readonly kennung?: string | undefined;
  readonly abbruch?: AbortSignal | undefined;
}

function nichtBestanden(grund: string): WarteErgebnis {
  return { ok: false, grund };
}

/**
 * Wartet, bis das Cockpit zu genau dieser Nummer meldet: Modul geladen, Cockpit lauscht, und in der Beobachtungszeit danach kein
 * zweiter Start. Wirft, wenn sich die Datenbank nicht fragen lässt oder der Installer abbricht.
 */
export async function aufMeldungWarten(kern: Abfrager, nummer: string, { fristMs, beobachtenMs, taktMs = TAKT_MS, kennung, abbruch }: WarteOptionen): Promise<WarteErgebnis> {
  const beginn = performance.now();
  let lauschtSeit: number | undefined;
  for (;;) {
    const jetzt = performance.now();
    const starts = await startsLesen(kern, nummer);
    const module = starts.flatMap((start) => start.module.filter((modul) => modul.kennung === kennung));
    const gescheitert = module.find((modul) => modul.grund !== null);
    if (gescheitert !== undefined) {
      return nichtBestanden(`Der Code des Moduls ließ sich nicht laden: ${gescheitert.grund ?? ''}`);
    }
    if (starts.length > 1) {
      return nichtBestanden('Das Cockpit ist nach dem Umschalten mehr als einmal gestartet.');
    }
    if (starts[0]?.lauscht === true) {
      if (kennung !== undefined && module.length === 0) {
        return nichtBestanden('Das Cockpit läuft, hat das Modul aber nicht geladen.');
      }
      lauschtSeit ??= jetzt;
      if (jetzt - lauschtSeit >= beobachtenMs) {
        return { ok: true };
      }
    } else if (jetzt - beginn >= fristMs) {
      return nichtBestanden('Das Cockpit hat sich mit dem neuen Stand nicht gemeldet. Hat auch das Cockpit das Modulverzeichnis?');
    }
    await warten(taktMs, undefined, { signal: abbruch });
  }
}

/** Sorgt dafür, dass `zugaenge.json` für das Modul einen Zugang nennt; `true`, wenn er neu ist. Ein vorhandener bleibt. */
async function zugangSichern(installer: pg.Pool, { ordner, abbruch }: CodeUmgebung, kennung: string, schema: string): Promise<boolean> {
  const zugaenge = await zugaengeLesen(ordner, beschaedigt);
  if (zugaenge.get(kennung)?.rolle === codeRolleZu(schema)) {
    return false;
  }
  abbruch?.throwIfAborted();
  const zugang = await codeZugangErneuern(installer, schema);
  await imVerzeichnis(() => zugaengeSchreiben(ordner, new Map([...zugaenge, [kennung, zugang]])));
  return true;
}

/** Erst sperren, dann streichen: Bricht es dazwischen ab, findet der nächste Abgleich den Zugang noch. */
async function zugangEntfernen(installer: pg.Pool, ordner: string, kennung: string): Promise<void> {
  const zugaenge = await zugaengeLesen(ordner, beschaedigt);
  const zugang = zugaenge.get(kennung);
  if (zugang === undefined) {
    return;
  }
  await codeRolleSperren(installer, zugang.rolle);
  await imVerzeichnis(() => zugaengeSchreiben(ordner, new Map([...zugaenge].filter(([andere]) => andere !== kennung))));
}

function meldungVon(fehler: unknown): string {
  return fehler instanceof Error ? fehler.message : 'unbekannt';
}

export interface WechselAngaben {
  readonly kennung: string;
  readonly schema: string;
  readonly paket: Paket;
  /** Was laut Registry bis jetzt gilt; ohne Angabe hatte das Modul keinen Code. */
  readonly vorher: CodeEintrag | undefined;
  /** Ob das Paket Code mitbringt. */
  readonly mitCode: boolean;
}

/** Der Wechsel des Codes in einem Lauf: hin, bei einem Fehlschlag zurück, und am Ende aufgeräumt. */
export class CodeWechsel {
  private umgeschaltet = false;

  constructor(
    private readonly db: CodeDatenbank,
    private readonly umgebung: CodeUmgebung,
    private readonly angaben: WechselAngaben,
  ) {}

  async vollziehen(): Promise<void> {
    const { ordner, abbruch } = this.umgebung;
    const { kennung, schema, paket, mitCode } = this.angaben;
    if (mitCode) {
      abbruch?.throwIfAborted();
      await codeAblegen(ordner, paket, kennung);
      await zugangSichern(this.db.installer, this.umgebung, kennung, schema);
    }
    const ergebnis = await this.umschalten(mitCode ? { kennung, version: paket.version, inhaltSumme: paket.inhaltSumme } : undefined);
    if (!ergebnis.ok) {
      throw new InstallationsFehler(ergebnis.grund);
    }
  }

  private async umschalten(eintrag: CodeEintrag | undefined): Promise<WarteErgebnis> {
    const { ordner, abbruch, zeiten = WARTEZEITEN } = this.umgebung;
    const { nachher } = await standUmschalten(ordner, mitEintrag(this.angaben.kennung, eintrag), abbruch);
    this.umgeschaltet = true;
    return aufMeldungWarten(this.db.kern, nachher.nummer, { ...zeiten, kennung: eintrag?.kennung, abbruch });
  }

  /**
   * Schaltet nach einem Fehlschlag zurück und wartet, bis das Cockpit wieder läuft. Gibt den Satz für den Antrag zurück; `undefined`, wenn
   * dieser Lauf noch nicht umgeschaltet hatte. Wirft nicht: Der Grund des Fehlschlags soll in den Antrag kommen.
   */
  async zuruecknehmen(): Promise<string | undefined> {
    if (!this.umgeschaltet) {
      return undefined;
    }
    const { log, ordner } = this.umgebung;
    const { kennung, vorher } = this.angaben;
    this.umgeschaltet = false;
    try {
      const ergebnis = await this.umschalten(vorher === undefined ? undefined : await mitOrdnerGrund(ordner, vorher));
      if (!ergebnis.ok) {
        log.error({ modul: kennung, grund: ergebnis.grund }, 'Der vorige Stand meldet sich nicht');
      }
    } catch (fehler) {
      log.error({ modul: kennung, grund: meldungVon(fehler) }, 'Der vorige Stand ist nicht bestätigt');
    }
    return this.umgeschaltet
      ? 'Der vorige Stand gilt wieder; die Migrationen bleiben eingespielt.'
      : 'Der vorige Stand ließ sich nicht wiederherstellen; der Installer versucht es weiter. Die Migrationen bleiben eingespielt.';
  }

  /** Nach dem Eintrag: Hat das Modul keinen Code mehr, meldet sich auch keiner mehr an. Scheitert es, holt es der Abgleich nach. */
  async abschliessen(): Promise<void> {
    const { ordner, log } = this.umgebung;
    const { kennung, mitCode } = this.angaben;
    if (mitCode) {
      return;
    }
    try {
      await zugangEntfernen(this.db.installer, ordner, kennung);
    } catch (fehler) {
      log.warn({ modul: kennung, grund: meldungVon(fehler) }, 'Zugang des entfernten Codes noch nicht gesperrt');
    }
  }
}

/** Der Eintrag, mit Grund, wenn sein Ordner nicht stimmt. */
async function mitOrdnerGrund(ordner: string, eintrag: CodeEintrag): Promise<CodeEintrag> {
  const inhalt = await ordnerLesen(ordner, eintrag);
  return inhalt.ok ? eintrag : { ...eintrag, grund: inhalt.grund };
}

/** Ein aktives Modul mit Code, wie es die Registry nennt. */
interface InstallierterCode extends CodeEintrag {
  readonly schema: string;
  /** `https://github.com/<besitzer>/<repo>`. */
  readonly quelle: string;
}

async function installierteLesen(kern: Abfrager): Promise<readonly InstallierterCode[]> {
  const ergebnis = await kern.query<InstallierterCode>(
    `SELECT kennung, paket_version AS version, inhalt_summe AS "inhaltSumme", view_schema AS schema, 'https://' || split_part(herkunft, '@', 1) AS quelle
       FROM cockpit.modul WHERE aktiv AND manifest ? 'code' AND paket_version IS NOT NULL AND inhalt_summe IS NOT NULL AND view_schema IS NOT NULL ORDER BY kennung`,
  );
  return ergebnis.rows;
}

/** Module, an denen ein Antrag in Arbeit ist: Deren Code gehört diesem Lauf. */
async function inArbeitLesen(kern: Abfrager): Promise<ReadonlySet<string>> {
  const ergebnis = await kern.query<{ kennung: string }>(`SELECT modul_kennung AS kennung FROM cockpit.eingriff WHERE art = $1 AND status = 'laeuft'`, [INSTALLATION_ART]);
  return new Set(ergebnis.rows.map((zeile) => zeile.kennung));
}

export interface Bezug {
  readonly holen: typeof fetch;
  /** `COCKPIT_FREMDER_CODE`. */
  readonly fremderCode: readonly string[];
}

/** Holt das Paket noch einmal und legt es ab, wenn es genau das installierte ist und sein Code hier noch erlaubt ist. */
async function wiederAblegen({ ordner, abbruch }: CodeUmgebung, modul: InstallierterCode, { holen, fremderCode }: Bezug): Promise<void> {
  const quelle = quelleLesen(modul.quelle);
  if (!quelle.ok) {
    throw new InstallationsFehler(quelle.grund);
  }
  const paket = await paketHolen(quelle, modul.version, holen);
  if (paket.inhaltSumme !== modul.inhaltSumme) {
    throw new InstallationsFehler(`Der Inhalt hinter dem Tag v${modul.version} ist nicht mehr der installierte.`);
  }
  const manifest = manifestAusText(paket.dateien.get(MANIFEST_DATEI) ?? '');
  if (!manifest.ok) {
    throw new InstallationsFehler(manifest.grund);
  }
  const erlaubnis = codeErlaubt(quelle, signaturPruefenModul(paket, manifest.manifest), fremderCode);
  if (!erlaubnis.ok) {
    throw new InstallationsFehler(erlaubnis.grund);
  }
  abbruch?.throwIfAborted();
  await codeAblegen(ordner, paket, modul.kennung);
}

/** Der Eintrag eines installierten Moduls, mit Grund, wenn sein Code oder Zugang fehlt; dazu, ob sein Zugang neu ist. */
async function eintragHerstellen(installer: pg.Pool, umgebung: CodeUmgebung, modul: InstallierterCode, bezug: Bezug): Promise<{ eintrag: CodeEintrag; zugangNeu: boolean }> {
  const { kennung, version, inhaltSumme, schema } = modul;
  const eintrag = { kennung, version, inhaltSumme };
  try {
    if (!(await ordnerPruefen(umgebung.ordner, eintrag))) {
      await wiederAblegen(umgebung, modul, bezug);
      umgebung.log.info({ modul: kennung }, 'Code des Moduls aus der Quelle wiederhergestellt');
    }
    return { eintrag, zugangNeu: await zugangSichern(installer, umgebung, kennung, schema) };
  } catch (fehler) {
    if (!(fehler instanceof PaketFehler || fehler instanceof InstallationsFehler)) {
      throw fehler;
    }
    return { eintrag: { ...eintrag, grund: `Der Code ließ sich nicht wiederherstellen: ${fehler.message}` }, zugangNeu: false };
  }
}

/** Ob das Cockpit mit beiden Listen dasselbe lädt; der Wortlaut eines Grundes ändert daran nichts. */
function laedtDasselbe(a: readonly CodeEintrag[], b: readonly CodeEintrag[]): boolean {
  const form = (module: readonly CodeEintrag[]): string =>
    JSON.stringify(module.map(({ kennung, version, inhaltSumme, grund }) => [kennung, version, inhaltSumme, grund !== undefined]).sort());
  return form(a) === form(b);
}

/**
 * Bringt das Verzeichnis auf den Stand der Registry: fehlenden Code holen, fehlende Zugänge anlegen, den Stand berichtigen und schließen,
 * was zu keinem Modul mehr gehört. Was ein Antrag in Arbeit gerade umschaltet, bleibt, wie es ist. Umgeschaltet, und damit das Cockpit
 * neu gestartet, wird nur, wenn sich etwas ändert. Der Aufrufer hält die Sperre des Installers, und kein Lauf arbeitet.
 */
export async function codeAbgleichen({ installer, kern }: CodeDatenbank, umgebung: CodeUmgebung, bezug: Bezug): Promise<void> {
  const { ordner, log, abbruch } = umgebung;
  let defekt = false;
  const stand = await standLesen(ordner, (grund) => {
    defekt = true;
    log.warn({ grund }, 'Stand der Module beschädigt, er wird neu aufgebaut');
  });
  const installiert = await installierteLesen(kern);
  const inArbeit = await inArbeitLesen(kern);
  await beschaedigteZugaengeErsetzen(umgebung);

  const soll = stand.module.filter(({ kennung }) => inArbeit.has(kennung));
  let zugangNeu = false;
  for (const modul of installiert.filter(({ kennung }) => !soll.some((eintrag) => eintrag.kennung === kennung))) {
    const hergestellt = await eintragHerstellen(installer, umgebung, modul, bezug);
    soll.push(hergestellt.eintrag);
    zugangNeu ||= hergestellt.zugangNeu;
  }

  const gruende = (module: readonly CodeEintrag[]): Map<string, string | undefined> => new Map(module.map(({ kennung, grund }) => [kennung, grund]));
  const bisher = gruende(stand.module);
  const andererGrund = soll.filter(({ kennung, grund }) => bisher.get(kennung) !== grund);
  for (const { kennung, grund } of andererGrund.filter((eintrag) => eintrag.grund !== undefined)) {
    log.warn({ modul: kennung, grund }, 'Code des Moduls fehlt');
  }
  if (defekt || zugangNeu || stand.nummer === '' || !laedtDasselbe(stand.module, soll)) {
    const { nummer } = await standSetzen(ordner, soll, abbruch);
    log.info({ stand: nummer, module: soll.map(({ kennung }) => kennung) }, 'Stand der Module berichtigt');
  } else if (andererGrund.length > 0) {
    abbruch?.throwIfAborted();
    await imVerzeichnis(() => standSchreiben(ordner, { nummer: stand.nummer, module: soll }));
  }

  for (const kennung of (await zugaengeLesen(ordner)).keys()) {
    if (!inArbeit.has(kennung) && !installiert.some((modul) => modul.kennung === kennung)) {
      abbruch?.throwIfAborted();
      await zugangEntfernen(installer, ordner, kennung);
      log.info({ modul: kennung }, 'Zugang eines Moduls ohne Code gesperrt');
    }
  }
}

/** Eine unlesbare Datei nennt keinen Zugang mehr: Sie beginnt leer, und jedes Modul bekommt einen neuen. */
async function beschaedigteZugaengeErsetzen({ ordner, log, abbruch }: CodeUmgebung): Promise<void> {
  let grund: string | undefined;
  await zugaengeLesen(ordner, (text) => (grund = text));
  if (grund !== undefined) {
    log.warn({ grund }, 'Zugänge der Module beschädigt, sie werden neu angelegt');
    abbruch?.throwIfAborted();
    await imVerzeichnis(() => zugaengeSchreiben(ordner, new Map<string, CodeZugang>()));
  }
}
