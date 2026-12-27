/**
 * Die Registry als Manifeste (COPI-258): was die aktiven Module dem Cockpit geben — Menü, Widgets, Ereignisse, Rechte —
 * in einer Form, egal ob ein Modul als `cockpit:`-Block (Bestand vor 1.9.0) oder mit Manifest eingespielt wurde.
 *
 * `registryLesen` liest bei jedem Aufruf frisch (nie zwischengespeichert, wie `aktiveModule`) und prüft jede Zeile für
 * sich: eine Zeile mit kaputtem Block oder Manifest oder mit der Kennung des Kerns landet in `fehlerhafte`, die übrigen
 * Module bleiben. Es wirft nie wegen einer einzelnen Zeile — anders als `aktiveModule`, das bei einem kaputten Block für
 * die Bestandsaufrufer weiter wirft und die Zeile `kern` auslässt. Beide lesen mit derselben Abfrage
 * (`AKTIVE_MODULE_MIT_ZUGRIFF_SQL`).
 *
 * Die Lesefunktionen sind rein. **Sichtbarkeit** gilt nach der bestehenden Regel `modulZugriffErlaubt`
 * (`../sichtbarkeit.ts`), keiner zweiten: ein Modul, das der Zugang nicht sehen darf, steuert nichts bei. Ein Eintrag mit
 * `recht` braucht zusätzlich das Recht: ein Kernrecht per `hatRecht`, ein eigenes Modulrecht per `hatModulRecht` (COPI-260).
 *
 * Der Kern steuert Widgets (`kern.<kennung>`) für jeden Zugang mit Sitzung und zweitem Faktor und seine Ereignisse
 * bei; sein Menü (Betrieb: Agenten, Zeitplan, Freigaben, E9) steht vor dem der Module.
 */
import { hatModulRecht, hatRecht, RECHTE, type Recht, type Zugang } from '../../auth/berechtigung.js';
import type { Abfrager } from '../../auth/protokoll.js';
import { AKTIVE_MODULE_MIT_ZUGRIFF_SQL, betreuerZugriffOderStandard, type BetreuerZugriff } from '../betreuer-zugriff.js';
import { blockOhneManifestPruefen, hatAnsicht, type BlockOhneAnsicht, type ModulBlock } from '../block.js';
import { gespeicherterBlock } from '../modul-speicher.js';
import { lizenzFeld, type LizenzZeile } from '../lizenz-speicher.js';
import type { ModulLizenz } from '../lizenz.js';
import { angemeldetMitFaktor, modulRuht, modulZugriffErlaubt } from '../sichtbarkeit.js';
import { modulOrt, type ModulOrt } from '../view-zugang.js';
import { manifestAusBlock } from './aus-block.js';
import { KERN_KENNUNG, KERN_MANIFEST } from './kern.js';
import { KERN_KENNUNG_MELDUNG, manifestPruefen, type ModulManifest, type WIDGET_GROESSEN } from './schema.js';

/** Eine Größe im Raster der Übersicht (`1x1` … `3x2`). */
export type WidgetGroesse = (typeof WIDGET_GROESSEN)[number];
type ModulArt = ModulManifest['art'];

export interface RegistriertesModul {
  readonly kennung: string;
  readonly version: number;
  readonly manifest: ModulManifest;
  /** true: kein Manifest in der Zeile, es wurde aus dem Block abgeleitet. */
  readonly ausBestand: boolean;
  /** Der gespeicherte Block (bei einer Manifest-Zeile gleich `manifest.ansicht`); für `modulZugriffErlaubt`. */
  readonly block: ModulBlock | BlockOhneAnsicht;
  readonly betreuerZugriff: BetreuerZugriff;
  /** Das Schema der Views (COPI-261), wie `AktivesModul.viewSchema`. */
  readonly viewSchema: string;
  /** Als Paket installiert, wie `AktivesModul.installiert`. */
  readonly installiert: boolean;
  /** Die Inhaltssumme des installierten Pakets, wie `AktivesModul.inhaltSumme`. */
  readonly inhaltSumme?: string;
  /** Nur bei einem Modul aus der privaten Quelle, wie `AktivesModul.lizenz`. */
  readonly lizenz?: ModulLizenz;
}

