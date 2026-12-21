/**
 * Die Hinweis-Mail nach jeder Änderung an den zweiten Faktoren (COPI-94) — eine reine Funktion ohne Transport.
 *
 * Wer einen Passkey oder die Authenticator-App hinzufügt oder entfernt oder neue Ersatzcodes erzeugt, bekommt eine
 * Mail an die eigene Adresse. Wer die Änderung nicht selbst gemacht hat, soll es erfahren und sich melden können: das
 * ist der Sinn, nicht die Bestätigung. Deshalb ohne Link und ohne Code; der Gerätename steht drin (es ist die eigene
 * Adresse, und erst er macht die Mail verständlich). Konventionen wie in `einladung-mail.ts`: Siezen, Text- und
 * HTML-Teil aus denselben Absätzen.
 */
import { datumText, zeitText } from '../chat/ansicht.js';
import type { MailInhalt } from './einladung-mail.js';
import { mailBauen } from './mail-bauen.js';

export type FaktorAenderung =
  | { readonly art: 'passkey_hinzugefuegt'; readonly name?: string }
  | { readonly art: 'passkey_entfernt'; readonly name?: string }
  | { readonly art: 'totp_hinzugefuegt' }
  | { readonly art: 'totp_entfernt' }
  | { readonly art: 'ersatzcodes_erneuert' }
  /** Das eigene Passwort nach frischer Bestätigung geändert (COPI-269); andere Sitzungen sind beendet. */
  | { readonly art: 'passwort_geaendert' }
  /** Ein Betriebs-Admin (oder die Vertretung) hat den zweiten Faktor zurückgesetzt (`/benutzer/:id`, Review M3). */
  | { readonly art: 'zurueckgesetzt' };

/** Der Gerätename in Anführungszeichen, wenn bekannt (aus einem Ereignis fehlt er: Freitext gehört nicht in dessen Daten). */
function benannt(name: string | undefined): string {
  return name === undefined ? '' : ` („${name}“)`;
}

function was(aenderung: FaktorAenderung): { readonly betreff: string; readonly satz: string } {
  switch (aenderung.art) {
    case 'passkey_hinzugefuegt':
      return { betreff: 'Neuer Passkey für Ihren Cockpit-Zugang', satz: `ein neuer Passkey hinzugefügt${benannt(aenderung.name)}. Mit ihm lässt sich der zweite Faktor bei der Anmeldung bestätigen.` };
    case 'passkey_entfernt':
      return { betreff: 'Passkey aus Ihrem Cockpit-Zugang entfernt', satz: `${aenderung.name === undefined ? 'ein Passkey' : `der Passkey „${aenderung.name}“`} entfernt. Mit ihm ist keine Anmeldung mehr möglich.` };
    case 'totp_hinzugefuegt':
      return { betreff: 'Authenticator-App für Ihren Cockpit-Zugang eingerichtet', satz: 'eine Authenticator-App als zweiter Faktor eingerichtet.' };
    case 'totp_entfernt':
      return { betreff: 'Authenticator-App aus Ihrem Cockpit-Zugang entfernt', satz: 'die Authenticator-App als zweiter Faktor entfernt. Ihre Codes gelten nicht mehr.' };
    case 'ersatzcodes_erneuert':
      return { betreff: 'Neue Ersatzcodes für Ihren Cockpit-Zugang', satz: 'neue Ersatzcodes erzeugt. Alle bisherigen Ersatzcodes gelten nicht mehr.' };
    case 'passwort_geaendert':
      return {
        betreff: 'Passwort Ihres Cockpit-Zugangs geändert',
        satz: 'das Passwort geändert. Alle anderen Anmeldungen wurden dabei beendet; das bisherige Passwort gilt nicht mehr.',
      };
    case 'zurueckgesetzt':
      return {
        betreff: 'Zweiter Faktor Ihres Cockpit-Zugangs zurückgesetzt',
        satz: 'der zweite Faktor zurückgesetzt. Ihr bisheriges Passwort und Ihre bisherigen Faktoren gelten nicht mehr; den Zugang richten Sie über einen Link zur Wiederherstellung neu ein.',
      };
  }
}

export function faktorMailBauen(aenderung: FaktorAenderung, zeitpunkt: Date): MailInhalt {
  const { betreff, satz } = was(aenderung);
  // `zeitText` mit sich selbst als „jetzt" liefert nur die Uhrzeit (der Tag steht davor ausgeschrieben).
  return mailBauen(betreff, [
    `für Ihren Zugang zum Cockpit der KI-Automatisierungs-Box wurde am ${datumText(zeitpunkt)} um ${zeitText(zeitpunkt, zeitpunkt)} Uhr ${satz}`,
    'Waren Sie das nicht, wenden Sie sich bitte sofort an Ihren Betriebs-Admin oder Ihren Betreuer.',
  ]);
}
