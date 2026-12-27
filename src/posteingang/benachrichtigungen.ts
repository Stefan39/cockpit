/**
 * Die Übersicht „Benachrichtigungen" (COPI-259): alles, was die Glocke kennt — gelesen wie ungelesen — in einer Liste,
 * neueste zuerst, filterbar. Die Glocke zeigt nur die jüngsten Einträge; hier steht der Rest.
 *
 * **Drei Quellen (dazu die Modul-Ereignisse der Glocke, COPI-260), dieselben Rechte wie die Seiten dahinter:** Chat-Nachrichten (`quelle: 'agent'`, nur mit `chat_nutzen`),
 * Meldungen aus den Befunden (`'kern'`, Betreuer mit Rohbefund, alle anderen nur kundensichtbar im Klartext) und die
 * Zeilen der Postfächer (`'modul'`, nur Module, die `modulZugriffErlaubt` zeigt — ein Fachmodul also nur mit Freigabe des
 * Betriebs-Admins). Das Lesen setzt keinen Lesestand; gelesen markiert nur „Alle als gelesen".
 *
 * **Ungelesen** heißt: neuer als der Lesestand der Quelle (Chat: je Kanal, Meldungen und Postfächer: `posteingang_stand`,
 * dazu geöffnete Zeilen eines Postfachs).
 *
 * **Grenzen:** höchstens `BENACHRICHTIGUNGEN_HOECHSTENS` Einträge. Die Meldungen werden aus den jüngsten
 * `MELDUNGEN_FENSTER` Wechseln gefiltert, jedes Postfach aus seinen jüngsten Zeilen (`POSTFACH_ZEILEN_HOECHSTENS`): wer
 * weiter zurück sucht, findet dort nichts mehr — die Seiten der Quellen bleiben der Weg ins Archiv. Die Tage von `von`
 * und `bis` gelten in UTC.
 *
 * **Fremdtexte bleiben Text:** Titel sind gekürzte Klartexte; die Vorlage escaped sie und verlinkt nie etwas darin.
 */
import type pg from 'pg';
import { hatRecht, type Zugang } from '../auth/berechtigung.js';
import { absenderText, zeitText } from '../chat/ansicht.js';
import { GLOCKE_ZIEL, glockenTitel } from '../ereignisse/kern-ereignisse.js';
import { glockenEreignisseLesen } from '../ereignisse/speicher.js';
import { modulGlockeLesen, type RegistryQuelle } from '../ereignisse/glocke.js';
import { nachrichtenMitStand } from '../chat/nachricht-speicher.js';
import { inHauptnavigation } from '../module/block.js';
import type { Meldung } from '../module/liste-detail.js';
import { aktiveModule, type AktivesModul } from '../module/modul-speicher.js';
import { betreuerMeldungenLesen, kundenMeldungenLesen } from '../status/meldungen-speicher.js';
import { NAME_OHNE_ANZEIGENAME } from '../status/uebersicht.js';
import { anrissKuerzen, modulQuelle, posteingangZielPfad, QUELLE_MELDUNGEN } from './posteingang.js';
import type { ViewZugang } from '../module/view-zugang.js';
import { postfachLesen, standSichern } from './posteingang-speicher.js';
import { sichtbarePostfaecher } from './postfaecher.js';

export const BENACHRICHTIGUNG_ARTEN = ['nachricht', 'meldung'] as const;
export const BENACHRICHTIGUNG_QUELLEN = ['agent', 'kern', 'modul'] as const;
export const BENACHRICHTIGUNG_STATUS = ['gelesen', 'ungelesen'] as const;

/** So viele Einträge liefert die Übersicht höchstens. */
export const BENACHRICHTIGUNGEN_HOECHSTENS = 100;

/** So viele der jüngsten Meldungen werden nach den Filtern durchsucht. */
const MELDUNGEN_FENSTER = 200;

/** Die Länge eines Titels in Zeichen. */
const TITEL_ZEICHEN = 120;

const TAG = /^\d{4}-\d{2}-\d{2}$/;
const KENNUNG = /^[a-z0-9][a-z0-9_-]{0,79}$/i;

export interface BenachrichtigungFilter {
  readonly art: 'nachricht' | 'meldung' | undefined;
  readonly quelle: 'agent' | 'kern' | 'modul' | undefined;
  readonly modul: string | undefined;
  readonly von: Date | undefined;
  readonly bis: Date | undefined;
  readonly status: 'gelesen' | 'ungelesen' | undefined;
}

