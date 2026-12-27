/**
 * Die Zustellung der Ereignisse (COPI-259, E8/E9, Review Focus 5): jede Zeile von `ereignis_zustellung` geht über ihren Weg —
 * `mail` (an ein Konto, Adresse erst hier gelesen), `push` (an dessen Geräte) oder `kanal` (ein Kanal der Instanz) — und hält ihren
 * Ausgang fest. Es gibt zwei Auslöser: den sofortigen Versuch nach dem Auslösen eines Sicherheitsereignisses
 * (`ereignisZustellen`, nur dessen Mail) und den Takt (`zustellungLaufen`, alles Fällige).
 *
 * **Eine Zeile, ein Zusteller:** beide beanspruchen ihre Zeilen vorher atomar (`zustellungenBeanspruchen`); eine Zeile in
 * Zustellung gehört dem Beanspruchenden für `ZUSTELL_FRIST_SEKUNDEN`. Der Stand wird nur an einer noch offenen Zeile mit dem
 * beanspruchten Versuch festgehalten. Bricht der Prozess mitten im Versuch ab, nimmt nach der Frist ein anderer die Zeile (die
 * Zustellung ist dann „mindestens einmal", nie öfter als `ZUSTELL_VERSUCHE`).
 *
 * **Wiederholung:** höchstens `ZUSTELL_VERSUCHE` Versuche, nach dem n-ten Fehlversuch im Abstand `ZUSTELL_ABSTAENDE_MINUTEN[n-1]`
 * (1, 5, 30 Minuten; der dritte Abstand gilt erst, wenn die Zahl der Versuche steigt), danach `fehlgeschlagen`. Fehler, die eine
 * Wiederholung nicht heilt (Konto oder Kanal weg, kein Schlüssel, nicht mehr sichtbar), sind sofort endgültig. `letzter_fehler`
 * ist immer ein kurzer Code (`slack-500`, `zeitlimit`, `kein-ziel`), nie ein Text, eine Adresse oder ein Geheimnis. Ein
 * Kanal, der ausfällt, hält die anderen nicht auf: jede Zeile für sich.
 *
 * **Sichtbarkeit:** eine persönliche Zustellung (`mail`, `push`) eines Ereignisses, das keine Sicherheitsmail ist, prüft bei der
 * Zustellung noch einmal, ob das Konto es sehen darf (`nicht-sichtbar`); Rechte können sich seit dem Auslösen geändert haben.
 */
import type pg from 'pg';
import { sichtbareModulKennungen } from '../auth/eigene-rollen.js';
import { aktiveAbos } from '../chat/push-speicher.js';
import { anAbosZustellen, type PushKonfiguration, type Versender } from '../chat/push.js';
import type { Tresor } from '../geheimnisse/tresor.js';
import type { Mailversand } from '../mail/versand.js';
import { KERN_KENNUNG } from '../module/manifest/kern.js';
import { ereignisAnzeigeName, ereignisArten, registryLesen, type EreignisArt, type RegistryStand } from '../module/manifest/registry.js';
import { ereignisMailBauen } from './ereignis-mail.js';
import { inhaltAlsMail, kanalSenden, ZEITLIMIT_MS, ZustellFehler, zustellinhaltBauen, type Senden } from './kanaele.js';
import { kanalLaden, kontoAdresseLesen } from './kanal-speicher.js';
import { kontoZugangLesen } from './konto-zugang.js';
import { ereignisTitel, KERN_KATALOG, mailTrotzSperre } from './kern-ereignisse.js';
import { istPersoenlicherWeg, wegErlaubt } from './regeln.js';
import { zustellStandSetzen, zustellungenAbbrechen, zustellungenBeanspruchen, type ZustellStand, type Zustellung } from './speicher.js';

/** Wie oft eine Zustellung höchstens versucht wird, den ersten Versuch eingerechnet. */
export const ZUSTELL_VERSUCHE = 3;
/** Der Abstand bis zum nächsten Versuch nach dem 1., 2. und 3. Fehlversuch. */
export const ZUSTELL_ABSTAENDE_MINUTEN = [1, 5, 30] as const;
/** So lange gehört eine beanspruchte Zeile dem, der sie beansprucht hat. Länger als jedes Zeitlimit eines Versuchs. */
export const ZUSTELL_FRIST_SEKUNDEN = 120;
/** Der Takt des Zustellers. */
export const ZUSTELL_TAKT_MS = 30_000;
const PRO_LAUF_STANDARD = 50;

