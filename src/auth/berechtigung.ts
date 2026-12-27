/**
 * Rollen und die eine Stelle, an der entschieden wird, wer was darf
 * (COPI-11, COPI-22, Architektur-Vorschlag Abschnitt 7 und 13.1).
 *
 * Bewusst getrennt in zwei Teile:
 *   1. Reine Funktionen über einen bereits ermittelten Zugangszustand
 *      (`hatRecht`, `darfEinladen`, `einladbareRollen`). Ohne Fastify, ohne
 *      Datenbank, vollständig testbar — und die einzigen Stellen, an denen die
 *      Bedingungen überhaupt formuliert sind.
 *   2. `zugangLeserBauen` — ermittelt diesen Zustand aus der Anfrage.
 *
 * Drei Rollen, in dieser Rangfolge:
 *   * `betreuer` — Stefan bzw. wer die Betreuung übernimmt. Höchstens **einer**
 *     je Instanz (partieller Unique-Index in der Datenbank), dauerhaft, mit
 *     vollständigen Rechten für das gesamte System. Nie über die Oberfläche
 *     oder eine Einladung vergebbar; entsteht durch den Erststart und wechselt
 *     nur durch `betreuerUebergeben` (`betreuer.ts`).
 *   * `betriebs_admin` — Betriebs-Admin des Kunden, darf Mitarbeiter und weitere Betriebs-Admins einladen.
 *   * `betrieb_mitarbeiter` — Default für jeden eingeladenen Zugang.
 *
 * Jede Rechtsprüfung verlangt vollständig: angemeldet UND aktiver zweiter
 * Faktor UND eine bekannte Rolle mit dem Recht. Auch der Betreuer braucht Sitzung
 * und zweiten Faktor — „vollständige Rechte" heißt nicht „ohne Tor".
 *
 * Wichtig für das Review: diese Prüfung steht **nicht** stellvertretend für
 * die zentrale 2FA-Weiche und verlässt sich auch nicht auf sie. Die Weiche
 * schützt jede Route vor Konten ohne zweiten Faktor; hier wird der zweite
 * Faktor ein zweites Mal geprüft, damit die Einladungsroute auch dann dicht
 * bleibt, wenn an der Weiche einmal etwas geändert wird.
 */
import { fromNodeHeaders } from 'better-auth/node';
import type { FastifyRequest } from 'fastify';
import type pg from 'pg';
import type { NavGruppe } from '../module/manifest/navigation-gruppen.js';
import type { PosteingangAnsicht } from '../posteingang/posteingang.js';
import { betreuerGueltig, istBetreuerArt, type BetreuerArt } from './betreuer-gueltig.js';
import type { Bestaetigung, Sitzungsbezug } from './faktor-bestaetigung.js';
import { SITZUNGS_COOKIE_NAME, type CockpitAuth } from './konfiguration.js';

/** Die Rolle mit vollständigen Rechten. Höchstens ein Konto, nie vergebbar (siehe Kopf). */
export const ROLLE_BETREUER = 'betreuer';

/**
 * Die Rollen, die in der Oberfläche vergebbar sind, also über eine Einladung.
 * `betreuer` ist laut Architektur-Vorschlag in der Oberfläche nicht vergebbar —
 * sonst könnte sich der Betriebs-Admin selbst dorthin befördern — und steht
 * deshalb hier bewusst nicht.
 */
export const ROLLEN = ['betriebs_admin', 'betrieb_mitarbeiter'] as const;

export type VergebbareRolle = (typeof ROLLEN)[number];

/** Alle Rollen, die in der Datenbank stehen dürfen: die vergebbaren und der Betreuer. */
export const ALLE_ROLLEN = [ROLLE_BETREUER, ...ROLLEN] as const;

export type Rolle = (typeof ALLE_ROLLEN)[number];

/** Betriebssprache: so heißen die Rollen für Menschen, nicht wie in der Datenbank. */
export const ROLLEN_NAMEN: Readonly<Record<Rolle, string>> = {
  betreuer: 'Betreuer',
  betriebs_admin: 'Betriebs-Admin',
  betrieb_mitarbeiter: 'Mitarbeiter',
};

/** Rolle jedes eingeladenen Kontos, wenn nichts anderes verlangt ist; entspricht dem Spalten-Default. */
export const ROLLE_DEFAULT: VergebbareRolle = 'betrieb_mitarbeiter';