export interface Benachrichtigung {
  readonly art: 'nachricht' | 'meldung';
  readonly quelle: 'agent' | 'kern' | 'modul';
  readonly modul: string | undefined;
  readonly titel: string;
  readonly zeit: Date;
  readonly ungelesen: boolean;
  readonly href: string;
}

/** Was nur der Aufrufer wissen kann: schon gelesene Module, eine kleinere Obergrenze, das Log. */
export interface BenachrichtigungenOptionen {
  readonly hoechstens?: number;
  readonly module?: readonly AktivesModul[];
  readonly log?: Meldung;
  /** Die Registry der Anfrage für die Modul-Ereignisse (`registryJeAnfrage`); ohne Angabe frisch gelesen. */
  readonly registry?: RegistryQuelle;
}

function wertAus<T extends string>(erlaubt: readonly T[], wert: string | undefined): T | undefined {
  return erlaubt.find((kandidat) => kandidat === wert);
}

/** `JJJJ-MM-TT` als Zeitpunkt in UTC (Anfang oder Ende des Tages); alles andere, auch ein Tag wie der 31.02., ist `undefined`. */
function tagAus(wert: string | undefined, ende: boolean): Date | undefined {
  if (wert === undefined || !TAG.test(wert)) {
    return undefined;
  }
  const zeitpunkt = new Date(`${wert}T${ende ? '23:59:59.999' : '00:00:00.000'}Z`);
  return Number.isNaN(zeitpunkt.getTime()) || zeitpunkt.toISOString().slice(0, 10) !== wert ? undefined : zeitpunkt;
}

function gekappt(zeitpunkt: Date | undefined, jetzt: Date): Date | undefined {
  return zeitpunkt !== undefined && zeitpunkt.getTime() > jetzt.getTime() ? jetzt : zeitpunkt;
}

/** Der Filter aus dem Querystring: Unbekanntes wird `undefined`, `von` nach `bis` getauscht, die Zukunft auf `jetzt` gekappt. */
export function benachrichtigungFilterAus(anfrage: Readonly<Record<string, string | undefined>>, jetzt: Date): BenachrichtigungFilter {
  // Liegt der erste Tag nach dem zweiten, tauschen die Tage ihre Plätze (nicht nur die Zeitpunkte): Anfang und Ende des Tages bleiben.
  const getauscht = (tagAus(anfrage.von, false)?.getTime() ?? 0) > (tagAus(anfrage.bis, true)?.getTime() ?? Infinity);
  const [vonTag, bisTag] = getauscht ? [anfrage.bis, anfrage.von] : [anfrage.von, anfrage.bis];
  return {
    art: wertAus(BENACHRICHTIGUNG_ARTEN, anfrage.art),
    quelle: wertAus(BENACHRICHTIGUNG_QUELLEN, anfrage.quelle),
    modul: anfrage.modul !== undefined && KENNUNG.test(anfrage.modul) ? anfrage.modul : undefined,
    von: gekappt(tagAus(vonTag, false), jetzt),
    bis: gekappt(tagAus(bisTag, true), jetzt),
    status: wertAus(BENACHRICHTIGUNG_STATUS, anfrage.status),
  };
}

function imZeitraum(zeit: Date, filter: BenachrichtigungFilter): boolean {
  return (filter.von === undefined || zeit.getTime() >= filter.von.getTime()) && (filter.bis === undefined || zeit.getTime() <= filter.bis.getTime());
}

/** Passt der Eintrag zu Art, Quelle, Modul, Status und Zeitraum des Filters? */
function passt(eintrag: Benachrichtigung, filter: BenachrichtigungFilter): boolean {
  return (
    (filter.art === undefined || filter.art === eintrag.art) &&
    (filter.quelle === undefined || filter.quelle === eintrag.quelle) &&
    (filter.modul === undefined || filter.modul === eintrag.modul) &&
    (filter.status === undefined || (filter.status === 'ungelesen') === eintrag.ungelesen) &&
    imZeitraum(eintrag.zeit, filter)
  );
}

async function nachrichtenLesen(pool: pg.Pool, benutzerId: string, filter: BenachrichtigungFilter, hoechstens: number): Promise<Benachrichtigung[]> {
  const ungelesen = filter.status === undefined ? undefined : filter.status === 'ungelesen';
  const zeilen = await nachrichtenMitStand(pool, benutzerId, { hoechstens, von: filter.von, bis: filter.bis, ungelesen });
  return zeilen.map((zeile) => ({
    art: 'nachricht',
    quelle: 'agent',
    modul: undefined,
    titel: anrissKuerzen(`${absenderText(zeile.nachricht, false)}: ${zeile.nachricht.inhalt ?? ''}`, TITEL_ZEICHEN),
    zeit: zeile.nachricht.erstelltAm,
    ungelesen: zeile.ungelesen,
    href: zeile.kanalArt === 'assistent' ? '/chat' : '/chat/team',
  }));
}

