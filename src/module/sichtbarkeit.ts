/**
 * Wer ein Modul sehen darf (COPI-78): Sitzung und zweiter Faktor wie bei jeder anderen Seite, dazu die Rolle
 * im Block. Der Betreuer sieht ein technisches Modul (`art: betrieb`) immer, ein Fachmodul nur mit dem Zugriff, den der
 * Kunde freigegeben hat (COPI-134, `betreuer-zugriff.ts`); `rollen` im Block gilt für ihn nicht. **Dieselbe Regel** filtert die Navigation, die Liste unter
 * `/module` und jede einzelne Modul- bzw. Detailseite: eine unbekannte Kennung, ein inaktives Modul, eine
 * fehlende Rolle und eine abgelaufene Sitzung enden alle in derselben neutralen 404 — nicht in vieren.
 */
import { ROLLE_BETREUER, type Zugang } from '../auth/berechtigung.js';
import { istBetriebsmodul } from './block.js';
import type { AktivesModul } from './modul-speicher.js';

/** Was die Regel von einem Modul braucht: den Block und den Betreuer-Zugriff. */
export type SichtbaresModul = Pick<AktivesModul, 'block' | 'betreuerZugriff'>;

/** Sitzung und aktiver zweiter Faktor: die Grundbedingung für alles, was ein Zugang im Cockpit sieht. */
export function angemeldetMitFaktor(zugang: Zugang | undefined): zugang is Zugang {
  return zugang !== undefined && zugang.angemeldet === true && zugang.zweiterFaktorAktiv === true;
}

/** Darf dieser Zugang dieses Modul sehen? Ohne Sitzung oder ohne aktiven zweiten Faktor: nie. */
export function modulZugriffErlaubt(zugang: Zugang | undefined, modul: SichtbaresModul): boolean {
  if (!angemeldetMitFaktor(zugang)) {
    return false;
  }
  if (zugang.rolle === ROLLE_BETREUER) {
    return istBetriebsmodul(modul.block) || modul.betreuerZugriff !== 'aus';
  }
  return zugang.rolle !== undefined && (modul.block.rollen as readonly string[]).includes(zugang.rolle);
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
