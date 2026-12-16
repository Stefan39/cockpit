/**
 * Wer ein Ereignis bekommt, ohne die Datenbank (COPI-259, E8/E9): die Regeln der Instanz (Ereignisart × Kanal) und die
 * persönlichen Wege (Ereignisart × „Mail an mich" und „Push"). Beide sind nur angehängt; die jüngste Zeile je Schlüssel und Kanal
 * bzw. je Konto, Schlüssel und Weg gilt, ein abgeschalteter Weg zählt nicht.
 *
 * **Sichtbarkeit:** ein persönlicher Weg gilt nur für ein Ereignis, das das Konto sehen darf — `recht` aus dem Katalog, das Modul
 * sichtbar —, und für ein Sicherheitsereignis nur für das eigene. Die Prüfung gilt beim Anlegen der Zustellung und noch einmal
 * bei der Zustellung selbst (Rechte können sich ändern). Die Mail eines Sicherheitsereignisses an das betroffene Konto ist fest
 * und kein Weg: sie steht nicht zur Wahl (E9).
 */
import { hatModulRecht, hatRecht, ROLLE_BETREUER, type Zugang } from '../auth/berechtigung.js';
import { istKernRecht } from '../auth/eigene-rollen.js';
import type { EreignisArt } from '../module/manifest/registry.js';
import { KERN_KENNUNG } from '../module/manifest/kern.js';
import { angemeldetMitFaktor } from '../module/sichtbarkeit.js';
import { mailEmpfaenger, SICHERHEIT_BETROFFENE } from './kern-ereignisse.js';

export interface RegelZeile {
  readonly id: number;
  readonly schluessel: string;
  readonly kanalId: number;
  readonly aktiv: boolean;
}

export const PERSOENLICHE_WEGE = ['mail', 'push'] as const;
export type PersoenlicherWeg = (typeof PERSOENLICHE_WEGE)[number];

export function istPersoenlicherWeg(wert: unknown): wert is PersoenlicherWeg {
  return (PERSOENLICHE_WEGE as readonly unknown[]).includes(wert);
}

export interface WegZeile {
  readonly id: number;
  readonly benutzerId: string;
  readonly schluessel: string;
  readonly weg: PersoenlicherWeg;
  readonly aktiv: boolean;
}

/** Von jeder Gruppe (nach `schluesselVon`) die Zeile mit der höchsten Nummer. */
function juengstes<T extends { readonly id: number }>(zeilen: readonly T[], schluesselVon: (zeile: T) => string): T[] {
  const proGruppe = new Map<string, T>();
  for (const zeile of zeilen) {
    const bisher = proGruppe.get(schluesselVon(zeile));
    if (bisher === undefined || zeile.id > bisher.id) {
      proGruppe.set(schluesselVon(zeile), zeile);
    }
  }
  return [...proGruppe.values()];
}

/** Die Kanäle (Nummern, aufsteigend), die für diese Ereignisart gelten: je Kanal die jüngste Regel, und sie muss an sein. */
export function geltendeKanaele(zeilen: readonly RegelZeile[], schluessel: string): number[] {
  return juengstes(
    zeilen.filter((zeile) => zeile.schluessel === schluessel),
    (zeile) => String(zeile.kanalId),
  )
    .filter((zeile) => zeile.aktiv)
    .map((zeile) => zeile.kanalId)
    .sort((a, b) => a - b);
}

/** Die eingeschalteten Wege je Konto für diese Ereignisart (jüngste Zeile je Konto und Weg), in der Reihenfolge ihrer Zeilen. */
export function aktiveWege(zeilen: readonly WegZeile[], schluessel: string): { readonly benutzerId: string; readonly weg: PersoenlicherWeg }[] {
  return juengstes(
    zeilen.filter((zeile) => zeile.schluessel === schluessel),
    (zeile) => `${zeile.benutzerId}|${zeile.weg}`,
  )
    .filter((zeile) => zeile.aktiv)
    .sort((a, b) => a.id - b.id)
    .map((zeile) => ({ benutzerId: zeile.benutzerId, weg: zeile.weg }));
}

