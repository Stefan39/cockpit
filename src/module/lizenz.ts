/**
 * Kauf und Miete (COPI-261, G7): was aus dem letzten Stand der Lizenzdatei folgt. Nur Rechnung, ohne Uhr und Datenbank; gerechnet
 * wird in Kalendertagen für Berlin. Den Stand schreibt der Installer (`installer/lizenz.ts`), die Wirkung steht in
 * `sichtbarkeit.ts` (`modulRuht`).
 *
 *   * Kauf ruht nie, ebenso wenig jedes Modul, das nicht aus der privaten Quelle kam (es hat keine `ModulLizenz`).
 *   * Miete mit `bis` (letzter bezahlter Tag) ruht ab dem 15. Tag danach.
 *   * Miete ohne gelungenes Lesen ruht nach 60 Tagen, mit Hinweis ab Tag 30.
 */
import { datumText } from '../chat/ansicht.js';
import { berlinerTag } from '../chat/tageslimit.js';

/** So viele Tage nach dem letzten bezahlten Tag läuft ein Modul weiter. */
export const NACHFRIST_TAGE = 14;
/** So viele Tage ohne gelungenes Lesen läuft ein gemietetes Modul weiter. */
export const OHNE_VERBINDUNG_TAGE = 60;
/** Ab so vielen Tagen ohne gelungenes Lesen steht der Hinweis da. */
export const HINWEIS_AB_TAGEN = 30;
/** So viele Tage vor dem Ruhen kommt das Ereignis. */
export const MELDUNG_VORHER_TAGE = 7;
/** So oft liest der Installer die Lizenzdatei. */
export const LESEN_TAKT_MS = 6 * 60 * 60_000;
/** So schnell versucht es der Installer nach einer Störung wieder, solange der letzte Erfolg älter als ein Takt ist. */
export const WIEDERHOLEN_MS = 5 * 60_000;
/** Nach so vielen Fehlschlägen in Folge (eine Stunde) nur noch stündlich. */
export const KURZE_VERSUCHE = 12;
export const WIEDERHOLEN_LANG_MS = 60 * 60_000;
/** So lange hat nach einem Rückspielen das Lesen Vorrang, bevor ein alter Stand zum Ruhen führt. */
export const VORRANG_MS = 60 * 60_000;
/** Um so viel darf ein Zeitpunkt der Uhr voraus sein, bevor er als Datum in der Zukunft gilt. */
export const UHR_TOLERANZ_MS = 5 * 60_000;

export type LizenzArt = 'kauf' | 'miete';

/** Was zu einem Modul aus der privaten Quelle bekannt ist. Ohne Zeile der Lizenz: Miete ohne `bis` und `gelesenAm`. */
export interface ModulLizenz {
  readonly art: LizenzArt;
  /** Der letzte bezahlte Tag, `JJJJ-MM-TT`. */
  readonly bis: string | undefined;
  readonly gelesenAm: Date | undefined;
  /** Seit wann das Modul aus der privaten Quelle installiert ist. */
  readonly installiertAm: Date;
  /** Wann der Installer die Datei zuletzt **gelungen** gelesen hat, gleich für welches Modul. */
  readonly quelleGelesenAm: Date | undefined;
}

export type RuhtGrund = 'beendet' | 'keine-verbindung';

export type LizenzStand =
  | { readonly art: 'laeuft' }
  | { readonly art: 'endet'; readonly bis: Date; readonly ruhtAb: Date }
  | { readonly art: 'keine-verbindung'; readonly seit: Date; readonly ruhtAb: Date }
  | { readonly art: 'ruht'; readonly grund: RuhtGrund };

const TAG_MS = 24 * 60 * 60_000;

/** Ein Kalendertag als Zahl, damit sich Tage zählen lassen. */
const tagNummer = (tag: string): number => Date.parse(`${tag}T00:00:00Z`) / TAG_MS;

const berlinNummer = (zeitpunkt: Date): number => tagNummer(berlinerTag(zeitpunkt));

/** Mittags UTC ist in Berlin derselbe Tag. */
const datum = (nummer: number): Date => new Date(nummer * TAG_MS + TAG_MS / 2);

/** `gelesenAm`, wenn es nicht in der Zukunft liegt; sonst gilt die Datei als nie gelesen. */
function gelesen({ gelesenAm }: Pick<ModulLizenz, 'gelesenAm'>, jetzt: Date): Date | undefined {
  return gelesenAm !== undefined && gelesenAm.getTime() <= jetzt.getTime() + UHR_TOLERANZ_MS ? gelesenAm : undefined;
}

