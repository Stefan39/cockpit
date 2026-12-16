/**
 * Die Sicherheitsmail an alle Betriebs-Admins (COPI-259, F1), wenn die Betreuung den Zugang eines Betriebs-Admins
 * wiederherstellt (zweiten Faktor zurücksetzt). Eine reine Funktion ohne Transport. Ohne Link, ohne Code: wer den Schritt
 * nicht erwartet hat, soll es erfahren und nachfragen können. Konventionen wie in `faktor-mail.ts`.
 */
import { datumText, zeitText } from '../chat/ansicht.js';
import type { MailInhalt } from './einladung-mail.js';
import { mailBauen } from './mail-bauen.js';

export function betriebsAdminZugangMailBauen(daten: { readonly name: string }, zeitpunkt: Date): MailInhalt {
  return mailBauen('Zugang eines Betriebs-Admins wurde wiederhergestellt', [
    `die Betreuung hat am ${datumText(zeitpunkt)} um ${zeitText(zeitpunkt, zeitpunkt)} Uhr den zweiten Faktor des Betriebs-Admin-Kontos „${daten.name}“ zurückgesetzt. Die Person muss sich mit einem neuen Passwort und einem neuen zweiten Faktor anmelden.`,
    'Haben Sie das nicht erwartet, wenden Sie sich bitte umgehend an Ihre Betreuung.',
  ]);
}
