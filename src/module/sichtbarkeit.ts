/**
 * Wer ein Modul sehen darf (COPI-78): Sitzung und zweiter Faktor wie bei jeder anderen Seite, dazu die Rolle
 * im Block. Der Betreuer sieht ein technisches Modul (`art: betrieb`) immer, ein Fachmodul nur mit dem Zugriff, den der
 * Kunde freigegeben hat (COPI-134, `betreuer-zugriff.ts`); `rollen` im Block gilt für ihn nicht. **Dieselbe Regel** filtert die Navigation, die Liste unter
 * `/module` und jede einzelne Modul- bzw. Detailseite (Kunden sehen es mit der Rolle im Block oder über eine eigene Rolle, COPI-259): eine unbekannte Kennung, ein inaktives Modul, eine
 * fehlende Rolle und eine abgelaufene Sitzung enden alle in derselben neutralen 404 — nicht in vieren.
 */
import { hatModulRecht, ROLLE_ADMIN, ROLLE_BETREUER, type Zugang } from '../auth/berechtigung.js';
import { lizenzStand, lizenzText, ruhtText, vorrang } from './lizenz.js';
import { entscheidungAlsAufgabe, freigabeErlaubt, istBetriebsmodul, type BlockOhneAnsicht, type ModulBlock } from './block.js';
import type { AktivesModul } from './modul-speicher.js';

/** Was die Regel von einem Modul braucht: Kennung, Block und Betreuer-Zugriff. */
export type SichtbaresModul = Pick<AktivesModul, 'kennung' | 'betreuerZugriff'> & { readonly block: ModulBlock | BlockOhneAnsicht };

/** Sitzung und aktiver zweiter Faktor: die Grundbedingung für alles, was ein Zugang im Cockpit sieht. */
export function angemeldetMitFaktor(zugang: Zugang | undefined): zugang is Zugang {
  return zugang !== undefined && zugang.angemeldet === true && zugang.zweiterFaktorAktiv === true;
}

/**
 * Darf eine eigene Rolle dieses Modul enthalten (Schlussreview N1)? Nur, wenn ein Betriebs-Admin es sehen kann (`block.rollen`
 * nennt `betriebs_admin`): Betriebsmodule und Module nur für die Betreuung (mit Rohbefunden, `text_intern`) nie, gleich wer bündelt.
 */
export function modulBuendelbar(modul: Pick<SichtbaresModul, 'block'>): boolean {
  return (modul.block.rollen as readonly string[]).includes(ROLLE_ADMIN);
}

/** Darf dieser Zugang dieses Modul sehen? Ohne Sitzung oder ohne aktiven zweiten Faktor: nie. */
export function modulZugriffErlaubt(zugang: Zugang | undefined, modul: SichtbaresModul): boolean {
  if (!angemeldetMitFaktor(zugang)) {
    return false;
  }
  if (zugang.modulGrenze?.has(modul.kennung) === false) {
    return false;
  }
  if (zugang.rolle === ROLLE_BETREUER) {
    return istBetriebsmodul(modul.block) || modul.betreuerZugriff !== 'aus';
  }
  // Eine eigene Rolle (COPI-259, E1) macht ein Modul zusätzlich sichtbar, aber nur ein bündelbares (N1): ein älterer Eintrag für ein
  // Modul nur der Betreuung gewährt nichts. Der Betreuer bekommt nie eine (Trigger), die Regel für ihn steht oben.
  return zugang.rolle !== undefined && ((modul.block.rollen as readonly string[]).includes(zugang.rolle) || (zugang.eigeneModule?.has(modul.kennung) === true && modulBuendelbar(modul)));
}

/**
 * Darf dieser Zugang in diesem Modul handeln — übernehmen, freigeben, entscheiden (COPI-134)? Jeder, der es sieht, außer
 * dem Betreuer mit nur lesendem Zugriff auf ein Fachmodul. Welcher Eingriff erlaubt ist, sagt weiter der Block.
 */
export function modulHandelnErlaubt(zugang: Zugang | undefined, modul: SichtbaresModul): boolean {
  if (!modulZugriffErlaubt(zugang, modul)) {
    return false;
  }
  return zugang?.rolle !== ROLLE_BETREUER || istBetriebsmodul(modul.block) || modul.betreuerZugriff === 'entscheiden';
}

/**
 * Darf dieser Zugang diesen Eingriff ausführen (COPI-260, E4)? Ohne `recht` genau `modulHandelnErlaubt`; mit `recht` (ein Modulrecht
 * ohne Präfix, etwa `entscheidung.recht`) zusätzlich `hatModulRecht`. Dieselbe Regel für Formular, Route und Aufgabe im Posteingang.
 */