async function meldungenLesen(pool: pg.Pool, zugang: Zugang, benutzerId: string, jetzt: Date): Promise<Benachrichtigung[]> {
  const bis = await standSichern(pool, benutzerId, QUELLE_MELDUNGEN, jetzt);
  const lesen = hatRecht(zugang, 'rohbefunde_sehen') ? betreuerMeldungenLesen : kundenMeldungenLesen;
  const zeilen = await lesen(pool, { art: undefined, suche: undefined, anzahl: MELDUNGEN_FENSTER });
  // Die Sicherheitsereignisse des eigenen Kontos (E9) stehen unter den Meldungen, mit demselben Lesestand.
  const sicherheit = (await glockenEreignisseLesen(pool, benutzerId, MELDUNGEN_FENSTER)).map(
    (ereignis): Benachrichtigung => ({
      art: 'meldung',
      quelle: 'kern',
      modul: undefined,
      titel: glockenTitel(ereignis.schluessel, ereignis.daten),
      zeit: ereignis.ausgeloestAm,
      ungelesen: ereignis.ausgeloestAm.getTime() > bis.getTime(),
      href: GLOCKE_ZIEL,
    }),
  );
  const meldungen = zeilen.map((zeile): Benachrichtigung => ({
    art: 'meldung',
    quelle: 'kern',
    modul: undefined,
    titel: anrissKuerzen(`${zeile.name ?? NAME_OHNE_ANZEIGENAME}: ${zeile.text}`, TITEL_ZEICHEN),
    zeit: zeile.gemeldetAm,
    // Grün ist nie ungelesen: die Glocke zählt nur Gelb und Rot (`meldungTeil`), sonst ließe es sich nicht mehr löschen.
    ungelesen: zeile.status !== 'gruen' && zeile.gemeldetAm.getTime() > bis.getTime(),
    href: '/meldungen',
  }));
  return [...sicherheit, ...meldungen];
}

/**
 * Die Modul-Ereignisse der Glocke (COPI-260, E6, `modulGlockeLesen`): Quelle `modul`, Art `meldung`, ungelesen nach dem Lesestand
 * der Meldungen (wie in der Glocke). Nur die letzten 7 Tage — wie die Glocke.
 */
async function modulEreignisseLesen(pool: pg.Pool, zugang: Zugang, benutzerId: string, jetzt: Date, registry: RegistryQuelle | undefined): Promise<Benachrichtigung[]> {
  const bis = await standSichern(pool, benutzerId, QUELLE_MELDUNGEN, jetzt);
  return (await modulGlockeLesen(pool, zugang, jetzt, MELDUNGEN_FENSTER, registry)).map((eintrag) => ({
    art: 'meldung',
    quelle: eintrag.modul === undefined ? 'kern' : 'modul',
    modul: eintrag.modul,
    titel: anrissKuerzen(eintrag.titel, TITEL_ZEICHEN),
    zeit: eintrag.ereignis.ausgeloestAm,
    ungelesen: eintrag.ereignis.ausgeloestAm.getTime() > bis.getTime(),
    href: eintrag.href,
  }));
}

async function postfaecherLesen(
  pool: pg.Pool,
  views: ViewZugang,
  zugang: Zugang,
  benutzerId: string,
  module: readonly AktivesModul[],
  filter: BenachrichtigungFilter,
  jetzt: Date,
  log: Meldung | undefined,
): Promise<Benachrichtigung[]> {
  const postfaecher = sichtbarePostfaecher(module, zugang).filter(({ modul }) => filter.modul === undefined || filter.modul === modul.kennung);
  const teile = await Promise.all(
    postfaecher.map(async ({ modul, posteingang }): Promise<Benachrichtigung[]> => {
      const bis = await standSichern(pool, benutzerId, modulQuelle(modul.kennung), jetzt);
      const gelesen = await postfachLesen(pool, views, modul, posteingang, { benutzerId, gelesenBis: bis, jetzt }, log);
      if (!gelesen.ok) {
        return [];
      }
      const angeheftet = inHauptnavigation(modul.block);
      return gelesen.wert.map((zeile) => ({
        art: 'nachricht',
        quelle: 'modul',
        modul: modul.kennung,
        titel: anrissKuerzen(`${modul.block.menuename}: ${zeile.titel.length > 0 ? zeile.titel : '—'}`, TITEL_ZEICHEN),
        zeit: zeile.zeit ?? jetzt,
        ungelesen: zeile.ungelesen,
        href: posteingangZielPfad(modul.kennung, zeile.id, angeheftet),
      }));
    }),
  );
  return teile.flat();
}

