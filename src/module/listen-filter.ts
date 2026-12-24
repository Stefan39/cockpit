/**
 * Die Filter der Modulliste (COPI-260) zwischen Adresse und Seite — reine Funktionen. Die Adresse trägt
 * `f_<spalte>=<wert>`, `-` heißt „ohne Wert". Ein leerer oder mehrfach angegebener Parameter und eine Spalte, die der
 * Block nicht unter `filter` nennt, werden übergangen. Alle Links behalten den Filter.
 */
import { modulStatusAnsicht } from './ansicht.js';
import type { ModulBlock } from './block.js';
import { FILTER_LEER } from './kennzahlen-ansicht.js';
import { filterbarerWert, type ListenFilter } from './liste-detail.js';

/** Der Filter aus den Parametern der Adresse, in der Reihenfolge von `block.filter`. */
export function listenFilterAus(anfrage: unknown, block: ModulBlock): ListenFilter {
  const parameter = anfrage as Readonly<Record<string, unknown>>;
  return Object.fromEntries(
    (block.filter ?? []).flatMap((spalte): [string, string | null][] => {
      const wert = parameter[`f_${spalte}`];
      return typeof wert === 'string' && wert !== '' ? [[spalte, wert === FILTER_LEER ? null : wert]] : [];
    }),
  );
}

export function istGefiltert(filter: ListenFilter): boolean {
  return Object.keys(filter).length > 0;
}

/** `pfad` mit den Filter-Parametern; ohne Filter unverändert. */
export function adresseMitFilter(pfad: string, filter: ListenFilter): string {
  const parameter = new URLSearchParams(Object.entries(filter).map(([spalte, wert]) => [`f_${spalte}`, wert ?? FILTER_LEER])).toString();
  return parameter === '' ? pfad : `${pfad}${pfad.includes('?') ? '&' : '?'}${parameter}`;
}

/** Die Einträge (Zeilen, Kacheln, Chips) mit dem Filter in ihrem Link. */
export function mitFilter<T extends { readonly href: string }>(eintraege: readonly T[], filter: ListenFilter): readonly T[] {
  return eintraege.map((eintrag) => ({ ...eintrag, href: adresseMitFilter(eintrag.href, filter) }));
}

/** Ein Auswahlfeld des Filterformulars, wie `partials/auswahl` es erwartet. */
interface FilterFeld {
  readonly id: string;
  readonly name: string;
  readonly label: string;
  readonly werte: readonly { readonly wert: string; readonly text: string }[];
  readonly aktuell: string | undefined;
}

export interface FilterLeiste {
  readonly action: string;
  readonly felder: readonly FilterFeld[];
  /** Der Chip `?status=` der Kacheln, den das Formular mitträgt. */
  readonly status: string | undefined;
  /** Nur, wenn gefiltert ist. */
  readonly aufheben: string | undefined;
}

function filterFeld(block: ModulBlock, spalte: string, werte: readonly (string | null)[], gewaehlt: string | null | undefined): FilterFeld {
  const text = (wert: string | null): string => {
    if (wert === null) {
      return 'ohne Wert';
    }
    return spalte === 'status' ? modulStatusAnsicht(wert, block.statuswoerter).wort : wert;
  };
  // Ein gewählter Wert, den die (begrenzte) Liste nicht nennt, bleibt im Feld sichtbar.
  const fehlt = gewaehlt !== undefined && !werte.includes(gewaehlt) && (gewaehlt === null || filterbarerWert(gewaehlt));
  return {
    id: `filter-${spalte}`,
    name: `f_${spalte}`,
    label: block.spalten.find((kandidat) => kandidat.name === spalte)?.label ?? spalte,
    werte: (fehlt ? [...werte, gewaehlt] : werte).map((wert) => ({ wert: wert ?? FILTER_LEER, text: text(wert) })),
    aktuell: gewaehlt === null ? FILTER_LEER : gewaehlt,
  };
}

/** Nur eigene Einträge: eine Spalte darf `constructor` heißen. */
function eigenerWert<T>(objekt: Readonly<Record<string, T>>, name: string): T | undefined {
  return Object.hasOwn(objekt, name) ? objekt[name] : undefined;
}

/** Das Filterformular der Modulseite; `undefined`, wenn der Block keine Filter deklariert. */
export function filterLeiste(
  kennung: string,
  block: ModulBlock,
  werte: Readonly<Record<string, readonly (string | null)[]>>,
  filter: ListenFilter,
  status?: string,
): FilterLeiste | undefined {
  if (block.filter === undefined) {
    return undefined;
  }
  const action = `/module/${encodeURIComponent(kennung)}`;
  return {
    action,
    felder: block.filter.map((spalte) => filterFeld(block, spalte, eigenerWert(werte, spalte) ?? [], eigenerWert(filter, spalte))),
    status,
    aufheben: istGefiltert(filter) ? `${action}${status === undefined ? '' : `?status=${encodeURIComponent(status)}`}` : undefined,
  };
}
