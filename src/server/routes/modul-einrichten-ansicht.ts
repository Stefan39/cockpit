/**
 * Das Formular unter Verwaltung → Module → Einrichten (COPI-261): was in den Feldern steht und was aus einem abgeschickten
 * Formular zu ändern ist. Die Felder heißen `wert-<kennung>`; ein Schalter trägt dazu die Marke `da-<kennung>` (sonst wäre
 * „nicht angehakt“ nicht von „nicht mitgeschickt“ zu unterscheiden) und `standard-<kennung>` zum Zurücksetzen, ein Secret
 * `entfernen-<kennung>`. Ein Secret steht nie in der Ansicht.
 */
import { einstellungWertPruefen, fehlendePflicht, type EinstellungAnsicht, type EinstellungWert } from '../../module/einstellungen.js';

export type Formular = Readonly<Record<string, unknown>>;

/** Was mit einem Feld geschehen soll. */
export type Schritt =
  | { readonly art: 'nichts' }
  | { readonly art: 'setzen'; readonly wert: EinstellungWert }
  | { readonly art: 'zuruecksetzen' }
  | { readonly art: 'geheim-setzen'; readonly klartext: string }
  | { readonly art: 'geheim-entfernen' }
  | { readonly art: 'fehler'; readonly grund: string };

const NICHTS: Schritt = { art: 'nichts' };
const ZURUECK: Schritt = { art: 'zuruecksetzen' };

function secretSchritt({ feld, herkunft }: EinstellungAnsicht, formular: Formular): Schritt {
  const geprueft = einstellungWertPruefen(feld, formular[`wert-${feld.kennung}`] ?? '');
  const entfernen = formular[`entfernen-${feld.kennung}`] === 'ja';
  if (!geprueft.ok) {
    return { art: 'fehler', grund: geprueft.grund };
  }
  if (geprueft.wert !== undefined) {
    return entfernen
      ? { art: 'fehler', grund: 'Bitte geben Sie entweder einen neuen Wert ein oder entfernen Sie den gespeicherten.' }
      : { art: 'geheim-setzen', klartext: String(geprueft.wert) };
  }
  return entfernen && herkunft === 'gesetzt' ? { art: 'geheim-entfernen' } : NICHTS;
}

function schalterSchritt({ feld, wert: gilt, herkunft }: EinstellungAnsicht, formular: Formular): Schritt {
  if (formular[`standard-${feld.kennung}`] === 'ja') {
    return herkunft === 'gesetzt' ? ZURUECK : NICHTS;
  }
  if (formular[`da-${feld.kennung}`] === undefined) {
    return NICHTS;
  }
  const geprueft = einstellungWertPruefen(feld, formular[`wert-${feld.kennung}`] ?? 'nein');
  if (!geprueft.ok || geprueft.wert === undefined) {
    return { art: 'fehler', grund: 'erwartet: ja oder nein' };
  }
  // Ein leerer Haken an einem freiwilligen Feld ohne Wert sagt nichts; an einem Pflichtfeld heißt er „nein“.
  const ohneAussage = herkunft === 'fehlt' && geprueft.wert === false && feld.pflicht !== true;
  return geprueft.wert === gilt || ohneAussage ? NICHTS : { art: 'setzen', wert: geprueft.wert };
}

function wertSchritt({ feld, wert: gilt, herkunft }: EinstellungAnsicht, formular: Formular): Schritt {
  const eingabe = formular[`wert-${feld.kennung}`];
  if (eingabe === undefined) {
    return NICHTS;
  }
  const geprueft = einstellungWertPruefen(feld, eingabe);
  if (!geprueft.ok) {
    return { art: 'fehler', grund: geprueft.grund };
  }
  if (geprueft.wert === undefined) {
    return herkunft === 'gesetzt' ? ZURUECK : NICHTS;
  }
  return geprueft.wert === gilt ? NICHTS : { art: 'setzen', wert: geprueft.wert };
}

export function schrittAus(ansicht: EinstellungAnsicht, formular: Formular): Schritt {
  if (ansicht.feld.typ === 'secret') {
    return secretSchritt(ansicht, formular);
  }
  return ansicht.feld.typ === 'schalter' ? schalterSchritt(ansicht, formular) : wertSchritt(ansicht, formular);
}

/** Die Namen der fehlenden Pflichtfelder. */
export function fehlendeNamen(ansicht: readonly EinstellungAnsicht[]): string[] {
  const fehlend = new Set(fehlendePflicht(ansicht));
  return ansicht.filter(({ feld }) => fehlend.has(feld.kennung)).map(({ feld }) => feld.label);
}

/** Der Satz unter dem Feld: woher der Wert kommt. */
function standText({ feld, herkunft }: EinstellungAnsicht): string {
  if (feld.typ === 'secret') {
    return herkunft === 'gesetzt' ? 'Gesetzt. Leer lassen behält den Wert.' : 'Noch nicht gesetzt.';
  }
  return { gesetzt: 'Gesetzt.', standard: 'Standard des Moduls.', fehlt: 'Noch nicht gesetzt.' }[herkunft];
}

const FORMAT_TEXT: Partial<Record<EinstellungAnsicht['feld']['typ'], string>> = {
  text: 'Höchstens 500 Zeichen.',
  url: 'Eine Adresse mit https://.',
  zahl: 'Dezimalstellen mit Komma, ohne Tausenderpunkt.',
  secret: 'Verschlüsselt gespeichert, wird nie wieder angezeigt. Genutzt wird der Wert erst von Modulen mit eigenem Code; Agenten bekommen ihn nicht.',
};

/** Was im Feld steht: nach einem abgewiesenen Formular die Eingabe, sonst was gilt. */
function feldInhalt({ feld, wert }: EinstellungAnsicht, formular: Formular | undefined): { wert: string; an: boolean } {
  if (feld.typ === 'secret') {
    return { wert: '', an: false };
  }
  if (feld.typ === 'schalter') {
    const an = formular?.[`da-${feld.kennung}`] === undefined ? wert === true : formular[`wert-${feld.kennung}`] !== undefined;
    return { wert: '', an };
  }
  const eingabe = formular?.[`wert-${feld.kennung}`];
  if (typeof eingabe === 'string') {
    return { wert: eingabe, an: false };
  }
  const gilt = wert === undefined ? '' : String(wert);
  return { wert: feld.typ === 'zahl' ? gilt.replace('.', ',') : gilt, an: false };
}

export function feldAnsicht(ansicht: EinstellungAnsicht, formular?: Formular, fehler?: string) {
  const { feld, herkunft } = ansicht;
  return {
    kennung: feld.kennung,
    label: feld.label,
    typ: feld.typ,
    pflicht: feld.pflicht === true,
    optionen: feld.optionen,
    gesetzt: herkunft === 'gesetzt',
    hatStandard: feld.standard !== undefined,
    hilfe: [standText(ansicht), FORMAT_TEXT[feld.typ]].filter((satz) => satz !== undefined).join(' '),
    fehler,
    ...feldInhalt(ansicht, formular),
  };
}
