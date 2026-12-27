/**
 * Die Adapter der Kanäle der Instanz (COPI-259, E8): Mail (feste Adresse), Slack (Incoming-Webhook) und Telegram (Bot). Jeder
 * bekommt dieselbe Zustellung: der Name des Ereignisses, eine kurze Zeile ohne Fachdaten und einen Link ins Cockpit — nie
 * Rohbefunde, nie Gästeinhalte.
 *
 * **Geheimnisse (Review Focus 5):** das Token des Telegram-Bots steht in der Adresse, der Slack-Webhook ist die Adresse. Darum
 * wirft jeder Fehlerpfad einen `ZustellFehler`, dessen Meldung **nur ein kurzer Code** ist (`slack-500`, `telegram-401`,
 * `zeitlimit`, `netz`): nie der Text der Antwort, nie die Adresse, nie eine Ursache (`cause`) des Transports — die Fehler von
 * `fetch` nennen Host und Pfad. Der Code passt in `ereignis_zustellung.letzter_fehler`.
 */
import type { MailInhalt } from '../mail/einladung-mail.js';
import { mailBauen } from '../mail/mail-bauen.js';
import type { Mailversand } from '../mail/versand.js';
import type { EreignisArt } from '../module/manifest/registry.js';

export const KANAL_ARTEN = ['mail', 'slack', 'telegram'] as const;
export type KanalArt = (typeof KANAL_ARTEN)[number];

/** Ein Kanal mit entschlüsseltem Geheimnis: nur für den Moment des Sendens. */
export interface GeladenerKanal {
  readonly id: number;
  readonly art: KanalArt;
  readonly name: string;
  /** Mail: die Adresse. Telegram: die Chat-ID. */
  readonly ziel: string | undefined;
  /** Slack: die Webhook-Adresse. Telegram: das Bot-Token. */
  readonly geheimnis: string | undefined;
}

export interface Zustellinhalt {
  readonly titel: string;
  readonly zeile: string;
  readonly link: string;
}

export type Senden = (url: string, init: RequestInit) => Promise<Response>;

const SCHWERE_ZEILE: Readonly<Record<string, string>> = {
  info: 'Es gibt eine neue Information im Cockpit.',
  achtung: 'Im Cockpit wartet etwas auf Ihre Aufmerksamkeit.',
  stoerung: 'Im Cockpit gibt es eine Störung.',
  sicherheit: 'Es gibt einen neuen Sicherheitshinweis zu Ihrem Zugang.',
};

/** Der Inhalt jeder Zustellung eines Ereignisses (E8): der Name, eine feste Zeile je Schwere und ein Link — nie Fachdaten. */
export function zustellinhaltBauen(art: Pick<EreignisArt, 'name' | 'schwere'>, basisUrl: string): Zustellinhalt {
  return { titel: art.name, zeile: SCHWERE_ZEILE[art.schwere] ?? SCHWERE_ZEILE['info'] ?? '', link: `${basisUrl}${art.schwere === 'sicherheit' ? '/sicherheit' : '/benachrichtigungen'}` };
}

/** Die feste Testnachricht der Seite „Kanäle". */
export function testinhaltBauen(basisUrl: string): Zustellinhalt {
  return { titel: 'Testnachricht des Cockpits', zeile: 'Dieser Kanal ist eingerichtet: Meldungen aus dem Cockpit kommen hier an.', link: `${basisUrl}/verwaltung/system/kanaele` };
}

/** Der Inhalt als Mail (Text- und HTML-Teil aus denselben Absätzen). */
export function inhaltAlsMail(inhalt: Zustellinhalt): MailInhalt {
  return mailBauen(inhalt.titel, [inhalt.zeile, { link: inhalt.link }]);
}

/** Der Ausgang einer Testmail: ein kurzer Code, nie ein Fehlertext des Servers, keine Adresse. */
export type TestmailAusgang = 'mail-ok' | 'mail-aus' | 'mail-fehler';

/**
 * Schickt die feste Testmail an eine Adresse: für „Kanäle" und den Ersteinrichtungs-Assistenten dieselbe Stelle. Ohne Mailversand
 * oder ohne Adresse `mail-aus`; scheitert der Versand, `mail-fehler`, ohne den Fehler weiterzugeben.
 */
