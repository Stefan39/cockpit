/**
 * Die Sicherheitsmail „Neues Agenten-Token" an alle Betriebs-Admins (COPI-261, G3). Eine reine Funktion ohne Transport; ohne
 * Link und ohne das Token. Konventionen wie in `betreuer-neu-mail.ts`.
 */
import { datumText, zeitText } from '../chat/ansicht.js';
import type { MailInhalt } from './einladung-mail.js';
import { mailBauen } from './mail-bauen.js';

export function agentTokenMailBauen(zeitpunkt: Date): MailInhalt {
  return mailBauen('Neues Agenten-Token in Ihrem Cockpit', [
    `am ${datumText(zeitpunkt)} um ${zeitText(zeitpunkt, zeitpunkt)} Uhr wurde ein neues Token für die Agenten-API erzeugt. Wer das Token hat, kann damit auf Ihr Cockpit zugreifen.`,
    'Haben Sie das nicht erwartet, wenden Sie sich bitte umgehend an Ihre Betreuung.',
  ]);
}
