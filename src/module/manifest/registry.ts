/**
 * Die Registry als Manifeste (COPI-258): was die aktiven Module dem Cockpit geben — Menü, Widgets, Ereignisse, Rechte —
 * in einer Form, egal ob ein Modul als `cockpit:`-Block (Bestand vor 1.9.0) oder mit Manifest eingespielt wurde.
 *
 * `registryLesen` liest bei jedem Aufruf frisch (nie zwischengespeichert, wie `aktiveModule`) und prüft jede Zeile für
 * sich: eine Zeile mit kaputtem Block oder Manifest landet in `fehlerhafte`, die übrigen Module bleiben. Es wirft nie
 * wegen einer einzelnen Zeile — anders als `aktiveModule`, das für die Bestandsaufrufer weiter wirft.
 *
 * Die Lesefunktionen sind rein. **Sichtbarkeit** gilt nach der bestehenden Regel `modulZugriffErlaubt`
 * (`../sichtbarkeit.ts`), keiner zweiten: ein Modul, das der Zugang nicht sehen darf, steuert nichts bei. Ein Eintrag mit
 * `recht` braucht zusätzlich das Recht: ein Kernrecht per `hatRecht`, ein eigenes Modulrecht gilt in Etappe 1 mit dem
 * sichtbaren Modul (Rollen kommen in Etappe 2).
 *
 * Der Kern steuert Widgets (`kern.<kennung>`) für jeden Zugang mit Sitzung und zweitem Faktor und seine Ereignisse
 * bei; Menüeinträge hat er in Etappe 1 keine.
 */
import { hatRecht, RECHTE, type Recht, type Zugang } from '../../auth/berechtigung.js';
import type { Abfrager } from '../../auth/protokoll.js';
import { BETREUER_ZUGRIFF_STANDARD, istBetreuerZugriff, JUENGSTER_ZUGRIFF, type BetreuerZugriff } from '../betreuer-zugriff.js';
import { modulBlockPruefen, type ModulBlock } from '../block.js';
import { angemeldetMitFaktor, modulZugriffErlaubt } from '../sichtbarkeit.js';
import { manifestAusBlock } from './aus-block.js';
import { KERN_KENNUNG, KERN_MANIFEST } from './kern.js';
import { manifestPruefen, type ModulManifest } from './schema.js';

export interface RegistriertesModul {
  readonly kennung: string;
  readonly version: number;
  readonly manifest: ModulManifest;
  /** true: kein Manifest in der Zeile, es wurde aus dem Block abgeleitet. */
  readonly ausBestand: boolean;
  /** Der gespeicherte Block (bei einer Manifest-Zeile gleich `manifest.ansicht`); für `modulZugriffErlaubt`. */
  readonly block: ModulBlock;
  readonly betreuerZugriff: BetreuerZugriff;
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
}

type ZeileErgebnis = { readonly ok: true; readonly modul: RegistriertesModul } | { readonly ok: false; readonly grund: string };

function zeileLesen(zeile: Zeile): ZeileErgebnis {
  const block = modulBlockPruefen(zeile.block);
  if (!block.ok) {
    return { ok: false, grund: block.grund };
  }
  const betreuerZugriff = istBetreuerZugriff(zeile.betreuer_zugriff) ? zeile.betreuer_zugriff : BETREUER_ZUGRIFF_STANDARD;
  const gemeinsam = { kennung: zeile.kennung, version: zeile.version, block: block.block, betreuerZugriff };
  if (zeile.manifest === null) {
    return { ok: true, modul: { ...gemeinsam, manifest: manifestAusBlock(block.block), ausBestand: true } };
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
  const ergebnis = await db.query<Zeile>(
    `SELECT m.kennung, m.version::int AS version, m.block, m.manifest, z.stufe AS betreuer_zugriff
       FROM cockpit.modul m
       LEFT JOIN (${JUENGSTER_ZUGRIFF}) z ON z.modul_kennung = m.kennung
      WHERE m.aktiv = true
      ORDER BY m.kennung`,
  );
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

/** Kein Recht verlangt, ein Kernrecht gehalten oder ein Modulrecht (gilt mit dem sichtbaren Modul). */
function rechtErfuellt(zugang: Zugang, recht: string | undefined): boolean {
  return recht === undefined || !istKernrecht(recht) || hatRecht(zugang, recht);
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

export function menueEintraege(stand: RegistryStand, zugang: Zugang): MenueEintrag[] {
  return sichtbareModule(stand, zugang).flatMap((modul) =>
    modul.manifest.menue
      .filter((eintrag) => rechtErfuellt(zugang, eintrag.recht))
      .map((eintrag) => ({
        schluessel: schluessel(modul.kennung, eintrag.kennung),
        modul: modul.kennung,
        gruppe: { kennung: modul.manifest.gruppe.kennung, name: modul.manifest.gruppe.name },
        text: eintrag.text,
        pfad: eintrag.pfad,
        badge: eintrag.badge ?? false,
      })),
  );
}

export interface WidgetEintrag {
  readonly schluessel: string;
  readonly modul: string;
  readonly titel: string;
  readonly groessen: { readonly min: string; readonly standard: string };
}

export function widgetKatalog(stand: RegistryStand, zugang: Zugang): WidgetEintrag[] {
  if (!angemeldetMitFaktor(zugang)) {
    return [];
  }
  const kern = KERN_MANIFEST.widgets
    .filter((widget) => widget.recht === undefined || hatRecht(zugang, widget.recht))
    .map((widget) => ({ schluessel: schluessel(KERN_KENNUNG, widget.kennung), modul: KERN_KENNUNG, titel: widget.titel, groessen: widget.groessen }));
  const module = sichtbareModule(stand, zugang).flatMap((modul) =>
    modul.manifest.widgets
      .filter((widget) => rechtErfuellt(zugang, widget.recht))
      .map((widget) => ({ schluessel: schluessel(modul.kennung, widget.kennung), modul: modul.kennung, titel: widget.titel, groessen: widget.groessen })),
  );
  return [...kern, ...module];
}

export interface EreignisArt {
  readonly schluessel: string;
  readonly modul: string;
  readonly name: string;
  readonly schwere: string;
}

/** Alle Ereignisarten, die der Kern und die aktiven Module melden können — unabhängig vom Zugang. */
export function ereignisArten(stand: RegistryStand): EreignisArt[] {
  const kern = KERN_MANIFEST.ereignisse.map((e) => ({ schluessel: schluessel(KERN_KENNUNG, e.kennung), modul: KERN_KENNUNG, name: e.name, schwere: e.schwere }));
  const module = stand.module.flatMap((modul) =>
    modul.manifest.ereignisse.map((e) => ({ schluessel: schluessel(modul.kennung, e.kennung), modul: modul.kennung, name: e.name, schwere: e.schwere })),
  );
  return [...kern, ...module];
}

/** Die Rechte, die Module deklarieren (`<modul>.<kennung>`); die Kernrechte stehen in `auth/berechtigung.ts`. */
export function modulRechte(stand: RegistryStand): { readonly schluessel: string; readonly name: string; readonly beschreibung: string }[] {
  return stand.module.flatMap((modul) =>
    modul.manifest.rechte.map((recht) => ({ schluessel: schluessel(modul.kennung, recht.kennung), name: recht.name, beschreibung: recht.beschreibung })),
  );
}