export async function testmailSenden(versand: Mailversand | undefined, adresse: string | undefined, basisUrl: string): Promise<TestmailAusgang> {
  if (versand === undefined || adresse === undefined) {
    return 'mail-aus';
  }
  try {
    await versand.senden({ an: adresse, ...inhaltAlsMail(testinhaltBauen(basisUrl)) });
    return 'mail-ok';
  } catch {
    return 'mail-fehler';
  }
}

export interface KanalAbhaengigkeiten {
  readonly versand?: Mailversand;
  readonly senden: Senden;
  readonly zeitlimitMs: number;
}

/** Wie lange eine Zustellung an einen Kanal höchstens dauert. */
export const ZEITLIMIT_MS = 10_000;

/**
 * Ein gescheiterter Versand. `message` ist der Code und sonst nichts. `dauerhaft`: eine Wiederholung hilft nicht (der Kanal ist
 * falsch eingerichtet), die Zustellung wird sofort endgültig.
 */
export class ZustellFehler extends Error {
  constructor(
    readonly code: string,
    readonly dauerhaft = false,
  ) {
    super(code);
    this.name = 'ZustellFehler';
  }
}

/** Das Muster eines Slack-Incoming-Webhooks; mehr nimmt das Cockpit nicht an (kein Aufruf beliebiger Adressen). */
export const SLACK_WEBHOOK = /^https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/_-]{8,200}$/;
/** Das Muster eines Telegram-Bot-Tokens. */
export const TELEGRAM_TOKEN = /^[0-9]{5,15}:[A-Za-z0-9_-]{30,60}$/;
/** Die Chat-ID eines Telegram-Chats (auch Gruppen mit Minus) oder der Name eines Kanals (`@name`). */
export const TELEGRAM_CHAT = /^(-?[0-9]{1,20}|@[A-Za-z][A-Za-z0-9_]{4,31})$/;

function textVon(inhalt: Zustellinhalt): string {
  return `${inhalt.titel}\n${inhalt.zeile}\n${inhalt.link}`;
}

/** Slack deutet `<…>` als Erwähnung oder Link: diese drei Zeichen maskiert, bleibt Text Text; nackte Adressen verlinkt Slack selbst. */
function slackMaskieren(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

/** Schickt einen JSON-Rumpf; jeder Misserfolg wird zu einem Code mit dem Namen der Art. */
async function jsonSenden(abh: KanalAbhaengigkeiten, art: 'slack' | 'telegram', url: string, rumpf: unknown): Promise<void> {
  const abbruch = new AbortController();
  let zeitgeber: NodeJS.Timeout | undefined;
  const frist = new Promise<never>((_, abgelehnt) => {
    zeitgeber = setTimeout(() => {
      abbruch.abort();
      abgelehnt(new ZustellFehler('zeitlimit'));
    }, abh.zeitlimitMs);
  });
  try {
    const antwort = await Promise.race([
      abh.senden(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(rumpf), signal: abbruch.signal, redirect: 'error' }),
      frist,
    ]);
    if (!antwort.ok) {
      // Der Text der Antwort könnte das Geheimnis wiederholen: er wird nicht gelesen.
      throw new ZustellFehler(`${art}-${String(antwort.status)}`, antwort.status === 401 || antwort.status === 403 || antwort.status === 404);
    }
  } catch (fehler) {
    throw fehler instanceof ZustellFehler ? fehler : new ZustellFehler(abbruch.signal.aborted ? 'zeitlimit' : 'netz');
  } finally {
    clearTimeout(zeitgeber);
  }
}

async function slackSenden(kanal: GeladenerKanal, inhalt: Zustellinhalt, abh: KanalAbhaengigkeiten): Promise<void> {
  if (kanal.geheimnis === undefined) {
    throw new ZustellFehler('kein-geheimnis', true);
  }
  if (!SLACK_WEBHOOK.test(kanal.geheimnis)) {
    throw new ZustellFehler('kanal-ungueltig', true);
  }
  await jsonSenden(abh, 'slack', kanal.geheimnis, { text: slackMaskieren(textVon(inhalt)) });
}

async function telegramSenden(kanal: GeladenerKanal, inhalt: Zustellinhalt, abh: KanalAbhaengigkeiten): Promise<void> {
  if (kanal.geheimnis === undefined || kanal.ziel === undefined) {
    throw new ZustellFehler('kein-geheimnis', true);
  }
  if (!TELEGRAM_TOKEN.test(kanal.geheimnis) || !TELEGRAM_CHAT.test(kanal.ziel)) {
    throw new ZustellFehler('kanal-ungueltig', true);
  }
  await jsonSenden(abh, 'telegram', `https://api.telegram.org/bot${kanal.geheimnis}/sendMessage`, { chat_id: kanal.ziel, text: textVon(inhalt), disable_web_page_preview: true });
}