/** Rolle des Betriebs-Admins. */
export const ROLLE_ADMIN: VergebbareRolle = 'betriebs_admin';

/**
 * Wandelt einen Datenbankwert in eine bekannte Rolle. Ein unbekannter Wert
 * ergibt `false` und damit keine Berechtigung — die Prüfung fällt im
 * Zweifel zugunsten der Sperre aus.
 */
export function istRolle(wert: unknown): wert is Rolle {
  return typeof wert === 'string' && (ALLE_ROLLEN as readonly string[]).includes(wert);
}

/** Wie `istRolle`, aber nur für Rollen, die eine Einladung vergeben darf. */
export function istVergebbareRolle(wert: unknown): wert is VergebbareRolle {
  return typeof wert === 'string' && (ROLLEN as readonly string[]).includes(wert);
}

export interface Zugang {
  readonly angemeldet: boolean;
  readonly rolle: Rolle | undefined;
  /** Nur für die Rolle `betreuer` (COPI-259, E4): Hauptbetreuer oder weitere Betreuer-Person. */
  readonly betreuerArt?: BetreuerArt;
  readonly zweiterFaktorAktiv: boolean;
  /** Konto-ID der Sitzung — nur für die Zuordnung „wer hat eingeladen". */
  readonly benutzerId: string | undefined;
  /**
   * Die Rechte dieses Zugangs als Menge (COPI-259, `rechteBerechnen`), gesetzt vom Zugangsleser. Ohne Angabe rechnet
   * `hatRecht` sie aus Rolle und `betreiberInstanz`, damit handgebaute Zugänge (Tests) weiterlaufen.
   */
  readonly rechte?: ReadonlySet<Recht>;
  /**
   * Die Module, die dem Konto seine eigenen Rollen (COPI-259, E1) zusätzlich zeigen: Kennungen. Gesetzt von
   * `zugangLesenMitEigenenRollen`; für den Betreuer nie (er bekommt keine eigene Rolle). Ohne Angabe: keine.
   */
  readonly eigeneModule?: ReadonlySet<string>;
  /**
   * Die Modulrechte dieses Zugangs (COPI-260, F4) als `<modul>.<recht>`: die Standardrechte der Rolle und die Bündel der eigenen
   * Rollen, nur für Module, die er sieht (`modulRechteBerechnen`). Gesetzt von `zugangLesenMitEigenenRollen`, `kontoZugangLesen`
   * und der Ansicht als Rolle. Ohne Angabe rechnet `hatModulRecht` aus der Rolle, damit handgebaute Zugänge (Tests) weiterlaufen.
   */
  readonly modulRechte?: ReadonlySet<string>;
  /**
   * Bis wann dieser Betreuer den Betriebs-Admin vertritt (COPI-259, E5): nur gesetzt, solange eine Vertretung gilt. Die Rechte
   * dazu stehen schon in `rechte` (`zugangLesenMitEigenenRollen`); hier nur für den Hinweis in der Kopfzeile.
   */
  readonly vertretungBis?: Date;
  /**
   * Die Instanz des Betreibers (`COCKPIT_BETREIBER_INSTANZ=ja`): dort hat der Hauptbetreuer zugleich die Rechte des Betriebs-Admins (F2).
   * Für eine weitere Betreuer-Person ist es `false` (`betreiberRechte`, Schlussreview M5): sie hat dort die Rechte der Betreuung eines Kunden.
   */
  readonly betreiberInstanz?: boolean;
  /**
   * Seit wann die Sitzung besteht: die Anmeldung samt zweitem Faktor (COPI-46, „frische Anmeldung"). Ohne Angabe gilt
   * die Sitzung als nicht frisch — im Zweifel zu.
   */
  readonly angemeldetSeit?: Date;
  /**
   * Bis wann die Bestätigung mit einem zweiten Faktor in dieser Sitzung gilt (COPI-277): zählt wie eine frische Anmeldung
   * (`frischAngemeldet`). Gesetzt vom Zugangsleser; ohne Angabe: keine Bestätigung.
   */
  readonly bestaetigtBis?: Date;
  /**
   * Der Hinweis „Update verfügbar" (COPI-84): der Text der Versions-Wache, wenn ihr jüngster Befund gelb ist. Nur für
   * Konten mit `technik_sehen` gelesen (`status/update-hinweis.ts`, ergänzt in `server/app.ts`); die Kundensicht lädt nie
   * Daten der Wache (ADR 13.1). Ohne Angabe: kein Hinweis.
   */
  readonly updateVerfuegbar?: { readonly text: string };
  /**
   * Mindestens eine Karte unter Verwaltung › Updates bietet ein Update an (COPI-140, Pakete COPI-261): dann trägt
   * „Verwaltung" in der Navigation einen Hinweispunkt. Gelesen wie `updateVerfuegbar`, mit `technik_sehen` oder `module_installieren`.
   */
  readonly updateInstallierbar?: boolean;
  /**
   * Der Posteingang im Kopf der Seiten (COPI-112): Ungelesenes aus Chat, Postfächern und Meldungen. Ergänzt in
   * `server/app.ts` (`posteingang/lesen.ts`), damit `berechtigung.ts` keine Registry kennen muss. Ohne Angabe: kein Badge.
   */
  readonly posteingang?: PosteingangAnsicht;
  /**
   * Die Freigabe-Inbox (COPI-139): die Zahl der offenen Entwürfe der Repo-Wache für die Navigation. Ergänzt in
   * `server/app.ts` (`freigaben/zugang.ts`), nur für Konten mit `technik_sehen` und nur, wenn das Modul konfiguriert ist.
   * Ohne Angabe: kein Eintrag. `offen` ist `undefined`, wenn die Repo-Wache gerade nicht antwortet.
   */
  readonly freigaben?: { readonly offen: number | undefined };
  /**
   * Die Navigationsgruppen der Seitennavigation (COPI-259): Registry und Einstellungen der Instanz in einer
   * Liste, schon nach Sichtbarkeit und Recht gefiltert. Ergänzt in `server/app.ts` (`server/navigation-lesen.ts`) nur für
   * angezeigte Seiten, hinter `freigaben`. Ohne Angabe: keine Gruppen.
   */
  readonly navigation?: { readonly gruppen: readonly NavGruppe[] };
  /**
   * Gesetzt, solange die Person die Oberfläche als eine andere Rolle ansieht (COPI-259, E6, `auth/vorschau.ts`): `name` ist die
   * Rolle, die sie sieht. `rolle`, `rechte` und `eigeneModule` sind dann schon die der Ansicht, nie mehr als die eigenen; die Ansicht
   * ist nur lesend (Haken `server/vorschau-sperre.ts`). Ohne Angabe: keine Vorschau.
   */
  readonly vorschau?: { readonly name: string; readonly rolle: VergebbareRolle };
  /**
   * Nur in der Ansicht als Rolle: die Module, die die Person selbst sehen darf. Obergrenze für `modulZugriffErlaubt`: die Ansicht
   * zeigt nie ein Modul, das die Person ohne sie nicht sähe, auch wenn die Rolle der Ansicht es nennt.
   */
  readonly modulGrenze?: ReadonlySet<string>;
}

