/**
 * Die Sicherheitsmails zur Admin-Vertretung (COPI-259, E5/E9): eine an die vertretende Person, eine an alle Betriebs-Admins, beim
 * Erteilen und beim vorzeitigen Ende. Reine Funktion ohne Transport; ohne Link und ohne Code, der Name in Anführungszeichen, die
 * Adresse nie in der Mail (Konventionen von `betreuer-neu-mail.ts`).
 */
import { datumText, zeitText } from '../chat/ansicht.js';
import { letzterTag } from '../auth/betreuer-gueltig.js';
import type { MailInhalt } from './einladung-mail.js';
import type { VertretungAktion } from '../ereignisse/kern-ereignisse.js';
import { mailBauen } from './mail-bauen.js';

export interface VertretungMailDaten {
  readonly art: 'erteilt' | 'beendet';
  /** Wer die Mail bekommt. */
  readonly an: 'person' | 'admins';
  /** Die vertretende Person. */
  readonly name: string;
  /** Ende der Vertretung (Beginn des Folgetags). */
  readonly bis: Date | undefined;
}

const NICHT_DARF = 'Die Freigabe von Fachdaten für die Betreuung bleibt dem Betriebs-Admin vorbehalten; Fachdaten bleiben ohne diese Freigabe verborgen.';

function absaetze(daten: VertretungMailDaten, zeitpunkt: Date): readonly string[] {
  const wann = `am ${datumText(zeitpunkt)} um ${zeitText(zeitpunkt, zeitpunkt)} Uhr`;
  const frist = daten.bis ? `bis zum ${datumText(letzterTag(daten.bis))}` : 'auf Zeit';
  if (daten.art === 'erteilt') {
    return daten.an === 'person'
      ? [`${wann} hat Ihnen der Betriebs-Admin die Vertretung erteilt: Sie haben ${frist} dessen Rechte, etwa die Benutzerverwaltung.`, NICHT_DARF]
      : [`${wann} wurde „${daten.name}“ aus der Betreuung als Vertretung des Betriebs-Admins eingesetzt, ${frist}.`, NICHT_DARF, 'Unter Verwaltung › Betrieb und Daten › Betreuung können Sie die Vertretung jederzeit beenden.'];
  }
  return daten.an === 'person'
    ? [`${wann} wurde Ihre Vertretung des Betriebs-Admins vorzeitig beendet. Sie haben wieder die Rechte der Betreuung.`]
    : [`${wann} wurde die Vertretung von „${daten.name}“ vorzeitig beendet.`];
}

export function vertretungMailBauen(daten: VertretungMailDaten, zeitpunkt: Date): MailInhalt {
  const betreff = daten.art === 'erteilt' ? 'Vertretung des Betriebs-Admins erteilt' : 'Vertretung des Betriebs-Admins beendet';
  return mailBauen(betreff, [...absaetze(daten, zeitpunkt), 'Haben Sie das nicht erwartet, wenden Sie sich bitte umgehend an Ihre Betreuung.']);
}

export type { VertretungAktion };

const AKTION_TEXT: Readonly<Record<VertretungAktion, string>> = {
  einladung: 'eine Einladung verschickt',
  zuruecksetzen: 'den zweiten Faktor zurückgesetzt',
  email: 'eine neue E-Mail-Adresse beantragt',
};

/**
 * Die Sicherheitsmail an alle Betriebs-Admins, wenn die vertretende Person etwas tut, das einem Konto Zugang gibt (Einladung,
 * zweiter Faktor zurückgesetzt, Adresse geändert): wer, was, an welchem Konto. Ohne Link, Code und Adresse. `konto` ist bei der
 * Einladung die Rolle der künftigen Person.
 */
export function vertretungAktionMailBauen(daten: { readonly vertretung: string; readonly aktion: VertretungAktion; readonly konto: string }, zeitpunkt: Date): MailInhalt {
  const ziel = daten.aktion === 'einladung' ? `Rolle: ${daten.konto}` : `Konto: „${daten.konto}“`;
  return mailBauen('Aktion der Vertretung des Betriebs-Admins', [
    `am ${datumText(zeitpunkt)} um ${zeitText(zeitpunkt, zeitpunkt)} Uhr hat „${daten.vertretung}“ in der Vertretung des Betriebs-Admins ${AKTION_TEXT[daten.aktion]} (${ziel}).`,
    'Wer so ein Konto bekommt, sieht die Fachmodule, die für seine Rolle freigegeben sind. Unter Verwaltung › Betrieb und Daten › Betreuung können Sie die Vertretung jederzeit beenden.',
    'Haben Sie das nicht erwartet, wenden Sie sich bitte umgehend an Ihre Betreuung.',
  ]);
}
