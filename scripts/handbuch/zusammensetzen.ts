/** Setzt aus den Markdown-Seiten eines Handbuch-Teils ein druckbares HTML-Dokument zusammen. */
import { Marked, type Token, type Tokens } from 'marked';
import { bildLesen } from './bild.js';
import { type Buch, type BuchKapitel, buchLesen, verzeichnisEintraege } from './buch.js';
import { codeBlockHtml, codeHtml } from './code-umbruch.js';
import { zielDatei } from './kapitel.js';
import { TEILE, type Teil } from './regeln.js';
import { type Umgebung, verweiseBestimmen } from './verweise.js';
import { dokument, htmlText } from './vorlage.js';

export { kapitelLesen } from './kapitel.js';

export interface Angaben {
  readonly version: string;
  /** Das Datum auf der Titelseite, etwa „27. Dezember 2026“. */
  readonly stand: string;
  /** Seite je Sprungziel; fehlt sie, bleibt im Inhaltsverzeichnis Platz dafür. */
  readonly seitenzahlen?: ReadonlyMap<string, number>;
}

function ohneKommentare(html: string): string {
  return htmlText(html.replace(/<!--[^]*?-->/g, '').trim());
}

/** Ab so vielen Spalten ist eine Tabelle zu eng für ganze Namen. */
const VIELE_SPALTEN = 5;

/** Das Bild, wenn ein Absatz nur daraus besteht. */
function bildAbsatz(token: Token): Tokens.Image | undefined {
  const kinder = token.type === 'paragraph' ? (token as Tokens.Paragraph).tokens : [];
  return kinder.length === 1 && kinder[0]?.type === 'image' ? (kinder[0] as Tokens.Image) : undefined;
}

function markedFuer(kapitel: BuchKapitel, umgebung: Umgebung): Marked {
  const verweise = verweiseBestimmen(kapitel, umgebung);
  const ziele = new Map(kapitel.ueberschriften.map(({ token, id }) => [token, id]));
  let eng = false;
  return new Marked({
    renderer: {
      heading(token) {
        const id = ziele.get(token);
        return `<h${token.depth}${id === undefined ? '' : ` id="${id}"`}>${this.parser.parseInline(token.tokens)}</h${token.depth}>\n`;
      },
      link(token) {
        const inhalt = this.parser.parseInline(token.tokens);
        const verweis = verweise.get(token);
        if (verweis === undefined) {
          throw new Error(`${kapitel.datei}: Der Link „${token.href}“ steht an einer Stelle, die das PDF nicht kennt.`);
        }
        return verweis.art === 'text' ? `${inhalt}${htmlText(verweis.zusatz)}` : `<a href="${htmlText(verweis.href)}">${inhalt}</a>`;
      },
      image(token) {
        const bild = bildLesen(zielDatei(kapitel.datei, token.href), umgebung.wurzel);
        return `<img src="${bild.url}" width="${bild.breite}" height="${bild.hoehe}" alt="${htmlText(token.text)}" class="${bild.format}">`;
      },
      code: ({ text }) => codeBlockHtml(text),
      table(token) {
        eng = token.header.length >= VIELE_SPALTEN;
        const zeile = (zellen: readonly Tokens.TableCell[]): string => `<tr>${zellen.map((zelle) => this.tablecell(zelle).trim()).join('')}</tr>\n`;
        const html = `<table>\n<thead>\n${zeile(token.header)}</thead>\n<tbody>\n${token.rows.map(zeile).join('')}</tbody>\n</table>\n`;
        eng = false;
        return html;
      },
      codespan: ({ text }) => `<code>${codeHtml(text, eng)}</code>`,
      html(token) {
        const text = ohneKommentare(token.text);
        return token.block === true && text !== '' ? `<p>${text}</p>\n` : text;
      },
    },
  });
}

/** Die Seite als HTML; Bilder, die direkt aufeinander folgen, stehen in einem Rahmen, Handybilder darin nebeneinander. */
function kapitelHtml(kapitel: BuchKapitel, umgebung: Umgebung): string {
  const marked = markedFuer(kapitel, umgebung);
  const teile: string[] = [];
  let bilder: Token[] = [];
  const bilderAblegen = (): void => {
    if (bilder.length > 0) {
      teile.push(`<figure>${marked.Parser.parseInline(bilder, marked.defaults)}</figure>\n`);
      bilder = [];
    }
  };
  for (const token of kapitel.tokens.filter(({ type }) => type !== 'space')) {
    const bild = bildAbsatz(token);
    if (bild !== undefined) {
      bilder.push(bild);
      continue;
    }
    bilderAblegen();
    teile.push(marked.parser([token]));
  }
  bilderAblegen();
  const gruppe = kapitel.gruppe === '' ? '' : `<p class="gruppe">${htmlText(kapitel.gruppe)}</p>\n`;
  return `<section class="kapitel">\n${gruppe}${teile.join('')}</section>\n`;
}

function verzeichnisHtml(buch: Buch, seitenzahlen: ReadonlyMap<string, number> | undefined): string {
  let gruppe = '';
  return buch.kapitel
    .map((kapitel) => {
      const neueGruppe = kapitel.gruppe !== gruppe;
      gruppe = kapitel.gruppe;
      const zeilen = verzeichnisEintraege(kapitel).map(
        ({ id, tiefe, titel }) => `<li class="ebene${tiefe}"><a href="#${id}"><span class="eintrag">${htmlText(titel)}</span><span class="seite">${seitenzahlen?.get(id) ?? '000'}</span></a></li>`,
      );
      return `${neueGruppe ? `<p class="gruppe">${htmlText(gruppe)}</p>\n` : ''}<ul>\n${zeilen.join('\n')}\n</ul>\n`;
    })
    .join('');
}

/** Die Sprungziele des Inhaltsverzeichnisses, in seiner Reihenfolge. */
export const verzeichnisZiele = (teil: Teil, wurzel = '.'): string[] => buchLesen(teil, wurzel).kapitel.flatMap((kapitel) => verzeichnisEintraege(kapitel).map(({ id }) => id));

export function htmlBauen(teil: Teil, angaben: Angaben, wurzel = '.'): string {
  const buch = buchLesen(teil, wurzel);
  let alle: Buch[] | undefined;
  const umgebung: Umgebung = { buch, version: angaben.version, wurzel, alleBuecher: () => (alle ??= TEILE.map((anderer) => buchLesen(anderer, wurzel))) };
  return dokument({
    titel: buch.titel,
    version: angaben.version,
    stand: angaben.stand,
    verzeichnis: verzeichnisHtml(buch, angaben.seitenzahlen),
    inhalt: buch.kapitel.map((kapitel) => kapitelHtml(kapitel, umgebung)).join(''),
  });
}