export interface RegistryStand {
  readonly module: readonly RegistriertesModul[];
  readonly fehlerhafte: readonly { readonly kennung: string; readonly grund: string }[];
}

interface Zeile {
  kennung: string;
  version: number;
  block: unknown;
  manifest: unknown;
  betreuer_zugriff: string | null;
  inhalt_summe: string | null;
  view_schema: string | null;
  paket_version: string | null;
  lizenz: LizenzZeile | null;
}

type ZeileErgebnis = { readonly ok: true; readonly modul: RegistriertesModul } | { readonly ok: false; readonly grund: string };

function zeileLesen(zeile: Zeile): ZeileErgebnis {
  if (zeile.kennung === KERN_KENNUNG) {
    return { ok: false, grund: KERN_KENNUNG_MELDUNG };
  }
  const block = gespeicherterBlock(zeile.kennung, zeile.block, zeile.manifest);
  if (!block.ok) {
    return { ok: false, grund: block.grund };
  }
  const betreuerZugriff = betreuerZugriffOderStandard(zeile.betreuer_zugriff);
  const gemeinsam = { kennung: zeile.kennung, version: zeile.version, block: block.block, betreuerZugriff, ...modulOrt(zeile.view_schema, zeile.paket_version), ...(zeile.inhalt_summe === null ? {} : { inhaltSumme: zeile.inhalt_summe }), ...lizenzFeld(zeile.lizenz) };
  if (zeile.manifest === null && hatAnsicht(block.block)) {
    const ohneManifest = blockOhneManifestPruefen(block.block);
    return ohneManifest === undefined ? { ok: true, modul: { ...gemeinsam, manifest: manifestAusBlock(block.block), ausBestand: true } } : { ok: false, grund: ohneManifest };
  }
  const manifest = manifestPruefen(zeile.manifest);
  if (!manifest.ok) {
    return { ok: false, grund: manifest.grund };
  }
  if (manifest.manifest.kennung !== zeile.kennung) {
    return { ok: false, grund: `Die Kennung des Manifests („${manifest.manifest.kennung}“) weicht von der der Zeile („${zeile.kennung}“) ab.` };
  }
  return { ok: true, modul: { ...gemeinsam, manifest: manifest.manifest, ausBestand: false } };
}

/** Alle aktiven Module nach Kennung, je Zeile geprüft; kaputte Zeilen in `fehlerhafte`. Pro Anfrage frisch gelesen. */
export async function registryLesen(db: Abfrager): Promise<RegistryStand> {
  const ergebnis = await db.query<Zeile>(AKTIVE_MODULE_MIT_ZUGRIFF_SQL);
  const module: RegistriertesModul[] = [];
  const fehlerhafte: { kennung: string; grund: string }[] = [];
  for (const zeile of ergebnis.rows) {
    const gelesen = zeileLesen(zeile);
    if (gelesen.ok) {
      module.push(gelesen.modul);
    } else {
      fehlerhafte.push({ kennung: zeile.kennung, grund: gelesen.grund });
    }
  }
  return { module, fehlerhafte };
}

const schluessel = (modul: string, kennung: string): string => `${modul}.${kennung}`;

function istKernrecht(recht: string): recht is Recht {
  return (RECHTE as readonly string[]).includes(recht);
}

/** Kein Recht verlangt, ein Kernrecht gehalten oder das Modulrecht dieses Moduls gehalten (`hatModulRecht`, COPI-260). */
function rechtErfuellt(zugang: Zugang, modul: string, recht: string | undefined): boolean {
  if (recht === undefined) {
    return true;
  }
  return istKernrecht(recht) ? hatRecht(zugang, recht) : hatModulRecht(zugang, modul, recht);
}

/** Die Module, die der Zugang sehen darf (eine Regel: `modulZugriffErlaubt`). */
function sichtbareModule(stand: RegistryStand, zugang: Zugang): readonly RegistriertesModul[] {
  return stand.module.filter((modul) => modulZugriffErlaubt(zugang, modul));
}

export interface MenueEintrag {
  readonly schluessel: string;
  readonly modul: string;
  readonly gruppe: { readonly kennung: string; readonly name: string };
  readonly text: string;
  readonly pfad: string;
  readonly badge: boolean;
}