/**
 * Darf dieser Zugang das Ereignis sehen? Ohne Sitzung und zweiten Faktor nie. Ein Sicherheitsereignis nur das eigene (`betrifft`);
 * ohne `betrifft` (die Liste unter „Mein Konto") zählt es als das eigene. Sonst: das Modul sichtbar (`sichtbareModule`, Kennungen;
 * der Kern immer) und, wenn die Ereignisart ein Recht verlangt, dieses Recht: ein Kernrecht per `hatRecht`, ein Modulrecht per `hatModulRecht` (COPI-260).
 */
export function ereignisSichtbar(art: EreignisArt, zugang: Zugang, sichtbareModule: ReadonlySet<string>, betrifft?: string): boolean {
  if (!angemeldetMitFaktor(zugang)) {
    return false;
  }
  if (art.schwere === 'sicherheit') {
    return betrifft === undefined || betrifft === zugang.benutzerId;
  }
  if (art.modul !== KERN_KENNUNG && !sichtbareModule.has(art.modul)) {
    return false;
  }
  if (art.recht === undefined) {
    return true;
  }
  return istKernRecht(art.recht) ? hatRecht(zugang, art.recht) : hatModulRecht(zugang, art.modul, art.recht);
}

/**
 * Die eine Regel für ein Modul-Ereignis (COPI-260, E6), für Glocke, Übersicht und persönliche Wege. Mit `betrifft` richtet es sich
 * an genau dieses Konto: nur dieses bekommt es, und nur, solange es das Modul sieht — das Recht der Ereignisart gilt hier nicht
 * (etwa „Deine Idee wurde entschieden" an den Ersteller). Ohne `betrifft` gilt `ereignisSichtbar` (Modul sichtbar, Recht der Art).
 */
export function modulEreignisFuerKonto(art: EreignisArt, zugang: Zugang, sichtbareModule: ReadonlySet<string>, betrifft: string | undefined): boolean {
  if (betrifft === undefined) {
    return ereignisSichtbar(art, zugang, sichtbareModule);
  }
  return angemeldetMitFaktor(zugang) && betrifft === zugang.benutzerId && sichtbareModule.has(art.modul);
}

/**
 * Gilt ein persönlicher Weg für dieses Ereignis und dieses Konto? Sicherheit: nur Push, nur das eigene. Ein Modul-Ereignis nach
 * `modulEreignisFuerKonto` (mit `betrifft` nur dessen Wege, auch ohne das Recht der Art — wie die Glocke). Die Ereignisse des Kerns
 * nach der Sichtbarkeit, wie sie sind.
 */
export function wegErlaubt(art: EreignisArt, weg: PersoenlicherWeg, zugang: Zugang, sichtbareModule: ReadonlySet<string>, betrifft: string | undefined): boolean {
  if (art.schwere === 'sicherheit') {
    return weg === 'push' && betrifft !== undefined && angemeldetMitFaktor(zugang) && betrifft === zugang.benutzerId;
  }
  if (art.modul !== KERN_KENNUNG) {
    return modulEreignisFuerKonto(art, zugang, sichtbareModule, betrifft);
  }
  return ereignisSichtbar(art, zugang, sichtbareModule, betrifft);
}

export interface WegAngebot {
  readonly art: EreignisArt;
  /** `fest`: die Mail kommt immer (Sicherheitsereignis); `waehlbar`; `nein`: es gibt keine. */
  readonly mail: 'fest' | 'waehlbar' | 'nein';
  readonly push: boolean;
}

/** Die Ereignisarten, für die dieses Konto unter „Mein Konto" Wege wählt, mit dem, was es dort wählen kann. */
export function wegeAngebot(katalog: readonly EreignisArt[], zugang: Zugang, sichtbareModule: ReadonlySet<string>): WegAngebot[] {
  return katalog.flatMap((art): WegAngebot[] => {
    if (art.schwere !== 'sicherheit') {
      return ereignisSichtbar(art, zugang, sichtbareModule) ? [{ art, mail: 'waehlbar', push: true }] : [];
    }
    const betroffene = SICHERHEIT_BETROFFENE[art.schluessel];
    if (!angemeldetMitFaktor(zugang) || betroffene === undefined || (betroffene === 'betreuer' && zugang.rolle !== ROLLE_BETREUER)) {
      return [];
    }
    return [{ art, mail: mailEmpfaenger(art.schluessel, { aktion: 'erteilt' }).betrifft ? 'fest' : 'nein', push: true }];
  });
}
