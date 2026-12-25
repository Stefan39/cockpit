/**
 * Der Code installierter Module im Modulverzeichnis (COPI-261, `COCKPIT_MODULVERZEICHNIS`): ablegen, umschalten, auf die Meldung des
 * Cockpits warten, zurücknehmen und abgleichen. Nur der Installer schreibt dort; das Cockpit lädt, was `stand.json` nennt, und startet
 * bei jeder neuen `nummer` neu (`server/aufseher.ts`).
 *
 * Die Wahrheit ist `cockpit.modul`, das Verzeichnis ist ein Zwischenspeicher: Welcher Stand der vorige ist, ergibt sich aus der
 * Registry, auch nach einem Abbruch mitten im Lauf; fehlenden Code füllt zuerst das aufgehobene Paket auf (`paket-speicher.ts`). Passwörter stehen nur in `zugaenge.json`, in keiner Meldung.
 *
 * Nach einer Installation bleiben nur der Ordner des neuen und der des vorigen Pakets.
 */
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, lstat, mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as warten } from 'node:timers/promises';
import type pg from 'pg';
import type { Abfrager } from '../auth/protokoll.js';
import { inTransaktion } from '../datenbank/transaktion.js';
import { startsLesen, zugangErneuerbar } from '../module/code/meldung-speicher.js';
import { codeErlaubt, signaturPruefenModul } from '../module/code/signatur.js';
import { eintragGueltig, ordnerLesen, ordnerPruefen, standLesen, standSchreiben, SUMME, zugaengeLesen, zugaengeSchreiben, type CodeEintrag, type CodeStand, type CodeZugang } from '../module/code/verzeichnis.js';
import { BEOBACHTEN_MS } from '../module/code/zeiten.js';
import { manifestAusText } from '../module/manifest/schema.js';
import { INSTALLATION_ART } from '../status/eingriff.js';
import { kurzText } from './kurztext.js';
import type { PrivaterZugang } from './forgejo.js';
import type { Log } from './lauf.js';
import { paketDa, paketEintrag, paketHolen as aufgehobenesHolen, paketMerken, vomHerausgeber } from './paket-speicher.js';
import { MANIFEST_DATEI, PaketFehler, paketAusArchiv, paketHolen, type Paket, type PaketFehlerArt } from './paket.js';
import { herkunftLesen, istQuelle, type Quelle } from './quelle.js';
import { codeRolleSperren, codeRolleZu, codeZugangErneuern, InstallationsFehler } from './rollen.js';
import { fremdeViewsGelten } from './view-vermerk.js';

export interface Wartezeiten {
  /** So lange darf es dauern, bis das Cockpit mit dem neuen Stand lauscht. */
  readonly fristMs: number;
  /** So lange danach darf es nicht noch einmal starten. */
  readonly beobachtenMs: number;
  readonly taktMs?: number;
}

const WARTEZEITEN: Wartezeiten = { fristMs: 120_000, beobachtenMs: BEOBACHTEN_MS };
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

/**
 * Legt den Inhalt des Pakets unter `<kennung>/<inhaltSumme>` ab, erst in einen Ordner mit der Endung `.neu`. Die Pfade darin hat
 * `archivLesen` geprüft. Nach `abbruch` gehört beides schon dem nächsten Installer und bleibt, wie es ist.
 */