/** Das Menü des Kerns (E9): nur mit Sitzung und zweitem Faktor, Freigaben nur mit konfigurierter Repo-Wache. */
function kernMenue(zugang: Zugang): MenueEintrag[] {
  if (!angemeldetMitFaktor(zugang)) {
    return [];
  }
  return KERN_MANIFEST.menue
    .filter((eintrag) => (eintrag.recht === undefined || hatRecht(zugang, eintrag.recht)) && (eintrag.nurMitRepoWache !== true || zugang.freigaben !== undefined))
    .map((eintrag) => ({
      schluessel: schluessel(KERN_KENNUNG, eintrag.kennung),
      modul: KERN_KENNUNG,
      gruppe: { kennung: KERN_MANIFEST.gruppe.kennung, name: KERN_MANIFEST.gruppe.name },
      text: eintrag.text,
      pfad: eintrag.pfad,
      badge: false,
    }));
}

/** Ob der Code des installierten Pakets geladen ist; ohne ihn führte ein Menüeintrag des Moduls ins Leere. */
function codeDa({ manifest, inhaltSumme }: RegistriertesModul, geladenerCode: ReadonlySet<string>): boolean {
  return manifest.code === undefined || (inhaltSumme !== undefined && geladenerCode.has(inhaltSumme));
}

/** `geladenerCode`: die Inhaltssummen der geladenen Pakete. Ein Modul mit Code, das nicht dabei ist, hat keine Menüeinträge. */
export function menueEintraege(stand: RegistryStand, zugang: Zugang, geladenerCode: ReadonlySet<string> = new Set()): MenueEintrag[] {
  const module = sichtbareModule(stand, zugang).filter((modul) => codeDa(modul, geladenerCode)).flatMap((modul) =>
    modul.manifest.menue
      .filter((eintrag) => rechtErfuellt(zugang, modul.kennung, eintrag.recht))
      .map((eintrag) => ({
        schluessel: schluessel(modul.kennung, eintrag.kennung),
        modul: modul.kennung,
        gruppe: { kennung: modul.manifest.gruppe.kennung, name: modul.manifest.gruppe.name },
        text: eintrag.text,
        pfad: eintrag.pfad,
        badge: eintrag.badge ?? false,
      })),
  );
  return [...kernMenue(zugang), ...module];
}

/**
 * Ein Widget im Katalog eines Zugangs (COPI-258/259). `quelle` sagt, woher seine Daten kommen: `kern` (die Leser des
 * Kerns), `bestand` (die Übersicht eines Bestandsmoduls, gerechnet wie das Dashboard der Übersicht) oder `modul` (die
 * View aus dem Manifest, `view`). `modulArt` ist die Art des Moduls (`fach`/`betrieb`), beim Kern `undefined`.
 */
export interface WidgetEintrag {
  readonly schluessel: string;
  readonly modul: string;
  readonly titel: string;
  readonly groessen: { readonly min: WidgetGroesse; readonly standard: WidgetGroesse };
  readonly quelle: 'kern' | 'bestand' | 'modul';
  readonly modulArt: ModulArt | undefined;
  /** Nur bei `quelle: 'modul'`: die vom Schema geprüfte View (`v_modul_…`). */
  readonly view?: string;
  /** Nur bei `quelle: 'modul'`: wo diese View liegt und ob nur die Leserolle sie liest (COPI-261). */
  readonly ort?: ModulOrt;
  /** Nur bei `quelle: 'modul'`: die Spalte, deren Wert der E-Mail des angemeldeten Kontos gleichen muss (COPI-260). */
  readonly konto?: string | undefined;
  /** Nur bei `quelle: 'modul'`: die Spalte mit der Zeilen-`id` des Moduls; die Zeile führt auf deren Detailseite (COPI-260). */
  readonly verweis?: string | undefined;
}

/** Die Quelle eines Modul-Widgets: ein aus dem Block abgeleitetes Manifest trägt nur die Übersicht des Bestands. */
function modulWidget(modul: RegistriertesModul, widget: ModulManifest['widgets'][number]): WidgetEintrag {
  const gemeinsam = { schluessel: schluessel(modul.kennung, widget.kennung), modul: modul.kennung, titel: widget.titel, groessen: widget.groessen, modulArt: modul.manifest.art };
  return modul.ausBestand ? { ...gemeinsam, quelle: 'bestand' } : { ...gemeinsam, ...widget.quelle, quelle: 'modul', ort: { viewSchema: modul.viewSchema, installiert: modul.installiert } };
}