export interface ZustellLog {
  error(objekt: { grund: string }, nachricht: string): void;
  warn(objekt: object, nachricht: string): void;
}

export interface ZustellAbhaengigkeiten {
  readonly pool: pg.Pool;
  /** Ohne Mailversand (kein SMTP) gibt es keine Mail-Zustellung; Zeilen dazu werden endgültig `kein-versand`. */
  readonly versand?: Mailversand;
  readonly senden: Senden;
  /** Ohne Tresor lassen sich Geheimnisse nicht lesen: Slack und Telegram schlagen mit `kein-schluessel` fehl. */
  readonly tresor?: Tresor;
  readonly zeitlimitMs: number;
  /** Öffentliche Adresse des Cockpits für die Links der Zustellungen. */
  readonly basisUrl: string;
  readonly betreiberInstanz?: boolean;
  /** Ohne Push (kein VAPID-Paar) endet eine Push-Zustellung mit `push-aus`. */
  readonly push?: { readonly konfiguration: PushKonfiguration; readonly versender: Versender };
  readonly log: ZustellLog;
  /** Wie viele Zeilen ein Lauf höchstens beansprucht (Standard 50). */
  readonly proLauf?: number;
}

export interface ZustellErgebnis {
  readonly zugestellt: number;
  readonly fehlgeschlagen: number;
}

type Ausgang = { readonly art: 'zugestellt' } | { readonly art: 'fehler'; readonly code: string; readonly dauerhaft: boolean };

const ZUGESTELLT: Ausgang = { art: 'zugestellt' };
const endgueltig = (code: string): Ausgang => ({ art: 'fehler', code, dauerhaft: true });
const vorlaeufig = (code: string): Ausgang => ({ art: 'fehler', code, dauerhaft: false });

/** Was ein Lauf an Registry und Katalog einmal liest, wenn er es braucht. */
class Lauf {
  private stand: Promise<RegistryStand> | undefined;

  constructor(readonly abh: ZustellAbhaengigkeiten) {}

  registry(): Promise<RegistryStand> {
    this.stand ??= registryLesen(this.abh.pool);
    return this.stand;
  }

  /** Die Ereignisart zum Schlüssel: die des Kerns ohne Datenbank, die der Module aus der Registry. */
  async art(schluessel: string): Promise<EreignisArt | undefined> {
    return KERN_KATALOG.find((art) => art.schluessel === schluessel) ?? ereignisArten(await this.registry()).find((art) => art.schluessel === schluessel);
  }
}

/** Darf das Konto die persönliche Zustellung noch bekommen? Sicherheitsmails sind fest und nie persönlich gewählt. */
async function persoenlichErlaubt(lauf: Lauf, zustellung: Zustellung, art: EreignisArt): Promise<boolean> {
  const weg = zustellung.weg;
  if (!istPersoenlicherWeg(weg) || (weg === 'mail' && art.schwere === 'sicherheit')) {
    return true;
  }
  const stand = await lauf.registry();
  const zugang = await kontoZugangLesen(lauf.abh.pool, zustellung.ziel, lauf.abh.betreiberInstanz === true, new Date(), stand);
  return wegErlaubt(art, weg, zugang, sichtbareModulKennungen(stand, zugang), zustellung.ereignis.betrifft);
}

async function mailZustellen(lauf: Lauf, zustellung: Zustellung, art: EreignisArt): Promise<Ausgang> {
  const { abh } = lauf;
  if (abh.versand === undefined) {
    return endgueltig('kein-versand');
  }
  const { schluessel, daten, betrifft } = zustellung.ereignis;
  const adresse = await kontoAdresseLesen(abh.pool, zustellung.ziel, mailTrotzSperre(schluessel, daten, zustellung.ziel, betrifft));
  if (adresse === undefined) {
    return endgueltig('kein-ziel');
  }
  if (!(await persoenlichErlaubt(lauf, zustellung, art))) {
    return endgueltig('nicht-sichtbar');
  }
  const inhalt = art.schwere === 'sicherheit' ? await ereignisMailBauen(abh.pool, zustellung.ereignis, zustellung.ziel) : inhaltAlsMail(zustellinhaltBauen(art, abh.basisUrl));
  if (inhalt === undefined) {
    return endgueltig('kein-inhalt');
  }
  try {
    await abh.versand.senden({ an: adresse, ...inhalt });
    return ZUGESTELLT;
  } catch {
    // Nur ein Code: die Meldung des Transports könnte Adresse oder Inhalt tragen.
    return vorlaeufig('versand-fehler');
  }
}

