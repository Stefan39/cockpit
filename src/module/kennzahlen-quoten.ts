/**
 * Die Rechnung der Quoten einer Kennzahlen-Seite (COPI-265) — reine Funktionen ohne Datenbank und ohne Formatierung
 * der Seite. Eine Quote ist die **Summe** des Zählers geteilt durch die **Summe** des Nenners über den ganzen Zeitraum,
 * nie die Summe oder das Mittel von Tagesquoten.
 */
import type { ModulQuote } from './block.js';

/** Die Summen je Spalte über einen Zeitraum; `null` oder fehlend, wenn es für die Spalte keinen Wert gab. */
export type SpaltenSummen = Readonly<Record<string, number | null | undefined>>;

const EURO = new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' });
const EINE_STELLE = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 1 });

/** Der Text einer Quote ohne Wert (Nenner 0 oder leer). */
export const QUOTE_OHNE_WERT = '–';

/** Summiert eine Spalte über mehrere Tage; leere Tage zählen als 0. */
export function summeUeber(tage: readonly { readonly summen: SpaltenSummen }[], spalte: string): number {
  return tage.reduce((gesamt, tag) => gesamt + (tag.summen[spalte] ?? 0), 0);
}

/** Zähler geteilt durch Nenner; ein leerer Zähler zählt als 0, ein Nenner von 0 oder ein leerer Nenner ergibt `null`. */
export function quoteWert(quote: Pick<ModulQuote, 'zaehler' | 'nenner'>, summen: SpaltenSummen): number | null {
  const nenner = summen[quote.nenner];
  if (nenner === null || nenner === undefined || nenner === 0) {
    return null;
  }
  return (summen[quote.zaehler] ?? 0) / nenner;
}

/** Der Wert einer Quote als Text: euro „42,10 €", zahl „2,5", prozent „12,5 %" (Quotient mal 100); ohne Wert „–". */
export function quoteText(wert: number | null, format: ModulQuote['format']): string {
  if (wert === null || !Number.isFinite(wert)) {
    return QUOTE_OHNE_WERT;
  }
  switch (format) {
    case 'euro':
      return EURO.format(wert);
    case 'zahl':
      return EINE_STELLE.format(wert);
    case 'prozent':
      return `${EINE_STELLE.format(wert * 100)} %`;
  }
}