export const OHNE_ZUGANG: Zugang = {
  angemeldet: false,
  rolle: undefined,
  zweiterFaktorAktiv: false,
  benutzerId: undefined,
};

/**
 * Die Rechte, die eine Rolle haben kann. Neue Rechte kommen hier und in `RECHTE_JE_ROLLE` dazu.
 *
 * `rohbefunde_sehen` (COPI-37): die Befunde sehen, die nicht für Kunden bestimmt sind. Der Betreuer hat
 * es, der Betriebs-Admin und der Mitarbeiter nicht — auf der Übersicht sehen sie nur, was der Agent für
 * sie freigegeben hat (Architektur-Vorschlag 4 und 10).
 *
 * `technik_sehen` (COPI-38): Kennung und Version der Agenten sehen. Ebenfalls nur der Betreuer. Ein eigenes
 * Recht, weil es etwas anderes ist als die Rohbefunde: wer eines später einer weiteren Rolle gibt, gibt damit
 * nicht das andere.
 *
 * `update_beantragen` (COPI-40): ein Update des Cockpits beantragen und einen noch nicht freigegebenen Antrag
 * zurückziehen. Nur der Betreuer (ADR 13.1). Wer Digests sehen darf, darf damit noch keinen Antrag stellen.
 *
 * `benutzer_sehen` (COPI-45): die Seite Benutzer — alle Konten mit Rolle und Stand des zweiten Faktors, dazu die
 * offenen Einladungen. Betriebs-Admin: wer Menschen in den Betrieb holt, soll sehen, wer schon Zugang hat. Der Betreuer
 * nur auf der Betreiber-Instanz und in der Vertretung des Betriebs-Admins (`NIE_FUER_BETREUER`, F2, `VERTRETUNG_RECHTE`).
 * Der Mitarbeiter nicht — Adressen und Rollen der Kollegen braucht er für seine Arbeit nicht.
 *
 * `benutzer_bearbeiten` (COPI-46): Konten mit **niedrigerer** Rolle bearbeiten — Name, entfernen, zweiten Faktor
 * zurücksetzen. Betriebs-Admin, der Betreuer wie bei `benutzer_sehen` nur auf der Betreiber-Instanz und in der Vertretung;
 * an wem, regelt `benutzer-bearbeiten.ts` (samt der Ausnahme COPI-279: andere Betriebs-Admins entfernen).
 *
 * `rollen_aendern` (COPI-46): die Rolle eines Kontos zwischen Betriebs-Admin und Mitarbeiter wechseln. Nur der
 * Betreuer (Stefans Entscheidung vom 22.09.2026), und er nur dort, wo er die Benutzerverwaltung hat (Betreiber-Instanz,
 * Vertretung; ohne die Seite Benutzer ist es sonst wirkungslos). Betreuer wird dadurch niemand: diese Rolle ist nie vergebbar.
 *
 * `chat_nutzen` (COPI-53): den Chat — den eigenen Kanal mit dem Assistenten und den gemeinsamen Team-Kanal. Jede Rolle;
 * der Betreuer hat es wie jedes Recht, er sieht also auch den Team-Kanal des Kunden (Betreuung).
 *
 * `erscheinungsbild_aendern` (COPI-101): das App-Symbol der Instanz hochladen und auf den Standard zurücksetzen.
 * Betreuer und Betriebs-Admin — es ist die App des Kunden. Der Mitarbeiter nicht.
 *
 * `betreuer_zugriff_freigeben` (COPI-134): festlegen, ob der Betreuer die Fachdaten eines Moduls sieht (`aus`, `lesen`,
 * `entscheiden`). **Nur der Betriebs-Admin, ausdrücklich nicht der Betreuer** (`NIE_FUER_BETREUER`): der Kunde
 * entscheidet über seine Daten (Stefan, 09.10.2026), sonst gäbe sich der Betreuer den Zugriff selbst.
 *
 * `rollen_verwalten` (COPI-259, E3): eigene Rollen anlegen und ändern, Vorschau als Rolle. Der Betriebs-Admin; der Betreuer
 * nur auf der Betreiber-Instanz und in der Vertretung (Schlussreview I1). Eine eigene Rolle bündelt höchstens die Kernrechte
 * des Betriebs-Admins ohne `rohbefunde_sehen` (`NICHT_BUENDELBAR`), gleich wer sie anlegt.
 *
 * `betriebs_admins_betreuen` (COPI-259, F1): die Seite Verwaltung › System › Betriebs-Admins — Betriebs-Admins einsehen und
 * ihren Zugang wiederherstellen. Nur der Betreuer: er verliert die Benutzerverwaltung des Kunden, behält aber diesen
 * Notweg, damit sich kein Betrieb aussperrt.
 *
 * `module_installieren` (COPI-261): Modul-Pakete prüfen lassen und ihre Installation beantragen oder zurückziehen. Betriebs-Admin,
 * der Betreuer per Konstruktion. Eine fremde Quelle installiert nur ein Betriebs-Admin (`fremdeQuelleErlaubt`,
 * `routes/verwaltung-module.ts`). Nie in eigenen Rollen: ein Paket bringt Datenbank-Skripte mit.
 */
