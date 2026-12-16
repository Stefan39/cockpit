/**
 * Wann eine Betreuer-Person Zugang hat (COPI-259, E4): der Hauptbetreuer immer; ein weiterer Betreuer, solange sein Ablauf
 * nicht erreicht und er nicht gesperrt ist. Die reine Regel, damit der Zugangsleser, der Update-Planer und die Tests
 * dieselbe benutzen. Es gibt keinen Takt: geprüft wird beim Lesen des Zugangs.
 */
export type BetreuerArt = 'haupt' | 'weitere';

export function istBetreuerArt(wert: unknown): wert is BetreuerArt {
  return wert === 'haupt' || wert === 'weitere';
}

export interface BetreuerStand {
  readonly art: BetreuerArt;
  readonly gueltigBis: Date | undefined;
  readonly gesperrtAm: Date | undefined;
}

export function betreuerGueltig(person: BetreuerStand, jetzt: Date): boolean {
  if (person.art === 'haupt') {
    return true;
  }
  return person.gesperrtAm === undefined && (person.gueltigBis === undefined || person.gueltigBis.getTime() > jetzt.getTime());
}

/** Der letzte Tag mit Zugang: `gueltigBis` ist der Beginn des Folgetags (`tagesendeLesen`), angezeigt wird der Tag davor. */
export function letzterTag(gueltigBis: Date): Date {
  return new Date(gueltigBis.getTime() - 1);
}

/**
 * Dieselbe Regel als SQL-Bedingung, für Abfragen, die Konten selbst filtern (Update-Planer). `u` ist das Konto, `p` die
 * `betreuer_person` (LEFT JOIN), `jetzt` der Platzhalter des Zeitpunkts. Ein weiterer Betreuer ohne Zeile in `betreuer_person` gilt nicht.
 */
export function betreuerGueltigSql(u: string, p: string, jetzt: string): string {
  return `(${u}.betreuer_art = 'haupt' OR (${u}.betreuer_art = 'weitere' AND ${p}.id IS NOT NULL AND ${p}.gesperrt_am IS NULL AND (${p}.gueltig_bis IS NULL OR ${p}.gueltig_bis > ${jetzt})))`;
}