async function mailSenden(kanal: GeladenerKanal, inhalt: Zustellinhalt, abh: KanalAbhaengigkeiten): Promise<void> {
  if (abh.versand === undefined) {
    throw new ZustellFehler('kein-versand', true);
  }
  if (kanal.ziel === undefined) {
    throw new ZustellFehler('kanal-ungueltig', true);
  }
  try {
    await abh.versand.senden({ an: kanal.ziel, ...inhaltAlsMail(inhalt) });
  } catch {
    // Die Meldung des Transports könnte Adresse oder Inhalt tragen.
    throw new ZustellFehler('versand-fehler');
  }
}

/** Stellt die Zustellung über den Kanal zu; wirft nur einen `ZustellFehler`. */
export async function kanalSenden(kanal: GeladenerKanal, inhalt: Zustellinhalt, abh: KanalAbhaengigkeiten): Promise<void> {
  switch (kanal.art) {
    case 'mail':
      return mailSenden(kanal, inhalt, abh);
    case 'slack':
      return slackSenden(kanal, inhalt, abh);
    case 'telegram':
      return telegramSenden(kanal, inhalt, abh);
  }
}

export const KANAL_NAME_HOECHSTENS = 60;
const MAIL_ZIEL_HOECHSTENS = 200;
const MAIL_ADRESSE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;

export interface KanalEingabe {
  readonly art: string;
  readonly name: string;
  readonly ziel: string;
  readonly geheimnis: string;
}

export interface GepruefterKanal {
  readonly art: KanalArt;
  readonly name: string;
  readonly ziel?: string;
  readonly geheimnis?: string;
}

/** Was ein Formular zum Anlegen eines Kanals braucht: die Instanz hat Mailversand und/oder den Schlüssel für Geheimnisse. */
export interface KanalMoeglichkeiten {
  readonly mail: boolean;
  readonly tresor: boolean;
}

/**
 * Prüft die Eingabe streng je Art und gibt den Kanal zurück oder einen festen Text (nie ein Wert aus der Eingabe). Slack nimmt nur
 * eine Webhook-Adresse von `hooks.slack.com`, Telegram ein Token und eine Chat-ID, Mail eine Adresse; Slack und Telegram brauchen den Tresor.
 */
export function kanalEingabePruefen(eingabe: KanalEingabe, moeglich: KanalMoeglichkeiten): GepruefterKanal | string {
  const art = KANAL_ARTEN.find((kandidat) => kandidat === eingabe.art);
  const name = eingabe.name.trim();
  if (art === undefined) {
    return 'Bitte eine Art aus der Liste wählen.';
  }
  if (name === '' || [...name].length > KANAL_NAME_HOECHSTENS) {
    return `Bitte einen Namen mit 1 bis ${String(KANAL_NAME_HOECHSTENS)} Zeichen angeben.`;
  }
  const ziel = eingabe.ziel.trim();
  if (art === 'mail') {
    if (!moeglich.mail) {
      return 'Mailversand ist in diesem Cockpit nicht eingerichtet, ein Mail-Kanal wäre wirkungslos.';
    }
    return ziel.length <= MAIL_ZIEL_HOECHSTENS && MAIL_ADRESSE.test(ziel) && eingabe.geheimnis === '' ? { art, name, ziel } : 'Bitte eine gültige Mail-Adresse angeben.';
  }
  if (!moeglich.tresor) {
    return 'Ohne den Schlüssel dieses Cockpits (COCKPIT_SCHLUESSEL) lässt sich dieser Kanal nicht anlegen.';
  }
  if (art === 'slack') {
    return SLACK_WEBHOOK.test(eingabe.geheimnis) ? { art, name, geheimnis: eingabe.geheimnis } : 'Bitte die Webhook-Adresse von Slack angeben (sie beginnt mit https://hooks.slack.com/services/).';
  }
  return TELEGRAM_TOKEN.test(eingabe.geheimnis) && TELEGRAM_CHAT.test(ziel) ? { art, name, ziel, geheimnis: eingabe.geheimnis } : 'Bitte das Token des Bots und eine Chat-ID (Zahl oder @name) angeben.';
}
