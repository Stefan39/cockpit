/**
 * Typen für `pwa.js`, damit die Tests das Browser-Skript typgeprüft einbinden. Das Skript selbst ist reines JavaScript
 * ohne Build-Schritt und wird unverändert ausgeliefert.
 */
export type PushZugang = 'home_bildschirm' | 'nicht_unterstuetzt' | 'abgelehnt' | 'erlaubt' | 'moeglich';

export interface PushUmgebung {
  readonly ios: boolean;
  readonly standalone: boolean;
  readonly serviceWorker: boolean;
  readonly pushManager: boolean;
  readonly notification: boolean;
  readonly erlaubnis: 'default' | 'granted' | 'denied' | undefined;
}

export function istIos(userAgent: string, plattform: string, beruehrungspunkte: number): boolean;
export function pushZugang(umgebung: PushUmgebung): PushZugang;
export function schluesselBytes(schluessel: string): Uint8Array;

/** Was `neuLadenFaellig` braucht (COPI-105). */
export interface NeuLadenLage {
  readonly jetzt: number;
  readonly geladenUm: number;
  readonly taktSekunden: number;
  readonly sichtbar: boolean;
  readonly online: boolean;
  readonly beschaeftigt: boolean;
}

/** Das Stück Dokument, das `formularBeschaeftigt` liest. */
export interface FormularDokument {
  readonly activeElement: { readonly tagName: string; readonly isContentEditable?: boolean } | null;
  querySelectorAll(auswahl: string): Iterable<{
    readonly type: string;
    readonly value: string;
    readonly defaultValue?: string;
    readonly checked: boolean;
    readonly defaultChecked: boolean;
    readonly options?: Iterable<{ readonly selected: boolean; readonly defaultSelected: boolean }>;
  }>;
}

export function neuLadenFaellig(lage: NeuLadenLage): boolean;
export function formularBeschaeftigt(dokument: FormularDokument): boolean;
/** Die Zahl für das App-Symbol aus `data-posteingang-gesamt` (COPI-116). */
export function symbolZahl(wert: unknown): number | undefined;
/** Ob ein aufklappbarer Bereich offen ist (COPI-122): `auf`/`zu` aus dem Speicher, sonst der Stand des Servers. */
export function bereichOffen(gemerkt: string | null, standard: boolean): boolean;

/** Das Stück Dokument, das `schubladeVerdrahten` braucht (COPI-259). */
export interface SchubladeElement {
  setAttribute(name: string, wert: string): void;
  removeAttribute(name: string): void;
  addEventListener(art: 'click', hoerer: (ereignis: { preventDefault(): void }) => void): void;
  focus(): void;
}

/** Der Fenster-Teil, der die `lg`-Grenze meldet (`matchMedia`). */
export interface SchubladeFenster {
  readonly location: { readonly hash: string; readonly pathname: string; readonly search: string };
  readonly history: { replaceState(zustand: null, titel: string, adresse: string): void };
  matchMedia(abfrage: string): { addEventListener(art: 'change', hoerer: (ereignis: { readonly matches: boolean }) => void): void };
}

export interface SchubladeDokument {
  readonly defaultView?: SchubladeFenster | null;
  readonly documentElement: { readonly classList: { add(klasse: string): void } };
  readonly body: { readonly classList: { add(klasse: string): void; remove(klasse: string): void } };
  querySelector(auswahl: string): SchubladeElement | null;
  querySelectorAll(auswahl: string): Iterable<SchubladeElement>;
  addEventListener(art: 'keydown', hoerer: (ereignis: { readonly key: string }) => void): void;
}

/** Die Schublade der Seitennavigation: Knopf, Hintergrund, Escape, Fokus zurück an den Menüknopf. */
export function schubladeVerdrahten(dokument: SchubladeDokument): void;

/** Ein Reiter der Glocke (COPI-259), soweit `glockeReiterWaehlen` ihn liest und setzt. */
export interface GlockeReiter {
  readonly dataset: { readonly reiter?: string };
  setAttribute(name: string, wert: string): void;
}

/** Die Liste der Glocke: `dataset.reiter` blendet die Einträge der anderen Gruppen aus. */
export interface GlockeListe {
  readonly dataset: { reiter?: string };
}

export function glockeReiterWaehlen<T extends GlockeReiter>(reiter: readonly T[], liste: GlockeListe, wahl: string | undefined): T | undefined;
export function naechsterReiter(index: number, taste: string, anzahl: number): number | undefined;