export async function codeAblegen(ordner: string, paket: Paket, kennung: string, abbruch?: AbortSignal): Promise<void> {
  const { version, inhaltSumme } = paket;
  const eintrag = { kennung, version, inhaltSumme };
  if (!eintragGueltig(eintrag)) {
    throw new InstallationsFehler('Kennung oder Prüfsumme des Moduls haben nicht die erwartete Form.');
  }
  if (await ordnerPruefen(ordner, eintrag)) {
    return;
  }
  const ziel = path.join(ordner, kennung, inhaltSumme);
  const neu = `${ziel}.neu`;
  abbruch?.throwIfAborted();
  await imVerzeichnis(async () => {
    try {
      await rm(neu, { recursive: true, force: true });
      await mkdir(neu, { recursive: true });
      for (const [pfad, inhalt] of paket.roh) {
        const datei = path.join(neu, pfad);
        await mkdir(path.dirname(datei), { recursive: true });
        await writeFile(datei, inhalt, { flag: 'wx' });
      }
    } catch (fehler) {
      if (abbruch?.aborted !== true) {
        // Auf einem vollen Volume belegte er sonst weiter Platz.
        await rm(neu, { recursive: true, force: true }).catch(() => undefined);
      }
      throw fehler;
    }
    abbruch?.throwIfAborted();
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

/** Ändert den Stand unter einer neuen Nummer. Auf einem beschädigten oder fehlenden baut er nicht auf, sonst fielen die anderen Module heraus. */
export async function standUmschalten(ordner: string, aendern: (stand: CodeStand) => CodeStand, abbruch?: AbortSignal): Promise<{ vorher: CodeStand; nachher: CodeStand }> {
  const vorher = await standLesen(ordner, beschaedigt);
  if (vorher.nummer === '') {
    beschaedigt('stand.json fehlt.');
  }
  return { vorher, nachher: await standSetzen(ordner, aendern(vorher).module, abbruch) };
}

/** Der Stand mit diesem Eintrag für das Modul, ohne `eintrag` ohne das Modul. */
function mitEintrag(kennung: string, eintrag: CodeEintrag | undefined): (stand: CodeStand) => CodeStand {
  return ({ nummer, module }) => ({ nummer, module: [...module.filter((anderer) => anderer.kennung !== kennung), ...(eintrag === undefined ? [] : [eintrag])] });
}

export type WarteErgebnis = { readonly ok: true } | { readonly ok: false; readonly grund: string; readonly anmeldungAbgelehnt?: true };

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
      const grund = `Der Code des Moduls ließ sich nicht laden: ${gescheitert.grund ?? ''}`;
      return { ...nichtBestanden(grund), ...(gescheitert.anmeldungAbgelehnt ? { anmeldungAbgelehnt: true } : {}) };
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

/** Steht im Stand, solange ein neues Passwort noch keinen Neustart hatte: Das Cockpit lädt das Modul dann nicht, und der Abgleich muss umschalten. */
const WIRD_ERNEUERT = 'Der Datenbankzugang des Moduls wird erneuert.';

/** Die Datenbank vergibt kein neues Passwort, etwa weil es die Rolle nicht gibt; das alte steht noch in `zugaenge.json`. */
class ZugangNichtErneuert extends InstallationsFehler {}

/**
 * Vergibt ein neues Passwort. Das laufende Cockpit kennt nur das alte und braucht danach einen neuen Stand. Damit den auch ein Abbruch
 * dazwischen nicht verschluckt, steht er vorher im Eintrag des Moduls, unter derselben Nummer. Ein beschädigter Stand wird ohnehin neu.
 * Lässt sich `zugaenge.json` nicht schreiben, bleibt das alte Passwort: Das neue kennte sonst niemand.
 */
async function zugangErneuern(installer: pg.Pool, { ordner, abbruch }: CodeUmgebung, kennung: string, schema: string): Promise<void> {
  const zugaenge = await zugaengeLesen(ordner, beschaedigt);
  let defekt = false;
  const stand = await standLesen(ordner, () => (defekt = true));
  const vermerken = !defekt && stand.module.some((eintrag) => eintrag.kennung === kennung);
  abbruch?.throwIfAborted();
  await imVerzeichnis(() => zugaengeSchreiben(ordner, zugaenge));
  if (vermerken) {
    const module = stand.module.map((eintrag) => (eintrag.kennung === kennung ? { ...eintrag, grund: WIRD_ERNEUERT } : eintrag));
    await imVerzeichnis(() => standSchreiben(ordner, { nummer: stand.nummer, module }));
    abbruch?.throwIfAborted();
  }
  let zugang: CodeZugang;
  try {
    zugang = await codeZugangErneuern(installer, schema);
  } catch (fehler) {
    if (!(fehler instanceof InstallationsFehler)) {
      throw fehler;
    }
    if (vermerken) {
      abbruch?.throwIfAborted();
      await imVerzeichnis(() => standSchreiben(ordner, stand));
    }
    throw new ZugangNichtErneuert(fehler.message, { cause: fehler });
  }
  await imVerzeichnis(() => zugaengeSchreiben(ordner, new Map([...zugaenge, [kennung, zugang]])));
}

/** Sorgt dafür, dass `zugaenge.json` für das Modul einen Zugang nennt; `true`, wenn er neu ist. Ein vorhandener bleibt. */
async function zugangSichern(installer: pg.Pool, umgebung: CodeUmgebung, kennung: string, schema: string): Promise<boolean> {
  const zugaenge = await zugaengeLesen(umgebung.ordner, beschaedigt);
  if (zugaenge.get(kennung)?.rolle === codeRolleZu(schema)) {
    return false;
  }
  await zugangErneuern(installer, umgebung, kennung, schema);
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

/** Was in den Stand oder ins Log geht, kann aus einem Paket oder von der Datenbank stammen. */
function kurz(text: string): string {
  return kurzText(text, 300);
}

function meldungVon(fehler: unknown): string {
  return kurz(fehler instanceof Error ? fehler.message : 'unbekannt');
}

export interface WechselAngaben {
  readonly kennung: string;
  /** Ohne `ansicht` keines: dann gibt es weder Rolle noch Zugang (COPI-261, H5). */
  readonly schema: string | undefined;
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
    const { ordner, log, abbruch } = this.umgebung;
    const { kennung, schema, paket, mitCode } = this.angaben;
    if (mitCode) {
      await codeAblegen(ordner, paket, kennung, abbruch);
      if (schema !== undefined) {
        await zugangSichern(this.db.installer, this.umgebung, kennung, schema);
      }
    }
    const eintrag = mitCode ? { kennung, version: paket.version, inhaltSumme: paket.inhaltSumme } : undefined;
    const ergebnis = await this.umschalten(eintrag);
    if (ergebnis.ok) {
      return;
    }
    if (ergebnis.anmeldungAbgelehnt !== true || schema === undefined) {
      throw new InstallationsFehler(ergebnis.grund);
    }
    log.warn({ modul: kennung }, 'Anmeldung des Moduls abgelehnt, sein Zugang wird erneuert');
    await zugangErneuern(this.db.installer, this.umgebung, kennung, schema);
    const zweites = await this.umschalten(eintrag);
    if (!zweites.ok) {
      throw new InstallationsFehler(zweites.anmeldungAbgelehnt === true ? `${zweites.grund} Auch ein neues Passwort half nicht.` : zweites.grund);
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
   * dieser Lauf noch nicht umgeschaltet hatte. Der Grund des Fehlschlags soll in den Antrag kommen: Deshalb wirft er nur, wenn sich am Ende
   * die Datenbank nicht fragen lässt, denn dann nimmt sie auch den Antrag nicht an.
   */
  async zuruecknehmen(): Promise<string | undefined> {
    if (!this.umgeschaltet) {
      return undefined;
    }
    const { log, ordner } = this.umgebung;
    const { kennung, vorher } = this.angaben;
    this.umgeschaltet = false;
    let bestaetigt = false;
    try {
      const ergebnis = await this.umschalten(vorher === undefined ? undefined : await mitOrdnerGrund(ordner, vorher));
      bestaetigt = ergebnis.ok;
      if (!ergebnis.ok) {
        log.error({ modul: kennung, grund: kurz(ergebnis.grund) }, 'Der vorige Stand meldet sich nicht');
      }
    } catch (fehler) {
      log.error({ modul: kennung, grund: meldungVon(fehler) }, 'Der vorige Stand ist nicht bestätigt');
    }
    const viewsBleiben = this.angaben.schema !== undefined && (await fremdeViewsGelten(this.db.kern, kennung));
    return this.ruecknahmeSatz(bestaetigt, viewsBleiben);
  }

  /** `viewsBleiben`: Dieser oder ein früherer Lauf hat die Views schon ersetzt; die Rücknahme holt die vorigen nicht zurück. */
  private ruecknahmeSatz(bestaetigt: boolean, viewsBleiben: boolean): string {
    const was = viewsBleiben ? 'Der vorige Code' : 'Der vorige Stand';
    const stand = !this.umgeschaltet
      ? `${was} ließ sich nicht wiederherstellen, der Installer versucht es weiter`
      : bestaetigt
        ? `${was} gilt wieder`
        : `${was} ist wieder eingestellt, aber vom Cockpit nicht bestätigt`;
    if (this.angaben.schema === undefined) {
      return `${stand}.`;
    }
    return viewsBleiben
      ? `${stand}. Die Migrationen bleiben eingespielt, und die Views sind schon die neuen; bitte die vorige Version neu installieren.`
      : `${stand}; die Migrationen bleiben eingespielt.`;
  }

  /** Nach dem Eintrag. Was hier scheitert, steht nur im Log: Das Modul ist installiert. */
  async abschliessen(): Promise<void> {
    await this.zugangSchliessen();
    await this.aufraeumen();
  }

  /** Lässt nur die Ordner des neuen und des vorigen Pakets liegen. Eine Wiederholung derselben Version kennt das vorige nicht und löscht nichts. */
  private async aufraeumen(): Promise<void> {
    const { kennung, paket, vorher } = this.angaben;
    if (vorher?.inhaltSumme === paket.inhaltSumme) {
      return;
    }
    try {
      await alteOrdnerEntfernen(this.umgebung, kennung, [paket.inhaltSumme, ...(vorher === undefined ? [] : [vorher.inhaltSumme])]);
    } catch (fehler) {
      this.umgebung.log.warn({ modul: kennung, grund: (fehler as NodeJS.ErrnoException).code ?? meldungVon(fehler) }, 'Alte Ordner des Moduls nicht entfernt');
    }
  }

  /** Hat das Modul keinen Code mehr, meldet sich auch keiner mehr an. Scheitert es, holt es der Abgleich nach. */
  private async zugangSchliessen(): Promise<void> {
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

/**
 * Löscht im Ordner des Moduls die Pakete, die weder in `behalten` noch im Stand stehen, und Reste mit der Endung `.neu`. Nur echte Ordner,
 * die genau wie eine Prüfsumme heißen: einer Verknüpfung folgt es nicht, und alles andere bleibt.
 */
async function alteOrdnerEntfernen({ ordner, abbruch }: CodeUmgebung, kennung: string, behalten: readonly string[]): Promise<void> {
  const oben = path.join(ordner, kennung);
  const stand = await standLesen(ordner, beschaedigt);
  const bleiben = new Set([...behalten, ...stand.module.filter((eintrag) => eintrag.kennung === kennung).map(({ inhaltSumme }) => inhaltSumme)]);
  if (!(await lstat(oben)).isDirectory()) {
    return;
  }
  for (const eintrag of await readdir(oben, { withFileTypes: true })) {
    if (eintrag.isDirectory() && SUMME.test(eintrag.name.replace(/\.neu$/, '')) && !bleiben.has(eintrag.name)) {
      abbruch?.throwIfAborted();
      await rm(path.join(oben, eintrag.name), { recursive: true, force: true });
    }
  }
}

/** Der Eintrag, mit Grund, wenn sein Ordner nicht stimmt. */
async function mitOrdnerGrund(ordner: string, eintrag: CodeEintrag): Promise<CodeEintrag> {
  const inhalt = await ordnerLesen(ordner, eintrag);
  return inhalt.ok ? eintrag : { ...eintrag, grund: kurz(inhalt.grund) };
}

/** Ein aktives Modul mit Code, wie es die Registry nennt. */
interface InstallierterCode extends CodeEintrag {
  /** `null`: ein Modul ohne `ansicht`, ohne Rolle und Zugang. */
  readonly schema: string | null;
  /** `<host>/<besitzer>/<repo>`, wie in der Herkunft. */
  readonly quelle: string;
}

async function installierteLesen(kern: Abfrager, log: Log): Promise<readonly InstallierterCode[]> {
  const ergebnis = await kern.query<InstallierterCode>(
    `SELECT kennung, paket_version AS version, inhalt_summe AS "inhaltSumme", view_schema AS schema, split_part(herkunft, '@', 1) AS quelle
       FROM cockpit.modul WHERE aktiv AND manifest ? 'code' AND paket_version IS NOT NULL AND inhalt_summe IS NOT NULL ORDER BY kennung`,
  );
  return ergebnis.rows.filter((modul) => {
    const gueltig = eintragGueltig(modul);
    if (!gueltig) {
      log.error({ modul: kurz(modul.kennung) }, 'Ungültiger Eintrag in der Registry: Kennung oder Prüfsumme des Moduls, es bleibt ohne Code');
    }
    return gueltig;
  });
}

/** Module, an denen ein Antrag in Arbeit ist: Deren Code gehört diesem Lauf. */
async function inArbeitLesen(kern: Abfrager): Promise<ReadonlySet<string>> {
  const ergebnis = await kern.query<{ kennung: string }>(`SELECT modul_kennung AS kennung FROM cockpit.eingriff WHERE art = $1 AND status = 'laeuft'`, [INSTALLATION_ART]);
  return new Set(ergebnis.rows.map((zeile) => zeile.kennung));
}

export type PausenZweck = 'code' | 'paket';

export interface Bezug {
  readonly holen: typeof fetch;
  /** `COCKPIT_FREMDER_CODE`. */
  readonly fremderCode: readonly string[];
  /** Die private Quelle; ohne Angabe nur GitHub. */
  readonly zugang?: PrivaterZugang | undefined;
  /**
   * Ob für dieses Modul gerade nichts versucht wird: ohne `zweck` weder Code holen noch einen abgelehnten Zugang erneuern, mit
   * `paket` nur das Nachtragen und Aufheben des Pakets. Beide Pausen sind getrennt.
   */
  readonly ruht: (kennung: string, zweck?: PausenZweck) => boolean;
  /** Es ging nicht; wie lange er ruht, hängt daran, ob es bald gehen kann. */
  readonly ruhenLassen: (kennung: string, art: PaketFehlerArt, zweck?: PausenZweck) => void;
  /** Ob das aufgehobene Paket dieses Standes seit dem Start des Installers schon einmal die Prüfung bestanden hat. */
  readonly geprueft: (stand: string) => boolean;
  readonly geprueftMerken: (stand: string) => void;
}

function ablehnen(grund: string): never {
  throw new PaketFehler('abgelehnt', grund);
}

/** Die Quelle eines installierten Moduls, wenn sein Code hier noch erlaubt sein kann; wirft `PaketFehler`. */
function quelleZu(modul: InstallierterCode, fremderCode: readonly string[], privat?: string): Quelle {
  const quelle = herkunftLesen(modul.quelle, privat);
  if (!quelle.ok) {
    return ablehnen(quelle.grund);
  }
  // Was auch mit gültiger Signatur nicht erlaubt ist, muss niemand liefern.
  const vorab = codeErlaubt(quelle, 'gueltig', fremderCode);
  return vorab.ok ? quelle : ablehnen(vorab.grund);
}

/** Ob das Paket, geholt oder aufgehoben, genau das installierte ist und sein Code hier laufen darf; wirft `PaketFehler`. */
function installiertesPruefen(paket: Paket, modul: InstallierterCode, fremderCode: readonly string[]): void {
  const { quelle } = paket;
  if (paket.inhaltSumme !== modul.inhaltSumme) {
    return ablehnen(`Der Inhalt hinter dem Tag v${modul.version} ist nicht mehr der installierte.`);
  }
  const manifest = manifestAusText(paket.dateien.get(MANIFEST_DATEI) ?? '');
  if (!manifest.ok) {
    return ablehnen(manifest.grund);
  }
  const { kennung, version, quelle: genannt = '' } = manifest.manifest;
  if (kennung !== modul.kennung || version !== modul.version || !istQuelle(genannt, quelle)) {
    return ablehnen('Das Manifest des Pakets passt nicht zum installierten Modul (Kennung, Version oder Quelle).');
  }
  const erlaubnis = codeErlaubt(quelle, signaturPruefenModul(paket, manifest.manifest), fremderCode);
  if (!erlaubnis.ok) {
    return ablehnen(erlaubnis.grund);
  }
}

/** Holt das installierte Paket noch einmal aus seiner Quelle; wirft `PaketFehler`. */
async function ausQuelle(modul: InstallierterCode, { holen, fremderCode, zugang }: Bezug): Promise<Paket> {
  const paket = await paketHolen(quelleZu(modul, fremderCode, zugang?.host), modul.version, holen, zugang);
  installiertesPruefen(paket, modul, fremderCode);
  return paket;
}

/**
 * Das aufgehobene Paket des installierten Standes, wenn es dieselben Prüfungen besteht wie ein geholtes. Die Quelle selbst muss dafür
 * nicht eingerichtet oder erreichbar sein.
 */
async function ausDatenbank(kern: pg.Pool, log: Log, modul: InstallierterCode, { fremderCode }: Bezug): Promise<Paket | undefined> {
  const { kennung, version, inhaltSumme } = modul;
  if (!(await paketDa(kern, kennung, version, inhaltSumme))) {
    return undefined;
  }
  try {
    const archiv = await aufgehobenesHolen(kern, kennung, version, inhaltSumme);
    if (archiv !== undefined) {
      const paket = paketAusArchiv(quelleZu(modul, fremderCode), version, '', archiv);
      installiertesPruefen(paket, modul, fremderCode);
      return paket;
    }
  } catch (fehler) {
    if (!(fehler instanceof PaketFehler)) {
      throw fehler;
    }
  }
  // Ohne Grund: Er könnte Text aus der Datenbank wiedergeben.
  log.warn({ modul: kennung }, 'Aufgehobenes Paket nicht verwendbar, es wird aus der Quelle geholt');
  return undefined;
}

/** Hebt das Paket auf. Scheitert das, bleibt es beim abgelegten Code, und der Abgleich versucht es nach einer Pause wieder. */
async function aufheben(kern: pg.Pool, log: Log, kennung: string, paket: Paket, bezug: Bezug): Promise<void> {
  try {
    await inTransaktion(kern, async (client) => {
      await paketMerken(client, paketEintrag(kennung, paket));
      return true;
    });
  } catch (fehler) {
    bezug.ruhenLassen(kennung, 'spaeter', 'paket');
    log.warn({ modul: kennung, grund: meldungVon(fehler) }, 'Paket des Moduls nicht aufgehoben');
  }
}

/** Ob zum installierten Stand ein Paket liegt, das die Prüfung besteht; geladen wird es dafür nur einmal je Start des Installers. */
async function brauchbarAufgehoben(kern: pg.Pool, { kennung, version, inhaltSumme }: InstallierterCode, bezug: Bezug): Promise<boolean> {
  if (!(await paketDa(kern, kennung, version, inhaltSumme))) {
    return false;
  }
  const stand = `${kennung}:${inhaltSumme}`;
  if (bezug.geprueft(stand)) {
    return true;
  }
  const brauchbar = (await aufgehobenesHolen(kern, kennung, version, inhaltSumme)) !== undefined;
  if (brauchbar) {
    bezug.geprueftMerken(stand);
  }
  return brauchbar;
}

/** Holt das Paket eines Moduls nach, das vor dem Aufheben installiert wurde oder dessen Zeile nicht taugt. Ohne Signatur des Herausgebers gäbe es nichts aufzuheben. */
async function nachtragen(kern: pg.Pool, log: Log, modul: InstallierterCode, bezug: Bezug, dateien: ReadonlyMap<string, Uint8Array>): Promise<void> {
  const { kennung, version } = modul;
  // Erst die billige Frage an die Datenbank: Summe und Signatur rechnet nur, wem das Paket fehlt.
  if (bezug.ruht(kennung, 'paket') || (await brauchbarAufgehoben(kern, modul, bezug)) || !vomHerausgeber(dateien, kennung, version)) {
    return;
  }
  let paket: Paket;
  try {
    paket = await ausQuelle(modul, bezug);
  } catch (fehler) {
    if (!(fehler instanceof PaketFehler)) {
      throw fehler;
    }
    bezug.ruhenLassen(kennung, fehler.art, 'paket');
    log.warn({ modul: kennung, grund: kurz(fehler.message) }, 'Paket des Moduls noch nicht aufgehoben');
    return;
  }
  await aufheben(kern, log, kennung, paket, bezug);
}

function istGrund(fehler: unknown): fehler is PaketFehler | InstallationsFehler {
  return fehler instanceof PaketFehler || fehler instanceof InstallationsFehler;
}

/**
 * Füllt einen fehlenden oder falschen Ordner wieder auf, erst aus der Datenbank, dann aus der Quelle; gibt den Grund zurück, wenn das
 * nicht ging oder die Quelle gerade ruht. Ein richtiger Ordner bleibt; fehlt sein Paket in der Datenbank, wird es nachgetragen.
 */
async function ordnerHerstellen({ kern }: CodeDatenbank, umgebung: CodeUmgebung, modul: InstallierterCode, bezug: Bezug, bisher: CodeEintrag | undefined): Promise<string | undefined> {
  const { kennung } = modul;
  const { ordner, log, abbruch } = umgebung;
  const inhalt = await ordnerLesen(ordner, { kennung, version: modul.version, inhaltSumme: modul.inhaltSumme });
  if (inhalt.ok) {
    await nachtragen(kern, log, modul, bezug, inhalt.dateien);
    return undefined;
  }
  try {
    const aufgehoben = await ausDatenbank(kern, log, modul, bezug);
    if (aufgehoben === undefined && bezug.ruht(kennung)) {
      return bisher?.grund ?? kurz(inhalt.grund);
    }
    const paket = aufgehoben ?? (await ausQuelle(modul, bezug));
    await codeAblegen(ordner, paket, kennung, abbruch);
    if (aufgehoben === undefined) {
      await aufheben(kern, log, kennung, paket, bezug);
    }
    log.info({ modul: kennung }, `Code des Moduls aus der ${aufgehoben === undefined ? 'Quelle' : 'Datenbank'} wiederhergestellt`);
  } catch (fehler) {
    if (!istGrund(fehler)) {
      throw fehler;
    }
    bezug.ruhenLassen(kennung, fehler instanceof PaketFehler ? fehler.art : 'spaeter');
    return nichtHergestellt(fehler);
  }
  return undefined;
}

function nichtHergestellt(fehler: Error): string {
  return kurz(`Der Code ließ sich nicht wiederherstellen: ${fehler.message}`);
}

/** Der Eintrag eines installierten Moduls, mit Grund, wenn sein Code oder Zugang fehlt. */
async function eintragHerstellen(db: CodeDatenbank, umgebung: CodeUmgebung, modul: InstallierterCode, bezug: Bezug, stand: CodeStand): Promise<CodeEintrag> {
  const { installer, kern } = db;
  const { kennung, version, inhaltSumme, schema } = modul;
  const bisher = stand.module.find((anderer) => anderer.kennung === kennung && anderer.inhaltSumme === inhaltSumme);
  const erneuertNach = bisher?.zugangErneuertNach;
  const eintrag = { kennung, version, inhaltSumme, ...(erneuertNach === undefined ? {} : { zugangErneuertNach: erneuertNach }) };
  const grund = await ordnerHerstellen(db, umgebung, modul, bezug, bisher);
  if (grund !== undefined) {
    return { ...eintrag, grund };
  }
  if (schema === null) {
    return eintrag;
  }
  try {
    if ((await zugangSichern(installer, umgebung, kennung, schema)) || stand.nummer === '' || !(await zugangErneuerbar(kern, stand.nummer, kennung, erneuertNach))) {
      return eintrag;
    }
  } catch (fehler) {
    if (!istGrund(fehler)) {
      throw fehler;
    }
    return { ...eintrag, grund: nichtHergestellt(fehler) };
  }
  // Die Datenbank lehnte die Anmeldung ab. Ein Versuch; ob er half, zeigt der nächste Start.
  if (bezug.ruht(kennung)) {
    return bisher ?? eintrag;
  }
  try {
    await zugangErneuern(installer, umgebung, kennung, schema);
    umgebung.log.warn({ modul: kennung }, 'Anmeldung des Moduls abgelehnt, sein Zugang ist erneuert');
  } catch (fehler) {
    if (fehler instanceof ZugangNichtErneuert) {
      umgebung.log.error({ modul: kennung, grund: meldungVon(fehler) }, 'Anmeldung des Moduls abgelehnt und Zugang nicht erneuert, bitte das Modul neu installieren');
    } else if (fehler instanceof InstallationsFehler) {
      umgebung.log.error({ modul: kennung, grund: meldungVon(fehler) }, 'Anmeldung des Moduls abgelehnt und Zugang nicht erneuert, neuer Versuch folgt');
      bezug.ruhenLassen(kennung, 'spaeter');
      // So, wie er jetzt dort steht: Ein Vermerk bleibt, und das Cockpit startet nicht umsonst neu.
      return (await standLesen(umgebung.ordner)).module.find((anderer) => anderer.kennung === kennung) ?? eintrag;
    } else {
      throw fehler;
    }
  }
  return { ...eintrag, zugangErneuertNach: stand.nummer };
}

/** Ob beide Listen dasselbe sagen, gleich in welcher Reihenfolge. */
function gleich(a: readonly CodeEintrag[], b: readonly CodeEintrag[], felder: (eintrag: CodeEintrag) => readonly unknown[]): boolean {
  const form = (module: readonly CodeEintrag[]): string => JSON.stringify(module.map((eintrag) => JSON.stringify(felder(eintrag))).sort());
  return form(a) === form(b);
}

/** Was das Cockpit lädt; der Wortlaut eines Grundes ändert daran nichts. */
const geladenes = ({ kennung, version, inhaltSumme, grund }: CodeEintrag): readonly unknown[] => [kennung, version, inhaltSumme, grund !== undefined];
const alles = ({ kennung, version, inhaltSumme, grund, zugangErneuertNach }: CodeEintrag): readonly unknown[] => [kennung, version, inhaltSumme, grund, zugangErneuertNach];

/**
 * Bringt das Verzeichnis auf den Stand der Registry: fehlenden Code holen, fehlende Pakete nachtragen, fehlende Zugänge anlegen, den Stand berichtigen und schließen,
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
  const installiert = await installierteLesen(kern, log);
  const inArbeit = await inArbeitLesen(kern);
  await beschaedigteZugaengeErsetzen(umgebung);

  const soll = stand.module.filter(({ kennung }) => inArbeit.has(kennung));
  for (const modul of installiert.filter(({ kennung }) => !soll.some((eintrag) => eintrag.kennung === kennung))) {
    soll.push(await eintragHerstellen({ installer, kern }, umgebung, modul, bezug, stand));
  }

  const gruende = (module: readonly CodeEintrag[]): Map<string, string | undefined> => new Map(module.map(({ kennung, grund }) => [kennung, grund]));
  const bisher = gruende(stand.module);
  const andererGrund = soll.filter(({ kennung, grund }) => bisher.get(kennung) !== grund);
  for (const { kennung, grund } of andererGrund.filter((eintrag) => eintrag.grund !== undefined)) {
    log.warn({ modul: kennung, grund }, 'Code des Moduls fehlt');
  }
  // Noch einmal gelesen: Wer einen neuen Zugang bekam, hat dort jetzt einen Vermerk und braucht einen neuen Stand.
  const abgelegt = defekt ? stand : await standLesen(ordner);
  if (defekt || stand.nummer === '' || !gleich(abgelegt.module, soll, geladenes)) {
    const { nummer } = await standSetzen(ordner, soll, abbruch);
    log.info({ stand: nummer, module: soll.map(({ kennung }) => kennung) }, 'Stand der Module berichtigt');
  } else if (!gleich(abgelegt.module, soll, alles)) {
    abbruch?.throwIfAborted();
    await imVerzeichnis(() => standSchreiben(ordner, { nummer: stand.nummer, module: soll }));
  }

  for (const kennung of (await zugaengeLesen(ordner)).keys()) {
    if (!inArbeit.has(kennung) && !installiert.some((modul) => modul.kennung === kennung && modul.schema !== null)) {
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
