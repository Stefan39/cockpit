/**
 * Die Regeln der Moduleinstellungen (COPI-261): ob ein Wert zu seinem Feld aus dem Manifest passt, was gilt (gespeichert,
 * Standard oder nichts) und welche Pflichtwerte fehlen. Reine Funktionen ohne Datenbank und ohne Oberfläche.
 *
 * Ein gespeicherter Wert, der nicht mehr zum Manifest passt (Auswahl entfernt, Typ geändert), zählt als nicht gesetzt.
 * Der Grund einer Ablehnung nennt nie den Wert.
 */
import { domainListe, domainVerweise } from './block.js';
import type { ManifestEinstellung, ModulManifest } from './manifest/schema.js';

export type EinstellungWert = string | number | boolean;

/** Was gespeichert ist; von einem Secret ist nur bekannt, dass es da ist. */
export type GespeicherterWert = { readonly wert: EinstellungWert } | { readonly geheim: true };

export interface EinstellungAnsicht {
  readonly feld: ManifestEinstellung;
  /** Fehlt bei `herkunft: 'fehlt'` und immer bei einem Secret. */
  readonly wert?: EinstellungWert;
  readonly herkunft: 'gesetzt' | 'standard' | 'fehlt';
  /** Das Feld ist eine Domain-Liste: ein Link der `ansicht` nennt es in `domains_aus`. */
  readonly domains?: true;
}

export type Pruefung = { readonly ok: true; readonly wert: EinstellungWert | undefined } | { readonly ok: false; readonly grund: string };

const TEXT_HOECHSTENS = 500;
const SECRET_HOECHSTENS = 4000;
/** Steuerzeichen: ein Feld ist einzeilig, und `jsonb` nimmt kein U+0000. */
const STEUERZEICHEN = /\p{Cc}/u;
const ZAHL = /^[+-]?(\d+([.,]\d*)?|[.,]\d+)([eE][+-]?\d+)?$/;
/** „1.000“ meint im Deutschen Tausend, als Zahl gelesen Eins: lieber nachfragen. */
const TAUSENDERPUNKT = /^[+-]?[1-9]\d{0,2}(\.\d{3})+$/;

const ok = (wert: EinstellungWert | undefined): Pruefung => ({ ok: true, wert });
const abgelehnt = (grund: string): Pruefung => ({ ok: false, grund });

function textPruefen(eingabe: string, hoechstens: number): Pruefung {
  if (eingabe.length > hoechstens) {
    return abgelehnt(`erwartet: höchstens ${String(hoechstens)} Zeichen`);
  }
  return STEUERZEICHEN.test(eingabe) ? abgelehnt('erwartet: eine Zeile ohne Steuerzeichen') : ok(eingabe);
}

function urlPruefen(eingabe: string): Pruefung {
  const grund = 'erwartet: eine Adresse, die mit https:// beginnt, ohne Zugangsdaten';
  if (!/^https:\/\//i.test(eingabe) || !URL.canParse(eingabe)) {
    return abgelehnt(grund);
  }
  const adresse = new URL(eingabe);
  return adresse.username === '' && adresse.password === '' ? textPruefen(eingabe, TEXT_HOECHSTENS) : abgelehnt(grund);
}

function zahlPruefen(eingabe: string): Pruefung {
  if (TAUSENDERPUNKT.test(eingabe)) {
    return abgelehnt('erwartet: eine Zahl ohne Tausenderpunkt, Dezimalstellen mit Komma');
  }
  const zahl = ZAHL.test(eingabe) ? Number(eingabe.replace(',', '.')) : Number.NaN;
  return Number.isFinite(zahl) ? ok(zahl) : abgelehnt('erwartet: eine Zahl');
}

function schalterPruefen(eingabe: string): Pruefung {
  return eingabe === 'ja' || eingabe === 'nein' ? ok(eingabe === 'ja') : abgelehnt('erwartet: ja oder nein');
}

const PRUEFUNGEN: Readonly<Record<ManifestEinstellung['typ'], (eingabe: string, feld: ManifestEinstellung) => Pruefung>> = {
  text: (eingabe) => textPruefen(eingabe, TEXT_HOECHSTENS),
  secret: (eingabe) => textPruefen(eingabe, SECRET_HOECHSTENS),
  url: urlPruefen,
  zahl: zahlPruefen,
  schalter: schalterPruefen,
  auswahl: (eingabe, feld) => (feld.optionen?.includes(eingabe) === true ? ok(eingabe) : abgelehnt('erwartet: eine der angebotenen Möglichkeiten')),
};

