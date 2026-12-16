/**
 * Die Betreuer-Personen für die Seiten (COPI-259, E4): Stand in Worten und der Ablauf-Tag aus dem Formular. Reine
 * Funktionen, geteilt von `Verwaltung › System › Betreuung` (Hauptbetreuer) und `Verwaltung › Betrieb und Daten › Betreuung`
 * (Sperren).
 */
import { datumText } from '../chat/ansicht.js';
import { letzterTag } from './betreuer-gueltig.js';
import { personenStand, type BetreuerPerson, type PersonenStand } from './betreuer-personen.js';

const ZEITZONE = 'Europe/Berlin';
const TAG_FORMAT = /^(\d{4})-(\d{2})-(\d{2})$/;

const STAND_TEXT: Readonly<Record<PersonenStand, { text: string; farbe: 'gruen' | 'gelb' | 'rot' }>> = {
  aktiv: { text: 'aktiv', farbe: 'gruen' },
  abgelaufen: { text: 'abgelaufen', farbe: 'gelb' },
  gesperrt: { text: 'gesperrt', farbe: 'rot' },
};

export interface Hinweis {
  readonly art: 'ok' | 'fehler';
  readonly text: string;
}

export const SPERREN_HINWEISE: Readonly<Record<string, Hinweis>> = {
  gesperrt: { art: 'ok', text: 'Die Person ist gesperrt: sie hat mit der nächsten Anfrage keinen Zugang mehr.' },
  'schon-gesperrt': { art: 'ok', text: 'Die Person war schon gesperrt; es wurde nichts geändert.' },
  unbekannt: { art: 'fehler', text: 'Diese Person lässt sich nicht sperren.' },
};

/** Der feste Hinweistext zu einem Abfragewert, sonst keiner (nie der Wert selbst). */
export function festerHinweis(hinweise: Readonly<Record<string, Hinweis>>, wert: unknown): Hinweis | undefined {
  return typeof wert === 'string' && Object.hasOwn(hinweise, wert) ? hinweise[wert] : undefined;
}

/** Eine Zeile der Liste, schon in Worten. */
export interface PersonenZeile {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly art: string;
  readonly stand: { readonly text: string; readonly farbe: 'gruen' | 'gelb' | 'rot' };
  /** „bis 31.12.2026", „unbefristet" oder, beim Hauptbetreuer, leer. */
  readonly gilt: string;
  readonly selbst: boolean;
  /** Eine weitere Person, die noch nicht gesperrt ist: nur dann bietet die Seite „Sperren" an. */
  readonly sperrbar: boolean;
}

export function personenZeilen(personen: readonly BetreuerPerson[], jetzt: Date, selbstId: string | undefined): readonly PersonenZeile[] {
  return personen.map((person) => {
    const stand = personenStand(person, jetzt);
    const weitere = person.art === 'weitere';
    return {
      id: person.benutzerId,
      name: person.name,
      email: person.email,
      art: weitere ? 'Weitere Betreuer-Person' : 'Hauptbetreuer',
      stand: STAND_TEXT[stand],
      gilt: weitere ? (person.gueltigBis ? `bis ${datumText(letzterTag(person.gueltigBis))}` : 'unbefristet') : '',
      selbst: person.benutzerId === selbstId,
      sperrbar: weitere && stand !== 'gesperrt' && person.benutzerId !== selbstId,
    };
  });
}

/** Der Versatz der Zeit des Betriebs gegenüber UTC zu diesem Zeitpunkt, in Millisekunden. */
function versatz(zeitpunkt: number): number {
  const teile = new Intl.DateTimeFormat('en-US', { timeZone: ZEITZONE, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }).formatToParts(new Date(zeitpunkt));
  const wert = (art: string): number => Number(teile.find((teil) => teil.type === art)?.value);
  return Date.UTC(wert('year'), wert('month') - 1, wert('day'), wert('hour'), wert('minute'), wert('second')) - Math.floor(zeitpunkt / 1000) * 1000;
}

/**
 * „2026-12-31" aus dem Datumsfeld → das Ende dieses Tages in der Zeit des Betriebs (der Beginn des Folgetags): am genannten Tag
 * gilt der Zugang noch den ganzen Tag. Kein Datum oder ein unmögliches (31.02.) → `undefined`.
 */
export function tagesendeLesen(eingabe: unknown): Date | undefined {
  const treffer = typeof eingabe === 'string' ? TAG_FORMAT.exec(eingabe) : null;
  if (treffer === null) {
    return undefined;
  }
  const [jahr, monat, tag] = [Number(treffer[1]), Number(treffer[2]), Number(treffer[3])];
  const folgetag = Date.UTC(jahr, monat - 1, tag + 1);
  const tagDatum = new Date(Date.UTC(jahr, monat - 1, tag));
  if (tagDatum.getUTCMonth() !== monat - 1 || tagDatum.getUTCDate() !== tag) {
    return undefined;
  }
  // Mitternacht Betriebszeit: UTC-Mitternacht minus Versatz; der Versatz wird am Ergebnis noch einmal geprüft (Zeitumstellung).
  const erster = folgetag - versatz(folgetag);
  return new Date(folgetag - versatz(erster));
}
