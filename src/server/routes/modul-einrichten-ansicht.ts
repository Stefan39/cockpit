/**
 * Das Formular unter Verwaltung → Module → Einrichten (COPI-261): was in den Feldern steht und was aus einem abgeschickten
 * Formular zu ändern ist. Die Felder heißen `wert-<kennung>`. Ein Schalter mit Standard ist ein Häkchen und trägt dazu die Marke
 * `da-<kennung>` (sonst wäre „nicht angehakt“ nicht von „nicht mitgeschickt“ zu unterscheiden) und `standard-<kennung>` zum
 * Zurücksetzen; ohne Standard ist er eine Auswahl, denn „nicht gesetzt“ ist dann nicht „nein“. Ein Secret trägt
 * `entfernen-<kennung>` und steht nie in der Ansicht.
 */
import { DOMAIN_LISTE_ERWARTET, DOMAIN_LISTE_FORM, domainListe } from '../../module/block.js';
import { einstellungWertPruefen, fehlendePflicht, standardWert, type EinstellungAnsicht, type EinstellungWert } from '../../module/einstellungen.js';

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

/** Ein Schalter mit Standard: das Häkchen. */
function hakenSchritt({ feld, wert: gilt, herkunft }: EinstellungAnsicht, formular: Formular): Schritt {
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
  return geprueft.wert === gilt ? NICHTS : { art: 'setzen', wert: geprueft.wert };
}

function wertSchritt({ feld, wert: gilt, herkunft, domains }: EinstellungAnsicht, formular: Formular): Schritt {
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
  if (domains === true && domainListe(geprueft.wert) === undefined) {
    return { art: 'fehler', grund: DOMAIN_LISTE_ERWARTET };
  }
  return geprueft.wert === gilt ? NICHTS : { art: 'setzen', wert: geprueft.wert };
}

const istHaken = (feld: EinstellungAnsicht['feld']): boolean => feld.typ === 'schalter' && standardWert(feld) !== undefined;

export function schrittAus(ansicht: EinstellungAnsicht, formular: Formular): Schritt {
  if (ansicht.feld.typ === 'secret') {
    return secretSchritt(ansicht, formular);
  }
  return istHaken(ansicht.feld) ? hakenSchritt(ansicht, formular) : wertSchritt(ansicht, formular);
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

const DOMAIN_HILFE = `${DOMAIN_LISTE_FORM}. Höchstens 20; Umlaute in der Punycode-Form (xn--…).`;
const OHNE_DOMAINS = 'Ohne eingetragene Domains bleiben Adressen reiner Text, und Aufträge werden nicht angeboten.';

/** Die Folge fehlender Domains steht nur da, wenn gerade keine gelten, auch kein Standard. */
function domainHilfe({ wert }: EinstellungAnsicht): string {
  return wert === undefined ? `${DOMAIN_HILFE} ${OHNE_DOMAINS}` : DOMAIN_HILFE;
}

/** Ein gescheiterter Versuch mit Zugangsdaten in der Adresse kommt nicht zurück auf die Seite. */
function echo(feld: EinstellungAnsicht['feld'], eingabe: string): string {
  return feld.typ === 'url' && eingabe.includes('@') && !einstellungWertPruefen(feld, eingabe).ok ? '' : eingabe;
}

/** Der geltende Wert, wie er im Feld steht. */
function geltend({ feld, wert }: EinstellungAnsicht): string {
  if (typeof wert === 'boolean') {
    return wert ? 'ja' : 'nein';
  }
  const gilt = wert === undefined ? '' : String(wert);
  return feld.typ === 'zahl' ? gilt.replace('.', ',') : gilt;
}

/** Was im Feld steht: nach einem abgewiesenen Formular die Eingabe, sonst was gilt. */
function feldInhalt(ansicht: EinstellungAnsicht, formular: Formular | undefined): { wert: string; an: boolean } {
  const { feld, wert } = ansicht;
  if (feld.typ === 'secret') {
    return { wert: '', an: false };
  }
  if (istHaken(feld)) {
    const an = formular?.[`da-${feld.kennung}`] === undefined ? wert === true : formular[`wert-${feld.kennung}`] !== undefined;
    return { wert: '', an };
  }
  const eingabe = formular?.[`wert-${feld.kennung}`];
  return { wert: typeof eingabe === 'string' ? echo(feld, eingabe) : geltend(ansicht), an: false };
}

const JA_NEIN = [
  { wert: 'ja', text: 'Ja' },
  { wert: 'nein', text: 'Nein' },
];

/** Die Möglichkeiten eines Felds, das als Auswahlliste erscheint, und der Text der leeren Wahl. */
function auswahlAnsicht(feld: EinstellungAnsicht['feld']) {
  if (feld.typ !== 'auswahl' && (feld.typ !== 'schalter' || istHaken(feld))) {
    return {};
  }
  const leer = feld.typ === 'schalter' ? 'Bitte wählen' : 'Keine Auswahl';
  return {
    wahl: feld.typ === 'schalter' ? JA_NEIN : (feld.optionen ?? []).map((option) => ({ wert: option, text: option })),
    leer: standardWert(feld) === undefined ? leer : 'Standard des Moduls verwenden',
  };
}

/** Das Häkchen unter einem gesetzten Secret oder Schalter; nach einem abgewiesenen Formular bleibt es, wie es war. */
function hakenAnsicht({ feld, herkunft }: EinstellungAnsicht, formular: Formular | undefined) {
  const name = feld.typ === 'secret' ? 'entfernen' : 'standard';
  if (herkunft !== 'gesetzt' || (feld.typ !== 'secret' && !istHaken(feld))) {
    return {};
  }
  const text = feld.typ === 'secret' ? 'Gespeicherten Wert entfernen' : 'Auf den Standard zurücksetzen';
  return { zuruecknehmen: { name, text, an: formular?.[`${name}-${feld.kennung}`] === 'ja' } };
}

export function feldAnsicht(ansicht: EinstellungAnsicht, formular?: Formular, fehler?: string) {
  const { feld } = ansicht;
  return {
    kennung: feld.kennung,
    label: feld.label,
    typ: feld.typ,
    pflicht: feld.pflicht === true,
    hilfe: [standText(ansicht), ansicht.domains === true ? domainHilfe(ansicht) : FORMAT_TEXT[feld.typ]].filter((satz) => satz !== undefined).join(' '),
    fehler,
    ...auswahlAnsicht(feld),
    ...hakenAnsicht(ansicht, formular),
    ...feldInhalt(ansicht, formular),
  };
}
