/**
 * Eigene Rollen als Rechte-Bündel (COPI-259, E1/E2): rein, ohne Datenbank und Fastify.
 *
 * Eine eigene Rolle bündelt Kernrechte des Betriebs-Admins (nie `NICHT_BUENDELBAR`), „Modul sehen" je Modulkennung und die in
 * Manifesten deklarierten Modulrechte (`<modul>.<recht>`). Seit COPI-260 wirken Modulrechte (`modulRechteBerechnen`, `hatModulRecht`):
 * ohne eigene Rolle nach dem Standard der Rolle (F4), sonst zusätzlich aus den Bündeln. **Keine Rechte-Ausweitung:** wer ein Bündel anlegt oder eine Rolle vergibt, kann nur, was er
 * selbst hat — jedes Recht in seiner Rechtemenge, jedes Modul in dem, was er sehen darf.
 */
import { modulBuendelbar, modulHandelnErlaubt, modulZugriffErlaubt } from '../module/sichtbarkeit.js';
import type { RegistryStand } from '../module/manifest/registry.js';
import { hatRecht, modulRechtSchluessel, NICHT_BUENDELBAR, RECHTE, ROLLE_ADMIN, ROLLE_BETREUER, type Recht, type Zugang } from './berechtigung.js';

export interface EigeneRolle {
  readonly id: number;
  readonly name: string;
  /** Kernrechte (`Recht`) und Modulrechte (`<modul>.<recht>`). */
  readonly rechte: readonly string[];
  /** Kennungen der Module, die die Rolle sehen darf. */
  readonly module: readonly string[];
}

export interface RechteKatalog {
  readonly kern: readonly Recht[];
  readonly module: readonly {
    readonly kennung: string;
    readonly name: string;
    readonly rechte: readonly { readonly schluessel: string; readonly name: string }[];
  }[];
}

export type BuendelFehler = 'recht-fehlt' | 'nicht-buendelbar' | 'unbekannt';

export type BuendelPruefung = { readonly ok: true } | { readonly ok: false; readonly grund: BuendelFehler };

/** Die Nummer einer eigenen Rolle aus Pfad oder Formular (nur Ziffern, höchstens 15); alles andere ist keine. */
export function rollenNummer(wert: unknown): number | undefined {
  return typeof wert === 'string' && /^[0-9]{1,15}$/.test(wert) ? Number(wert) : undefined;
}

/** Die Länge des Namens einer Rolle, wie die Datenbank sie verlangt. */
export const ROLLEN_NAME_HOECHSTENS = 40;

/** Wie die Kernrechte für Menschen heißen (Oberfläche der Rollen); `Record` zwingt jedes neue Recht zu einem Namen. */
export const RECHTE_NAMEN: Readonly<Record<Recht, string>> = {
  einladen: 'Mitarbeiter einladen',
  rohbefunde_sehen: 'Rohbefunde sehen',
  technik_sehen: 'Technik der Agenten sehen',
  update_beantragen: 'Updates beantragen',
  benutzer_sehen: 'Benutzer sehen',
  benutzer_bearbeiten: 'Benutzer bearbeiten',
  rollen_aendern: 'Grundrolle eines Kontos wechseln',
  chat_nutzen: 'Chat nutzen',
  erscheinungsbild_aendern: 'Erscheinungsbild, Navigation und Dashboards ändern',
  betreuer_zugriff_freigeben: 'Betreuer-Zugriff auf Fachmodule freigeben',
  rollen_verwalten: 'Eigene Rollen verwalten',
  betriebs_admins_betreuen: 'Betriebs-Admins betreuen',
  module_installieren: 'Module installieren',
};

export function istKernRecht(wert: string): wert is Recht {
  return (RECHTE as readonly string[]).includes(wert);
}

/** Die Module, die dieser Zugang sehen darf (eine Regel: `modulZugriffErlaubt`), als Kennungen. */
export function sichtbareModulKennungen(stand: RegistryStand, zugang: Zugang): ReadonlySet<string> {
  return new Set(stand.module.filter((modul) => modulZugriffErlaubt(zugang, modul)).map((modul) => modul.kennung));
}

/**
 * Was ein Bündel enthalten darf, soweit die Registry es kennt. `stand` ist schon auf die Module beschränkt, die der
 * Handelnde sehen darf (`sichtbareModulKennungen`); ein anderes taucht nicht auf und gilt als unbekannt.
 */
export function rechteKatalog(stand: RegistryStand): RechteKatalog {
  return {
    kern: RECHTE.filter((recht) => !NICHT_BUENDELBAR.includes(recht)),
    // Nur Module, die ein Betriebs-Admin sehen kann (N1): ein anderes taucht nicht auf und gilt beim Speichern als unbekannt (422).
    module: stand.module.filter(modulBuendelbar).map((modul) => ({
      kennung: modul.kennung,
      name: modul.manifest.name,
      rechte: modul.manifest.rechte.map((recht) => ({ schluessel: `${modul.kennung}.${recht.kennung}`, name: recht.name })),
    })),
  };
}

function rechtPruefen(recht: string, handelnder: Zugang, katalog: RechteKatalog): BuendelFehler | undefined {
  if (istKernRecht(recht)) {
    if (NICHT_BUENDELBAR.includes(recht)) {
      return 'nicht-buendelbar';
    }
    return hatRecht(handelnder, recht) ? undefined : 'recht-fehlt';
  }
  const bekannt = katalog.module.some((modul) => modul.rechte.some((eintrag) => eintrag.schluessel === recht));
  return bekannt ? undefined : 'unbekannt';
}