export const RECHTE = [
  'einladen',
  'rohbefunde_sehen',
  'technik_sehen',
  'update_beantragen',
  'benutzer_sehen',
  'benutzer_bearbeiten',
  'rollen_aendern',
  'chat_nutzen',
  'erscheinungsbild_aendern',
  'betreuer_zugriff_freigeben',
  'rollen_verwalten',
  'betriebs_admins_betreuen',
  'module_installieren',
] as const;

export type Recht = (typeof RECHTE)[number];

/**
 * Rechte der vergebbaren Rollen. Der Betreuer steht hier **nicht**: er hat jedes
 * Recht, auch jedes künftige, per Konstruktion in `hatRecht` — ein Eintrag je
 * Recht, den man vergessen kann, gäbe es sonst genau bei dem Recht, das er
 * dringend braucht.
 */
export const RECHTE_JE_ROLLE: Readonly<Record<VergebbareRolle, readonly Recht[]>> = {
  betriebs_admin: [
    'einladen',
    'benutzer_sehen',
    'benutzer_bearbeiten',
    'chat_nutzen',
    'erscheinungsbild_aendern',
    'betreuer_zugriff_freigeben',
    'rollen_verwalten',
    'module_installieren',
  ],
  betrieb_mitarbeiter: ['chat_nutzen'],
};

