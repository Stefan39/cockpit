/**
 * Die elf Ereignisse des Kerns (COPI-259, F4; fünf davon seit COPI-261): was sie auslöst, wer die Mail bekommt und wie die Glocke sie nennt. Der
 * Katalog selbst (Name, Schwere) steht im Kern-Manifest (`module/manifest/kern.ts`); hier steht, was daraus folgt.
 *
 * Module lösen ihre eigenen Ereignisse über `POST /intern/ereignis` aus (COPI-260, `intern/ereignis.ts`), nie eines des Kerns.
 */
import { KERN_MANIFEST } from '../module/manifest/kern.js';
import type { EreignisArt } from '../module/manifest/registry.js';

export type KernEreignis = 'anmeldung-neu' | 'betreuer-neu' | 'faktor-geaendert' | 'admin-vertretung' | 'agent-token-neu' | 'update-verfuegbar' | 'update-fehlgeschlagen' | 'modul-update' | 'modul-code-gestoert' | 'modul-miete' | 'freigabe-offen';

export type KernSchluessel = `kern.${KernEreignis}`;

/** Die Ereignisarten des Kerns, wie `ereignisArten` sie ohne Module liefert: der Katalog für `ereignisAusloesen`. */
export const KERN_KATALOG: readonly EreignisArt[] = KERN_MANIFEST.ereignisse.map((e) => ({ schluessel: `kern.${e.kennung}`, modul: 'kern', name: e.name, schwere: e.schwere, ...(e.recht === undefined ? {} : { recht: e.recht }) }));

/**
 * Was `kern.admin-vertretung` meldet (Feld `aktion`): die Vertretung selbst, Aktionen der Vertretung, Zugang eines Betriebs-Admins, und
 * neue Betriebs-Admins (Schlussreview I4): `admin-eingeladen` (ein Betriebs-Admin lädt einen ein; `betrifft` ist der Einladende) und
 * `admin-angelegt` (eine Betriebs-Admin-Einladung ist eingelöst; `betrifft` ist das neue Konto), dazu `admin-entfernt` (COPI-279;
 * `betrifft` ist das entfernte Konto). Mail an alle Betriebs-Admins.
 */
export const VERTRETUNG_AKTIONEN = ['erteilt', 'beendet', 'einladung', 'zuruecksetzen', 'email', 'wiederherstellung', 'admin-eingeladen', 'admin-angelegt', 'admin-entfernt'] as const;
export type VertretungsAktion = (typeof VERTRETUNG_AKTIONEN)[number];

/** Die Aktionen der vertretenden Person selbst (der Rest von `VERTRETUNG_AKTIONEN` betrifft die Vertretung als Ganzes). */
export type VertretungAktion = Extract<VertretungsAktion, 'einladung' | 'zuruecksetzen' | 'email'>;

export function vertretungsAktion(wert: unknown): VertretungsAktion | undefined {
  return VERTRETUNG_AKTIONEN.find((aktion) => aktion === wert);
}

/** Wer die Sicherheitsmail eines Ereignisses bekommt (E9): das betroffene Konto, alle Betriebs-Admins, beide oder niemand. */
export interface MailEmpfaenger {
  readonly betrifft: boolean;
  readonly admins: boolean;
}

const NIEMAND: MailEmpfaenger = { betrifft: false, admins: false };

/**
 * Die Empfänger der Mail. Ein Konto erfährt von sich selbst (neue Anmeldung, geänderter Faktor, erteilte oder beendete
 * Vertretung); die Betriebs-Admins erfahren von der Betreuung (neue Person, Vertretung und ihre Aktionen, Wiederherstellung
 * eines Betriebs-Admin-Zugangs). Die Mail „neue Person in der Betreuung" richtet sich an die Betriebs-Admins; die Person selbst
 * hat die Einladung eben eingelöst und bekommt keine. Dasselbe Ereignis mit `aktion: gesperrt` meldet den Betriebs-Admins eine
 * gesperrte Betreuer-Person (F4: kein eigenes Ereignis dafür). Ein neues Agenten-Token melden die Betriebs-Admins (COPI-261, G3).
 */