export function modulEingriffErlaubt(zugang: Zugang | undefined, modul: SichtbaresModul, recht: string | undefined): boolean {
  if (zugang === undefined || !modulHandelnErlaubt(zugang, modul)) {
    return false;
  }
  return recht === undefined || hatModulRecht(zugang, modul.kennung, recht);
}

/**
 * Gibt es in diesen (schon sichtbaren) Modulen Freigaben, die der Zugang erledigen kann — die Spalte „Freigaben" in „Zu tun"?
 * Dieselbe Regel wie die Freigaben im Posteingang (`modulEingriffErlaubt`): ein Modul mit `antwort_freigeben`, in dem der Zugang
 * handeln darf, oder mit Aufgaben (`entscheidung.aufgabe`) samt dem Modulrecht der Entscheidung, wenn sie eines verlangt (COPI-260).
 * Ein Betreuer mit nur lesendem Zugriff (COPI-134) bekommt so auch hier keine Freigabe, die er nicht erledigen kann, und ein
 * ruhendes Modul (`modulRuht`) hat für niemanden eine.
 */
export function freigabenZuErledigen(zugang: Zugang, module: readonly (SichtbaresModul & Pick<AktivesModul, 'lizenz'>)[], jetzt: Date = new Date()): boolean {
  return module.some(
    (modul) =>
      !modulRuht(modul, jetzt) &&
      ((freigabeErlaubt(modul.block) && modulEingriffErlaubt(zugang, modul, undefined)) ||
        (entscheidungAlsAufgabe(modul.block) && modulEingriffErlaubt(zugang, modul, modul.block.entscheidung?.recht))),
  );
}

/** Der Start dieses Prozesses: für den Vorrang des Lesens nach einem Rückspielen (`lizenz.ts`). */
const GESTARTET = new Date();

/** Läuft gerade der Vorrang des Lesens nach dem Start (`lizenz.ts`)? Dann ist der Stand womöglich alt. */
export function modulVorrang({ lizenz }: Pick<AktivesModul, 'lizenz'>, jetzt: Date = new Date(), gestartet: Date = GESTARTET): boolean {
  return lizenz !== undefined && vorrang(lizenz, jetzt, gestartet);
}

/**
 * Ruht dieses Modul, weil seine Miete zu Ende oder zu lange nicht geprüft ist (COPI-261, G7)? Eine eigene Regel neben den
 * Rechten: Menü, Rechte, Liste und Detail bleiben, gesperrt sind Modulcode, Formulare, Aktionen und Widgets. Erst nach Sitzung
 * und Sichtbarkeit fragen. Nur Module aus der privaten Quelle tragen eine `lizenz`.
 */
export function modulRuht({ lizenz }: Pick<AktivesModul, 'lizenz'>, jetzt: Date = new Date(), gestartet: Date = GESTARTET): boolean {
  return lizenz !== undefined && lizenzStand(lizenz, jetzt).art === 'ruht' && !modulVorrang({ lizenz }, jetzt, gestartet);
}

type MitHerausgeber = Pick<AktivesModul, 'lizenz' | 'manifest'>;

const herausgeberVon = ({ manifest }: MitHerausgeber): string => manifest?.herausgeber ?? 'den Herausgeber';

/** Der Satz für die Hinweisseite eines ruhenden Moduls; `undefined`, solange es läuft. */
export function modulRuhtText(modul: MitHerausgeber, jetzt: Date = new Date()): string | undefined {
  const stand = modul.lizenz === undefined ? undefined : lizenzStand(modul.lizenz, jetzt);
  return modul.lizenz !== undefined && stand?.art === 'ruht' && modulRuht(modul, jetzt) ? ruhtText(modul.lizenz, stand.grund, herausgeberVon(modul), jetzt) : undefined;
}

/** Der Hinweis auf Liste und Detail: warum das Modul ruht oder bald ruht; `undefined`, wenn nichts zu sagen ist. */
export function modulLizenzHinweis(modul: MitHerausgeber, jetzt: Date = new Date()): string | undefined {
  if (modul.lizenz === undefined) {
    return undefined;
  }
  const { art } = lizenzStand(modul.lizenz, jetzt);
  return art === 'endet' || art === 'keine-verbindung' ? lizenzText(modul.lizenz, herausgeberVon(modul), jetzt) : modulRuhtText(modul, jetzt);
}