/**
 * Die Rechte, die der Betreuer **nicht** hat, solange er nicht zugleich der Betreiber ist (COPI-134, COPI-259 F1): was der
 * Kunde selbst entscheidet (Fachdaten-Freigabe) und seine Benutzerverwaltung. Sonst hat der Betreuer jedes Recht per
 * Konstruktion (siehe `RECHTE_JE_ROLLE`).
 */
const NIE_FUER_BETREUER: readonly Recht[] = ['betreuer_zugriff_freigeben', 'benutzer_sehen', 'benutzer_bearbeiten', 'rollen_verwalten'];

/**
 * Was ein eigenes Rollen-Bündel an Kernrechten enthalten darf: höchstens die Rechte des Betriebs-Admins, nie `rohbefunde_sehen`
 * (Rohbefunde gehen nur über den Koordinator an Kunden) und nie `betreuer_zugriff_freigeben` (die Freigabe nach COPI-134 bleibt
 * bei den Betriebs-Admins, N1) und nie `module_installieren`. Die Grenze gilt für jeden Handelnden, auch für die Betreuung auf der
 * Betreiber-Instanz und in einer Admin-Vertretung: ein Bündel gibt nie mehr, als ein Betriebs-Admin haben kann (Review I1).
 */
const NUR_GRUNDROLLE: readonly Recht[] = ['rohbefunde_sehen', 'betreuer_zugriff_freigeben', 'module_installieren'];
const BUENDELBAR: readonly Recht[] = RECHTE_JE_ROLLE.betriebs_admin.filter((recht) => !NUR_GRUNDROLLE.includes(recht));

/** Rechte, die kein eigenes Rollen-Bündel enthalten darf; enthält eine Rolle sie doch, wirken sie nicht (`rechteBerechnen`). */
export const NICHT_BUENDELBAR: readonly Recht[] = RECHTE.filter((recht) => !BUENDELBAR.includes(recht));

/** Wen welche Rolle einladen darf. Der Betreuer ist nie einladbar. */
const EINLADBAR_DURCH: Readonly<Record<Rolle, readonly VergebbareRolle[]>> = {
  // Der Betreuer holt nur einen Betriebs-Admin in den Betrieb (F1); Mitarbeiter lädt der Betriebs-Admin ein.
  betreuer: ['betriebs_admin'],
  // Der Betriebs-Admin holt Mitarbeiter und weitere Betriebs-Admins dazu (Stefans Entscheidung vom 16.12.2026, Schlussreview I4);
  // jede Einladung eines Betriebs-Admins und ihr Einlösen melden sich bei allen Betriebs-Admins (`kern.admin-vertretung`).
  betriebs_admin: ['betrieb_mitarbeiter', 'betriebs_admin'],
  // Nur mit dem Recht aus einer eigenen Rolle (COPI-280; ohne prüft `einladbareRollen` vorher ab): nie Betriebs-Admins.
  betrieb_mitarbeiter: ['betrieb_mitarbeiter'],
};

/**
 * Gilt die Betreiber-Instanz für dieses Konto (F2)? Nur für den Hauptbetreuer und die Kundenrollen; eine weitere Betreuer-Person hat
 * auch auf der Betreiber-Instanz die Rechte der Betreuung eines Kunden (Stefans Entscheidung vom 16.12.2026, Schlussreview M5).
 */
export function betreiberRechte(betreiberInstanz: boolean, zustand: { readonly rolle: Rolle | undefined; readonly betreuerArt?: BetreuerArt | undefined }): boolean {
  return betreiberInstanz && (zustand.rolle !== ROLLE_BETREUER || zustand.betreuerArt === 'haupt');
}