export function mailEmpfaenger(schluessel: string, daten: Readonly<Record<string, string | number | boolean>>): MailEmpfaenger {
  switch (schluessel) {
    case 'kern.anmeldung-neu':
    case 'kern.faktor-geaendert':
      return { betrifft: true, admins: false };
    case 'kern.betreuer-neu':
    case 'kern.agent-token-neu':
      return { betrifft: false, admins: true };
    case 'kern.admin-vertretung': {
      const selbst = daten.aktion === 'erteilt' || daten.aktion === 'beendet';
      return { betrifft: selbst, admins: true };
    }
    default:
      return NIEMAND;
  }
}

/**
 * Die einzige Mail, die auch ein gesperrtes Konto bekommt (COPI-279): „Zweiter Faktor zurückgesetzt“ an das Konto, das es
 * betrifft. Das Zurücksetzen sperrt das Konto selbst; die Mail ist die einzige Warnung an die Person, wenn es missbräuchlich
 * geschieht. Ausgenommen ist nur die Sperre: ein entferntes Konto bekommt auch sie nicht, ein Mitempfänger und jeder Push
 * auch nicht. Gefragt beim Auswählen (`ausloesen.ts`) und bei jedem Zustellversuch (`zustellung.ts`).
 */
export function mailTrotzSperre(schluessel: string, daten: Readonly<Record<string, string | number | boolean>>, empfaenger: string, betrifft: string | undefined): boolean {
  return schluessel === 'kern.faktor-geaendert' && daten.art === 'zurueckgesetzt' && empfaenger === betrifft;
}

/** Die Ereignisse, die die Glocke dem betroffenen Konto zeigt (Quelle `kern`, unter Meldungen): nur Sicherheitsereignisse. */
export const GLOCKE_SCHLUESSEL: readonly string[] = ['kern.anmeldung-neu', 'kern.faktor-geaendert', 'kern.admin-vertretung'];

/**
 * Ereignisse des Kerns, die wie die der Module 7 Tage in der Glocke stehen, bei jedem Konto mit dem Recht der Ereignisart, und
 * wohin sie führen. Die Abfrage dazu (`modulGlockenEreignisseLesen`) nennt die Schlüssel wörtlich, wie ihr Teilindex.
 */
export const GLOCKE_RECHT_ZIELE: Readonly<Record<string, string>> = {
  'kern.update-fehlgeschlagen': '/verwaltung/system/updates',
  'kern.modul-update': '/verwaltung/system/updates/module',
  'kern.modul-code-gestoert': '/verwaltung/system/module',
  'kern.modul-miete': '/verwaltung/system/module',
};

/**
 * Wohin ein Ereignis aus `GLOCKE_RECHT_ZIELE` in der Glocke führt. Ein gescheitertes Modul-Update steht mit seinem Grund nicht
 * beim Cockpit, sondern im Reiter Module.
 */
export function glockenRechtZiel(schluessel: string, daten: Readonly<Record<string, string | number | boolean>>): string | undefined {
  return schluessel === 'kern.update-fehlgeschlagen' && daten.art === 'modul' ? GLOCKE_RECHT_ZIELE['kern.modul-update'] : GLOCKE_RECHT_ZIELE[schluessel];
}

/** Eigene Titel je `aktion`, wo der Name der Ereignisart nicht passt (Glocke, Push, Kanal; Schlussreview N5). */
const AKTION_TITEL: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  'kern.admin-vertretung': { beendet: 'Admin-Vertretung beendet', 'admin-eingeladen': 'Betriebs-Admin eingeladen', 'admin-angelegt': 'Neuer Betriebs-Admin', 'admin-entfernt': 'Betriebs-Admin entfernt' },
  'kern.betreuer-neu': { gesperrt: 'Betreuer-Person gesperrt' },
};

