/**
 * Die Admin-Vertretung für die Seite Betreuung (COPI-259, E5): laufende Vertretungen in Worten, wer noch eine bekommen kann, der
 * späteste Tag fürs Datumsfeld und die festen Hinweise. Reine Funktionen, wie `betreuer-personen-ansicht.ts`.
 */
import { datumText } from '../chat/ansicht.js';
import { datumDeutsch } from '../module/ansicht.js';
import { hoechsterTag, VERTRETUNG_HOECHSTENS_TAGE, type AktiveVertretung } from './admin-vertretung.js';
import { letzterTag } from './betreuer-gueltig.js';
import { personenStand, type BetreuerPerson } from './betreuer-personen.js';
import type { Hinweis } from './betreuer-personen-ansicht.js';

export const VERTRETUNG_HINWEISE: Readonly<Record<string, Hinweis>> = {
  erteilt: { art: 'ok', text: 'Die Vertretung ist erteilt. Die Person und alle Betriebs-Admins erfahren es per Mail.' },
  beendet: { art: 'ok', text: 'Die Vertretung ist beendet: die Person hat mit der nächsten Anfrage wieder nur die Rechte der Betreuung.' },
  eingabe: { art: 'fehler', text: 'Bitte eine Person und einen Tag angeben.' },
  vergangen: { art: 'fehler', text: 'Der Tag muss in der Zukunft liegen.' },
  'zu-lang': { art: 'fehler', text: `Eine Vertretung gilt höchstens ${String(VERTRETUNG_HOECHSTENS_TAGE)} Tage.` },
  'kein-betreuer': { art: 'fehler', text: 'Eine Vertretung lässt sich nur einer Betreuer-Person mit Zugang erteilen, nicht Ihnen selbst.' },
  'schon-aktiv': { art: 'fehler', text: 'Diese Person vertritt schon. Beenden Sie die laufende Vertretung zuerst.' },
  unbekannt: { art: 'fehler', text: 'Diese Vertretung gibt es nicht (mehr).' },
};

export interface VertretungAnsicht {
  readonly hinweis: Hinweis | undefined;
  /** Laufende Vertretungen: Nummer, Name der Person, „bis 10.01.2027". */
  readonly aktive: readonly { readonly id: number; readonly name: string; readonly gilt: string }[];
  /** Personen, die eine Vertretung bekommen können: Betreuer-Personen mit Zugang, nicht man selbst, ohne laufende Vertretung. */
  readonly kandidaten: readonly { readonly wert: string; readonly text: string }[];
  /** Nur für den Hinweis unter dem Datumsfeld, deshalb „14.01.2027"; ein Wert des Felds wäre ISO. */
  readonly hoechsterTag: string;
  readonly hoechstensTage: number;
}

export function vertretungAnsicht(
  personen: readonly BetreuerPerson[],
  aktive: readonly AktiveVertretung[],
  eingabe: { readonly jetzt: Date; readonly selbst: string | undefined; readonly hinweis: Hinweis | undefined },
): VertretungAnsicht {
  const name = (id: string): string => personen.find((person) => person.benutzerId === id)?.name ?? 'unbekannt';
  const vertritt = new Set(aktive.map((vertretung) => vertretung.an));
  return {
    hinweis: eingabe.hinweis,
    aktive: aktive.map((vertretung) => ({ id: vertretung.id, name: name(vertretung.an), gilt: `bis ${datumText(letzterTag(vertretung.bis))}` })),
    kandidaten: personen
      .filter((person) => person.benutzerId !== eingabe.selbst && !vertritt.has(person.benutzerId) && personenStand(person, eingabe.jetzt) === 'aktiv')
      .map((person) => ({ wert: person.benutzerId, text: person.name })),
    hoechsterTag: datumDeutsch(hoechsterTag(eingabe.jetzt)),
    hoechstensTage: VERTRETUNG_HOECHSTENS_TAGE,
  };
}