/** Darf der Handelnde genau dieses Bündel schnüren? Die erste Verletzung gewinnt: Kernrechte, Modulrechte, dann Module. */
export function buendelPruefen(eingabe: { readonly rechte: readonly string[]; readonly module: readonly string[] }, handelnder: Zugang, katalog: RechteKatalog): BuendelPruefung {
  for (const recht of eingabe.rechte) {
    const fehler = rechtPruefen(recht, handelnder, katalog);
    if (fehler !== undefined) {
      return { ok: false, grund: fehler };
    }
  }
  const bekannteModule = new Set(katalog.module.map((modul) => modul.kennung));
  return eingabe.module.every((kennung) => bekannteModule.has(kennung)) ? { ok: true } : { ok: false, grund: 'unbekannt' };
}

/**
 * Was von einer Rolle wirkt: Module und Modulrechte eines Moduls, das nicht (mehr) aktiv oder nicht bündelbar ist (N1), und Kernrechte jenseits der
 * Bündel-Grenze (`NICHT_BUENDELBAR`, etwa aus einer Rolle von vor der Grenze) gewähren nichts und blockieren deshalb weder das
 * Ändern, Löschen noch Vergeben der Rolle. Beim Speichern fallen sie weg: das Formular zeigt sie nicht.
 */
export function wirksameRolle<T extends { readonly rechte: readonly string[]; readonly module: readonly string[] }>(rolle: T, stand: RegistryStand): T {
  const aktiv = new Set(stand.module.filter(modulBuendelbar).map((modul) => modul.kennung));
  return {
    ...rolle,
    rechte: rolle.rechte.filter((recht) => (istKernRecht(recht) ? !NICHT_BUENDELBAR.includes(recht) : aktiv.has(modulVon(recht)))),
    module: rolle.module.filter((kennung) => aktiv.has(kennung)),
  };
}

/** Das Modul eines Modulrechts `<modul>.<recht>`. */
function modulVon(recht: string): string {
  return recht.split('.')[0] ?? recht;
}

/**
 * Darf der Handelnde diese Rolle einem Konto geben? Nur, wenn jedes Recht der Rolle in seiner Rechtemenge liegt und er jedes
 * ihrer Module (auch die der Modulrechte) sehen darf (`sichtbar`: `sichtbareModulKennungen`).
 */
export function vergebenErlaubt(rolle: EigeneRolle, handelnder: Zugang, sichtbar: ReadonlySet<string>): boolean {
  const rechteDa = rolle.rechte.every((recht) => (istKernRecht(recht) ? hatRecht(handelnder, recht) : sichtbar.has(modulVon(recht))));
  return rechteDa && rolle.module.every((kennung) => sichtbar.has(kennung));
}

/** Die Kernrechte aus einer Liste von Rollen, ohne Modulrechte und ohne `NICHT_BUENDELBAR`. */
export function kernRechteAus(rollen: readonly EigeneRolle[]): Recht[] {
  return [...new Set(rollen.flatMap((rolle) => rolle.rechte.filter(istKernRecht)))].filter((recht) => !NICHT_BUENDELBAR.includes(recht));
}

/** Alle Module aus einer Liste von Rollen. */
export function moduleAus(rollen: readonly EigeneRolle[]): ReadonlySet<string> {
  return new Set(rollen.flatMap((rolle) => rolle.module));
}

/**
 * Die Modulrechte eines Zugangs (COPI-260), als `<modul>.<recht>`, nur deklarierte Rechte von Modulen, die er sieht
 * (`modulZugriffErlaubt`; `zugang` trägt dafür schon `eigeneModule`). Standard ohne eigene Rolle (F4): der Betriebs-Admin hat jedes
 * Modulrecht, der Betreuer die Modulrechte der Module, in denen er handeln darf (Betriebsmodule und Fachmodule mit Freigabe
 * `entscheiden`, `modulHandelnErlaubt`), ein Mitarbeiter keines. Dazu die Modulrechte der eigenen Rollen, nur bei bündelbaren
 * Modulen (N1, wie `wirksameRolle`). Die Admin-Vertretung ändert nichts daran: die vertretende Person bleibt Betreuer.
 */
export function modulRechteBerechnen(zugang: Zugang, rollen: readonly EigeneRolle[], stand: RegistryStand): ReadonlySet<string> {
  const ausRollen = modulRechteAus(rollen);
  const mitStandard = zugang.rolle === ROLLE_ADMIN || zugang.rolle === ROLLE_BETREUER;
  return new Set(
    stand.module
      .filter((modul) => modulZugriffErlaubt(zugang, modul))
      .flatMap((modul) => {
        const alle = mitStandard && modulHandelnErlaubt(zugang, modul);
        const buendelbar = modulBuendelbar(modul);
        return modul.manifest.rechte.map((recht) => modulRechtSchluessel(modul.kennung, recht.kennung)).filter((schluessel) => alle || (buendelbar && ausRollen.has(schluessel)));
      }),
  );
}

/** Die Modulrechte einer Liste von Rollen (`<modul>.<recht>`), ohne Kernrechte. */
export function modulRechteAus(rollen: readonly EigeneRolle[]): ReadonlySet<string> {
  return new Set(rollen.flatMap((rolle) => rolle.rechte.filter((recht) => !istKernRecht(recht))));
}