/**
 * Kennung und Version eines Paket-Updates als Titelzusatz. In den Daten steht `1.2.0` als `1_2_0` (ein Punkt ist dort kein Zeichen
 * einer Kennung). Nur die drei Zahlen gehen in den Titel: der Zusatz einer Vorabversion ist Text der Quelle, und mit Punkten
 * läse ihn ein Kanal als Adresse. Die Kennung kennt keinen Punkt.
 */
function modulVersion({ modul, version }: Readonly<Record<string, string | number | boolean>>): string | undefined {
  const teile = typeof version === 'string' ? /^(\d+)_(\d+)_(\d+)(-.*)?$/.exec(version) : null;
  return typeof modul !== 'string' || teile === null ? undefined : `${modul} ${teile.slice(1, 4).join('.')}${teile[4] === undefined ? '' : ' (Vorabversion)'}`;
}

/** Stufe einer Miete (`module/lizenz-melden.ts`) als Wort im Titel. */
const MIETE_STAND: Readonly<Record<string, string>> = { endet: 'endet', bald: 'ruht bald', ruht: 'ruht' };

function modulMiete({ modul, stand }: Readonly<Record<string, string | number | boolean>>): string | undefined {
  const wort = MIETE_STAND[String(stand)];
  return typeof modul !== 'string' || wort === undefined ? undefined : `${modul} ${wort}`;
}

function titelZusatz(schluessel: string, daten: Readonly<Record<string, string | number | boolean>>): string | undefined {
  if (schluessel === 'kern.modul-miete') {
    return modulMiete(daten);
  }
  if (schluessel === 'kern.modul-update') {
    return modulVersion(daten);
  }
  return schluessel === 'kern.modul-code-gestoert' && typeof daten.modul === 'string' ? daten.modul : undefined;
}

/**
 * Der Titel eines Ereignisses (Glocke, Push, Kanal): der zur `aktion`, sonst `name` (der Name der Ereignisart). Ohne Fachdaten;
 * nur ein Modul-Update nennt zusätzlich Kennung und Version, gestörter Modulcode die Kennung, eine Miete Kennung und Stufe.
 */
export function ereignisTitel(schluessel: string, daten: Readonly<Record<string, string | number | boolean>>, name: string): string {
  const zusatz = titelZusatz(schluessel, daten);
  return zusatz === undefined ? (AKTION_TITEL[schluessel]?.[String(daten.aktion)] ?? name) : `${name}: ${zusatz}`;
}

/** Der Satz in der Glocke: der Titel des Ereignisses, ohne Fachdaten (bei der Vertretung: erteilt oder beendet). */
export function glockenTitel(schluessel: string, daten: Readonly<Record<string, string | number | boolean>>): string {
  return ereignisTitel(schluessel, daten, KERN_KATALOG.find((art) => art.schluessel === schluessel)?.name ?? 'Sicherheitshinweis');
}

/** Wohin ein Sicherheitsereignis in der Glocke führt: die Seite „Anmeldung & Sicherheit" (`SICHERHEIT_PFAD`). */
export const GLOCKE_ZIEL = '/sicherheit';

/**
 * Wen ein Sicherheitsereignis als Konto betreffen kann (Liste unter „Mein Konto"): jedes Konto (`alle`) oder nur eine Betreuer-
 * Person. Ohne Eintrag betrifft es nie das eigene Konto: „Neuer Betreuer" geht nur an die Betriebs-Admins.
 */
export const SICHERHEIT_BETROFFENE: Readonly<Record<string, 'alle' | 'betreuer'>> = {
  'kern.anmeldung-neu': 'alle',
  'kern.faktor-geaendert': 'alle',
  'kern.admin-vertretung': 'betreuer',
};
