/**
 * Die Ansicht der Schritte des Ersteinrichtungs-Assistenten (COPI-259, E10): Titel, Erklärung, Warnung und die Knöpfe je Schritt
 * aus Zustand und Umgebung. Die Texte stehen hier, damit die View nur noch durchgeht.
 */
import type { EinladenStand } from '../auth/betriebs-admin-einladung.js';
import { AKTIONEN, domainPasst, PFLICHT, schrittZustand, SCHRITTE, type EinrichtungsUmgebung, type Schritt, type Zustand } from './schritte.js';
import type { Art } from './speicher.js';

/** Die Warnung des Domain-Schritts, wenn die Adresse der Anfrage nicht die der Instanz ist. */
export const DOMAIN_WARNUNG = 'Die Adresse in der Adressleiste ist nicht die Ihres Cockpits';

export interface SchrittAnsicht {
  readonly schritt: Schritt;
  readonly titel: string;
  readonly pflicht: boolean;
  readonly zustand: Zustand;
  readonly zustandText: string;
  readonly text: string;
  readonly warnung?: string;
  readonly link?: { readonly href: string; readonly text: string };
  /** Knopf „Testmail senden" (nur SMTP). */
  readonly testmail: boolean;
  readonly bestaetigen: boolean;
  readonly ueberspringen: boolean;
}

export interface AnsichtEingabe {
  readonly umgebung: EinrichtungsUmgebung;
  readonly erledigt: ReadonlyMap<Schritt, Art>;
  /** `Host`-Kopf der Anfrage. */
  readonly host: string | undefined;
  /** Darf die Betreuung jetzt einen Betriebs-Admin einladen, und geht es (`einladenStand`)? */
  readonly einladen: EinladenStand;
  /** Der Satz statt des Links ohne Mailversand. */
  readonly ohneMailSatz: string;
}

const TITEL: Readonly<Record<Schritt, string>> = {
  domain: 'Domain bestätigen',
  passkey: 'Passkey einrichten',
  smtp: 'SMTP-Testmail senden',
  'ki-system': 'KI-System prüfen',
  kanaele: 'Kanäle einrichten',
  'betriebs-admin': 'Betriebs-Admin einladen',
};

function zustandText(zustand: Zustand, art: Art | undefined): string {
  if (zustand === 'erledigt') {
    return art === 'uebersprungen' ? 'Übersprungen' : 'Erledigt';
  }
  return zustand === 'offen' ? 'Offen' : 'Nicht möglich';
}

function domainText(umgebung: EinrichtungsUmgebung, host: string | undefined): Pick<SchrittAnsicht, 'text' | 'warnung'> {
  if (umgebung.domain === undefined) {
    return { text: 'Die Domain Ihres Cockpits ist nicht gesetzt. Sie kommt aus der Umgebungsvariable COCKPIT_DOMAIN und wird bei der Installation festgelegt; danach muss das Cockpit neu starten.' };
  }
  const text = `Dieses Cockpit ist auf ${umgebung.domain} festgelegt. Anmeldung und Cookies gelten nur für diese Adresse; ein Wechsel der Domain ist eine Migration.`;
  return domainPasst(umgebung.domain, host)
    ? { text }
    : { text, warnung: `${DOMAIN_WARNUNG}: Sie haben ${host ?? 'unbekannt'} geöffnet, erwartet ist ${umgebung.domain}. Öffnen Sie das Cockpit unter der festgelegten Adresse und bestätigen Sie sie dort.` };
}

function einzelText(schritt: Schritt, e: AnsichtEingabe): Pick<SchrittAnsicht, 'text' | 'warnung' | 'link'> {
  const { umgebung } = e;
  switch (schritt) {
    case 'domain':
      return domainText(umgebung, e.host);
    case 'passkey':
      return {
        text: umgebung.passkeyVorhanden
          ? 'Für Ihr Konto ist ein Passkey eingerichtet.'
          : 'Ein Passkey ersetzt den Code der Authenticator-App durch das Entsperren Ihres Geräts. Ist die Authenticator-App aktiv, können Sie den Schritt überspringen.',
        link: { href: '/konto', text: 'Mein Konto öffnen' },
      };
    case 'smtp':
      return {
        text: umgebung.smtp
          ? 'Das Cockpit schickt eine Testmail an Ihre Adresse. Der Schritt ist erledigt, sobald der Versand ohne Fehler hinausgeht.'
          : 'Mailversand ist nicht eingerichtet. Der SMTP-Zugang kommt aus den Umgebungsvariablen SMTP_HOST und SMTP_FROM (dazu SMTP_PORT, SMTP_USER und SMTP_PASS) und wird bei der Installation gesetzt. Danach muss das Cockpit neu starten.',
      };
    case 'ki-system':
      return {
        text: umgebung.ki
          ? 'Der Koordinator-Agent ist angebunden.'
          : 'Der Koordinator-Agent ist nicht angebunden. Die Anbindung kommt aus COCKPIT_KOORDINATOR_URL und COCKPIT_KOORDINATOR_SECRET; ohne sie gibt es im Chat keinen Assistenten.',
      };
    case 'kanaele':
      return { text: 'Kanäle sind Ziele für Meldungen dieses Cockpits: ein Postfach, ein Slack-Kanal oder ein Telegram-Chat.', link: { href: '/verwaltung/system/kanaele', text: 'Kanäle öffnen' } };
    default:
      return betriebsAdminText(e);
  }
}

function betriebsAdminText({ umgebung, einladen, ohneMailSatz }: AnsichtEingabe): Pick<SchrittAnsicht, 'text' | 'link'> {
  if (umgebung.aktiverAdmin) {
    return { text: 'Ein Betriebs-Admin ist schon da. Weitere Betriebs-Admins lädt dieser selbst ein.' };
  }
  if (einladen === 'nein') {
    return { text: 'Es ist kein Betriebs-Admin vorhanden, und Sie dürfen keinen einladen.' };
  }
  return einladen === 'ja'
    ? { text: 'Der Betriebs-Admin verwaltet Benutzer und Betrieb des Kunden. Die Betreuung lädt ihn ein, solange es keinen aktiven gibt.', link: { href: '/einladung', text: 'Einladung öffnen' } }
    : { text: ohneMailSatz };
}

/** Die sechs Schritte als Ansicht, in der Reihenfolge des Entwurfs. */
export function schrittAnsichten(eingabe: AnsichtEingabe): SchrittAnsicht[] {
  const erledigt = new Set(eingabe.erledigt.keys());
  return SCHRITTE.map((schritt) => {
    const zustand = schrittZustand(schritt, eingabe.umgebung, erledigt);
    const einzel = einzelText(schritt, eingabe);
    const offen = zustand === 'offen';
    const aktionen = AKTIONEN[schritt];
    return {
      schritt,
      titel: TITEL[schritt],
      pflicht: PFLICHT.includes(schritt),
      zustand,
      zustandText: zustandText(zustand, eingabe.erledigt.get(schritt)),
      ...einzel,
      testmail: schritt === 'smtp' && offen,
      // Die Domain nur bei passender Adresse: eine Bestätigung unter falschem Host wäre keine.
      bestaetigen: offen && aktionen.includes('bestaetigen') && (schritt !== 'domain' || einzel.warnung === undefined),
      ueberspringen: offen && aktionen.includes('ueberspringen'),
    };
  });
}
