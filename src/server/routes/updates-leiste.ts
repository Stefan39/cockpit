/**
 * Die Reiter von Verwaltung → System → Updates (COPI-261): Pfade, wer welchen sieht, und die Leiste darüber. Echte Links, je Reiter
 * eine Seite. Ein Konto ohne jeden Reiter kennt die Seiten nicht (neutrale 404); wem nur dieser fehlt, bekommt 403.
 */
import { hatRecht, type Zugang } from '../../auth/berechtigung.js';

export const UPDATES_PFAD = '/verwaltung/system/updates';
export const UPDATES_MODULE_PFAD = `${UPDATES_PFAD}/module`;
export const UPDATES_AGENTEN_PFAD = `${UPDATES_PFAD}/agenten`;

export type UpdatesReiter = 'system' | 'module' | 'agenten';

interface Reiter {
  readonly kennung: UpdatesReiter;
  readonly text: string;
  readonly href: string;
  readonly darf: (zugang: Zugang) => boolean;
}

const REITER: readonly Reiter[] = [
  // Wer im Bereich System etwas darf (die Rechte der früheren Einstellungen, COPI-259 E5).
  { kennung: 'system', text: 'System', href: UPDATES_PFAD, darf: (zugang) => hatRecht(zugang, 'erscheinungsbild_aendern') || hatRecht(zugang, 'update_beantragen') },
  { kennung: 'module', text: 'Module', href: UPDATES_MODULE_PFAD, darf: (zugang) => hatRecht(zugang, 'module_installieren') || hatRecht(zugang, 'technik_sehen') },
  { kennung: 'agenten', text: 'Agenten', href: UPDATES_AGENTEN_PFAD, darf: (zugang) => hatRecht(zugang, 'technik_sehen') },
];

const erlaubte = (zugang: Zugang | undefined): Reiter[] => (zugang === undefined ? [] : REITER.filter((reiter) => reiter.darf(zugang)));

/** Wohin „Updates" aus der Verwaltung führt: der erste Reiter des Kontos; ohne einen keiner. */
export function updatesStart(zugang: Zugang | undefined): string | undefined {
  return erlaubte(zugang)[0]?.href;
}

/** `undefined`, wenn das Konto den Reiter sehen darf, sonst der Status der Abweisung. */
export function reiterSperre(zugang: Zugang | undefined, reiter: UpdatesReiter): 403 | 404 | undefined {
  const sichtbar = erlaubte(zugang);
  if (sichtbar.some((eintrag) => eintrag.kennung === reiter)) {
    return undefined;
  }
  return sichtbar.length === 0 ? 404 : 403;
}

/** `modulUpdate`: am Reiter „Module" steht der Hinweispunkt, sonst führte der an „Verwaltung" ins Leere. */
export function updatesLeiste(zugang: Zugang | undefined, aktuell: UpdatesReiter, modulUpdate: boolean) {
  return erlaubte(zugang).map(({ kennung, text, href }) => ({ text, href, aktuell: kennung === aktuell, punkt: kennung === 'module' && modulUpdate }));
}