/** Wie weit eine Grundrolle reicht: wer höher steht, bearbeitet Konten (`benutzer-bearbeiten.ts`) und sieht in der Vorschau (`vorschau.ts`). */
export const ROLLEN_RANG: Readonly<Record<Rolle, number>> = { betrieb_mitarbeiter: 1, betriebs_admin: 2, betreuer: 3 };

/** Die Eingabe von `rechteBerechnen`. */
export interface RechteEingabe {
  readonly rolle: Rolle | undefined;
  readonly zweiterFaktorAktiv: boolean;
  readonly betreiberInstanz: boolean;
  /** Zusätzliche Rechte aus eigenen Rollen (Bündel); `NICHT_BUENDELBAR` und der Betreuer bleiben davon unberührt. */
  readonly zusatz?: Iterable<Recht>;
}

/**
 * Die eine Rechterechnung (COPI-259): aus Grundrolle, Betreiber-Instanz und Bündeln die Menge. Ohne zweiten Faktor oder
 * ohne bekannte Rolle ist sie leer. Der Betreuer hat jedes Recht außer `NIE_FUER_BETREUER`; auf der Betreiber-Instanz alle.
 */
export function rechteBerechnen(eingabe: RechteEingabe): ReadonlySet<Recht> {
  const { rolle } = eingabe;
  if (!eingabe.zweiterFaktorAktiv) {
    return new Set();
  }
  if (rolle === ROLLE_BETREUER) {
    return new Set(eingabe.betreiberInstanz ? RECHTE : RECHTE.filter((recht) => !NIE_FUER_BETREUER.includes(recht)));
  }
  if (!istVergebbareRolle(rolle)) {
    return new Set();
  }
  const buendel = [...(eingabe.zusatz ?? [])].filter((recht) => !NICHT_BUENDELBAR.includes(recht));
  return new Set([...RECHTE_JE_ROLLE[rolle], ...buendel]);
}

/**
 * Die eine Rechteregel. Alle Bedingungen müssen halten; sie werden explizit auf
 * `true` bzw. auf die Rolle geprüft, damit kein wahrheitsähnlicher Wert
 * durchrutscht. Eine fehlende oder unbekannte Rolle hat nie ein Recht. Eine gesetzte
 * `rechte`-Menge gilt, sonst wird aus der Rolle gerechnet.
 */
export function hatRecht(zugang: Zugang, recht: Recht): boolean {
  if (zugang.angemeldet !== true || zugang.zweiterFaktorAktiv !== true) {
    return false;
  }
  const rechte = zugang.rechte ?? rechteBerechnen({ rolle: zugang.rolle, zweiterFaktorAktiv: true, betreiberInstanz: zugang.betreiberInstanz === true });
  return rechte.has(recht);
}

/** Der Schlüssel eines Modulrechts: `<modul>.<recht>` (Kennungen ohne Punkt, Manifest-Schema). */
export function modulRechtSchluessel(modul: string, recht: string): string {
  return `${modul}.${recht}`;
}

/** Modul und Recht aus einem Schlüssel `<modul>.<recht>`. */
export function modulRechtTeile(schluessel: string): { readonly modul: string; readonly recht: string } {
  const punkt = schluessel.indexOf('.');
  return punkt < 0 ? { modul: schluessel, recht: '' } : { modul: schluessel.slice(0, punkt), recht: schluessel.slice(punkt + 1) };
}

/**
 * Hat dieser Zugang das Modulrecht `recht` des Moduls `modul` (COPI-260)? Wie `hatRecht` nur mit Sitzung, zweitem Faktor und Rolle.
 * Eine gesetzte `modulRechte`-Menge gilt; sonst (handgebauter Zugang) der Standard der Rolle ohne Registry: der Betriebs-Admin hat
 * es, niemand sonst — ob er das Modul sieht, prüfen die Aufrufer vorher (`modulZugriffErlaubt`).
 */
export function hatModulRecht(zugang: Zugang, modul: string, recht: string): boolean {
  if (zugang.angemeldet !== true || zugang.zweiterFaktorAktiv !== true || zugang.rolle === undefined) {
    return false;
  }
  if (zugang.modulRechte === undefined) {
    return zugang.rolle === ROLLE_ADMIN;
  }
  return zugang.modulRechte.has(modulRechtSchluessel(modul, recht));
}

