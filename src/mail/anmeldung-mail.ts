/**
 * Die Sicherheitsmail „Neue Anmeldung" (COPI-259, E9): nach jeder abgeschlossenen Anmeldung (Passwort und zweiter Faktor) an die
 * Adresse des Kontos. Eine reine Funktion ohne Transport; ohne Link, ohne Code, ohne Gerät und Adresse des Clients. Konventionen
 * wie in `faktor-mail.ts`.
 */
import { datumText, zeitText } from '../chat/ansicht.js';
import type { MailInhalt } from './einladung-mail.js';
import { mailBauen } from './mail-bauen.js';

export function anmeldungMailBauen(zeitpunkt: Date): MailInhalt {
  return mailBauen('Neue Anmeldung in Ihrem Cockpit-Zugang', [
    `mit Ihrem Zugang zum Cockpit der KI-Automatisierungs-Box hat sich am ${datumText(zeitpunkt)} um ${zeitText(zeitpunkt, zeitpunkt)} Uhr jemand angemeldet.`,
    'Waren Sie das nicht, ändern Sie bitte sofort Ihr Passwort und wenden Sie sich an Ihren Betriebs-Admin oder Ihren Betreuer.',
  ]);
}