/** Die Tage, ab denen eine Miete ruht: je Grund einer. */
function mieteTage(lizenz: ModulLizenz, jetzt: Date): { readonly seit: number; readonly ohneVerbindung: number; readonly mietende: number } {
  const seit = berlinNummer(gelesen(lizenz, jetzt) ?? lizenz.installiertAm);
  return {
    seit,
    ohneVerbindung: seit + OHNE_VERBINDUNG_TAGE + 1,
    mietende: lizenz.bis === undefined ? Number.POSITIVE_INFINITY : tagNummer(lizenz.bis) + NACHFRIST_TAGE + 1,
  };
}

/** Ab welchem Tag eine Miete ruht oder ruhte (`JJJJ-MM-TT`) und wie viele Tage es bis dahin sind; Kauf ruht nie. */
export function ruhtAm(lizenz: ModulLizenz, jetzt: Date): { readonly tag: string; readonly inTagen: number } | undefined {
  if (lizenz.art === 'kauf') {
    return undefined;
  }
  const { ohneVerbindung, mietende } = mieteTage(lizenz, jetzt);
  const nummer = Math.min(mietende, ohneVerbindung);
  return { tag: berlinerTag(datum(nummer)), inTagen: nummer - berlinNummer(jetzt) };
}

export function lizenzStand(lizenz: ModulLizenz, jetzt: Date): LizenzStand {
  if (lizenz.art === 'kauf') {
    return { art: 'laeuft' };
  }
  const heute = berlinNummer(jetzt);
  const { seit, ohneVerbindung, mietende } = mieteTage(lizenz, jetzt);
  // Treffen zwei Gründe zu, gilt der, bei dem das Modul früher ruht.
  const grund: RuhtGrund = mietende <= ohneVerbindung ? 'beendet' : 'keine-verbindung';
  if (heute >= Math.min(mietende, ohneVerbindung)) {
    return { art: 'ruht', grund };
  }
  if (grund === 'keine-verbindung' && heute - seit >= HINWEIS_AB_TAGEN) {
    return { art: 'keine-verbindung', seit: datum(seit), ruhtAb: datum(ohneVerbindung) };
  }
  return lizenz.bis === undefined ? { art: 'laeuft' } : { art: 'endet', bis: datum(tagNummer(lizenz.bis)), ruhtAb: datum(mietende) };
}

/**
 * Nach einem Rückspielen oder einer langen Störung ist der Stand alt, ohne dass die Lizenz es wäre. Lag beim Start des Cockpits der
 * letzte Erfolg länger als ein Takt und eine Stunde zurück, ruht in der ersten Stunde danach nichts. Nur ein gelungenes Lesen oder
 * der Ablauf der Stunde beendet das, nicht schon ein Versuch. Bekannte Grenze: Jeder Neustart gibt wieder eine Stunde.
 */
export function vorrang({ quelleGelesenAm }: Pick<ModulLizenz, 'quelleGelesenAm'>, jetzt: Date, gestartet: Date): boolean {
  const erfolg = gelesen({ gelesenAm: quelleGelesenAm }, jetzt);
  const altBeimStart = erfolg === undefined || gestartet.getTime() - erfolg.getTime() > LESEN_TAKT_MS + VORRANG_MS;
  return altBeimStart && jetzt.getTime() - gestartet.getTime() < VORRANG_MS;
}

/** Der Satz zum ruhenden Modul, für Hinweisseite und Verwaltung. */
export function ruhtText(lizenz: ModulLizenz, grund: RuhtGrund, herausgeber: string, jetzt: Date): string {
  if (grund === 'beendet' && lizenz.bis !== undefined) {
    return `Die Mietzeit dieses Moduls ist am ${datumText(datum(tagNummer(lizenz.bis)))} abgelaufen. Ihre Daten bleiben erhalten und lesbar. Zum Verlängern wenden Sie sich an ${herausgeber}.`;
  }
  const seit = datumText(gelesen(lizenz, jetzt) ?? lizenz.installiertAm);
  return `Die Lizenz konnte seit dem ${seit} nicht geprüft werden. Deshalb ruht das Modul. Ihre Daten bleiben erhalten und lesbar.`;
}

export function lizenzText(lizenz: ModulLizenz, herausgeber: string, jetzt: Date): string {
  const stand = lizenzStand(lizenz, jetzt);
  switch (stand.art) {
    case 'ruht':
      return ruhtText(lizenz, stand.grund, herausgeber, jetzt);
    case 'keine-verbindung':
      return `Die Lizenz konnte seit dem ${datumText(stand.seit)} nicht geprüft werden. Ab dem ${datumText(stand.ruhtAb)} ruht das Modul.`;
    case 'endet':
      return berlinNummer(jetzt) <= berlinNummer(stand.bis)
        ? `Miete endet am ${datumText(stand.bis)}.`
        : `Miete endete am ${datumText(stand.bis)}. Ab dem ${datumText(stand.ruhtAb)} ruht das Modul.`;
    case 'laeuft':
      return lizenz.art === 'kauf' ? 'Gekauft.' : 'Gemietet.';
  }
}