/**
 * Die Rolle, nach der Kontoaktionen entschieden werden (Rang beim Bearbeiten, Einladen). In der Ansicht einer Mitarbeiter- oder
 * eigenen Rolle die angesehene, auch wenn `rolle` `betreuer` bleibt (COPI-280). Sonst `betriebs_admin` für einen Betreuer,
 * der gerade vertritt (COPI-259, E5, nicht auf der Betreiber-Instanz); sonst die Rolle selbst. So hat die Vertretung bei Konten
 * dieselbe Reichweite wie der Betriebs-Admin: Mitarbeiter ja, Betriebs-Admins und den Vertretenen nie.
 */
export function kontoRolle(zugang: Zugang): Rolle | undefined {
  if (zugang.vorschau?.rolle === ROLLE_DEFAULT) {
    return ROLLE_DEFAULT;
  }
  return zugang.rolle === ROLLE_BETREUER && zugang.vertretungBis !== undefined && zugang.betreiberInstanz !== true ? ROLLE_ADMIN : zugang.rolle;
}

/** Die Rollen, die dieser Zugang einladen darf — leer, wenn er nicht einladen darf. */
export function einladbareRollen(zugang: Zugang): readonly VergebbareRolle[] {
  const rolle = kontoRolle(zugang);
  if (!hatRecht(zugang, 'einladen') || !istRolle(rolle)) {
    return [];
  }
  // Auf der Betreiber-Instanz ist der Betreuer zugleich Betriebs-Admin des Kunden und lädt auch Mitarbeiter ein.
  if (rolle === ROLLE_BETREUER && zugang.betreiberInstanz === true) {
    return ['betriebs_admin', 'betrieb_mitarbeiter'];
  }
  // Die Vertretung (Betreuer mit der Reichweite des Betriebs-Admins) lädt nur Mitarbeiter ein, nie Betriebs-Admins.
  return rolle !== zugang.rolle ? ['betrieb_mitarbeiter'] : EINLADBAR_DURCH[rolle];
}

/** Darf dieser Zugang jemanden mit dieser Rolle einladen? */
export function darfEinladen(zugang: Zugang, zielRolle: VergebbareRolle): boolean {
  return einladbareRollen(zugang).includes(zielRolle);
}

/** Rolle und zweiter Faktor eines Kontos, wie sie gerade in der Datenbank stehen. */
export interface ZugangsZustand {
  /** `undefined` bei unbekanntem Konto, einem Wert, der keine Rolle ist, und einem abgelaufenen oder gesperrten weiteren Betreuer. */
  readonly rolle: Rolle | undefined;
  readonly zweiterFaktorAktiv: boolean;
  /** Nur beim Betreuer mit Zugang. */
  readonly betreuerArt?: BetreuerArt | undefined;
}

/**
 * Liest Rolle **und** zweiten Faktor in einer Abfrage. Der Faktor kommt aus der einen
 * Quelle (`cockpit.zweiter_faktor_aktiv`, COPI-25), nicht aus der Sitzung.
 */
export async function zugangsZustandLesen(
  pool: Pick<pg.Pool, 'query'>,
  benutzerId: string,
  jetzt: Date = new Date(),
): Promise<ZugangsZustand> {
  const ergebnis = await pool.query<{ rolle: string; aktiv: boolean; betreuer_art: string | null; person: string | null; gueltig_bis: Date | null; gesperrt_am: Date | null }>(
    // Ein als gelöscht markiertes Konto hat keine Rolle und keinen Zugang mehr (COPI-62). Ablauf und Sperre eines weiteren
    // Betreuers kommen mit derselben Abfrage (COPI-259): keine zweite Anfrage je Seitenaufruf.
    `SELECT u.rolle, cockpit.zweiter_faktor_aktiv(u) AS aktiv, u.betreuer_art, p.id::text AS person, p.gueltig_bis, p.gesperrt_am
       FROM cockpit."user" u LEFT JOIN cockpit.betreuer_person p ON p.benutzer_id = u.id
      WHERE u.id = $1 AND u.geloescht_am IS NULL`,
    [benutzerId],
  );
  const zeile = ergebnis.rows[0];
  const rolle = istRolle(zeile?.rolle) ? zeile.rolle : undefined;
  if (zeile === undefined || rolle === undefined) {
    return { rolle: undefined, zweiterFaktorAktiv: zeile?.aktiv === true };
  }
  if (rolle !== ROLLE_BETREUER) {
    return { rolle, zweiterFaktorAktiv: zeile.aktiv === true };
  }
  const art = istBetreuerArt(zeile.betreuer_art) ? zeile.betreuer_art : undefined;
  // Ein Betreuer ohne bekannte Art oder ein weiterer ohne Zeile in `betreuer_person` gilt nicht (im Zweifel zu).
  const stand = art === undefined || (art === 'weitere' && zeile.person === null) ? undefined : { art, gueltigBis: zeile.gueltig_bis ?? undefined, gesperrtAm: zeile.gesperrt_am ?? undefined };
  if (stand === undefined || !betreuerGueltig(stand, jetzt)) {
    return { rolle: undefined, zweiterFaktorAktiv: false };
  }
  return { rolle, zweiterFaktorAktiv: zeile.aktiv === true, betreuerArt: art };
}