async function pushZustellen(lauf: Lauf, zustellung: Zustellung, art: EreignisArt): Promise<Ausgang> {
  const { abh } = lauf;
  if (abh.push === undefined) {
    return endgueltig('push-aus');
  }
  if (!(await persoenlichErlaubt(lauf, zustellung, art))) {
    return endgueltig('nicht-sichtbar');
  }
  if ((await aktiveAbos(abh.pool, zustellung.ziel)).length === 0) {
    return endgueltig('kein-geraet');
  }
  // Wie jeder Push: nur der Name und ein Weg ins Cockpit, nie Fachdaten.
  const rumpf = JSON.stringify({ titel: 'Cockpit', text: art.name, ziel: 'posteingang' });
  const angenommen = await anAbosZustellen({ pool: abh.pool, konfiguration: abh.push.konfiguration, versender: abh.push.versender, log: abh.log }, zustellung.ziel, rumpf, 'normal');
  return angenommen > 0 ? ZUGESTELLT : vorlaeufig('push-fehler');
}

async function kanalZustellen(lauf: Lauf, zustellung: Zustellung, art: EreignisArt): Promise<Ausgang> {
  const { abh } = lauf;
  const kanalId = Number(zustellung.ziel);
  const geladen = Number.isSafeInteger(kanalId) ? await kanalLaden(abh.pool, abh.tresor, kanalId) : ({ ok: false, grund: 'kanal-geloescht' } as const);
  if (!geladen.ok) {
    return endgueltig(geladen.grund);
  }
  const inhalt = zustellinhaltBauen(art, abh.basisUrl);
  try {
    await kanalSenden(geladen.kanal, inhalt, { ...(abh.versand ? { versand: abh.versand } : {}), senden: abh.senden, zeitlimitMs: abh.zeitlimitMs });
    return ZUGESTELLT;
  } catch (fehler) {
    return fehler instanceof ZustellFehler ? { art: 'fehler', code: fehler.code, dauerhaft: fehler.dauerhaft } : vorlaeufig('fehler');
  }
}

async function versuchen(lauf: Lauf, zustellung: Zustellung): Promise<Ausgang> {
  const katalogArt = await lauf.art(zustellung.ereignis.schluessel);
  if (katalogArt === undefined) {
    return endgueltig('kein-inhalt');
  }
  // Push und Kanal zeigen den Titel zur `aktion` (etwa „Betreuer-Person gesperrt“), nicht den Namen der Ereignisart (N5).
  const titel: EreignisArt = { ...katalogArt, name: ereignisTitel(katalogArt.schluessel, zustellung.ereignis.daten ?? {}, katalogArt.name) };
  // Bei Modulen steht der Modulname davor (COPI-280); der Kern braucht dafür keine Registry.
  const art: EreignisArt = titel.modul === KERN_KENNUNG ? titel : { ...titel, name: ereignisAnzeigeName(await lauf.registry(), titel) };
  switch (zustellung.weg) {
    case 'mail':
      return mailZustellen(lauf, zustellung, art);
    case 'push':
      return pushZustellen(lauf, zustellung, art);
    case 'kanal':
      return kanalZustellen(lauf, zustellung, art);
    default:
      return endgueltig('weg-unbekannt');
  }
}

/** Aus dem Ausgang eines Versuchs der Stand der Zeile: zugestellt, endgültig fehlgeschlagen oder offen mit nächstem Versuch. */
function standAus(ausgang: Ausgang, versuche: number, jetzt: Date): ZustellStand {
  if (ausgang.art === 'zugestellt') {
    return { zustand: 'zugestellt' };
  }
  if (ausgang.dauerhaft || versuche >= ZUSTELL_VERSUCHE) {
    return { zustand: 'fehlgeschlagen', fehler: ausgang.code };
  }
  const abstand = ZUSTELL_ABSTAENDE_MINUTEN[Math.min(versuche, ZUSTELL_ABSTAENDE_MINUTEN.length) - 1] ?? ZUSTELL_ABSTAENDE_MINUTEN[0];
  return { zustand: 'offen', fehler: ausgang.code, naechsterVersuch: new Date(jetzt.getTime() + abstand * 60_000) };
}