export function widgetKatalog(stand: RegistryStand, zugang: Zugang, jetzt: Date = new Date()): WidgetEintrag[] {
  if (!angemeldetMitFaktor(zugang)) {
    return [];
  }
  const kern = KERN_MANIFEST.widgets
    .filter((widget) => widget.recht === undefined || hatRecht(zugang, widget.recht))
    .map((widget): WidgetEintrag => ({ schluessel: schluessel(KERN_KENNUNG, widget.kennung), modul: KERN_KENNUNG, titel: widget.titel, groessen: widget.groessen, quelle: 'kern', modulArt: undefined }));
  // Ein ruhendes Modul (COPI-261) bietet keine Widgets an und lädt keine; Menü und Rechte bleiben.
  const laufende = sichtbareModule(stand, zugang).filter((modul) => !modulRuht(modul, jetzt));
  const module = laufende.flatMap((modul) =>
    modul.manifest.widgets.filter((widget) => rechtErfuellt(zugang, modul.kennung, widget.recht)).map((widget) => modulWidget(modul, widget)),
  );
  return [...kern, ...module];
}

export interface EreignisArt {
  readonly schluessel: string;
  readonly modul: string;
  readonly name: string;
  readonly schwere: string;
  /** Wer das Ereignis sehen darf (ein Kernrecht oder ein Modulrecht); ohne Angabe jeder, der das Modul sieht. */
  readonly recht?: string;
}

/** Alle Ereignisarten, die der Kern und die aktiven Module melden können — unabhängig vom Zugang. */
export function ereignisArten(stand: RegistryStand): EreignisArt[] {
  const kern = KERN_MANIFEST.ereignisse.map((e) => ({ schluessel: schluessel(KERN_KENNUNG, e.kennung), modul: KERN_KENNUNG, name: e.name, schwere: e.schwere, ...(e.recht === undefined ? {} : { recht: e.recht }) }));
  const module = stand.module.flatMap((modul) =>
    modul.manifest.ereignisse.map((e) => ({ schluessel: schluessel(modul.kennung, e.kennung), modul: modul.kennung, name: e.name, schwere: e.schwere, ...(e.recht === undefined ? {} : { recht: e.recht }) })),
  );
  return [...kern, ...module];
}

/**
 * Der Name einer Ereignisart in Listen, Mail, Push und Kanälen (COPI-280): bei Modulen „<Modulname>: <Ereignisname>",
 * weil zwei Module dasselbe melden können; beim Kern nur der Name, ebenso wenn er das Modul schon als Wort nennt. Die
 * Glocke zeigt das Modul getrennt und nimmt `art.name`. Leerraum und Zeilenumbrüche aus dem Manifest werden zusammengezogen.
 */
export function ereignisAnzeigeName(stand: RegistryStand, art: EreignisArt): string {
  if (art.modul === KERN_KENNUNG) {
    return art.name;
  }
  const modulName = eineZeile(stand.module.find((modul) => modul.kennung === art.modul)?.manifest.name ?? art.modul);
  const name = eineZeile(art.name);
  return nenntAlsWort(name, modulName) ? name : `${modulName}: ${name}`;
}

function eineZeile(text: string): string {
  return text.replace(/\s+/gu, ' ').trim();
}

/** Steht `wort` in `text`, ohne Teil eines längeren Wortes zu sein? */
function nenntAlsWort(text: string, wort: string): boolean {
  const muster = wort.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![\\p{L}\\p{N}])${muster}(?![\\p{L}\\p{N}])`, 'u').test(text);
}

/** Die Rechte, die Module deklarieren (`<modul>.<kennung>`); die Kernrechte stehen in `auth/berechtigung.ts`. */
export function modulRechte(stand: RegistryStand): { readonly schluessel: string; readonly name: string; readonly beschreibung: string }[] {
  return stand.module.flatMap((modul) =>
    modul.manifest.rechte.map((recht) => ({ schluessel: schluessel(modul.kennung, recht.kennung), name: recht.name, beschreibung: recht.beschreibung })),
  );
}