/**
 * Die Benachrichtigungen dieses Zugangs nach dem Filter, neueste zuerst, höchstens `BENACHRICHTIGUNGEN_HOECHSTENS`.
 * Ohne Sitzung samt zweitem Faktor leer.
 */
export async function benachrichtigungenLesen(
  pool: pg.Pool,
  views: ViewZugang,
  zugang: Zugang,
  filter: BenachrichtigungFilter,
  jetzt: Date,
  optionen: BenachrichtigungenOptionen = {},
): Promise<readonly Benachrichtigung[]> {
  const benutzerId = zugang.benutzerId;
  if (zugang.angemeldet !== true || zugang.zweiterFaktorAktiv !== true || benutzerId === undefined) {
    return [];
  }
  const hoechstens = Math.min(optionen.hoechstens ?? BENACHRICHTIGUNGEN_HOECHSTENS, BENACHRICHTIGUNGEN_HOECHSTENS);
  const quelleGesucht = (quelle: 'agent' | 'kern' | 'modul'): boolean => filter.quelle === undefined || filter.quelle === quelle;
  const mitNachrichten = quelleGesucht('agent') && filter.modul === undefined && filter.art !== 'meldung' && hatRecht(zugang, 'chat_nutzen');
  const mitMeldungen = quelleGesucht('kern') && filter.modul === undefined && filter.art !== 'nachricht';
  const mitPostfaechern = quelleGesucht('modul') && filter.art !== 'meldung';
  // Unter den Modul-Ereignissen stehen auch die des Kerns mit Recht (Quelle `kern`); den Rest filtert `passt`.
  const mitModulEreignissen = (quelleGesucht('modul') || quelleGesucht('kern')) && filter.art !== 'nachricht';
  const [nachrichten, meldungen, postfaecher, modulEreignisse] = await Promise.all([
    mitNachrichten ? nachrichtenLesen(pool, benutzerId, filter, hoechstens) : [],
    mitMeldungen ? meldungenLesen(pool, zugang, benutzerId, jetzt) : [],
    mitPostfaechern ? postfaecherLesen(pool, views, zugang, benutzerId, optionen.module ?? (await aktiveModule(pool)), filter, jetzt, optionen.log) : [],
    mitModulEreignissen ? modulEreignisseLesen(pool, zugang, benutzerId, jetzt, optionen.registry) : [],
  ]);
  return [...nachrichten, ...meldungen, ...postfaecher, ...modulEreignisse]
    .filter((eintrag) => passt(eintrag, filter))
    .sort((a, b) => b.zeit.getTime() - a.zeit.getTime())
    .slice(0, hoechstens);
}

/** Eine Zeile der Übersicht, fertig für die Vorlage. */
export interface BenachrichtigungZeile {
  readonly titel: string;
  readonly herkunft: string;
  readonly art: string;
  readonly zeit: string;
  readonly ungelesen: boolean;
  readonly href: string;
}

/** Wie die Übersicht eine Quelle nennt: Chat, Meldung oder der Menüname des Moduls (ohne Namen die Kennung). */
export function herkunftText(eintrag: Benachrichtigung, module: readonly AktivesModul[]): string {
  if (eintrag.quelle === 'modul') {
    return module.find((modul) => modul.kennung === eintrag.modul)?.block.menuename ?? eintrag.modul ?? 'Postfach';
  }
  return eintrag.quelle === 'agent' ? 'Chat' : 'Meldung';
}

export function benachrichtigungenAnsicht(liste: readonly Benachrichtigung[], module: readonly AktivesModul[], jetzt: Date): BenachrichtigungZeile[] {
  return liste.map((eintrag) => ({
    titel: eintrag.titel,
    herkunft: herkunftText(eintrag, module),
    art: eintrag.art === 'meldung' ? 'Meldung' : 'Nachricht',
    zeit: zeitText(eintrag.zeit, jetzt),
    ungelesen: eintrag.ungelesen,
    href: eintrag.href,
  }));
}