/** Der Wert, den ein Feld aus einer Eingabe bekommt; eine leere Eingabe heißt „kein Wert“ (`undefined`). */
export function einstellungWertPruefen(feld: ManifestEinstellung, eingabe: unknown): Pruefung {
  if (typeof eingabe === 'number') {
    return feld.typ === 'zahl' && Number.isFinite(eingabe) ? ok(eingabe) : abgelehnt('erwartet: eine Zahl');
  }
  if (typeof eingabe === 'boolean') {
    return feld.typ === 'schalter' ? ok(eingabe) : abgelehnt('erwartet: ein Wert passend zum Feld');
  }
  if (typeof eingabe !== 'string') {
    return abgelehnt('erwartet: genau ein Wert');
  }
  const roh = eingabe.trim();
  return roh === '' ? ok(undefined) : PRUEFUNGEN[feld.typ](roh, feld);
}

const WERT_ART: Readonly<Record<ManifestEinstellung['typ'], 'string' | 'number' | 'boolean'>> = {
  text: 'string',
  url: 'string',
  auswahl: 'string',
  secret: 'string',
  zahl: 'number',
  schalter: 'boolean',
};

/** Ein gespeicherter oder vorgegebener Wert, wenn er (noch) zum Feld passt; die Art muss stimmen, „5“ ist keine Zahl. */
function passend(feld: ManifestEinstellung, wert: EinstellungWert | undefined): EinstellungWert | undefined {
  if (typeof wert !== WERT_ART[feld.typ]) {
    return undefined;
  }
  const geprueft = einstellungWertPruefen(feld, wert);
  return geprueft.ok ? geprueft.wert : undefined;
}

/** Der Standard des Feldes, wenn er zu ihm passt; nur dann gibt es etwas, worauf sich zurücksetzen lässt. */
export function standardWert(feld: ManifestEinstellung): EinstellungWert | undefined {
  return passend(feld, feld.standard);
}

function ansichtVon(feld: ManifestEinstellung, gespeichert: GespeicherterWert | undefined): EinstellungAnsicht {
  if (feld.typ === 'secret') {
    return { feld, herkunft: gespeichert !== undefined && 'geheim' in gespeichert ? 'gesetzt' : 'fehlt' };
  }
  const gesetzt = gespeichert !== undefined && 'wert' in gespeichert ? passend(feld, gespeichert.wert) : undefined;
  if (gesetzt !== undefined) {
    return { feld, wert: gesetzt, herkunft: 'gesetzt' };
  }
  const standard = standardWert(feld);
  return standard === undefined ? { feld, herkunft: 'fehlt' } : { feld, wert: standard, herkunft: 'standard' };
}

/** Je Feld des Manifests, in dessen Reihenfolge, was gilt. */
export function einstellungenAnsicht(felder: readonly ManifestEinstellung[], gespeichert: ReadonlyMap<string, GespeicherterWert>): EinstellungAnsicht[] {
  return felder.map((feld) => ansichtVon(feld, gespeichert.get(feld.kennung)));
}

/**
 * Wie `einstellungenAnsicht`, mit den Regeln der `ansicht`: ein Feld, aus dem die erlaubten Domains kommen (`domains_aus`), ist
 * als solches markiert, und ein gespeicherter Wert, der keine Domain-Liste ist, zählt als nicht gesetzt.
 */
export function modulEinstellungenAnsicht(manifest: Pick<ModulManifest, 'einstellungen' | 'ansicht'>, gespeichert: ReadonlyMap<string, GespeicherterWert>): EinstellungAnsicht[] {
  const domainFelder = new Set(domainVerweise(manifest.ansicht ?? {}).map((verweis) => verweis.einstellung));
  return manifest.einstellungen.map((feld) => {
    const wert = gespeichert.get(feld.kennung);
    if (!domainFelder.has(feld.kennung)) {
      return ansichtVon(feld, wert);
    }
    const liste = wert !== undefined && 'wert' in wert && domainListe(wert.wert) !== undefined ? wert : undefined;
    return { ...ansichtVon(feld, liste), domains: true };
  });
}

/** Die Kennungen der Pflichtfelder ohne Wert. */
export function fehlendePflicht(ansicht: readonly EinstellungAnsicht[]): string[] {
  return ansicht.filter(({ feld, herkunft }) => feld.pflicht === true && herkunft === 'fehlt').map(({ feld }) => feld.kennung);
}