/** Versucht eine beanspruchte Zeile und hält den Ausgang fest. Wirft nie; `undefined`, wenn der Stand nicht festgehalten wurde. */
async function bearbeiten(lauf: Lauf, zustellung: Zustellung, jetzt: Date): Promise<ZustellStand | undefined> {
  const { abh } = lauf;
  try {
    const stand = standAus(await versuchen(lauf, zustellung), zustellung.versuche, jetzt);
    return (await zustellStandSetzen(abh.pool, zustellung.id, zustellung.versuche, stand)) ? stand : undefined;
  } catch (fehler) {
    abh.log.error({ grund: fehler instanceof Error ? fehler.message : 'unbekannt' }, 'Ereignis: Zustellung nicht festgehalten');
    return undefined;
  }
}

/**
 * Beansprucht und bearbeitet Zeile für Zeile (höchstens `proLauf`): die Frist gilt je Zeile, nicht je Stapel. Hängende Kanäle
 * (je Versuch bis `zeitlimitMs`) verbrauchen so nie die Frist der noch wartenden Zeilen, und ein zweiter Läufer nimmt nie eine
 * Zeile, die gerade versucht wird.
 */
async function bearbeitenBis(lauf: Lauf, jetzt: Date, nurSicherheitsMailZu?: number): Promise<ZustellErgebnis> {
  const { abh } = lauf;
  let zugestellt = 0;
  let fehlgeschlagen = 0;
  const start = Date.now();
  for (let n = 0; n < (abh.proLauf ?? PRO_LAUF_STANDARD); n++) {
    // Die Uhr läuft mit: eine Zeile, die spät im Lauf an die Reihe kommt, bekommt ihre Frist ab diesem Moment.
    const jetztJetzt = new Date(jetzt.getTime() + (Date.now() - start));
    const [zustellung] = await zustellungenBeanspruchen(abh.pool, { jetzt: jetztJetzt, versucheHoechstens: ZUSTELL_VERSUCHE, fristSekunden: ZUSTELL_FRIST_SEKUNDEN, hoechstens: 1, ...(nurSicherheitsMailZu === undefined ? {} : { nurSicherheitsMailZu }) });
    if (zustellung === undefined) {
      break;
    }
    const stand = await bearbeiten(lauf, zustellung, jetzt);
    zugestellt += stand?.zustand === 'zugestellt' ? 1 : 0;
    fehlgeschlagen += stand?.zustand === 'fehlgeschlagen' ? 1 : 0;
  }
  return { zugestellt, fehlgeschlagen };
}

/** Ein Lauf des Takts: alles Fällige beanspruchen und zustellen, jede Zeile für sich. */
export async function zustellungLaufen(abh: ZustellAbhaengigkeiten, jetzt: Date): Promise<ZustellErgebnis> {
  const abgebrochen = await zustellungenAbbrechen(abh.pool, jetzt, ZUSTELL_VERSUCHE);
  const ergebnis = await bearbeitenBis(new Lauf(abh), jetzt);
  return { zugestellt: ergebnis.zugestellt, fehlgeschlagen: ergebnis.fehlgeschlagen + abgebrochen };
}

/**
 * Der sofortige Versuch nach dem Auslösen: nur die Mail-Zustellungen dieses Sicherheitsereignisses, damit die Warnung nicht
 * auf den Takt wartet. Beansprucht wie der Takt; was der Takt schon hat, findet er nicht mehr.
 */
export function ereignisZustellen(abh: ZustellAbhaengigkeiten, ereignisId: number, jetzt: Date): Promise<ZustellErgebnis> {
  return bearbeitenBis(new Lauf(abh), jetzt, ereignisId);
}

/** Die Abhängigkeiten des sofortigen Versuchs: nur Mail; alles andere liefert der Takt. */
export function sofortAbhaengigkeiten(pool: pg.Pool, versand: Mailversand, log: { error(objekt: { grund: string }, nachricht: string): void }): ZustellAbhaengigkeiten {
  return { pool, versand, senden: (url, init) => fetch(url, init), zeitlimitMs: ZEITLIMIT_MS, basisUrl: '', log: { error: (objekt, nachricht) => log.error(objekt, nachricht), warn: () => undefined } };
}
