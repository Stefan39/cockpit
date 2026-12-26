/** Ein Handbuch-Teil als Buch: Kapitel und Überschriften mit den Sprungzielen, die sie im PDF bekommen. */
import { lexer, type Token } from 'marked';
import { ankerVergeber } from './anker.js';
import { buchTitel, istUeberschrift, type Kapitel, kapitelLesen, klartext } from './kapitel.js';
import type { Teil } from './regeln.js';

export interface Ueberschrift {
  /** Das Sprungziel im PDF, im ganzen Buch eindeutig. */
  readonly id: string;
  /** Der Anker auf GitHub, nur in seiner Seite eindeutig. */
  readonly anker: string;
  readonly tiefe: number;
  readonly titel: string;
  readonly token: Token;
}

export interface BuchKapitel extends Kapitel {
  readonly id: string;
  readonly tokens: Token[];
  readonly ueberschriften: readonly Ueberschrift[];
}

export interface Buch {
  readonly teil: Teil;
  readonly titel: string;
  readonly kapitel: readonly BuchKapitel[];
}

function mitZielen(kapitel: Kapitel, nummer: number): BuchKapitel {
  const id = `k${nummer}`;
  const tokens = lexer(kapitel.markdown);
  const vergeben = ankerVergeber();
  const ueberschriften = tokens.filter(istUeberschrift).map((token, stelle) => {
    const titel = klartext([token]);
    return { id: stelle === 0 ? id : `${id}-${stelle}`, anker: vergeben(titel), tiefe: token.depth, titel, token };
  });
  return { ...kapitel, id, tokens, ueberschriften };
}

export function buchLesen(teil: Teil, wurzel = '.'): Buch {
  return { teil, titel: buchTitel(teil, wurzel), kapitel: kapitelLesen(teil, wurzel).map((kapitel, stelle) => mitZielen(kapitel, stelle + 1)) };
}

/** Steht auf fast jeder Seite und hilft im Inhaltsverzeichnis niemandem. */
const NICHT_IM_VERZEICHNIS = 'Wenn etwas nicht klappt';

/** Was im Inhaltsverzeichnis steht: der Titel des Kapitels und seine Abschnitte. */
export const verzeichnisEintraege = (kapitel: BuchKapitel): Ueberschrift[] => kapitel.ueberschriften.filter(({ tiefe, titel }) => tiefe <= 2 && titel !== NICHT_IM_VERZEICHNIS);
