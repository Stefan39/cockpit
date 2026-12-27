/**
 * Die Sicherheitsmail „Neue Person in der Betreuung" an alle Betriebs-Admins (COPI-259, E4/E9), wenn ein weiterer Betreuer
 * seine Einladung eingelöst hat. Eine reine Funktion ohne Transport; ohne Link und ohne Code. Konventionen wie in
 * `betriebs-admin-zugang-mail.ts`: der Name steht in Anführungszeichen, die Adresse nie in der Mail.
 */
import { datumText, zeitText } from '../chat/ansicht.js';
import { letzterTag } from '../auth/betreuer-gueltig.js';
import type { MailInhalt } from './einladung-mail.js';
import { mailBauen } from './mail-bauen.js';

export function betreuerNeuMailBauen(daten: { readonly name: string; readonly gueltigBis: Date | undefined }, zeitpunkt: Date): MailInhalt {
  const befristung = daten.gueltigBis ? `Der Zugang gilt bis zum ${datumText(letzterTag(daten.gueltigBis))}.` : 'Der Zugang ist unbefristet.';
  return mailBauen('Neue Person in der Betreuung', [
    `am ${datumText(zeitpunkt)} um ${zeitText(zeitpunkt, zeitpunkt)} Uhr hat „${daten.name}“ eine Einladung als weitere Betreuer-Person eingelöst. ${befristung}`,
    'Die Person sieht die Betreuung Ihres Cockpits. Fachdaten bleiben ohne Ihre Freigabe verborgen. Unter Verwaltung › Betrieb und Daten › Betreuung können Sie die Person jederzeit sperren.',
    'Haben Sie das nicht erwartet, wenden Sie sich bitte umgehend an Ihre Betreuung.',
  ]);
}

/** Die Sicherheitsmail „Betreuer-Person gesperrt" an alle Betriebs-Admins (Review M3): wer, wann; ohne Link, Code und Adresse. */
export function betreuerGesperrtMailBauen(daten: { readonly name: string }, zeitpunkt: Date): MailInhalt {
  return mailBauen('Betreuer-Person gesperrt', [
    `am ${datumText(zeitpunkt)} um ${zeitText(zeitpunkt, zeitpunkt)} Uhr wurde „${daten.name}“ aus der Betreuung Ihres Cockpits gesperrt. Die Person hat keinen Zugang mehr; ihre offenen Einladungen gelten nicht mehr, eine Admin-Vertretung endet.`,
    'Haben Sie das nicht erwartet, wenden Sie sich bitte umgehend an Ihre Betreuung.',
  ]);
}
