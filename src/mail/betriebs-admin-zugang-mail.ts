/**
 * Die Sicherheitsmail an alle Betriebs-Admins (COPI-259, F1), wenn die Betreuung den Zugang eines Betriebs-Admins
 * wiederherstellt (zweiten Faktor zurücksetzt). Eine reine Funktion ohne Transport. Ohne Link, ohne Code: wer den Schritt
 * nicht erwartet hat, soll es erfahren und nachfragen können. Konventionen wie in `faktor-mail.ts`.
 */
import { datumText, zeitText } from '../chat/ansicht.js';
import type { MailInhalt } from './einladung-mail.js';
import { mailBauen } from './mail-bauen.js';
import type { Mailversand } from './versand.js';

export function betriebsAdminZugangMailBauen(daten: { readonly name: string }, zeitpunkt: Date): MailInhalt {
  return mailBauen('Zugang eines Betriebs-Admins wurde wiederhergestellt', [
    `die Betreuung hat am ${datumText(zeitpunkt)} um ${zeitText(zeitpunkt, zeitpunkt)} Uhr den zweiten Faktor des Betriebs-Admin-Kontos „${daten.name}“ zurückgesetzt. Die Person muss sich mit einem neuen Passwort und einem neuen zweiten Faktor anmelden.`,
    'Haben Sie das nicht erwartet, wenden Sie sich bitte umgehend an Ihre Betreuung.',
  ]);
}

/**
 * Die Mail an den Betriebs-Admin selbst mit dem Link zur Wiederherstellung (COPI-259, S1): der Link geht nur an die Adresse des
 * Kontos, nie auf den Bildschirm der Betreuung. So kann sie ihn nicht selbst einlösen und das Konto übernehmen.
 */
export function betriebsAdminLinkMailBauen(daten: { readonly url: string; readonly gueltigStunden: number }, zeitpunkt: Date): MailInhalt {
  return mailBauen('Zugang zu Ihrem Konto wiederherstellen', [
    `die Betreuung hat am ${datumText(zeitpunkt)} um ${zeitText(zeitpunkt, zeitpunkt)} Uhr Ihren zweiten Faktor zurückgesetzt. Über diesen Link vergeben Sie ein neues Passwort und richten einen neuen zweiten Faktor ein. Er gilt ${String(daten.gueltigStunden)} Stunden und nur einmal:`,
    { link: daten.url },
    'Haben Sie das nicht erwartet, melden Sie sich bitte nicht an und wenden Sie sich umgehend an Ihre Betreuung.',
  ]);
}

/** Schickt den Wiederherstellungslink an die Adresse des Kontos (S1); wirft, wenn der Versand scheitert. */
export async function wiederherstellungsLinkSenden(
  versand: Mailversand,
  daten: { readonly an: string; readonly url: string; readonly gueltigStunden: number },
  zeitpunkt: Date,
): Promise<void> {
  await versand.senden({ an: daten.an, ...betriebsAdminLinkMailBauen({ url: daten.url, gueltigStunden: daten.gueltigStunden }, zeitpunkt) });
}
