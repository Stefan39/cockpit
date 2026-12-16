/**
 * Die Navigationsgruppen der Seitennavigation (COPI-259, E3/E8): aus den Menüeinträgen der Registry
 * (`menueEintraege`, sichtbarkeitsgeprüft), den Einträgen der Erweiterungen und den Einstellungen der Instanz
 * (`navigation-speicher.ts`) wird die Liste der Gruppen. Reine Funktion, keine Datenbank.
 *
 * Eine Einstellung zu einer Gruppe, die keinen sichtbaren Eintrag hat, oder zu einem Modul, das nicht (mehr) sichtbar ist,
 * wirkt nicht: leere Gruppen entfallen, nichts bricht.
 */
import type { ErweiterungEintrag } from '../../auth/berechtigung.js';
import type { MenueEintrag } from './registry.js';

export interface NavGruppeEinstellung {
  readonly kennung: string;
  /** `undefined`: der Name aus dem Manifest. */
  readonly name: string | undefined;
  readonly reihenfolge: number;
  readonly standardOffen: boolean;
}

export interface NavEinstellungen {
  readonly gruppen: readonly NavGruppeEinstellung[];
  /** Modul → Gruppe, wo die Instanz ein Modul anders einordnet als sein Manifest. */
  readonly zuordnung: ReadonlyMap<string, string>;
}

export interface NavGruppe {
  readonly kennung: string;
  readonly name: string;
  /** Der Standard der Instanz (E3); den Stand je Nutzer hält der Browser. */
  readonly offen: boolean;
  readonly eintraege: readonly MenueEintrag[];
}

export const NAV_EINSTELLUNGEN_LEER: NavEinstellungen = { gruppen: [], zuordnung: new Map() };

/** Die Gruppe der Einträge privater Erweiterungen (E8). */
export const GRUPPE_ERWEITERUNGEN = 'erweiterungen';
const NAME_ERWEITERUNGEN = 'Erweiterungen';
const MODUL_ERWEITERUNG = 'erweiterung';

/** Die Modulkennung einer Erweiterung: je Erweiterung eine, damit `nav_modul_gruppe` einzeln greift. */
export function erweiterungModul(kennung: string): string {
  return `${MODUL_ERWEITERUNG}.${kennung}`;
}

function erweiterungAlsEintrag(erweiterung: ErweiterungEintrag): MenueEintrag {
  return {
    schluessel: erweiterungModul(erweiterung.kennung),
    modul: erweiterungModul(erweiterung.kennung),
    gruppe: erweiterung.gruppe ?? { kennung: GRUPPE_ERWEITERUNGEN, name: NAME_ERWEITERUNGEN },
    text: erweiterung.text,
    pfad: erweiterung.href,
    badge: false,
  };
}

interface Sammlung {
  readonly name: string;
  readonly eintraege: MenueEintrag[];
}

/**
 * Gruppiert nach der wirksamen Gruppe. Der Name kommt aus dem ersten Manifest, das die Gruppe unter ihrer Kennung führt
 * (egal, welches Modul gerade hineinsortiert wird); eine Gruppe, die nur durch eine Zuordnung entsteht, heißt wie ihre Kennung.
 */
function sammeln(eintraege: readonly MenueEintrag[], zuordnung: ReadonlyMap<string, string>): Map<string, Sammlung> {
  const manifestNamen = new Map<string, string>();
  for (const eintrag of eintraege) {
    if (!manifestNamen.has(eintrag.gruppe.kennung)) {
      manifestNamen.set(eintrag.gruppe.kennung, eintrag.gruppe.name);
    }
  }
  const gruppen = new Map<string, Sammlung>();
  for (const eintrag of eintraege) {
    const kennung = zuordnung.get(eintrag.modul) ?? eintrag.gruppe.kennung;
    const vorhanden = gruppen.get(kennung);
    if (vorhanden) {
      vorhanden.eintraege.push(eintrag);
    } else {
      gruppen.set(kennung, { name: manifestNamen.get(kennung) ?? kennung, eintraege: [eintrag] });
    }
  }
  return gruppen;
}

export function navGruppenBilden(
  eintraege: readonly MenueEintrag[],
  erweiterungen: readonly ErweiterungEintrag[],
  einstellungen: NavEinstellungen,
): NavGruppe[] {
  const gesammelt = sammeln([...eintraege, ...erweiterungen.map(erweiterungAlsEintrag)], einstellungen.zuordnung);
  const einstellung = new Map(einstellungen.gruppen.map((g) => [g.kennung, g]));
  const gruppen = [...gesammelt].map(([kennung, sammlung]): NavGruppe & { reihenfolge: number | undefined } => {
    const eigene = einstellung.get(kennung);
    return {
      kennung,
      name: eigene?.name ?? sammlung.name,
      offen: eigene?.standardOffen ?? true,
      eintraege: sammlung.eintraege,
      reihenfolge: eigene?.reihenfolge,
    };
  });
  return gruppen
    .sort((a, b) => {
      if (a.reihenfolge !== undefined && b.reihenfolge !== undefined && a.reihenfolge !== b.reihenfolge) {
        return a.reihenfolge - b.reihenfolge;
      }
      if ((a.reihenfolge === undefined) !== (b.reihenfolge === undefined)) {
        return a.reihenfolge === undefined ? 1 : -1;
      }
      return a.name.localeCompare(b.name, 'de');
    })
    .map(({ reihenfolge: _reihenfolge, ...gruppe }) => gruppe);
}