export type ZugangLesen = (request: FastifyRequest) => Promise<Zugang>;

/** Die gültige Bestätigung dieser Anfrage für die Sitzung `bezug` (COPI-277), sonst `undefined`. */
export type BestaetigungVon = (request: FastifyRequest, bezug: Sitzungsbezug) => Bestaetigung | undefined;

/**
 * Anfragen ohne Seitenrahmen (COPI-259): der SSE-Strom `…/ereignisse` und die Widget-Fragmente `/widget/…`. Sie brauchen
 * Rolle, zweiten Faktor und die Freigaben der Module (aus dem Basis-Zugangsleser), aber weder Glocke noch Navigation,
 * Update-Hinweis oder Freigabe-Inbox: die lesen die Dekoratoren für sie nicht.
 */
export function ohneSeitenrahmen(request: FastifyRequest): boolean {
  const pfad = request.url.split('?')[0] ?? '';
  return pfad.endsWith('/ereignisse') || pfad.startsWith('/widget/');
}

/**
 * Ermittelt den Zugangszustand einer Anfrage: Sitzung über Better Auth,
 * Rolle und zweiter Faktor frisch aus der Datenbank.
 *
 * Die Rolle kommt bewusst aus der Datenbank und nicht aus der Sitzung: eine
 * Rollenänderung wirkt damit sofort und nicht erst nach dem nächsten
 * Anmelden. Ohne Sitzungs-Cookie wird die Datenbank gar nicht erst gefragt.
 * Anfragen ohne Seitenrahmen lesen die Sitzung nur: ein offener Chat-Stream fragt laufend nach (COPI-279) und darf sie
 * dabei nicht verlängern. Beim Öffnen hat das Tor sie ohnehin schon gelesen und, wenn fällig, verlängert.
 * `bestaetigungVon` bekommt Sitzung und Konto, wie Better Auth sie liefert, nie Werte aus der Anfrage.
 */
export function zugangLeserBauen(auth: CockpitAuth, pool: pg.Pool, betreiberInstanz = false, bestaetigungVon?: BestaetigungVon): ZugangLesen {
  return async (request: FastifyRequest): Promise<Zugang> => {
    if (!request.headers.cookie?.includes(SITZUNGS_COOKIE_NAME)) {
      return OHNE_ZUGANG;
    }
    const sitzung = await auth.api.getSession({
      headers: fromNodeHeaders(request.headers),
      query: { disableRefresh: ohneSeitenrahmen(request) },
    });
    if (!sitzung) {
      return OHNE_ZUGANG;
    }
    const zustand = await zugangsZustandLesen(pool, sitzung.user.id);
    const betreiber = betreiberRechte(betreiberInstanz, zustand);
    const bestaetigung = bestaetigungVon?.(request, { sitzungId: sitzung.session.id, benutzerId: sitzung.user.id });
    return {
      angemeldet: true,
      rolle: zustand.rolle,
      ...(zustand.betreuerArt ? { betreuerArt: zustand.betreuerArt } : {}),
      zweiterFaktorAktiv: zustand.zweiterFaktorAktiv,
      benutzerId: sitzung.user.id,
      angemeldetSeit: sitzung.session.createdAt,
      ...(bestaetigung ? { bestaetigtBis: bestaetigung.bis } : {}),
      rechte: rechteBerechnen({ rolle: zustand.rolle, zweiterFaktorAktiv: zustand.zweiterFaktorAktiv, betreiberInstanz: betreiber }),
      betreiberInstanz: betreiber,
    };
  };
}
