/**
 * Die Sicherheitsmail an alle Betriebs-Admins (COPI-259, F1), wenn der Zugang eines Betriebs-Admins wiederhergestellt
 * wird (zweiter Faktor zurückgesetzt): durch die Betreuung oder am Server (COPI-279), deshalb nennt sie nicht, wer es war.
 * Eine reine Funktion ohne Transport. Ohne Link, ohne Code: wer den Schritt nicht erwartet hat, soll es erfahren und nachfragen können. Konventionen wie in `faktor-mail.ts`.
 */
import { datumText, zeitText } from '../chat/ansicht.js';
import type { MailInhalt } from './einladung-mail.js';
import { mailBauen } from './mail-bauen.js';
import type { Mailversand } from './versand.js';
import { WIEDERHERSTELLUNG_GUELTIGKEIT_MS } from '../auth/entsperrung.js';

export function betriebsAdminZugangMailBauen(daten: { readonly name: string }, zeitpunkt: Date): MailInhalt {
  return mailBauen('Zugang eines Betriebs-Admins wurde wiederhergestellt', [
    `am ${datumText(zeitpunkt)} um ${zeitText(zeitpunkt, zeitpunkt)} Uhr wurde der zweite Faktor des Betriebs-Admin-Kontos „${daten.name}“ zurückgesetzt. Die Person muss sich mit einem neuen Passwort und einem neuen zweiten Faktor anmelden.`,
    'Haben Sie das nicht erwartet, wenden Sie sich bitte umgehend an Ihre Betreuung.',
  ]);
}

/**
 * Die Sicherheitsmail an alle Betriebs-Admins, wenn ein Betriebs-Admin einen weiteren einlädt (`eingeladen`, Name des Einladenden) oder
 * eine Einladung als Betriebs-Admin eingelöst wird (`angelegt`, Name des neuen Kontos). Ohne Adresse, ohne Link (Schlussreview I4).
 */
export function neuerBetriebsAdminMailBauen(daten: { readonly art: 'eingeladen' | 'angelegt'; readonly name: string }, zeitpunkt: Date): MailInhalt {
  const wann = `am ${datumText(zeitpunkt)} um ${zeitText(zeitpunkt, zeitpunkt)} Uhr`;
  return daten.art === 'eingeladen'
    ? mailBauen('Weiterer Betriebs-Admin eingeladen', [
        `${wann} hat „${daten.name}“ eine weitere Person als Betriebs-Admin eingeladen. Löst sie die Einladung ein, hat sie alle Rechte des Betriebs-Admins.`,
        'Haben Sie das nicht erwartet, wenden Sie sich bitte umgehend an Ihre Betreuung.',
      ])
    : mailBauen('Neuer Betriebs-Admin', [
        `${wann} hat „${daten.name}“ eine Einladung als Betriebs-Admin eingelöst und hat jetzt alle Rechte des Betriebs-Admins.`,
        'Haben Sie das nicht erwartet, wenden Sie sich bitte umgehend an Ihre Betreuung.',
      ]);
}

/** Die Sicherheitsmail an die übrigen Betriebs-Admins, wenn ein Betriebs-Admin entfernt wurde (COPI-279). Ohne Adresse, ohne Link. */
export function betriebsAdminEntferntMailBauen(daten: { readonly name: string }, zeitpunkt: Date): MailInhalt {
  return mailBauen('Betriebs-Admin entfernt', [
    `am ${datumText(zeitpunkt)} um ${zeitText(zeitpunkt, zeitpunkt)} Uhr wurde das Betriebs-Admin-Konto „${daten.name}“ entfernt. Die Person kann sich nicht mehr anmelden, offene Einladungen von ihr sind verfallen.`,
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

/** Was die Seite sagt, wenn der Link nicht hinausging (eine Fassung für die Vertretung und die Betreuung, Review M2). */
export const LINK_MAIL_FEHLER =
  'Der zweite Faktor ist zurückgesetzt, aber die Mail mit dem Link ließ sich nicht verschicken. Bis zu einem neuen Link hat das Konto keinen Zugang; bitte das Zurücksetzen später noch einmal auslösen.';

/** Die Stunden, die ein Wiederherstellungslink gilt, für die Mail und die Seite. */
export const LINK_GUELTIG_STUNDEN = WIEDERHERSTELLUNG_GUELTIGKEIT_MS / 3_600_000;

/**
 * Der eine Weg „Link zur Wiederherstellung per Mail" (Vertretung unter `/benutzer/:id`, Betreuung unter Betriebs-Admins): baut den
 * Link aus Basis-URL und Token und schickt ihn an das Konto. `false`, wenn der Versand scheitert; das Log nennt nur die Meldung,
 * nie Adresse oder Link. Die Seite antwortet dann mit 502 und `LINK_MAIL_FEHLER`.
 */
export async function wiederherstellungsLinkMailen(
  versand: Mailversand,
  daten: { readonly an: string; readonly basisUrl: string | undefined; readonly token: string },
  zeitpunkt: Date,
  log: { error(objekt: { grund: string }, nachricht: string): void },
): Promise<boolean> {
  try {
    await wiederherstellungsLinkSenden(versand, { an: daten.an, url: `${daten.basisUrl ?? ''}/zugang-wiederherstellen/${daten.token}`, gueltigStunden: LINK_GUELTIG_STUNDEN }, zeitpunkt);
    return true;
  } catch (fehler) {
    log.error({ grund: fehler instanceof Error ? fehler.message : 'unbekannt' }, 'Wiederherstellung: Link nicht verschickt');
    return false;
  }
}
