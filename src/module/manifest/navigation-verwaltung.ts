/**
 * Was die Seite Verwaltung → Navigation (COPI-259) rechnet, ohne Datenbank und ohne Server: die Gruppen samt allen Modulen
 * (auch denen, die der Betreuer nicht sieht: die Seite zeigt nur Namen und Kennungen, keine Daten) und die Zeilen, die ein
 * Wunsch (umbenennen, Standard, verschieben) in `nav_gruppe` anhängt.
 *
 * Reihenfolge: die Datenbank sortiert Gruppen mit gespeicherter Reihenfolge vor denen ohne. Damit ein Verschieben nicht
 * nebenbei die übrigen umordnet, schreibt jeder Wunsch an einer Gruppe die gezeigte Position (1, 2, 3, …) für alle
 * Gruppen, deren gespeicherter Stand davon abweicht (auch ohne Zeile); die gezeigte Reihenfolge bleibt so gleich.
 */
import type { ErweiterungEintrag } from '../../auth/berechtigung.js';
import { KERN_KENNUNG, KERN_MANIFEST } from './kern.js';
import { navGruppenBilden, type NavEinstellungen, type NavGruppeEinstellung } from './navigation-gruppen.js';
import type { MenueEintrag, RegistryStand } from './registry.js';
import type { NavGruppeEingabe } from './navigation-speicher.js';

export const NAME_HOECHSTENS = 30;
const KENNUNG_FORM = /^[a-z0-9][a-z0-9-]{0,62}$/;

/** Das Pseudo-Modul der Erweiterungen des privaten Images (siehe `navigation-gruppen.ts`). */
const MODUL_ERWEITERUNG = 'erweiterung';

export interface VerwaltungModul {
  readonly kennung: string;
  readonly name: string;
}

export interface VerwaltungGruppe {
  readonly kennung: string;
  readonly name: string;
  readonly offen: boolean;
  readonly module: readonly VerwaltungModul[];
}

function alsEintrag(modul: VerwaltungModul, gruppe: { readonly kennung: string; readonly name: string }): MenueEintrag {
  return { schluessel: modul.kennung, modul: modul.kennung, gruppe, text: modul.name, pfad: '/', badge: false };
}

/** Alle Gruppen in der Reihenfolge der Navigation; jedes Modul genau einmal, in seiner wirksamen Gruppe. */
export function verwaltungGruppen(stand: RegistryStand, erweiterungen: readonly ErweiterungEintrag[], einstellungen: NavEinstellungen): VerwaltungGruppe[] {
  const eintraege = [
    alsEintrag({ kennung: KERN_KENNUNG, name: 'Kern' }, KERN_MANIFEST.gruppe),
    // Module ohne Menüeintrag zeigt die Seitenleiste nie; hier hätten sie nichts zu ordnen.
    ...stand.module.filter((modul) => modul.manifest.menue.length > 0).map((modul) => alsEintrag({ kennung: modul.kennung, name: modul.manifest.name }, modul.manifest.gruppe)),
  ];
  const gruppen = navGruppenBilden(eintraege, erweiterungen, einstellungen);
  return gruppen.map((gruppe) => {
    const module = new Map<string, VerwaltungModul>();
    for (const eintrag of gruppe.eintraege) {
      const name = eintrag.modul === MODUL_ERWEITERUNG ? 'Erweiterungen' : eintrag.text;
      module.set(eintrag.modul, { kennung: eintrag.modul, name });
    }
    return { kennung: gruppe.kennung, name: gruppe.name, offen: gruppe.offen, module: [...module.values()] };
  });
}

export type Pruefung<T> = { readonly ok: true; readonly wert: T } | { readonly ok: false; readonly meldung: string };

const fehler = (meldung: string): { ok: false; meldung: string } => ({ ok: false, meldung });

/** `undefined`: nicht angegeben (bleibt, wie es ist); `null`: der Name aus dem Manifest gilt wieder. */
export function nameLesen(roh: unknown): Pruefung<string | null | undefined> {
  if (roh === undefined) {
    return { ok: true, wert: undefined };
  }
  const name = typeof roh === 'string' ? roh.trim() : '';
  if (name.length > NAME_HOECHSTENS) {
    return fehler(`Der Name darf höchstens ${NAME_HOECHSTENS} Zeichen haben.`);
  }
  return { ok: true, wert: name === '' ? null : name };
}

export function kennungLesen(roh: unknown): Pruefung<string> {
  const kennung = typeof roh === 'string' ? roh.trim() : '';
  return KENNUNG_FORM.test(kennung)
    ? { ok: true, wert: kennung }
    : fehler('Die Kennung darf nur Kleinbuchstaben, Ziffern und Bindestriche enthalten (höchstens 63 Zeichen, nicht mit einem Bindestrich beginnen).');
}

export interface GruppeWunsch {
  readonly kennung: string;
  /** `undefined`: unverändert; `null`: Name aus dem Manifest. */
  readonly name?: string | null | undefined;
  readonly standardOffen?: boolean | undefined;
  /** Die neue Position (1 = ganz oben); `undefined`: bleibt. */
  readonly position?: number | undefined;
}

function eigeneEinstellung(einstellungen: NavEinstellungen, kennung: string): NavGruppeEinstellung | undefined {
  return einstellungen.gruppen.find((g) => g.kennung === kennung);
}

function verschieben<T>(liste: readonly T[], von: number, nach: number): T[] {
  const kopie = [...liste];
  const [element] = kopie.splice(von, 1);
  if (element !== undefined) {
    kopie.splice(nach, 0, element);
  }
  return kopie;
}

/** Die Zeilen, die der Wunsch anhängt (ohne `von`). Leer, wenn sich nichts ändert (etwa „hoch" an der obersten Gruppe). */
export function gruppenZeilenPlanen(gruppen: readonly VerwaltungGruppe[], einstellungen: NavEinstellungen, wunsch: GruppeWunsch): Omit<NavGruppeEingabe, 'von'>[] {
  const von = gruppen.findIndex((g) => g.kennung === wunsch.kennung);
  if (von < 0) {
    return [];
  }
  const nach = Math.min(Math.max((wunsch.position ?? von + 1) - 1, 0), gruppen.length - 1);
  const neu = verschieben(gruppen, von, nach);
  const zeilen: Omit<NavGruppeEingabe, 'von'>[] = [];
  neu.forEach((gruppe, index) => {
    const eigene = eigeneEinstellung(einstellungen, gruppe.kennung);
    const betroffen = gruppe.kennung === wunsch.kennung;
    const name = betroffen && wunsch.name !== undefined ? (wunsch.name ?? undefined) : eigene?.name;
    const standardOffen = betroffen && wunsch.standardOffen !== undefined ? wunsch.standardOffen : gruppe.offen;
    const reihenfolge = index + 1;
    const unveraendert = eigene !== undefined && eigene.name === name && eigene.standardOffen === standardOffen && eigene.reihenfolge === reihenfolge;
    if (!unveraendert) {
      zeilen.push({ kennung: gruppe.kennung, ...(name !== undefined ? { name } : {}), reihenfolge, standardOffen });
    }
  });
  return zeilen;
}
