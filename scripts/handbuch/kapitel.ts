/** Die Kapitel eines Handbuch-Teils: Reihenfolge und Gruppen stehen in seiner `README.md`, die Titel in den Seiten selbst. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { lexer, type Token, type Tokens } from 'marked';
import type { Teil } from './regeln.js';

export interface Kapitel {
  /** Pfad ab der Wurzel des Repos, etwa `docs/handbuch/benutzer/anmelden.md`. */
  readonly datei: string;
  /** Die Überschrift in der `README.md`, unter der die Seite steht; leer bei der Einführung. */
  readonly gruppe: string;
  readonly titel: string;
  readonly markdown: string;
}

const EINFUEHRUNG = 'Einführung';

export const teilReadme = (teil: Teil): string => `docs/handbuch/${teil}/README.md`;

export const istUeberschrift = (token: Token): token is Tokens.Heading => token.type === 'heading';

const istListe = (token: Token): token is Tokens.List => token.type === 'list';

/** Der sichtbare Text ohne Auszeichnung; HTML zählt nicht dazu. */
export function klartext(tokens: readonly Token[]): string {
  return tokens
    .map((token) => {
      if (token.type === 'html') {
        return '';
      }
      const kinder = (token as { tokens?: Token[] }).tokens;
      return kinder === undefined ? ((token as { text?: string }).text ?? '') : klartext(kinder);
    })
    .join('');
}

/** Der Pfad eines relativen Verweises ab der Wurzel des Repos. */
export const zielDatei = (datei: string, pfad: string): string => path.posix.normalize(path.posix.join(path.posix.dirname(datei), decodeURI(pfad)));

/** Der Link am Anfang jedes Eintrags, wenn die Liste nur aus Verweisen besteht. */
function listenLinks(token: Token): string[] {
  if (!istListe(token)) {
    return [];
  }
  const links = token.items.map((eintrag) => {
    const erstes = (eintrag.tokens[0] as { tokens?: Token[] } | undefined)?.tokens?.[0];
    return erstes?.type === 'link' ? (erstes as Tokens.Link).href : undefined;
  });
  return links.every((link) => link !== undefined) ? links : [];
}

function istRuecklink(token: Token): boolean {
  const erstes = token.type === 'paragraph' ? (token as Tokens.Paragraph).tokens[0] : undefined;
  return erstes?.type === 'link' && klartext([erstes]).startsWith('Zurück zum Handbuch');
}

const markdownAus = (tokens: readonly Token[]): string =>
  tokens
    .filter((token) => token.type !== 'space')
    .map((token) => token.raw.trimEnd())
    .join('\n\n');

function ersteUeberschrift(tokens: readonly Token[], datei: string): string {
  const titel = tokens.find((token) => istUeberschrift(token) && token.depth === 1);
  if (titel === undefined) {
    throw new Error(`${datei}: Es fehlt die Überschrift der ersten Ebene.`);
  }
  return klartext([titel]);
}

/** Die Einführung: die `README.md` ohne ihre Linklisten und ohne Überschriften, unter denen dann nichts mehr steht. */
function einfuehrung(tokens: readonly Token[]): string {
  const ohneListen = tokens.filter((token) => listenLinks(token).length === 0 && !istRuecklink(token));
  const inhalt = ohneListen.filter((token) => token.type !== 'space');
  const leer = new Set(inhalt.filter((token, stelle) => istUeberschrift(token) && token.depth > 1 && (inhalt[stelle + 1] === undefined || istUeberschrift(inhalt[stelle + 1] as Token))));
  return markdownAus(ohneListen.filter((token) => !leer.has(token))).replace(/^# .*$/m, `# ${EINFUEHRUNG}`);
}

const seiteLesen = (datei: string, wurzel: string): Token[] => lexer(readFileSync(path.join(wurzel, datei), 'utf8'));

/** Der Titel des Buchs, etwa „Handbuch für Benutzer“. */
export const buchTitel = (teil: Teil, wurzel = '.'): string => ersteUeberschrift(seiteLesen(teilReadme(teil), wurzel), teilReadme(teil));

export function kapitelLesen(teil: Teil, wurzel = '.'): Kapitel[] {
  const readme = teilReadme(teil);
  const tokens = seiteLesen(readme, wurzel);
  const kapitel = new Map<string, Kapitel>([[readme, { datei: readme, gruppe: '', titel: EINFUEHRUNG, markdown: einfuehrung(tokens) }]]);
  let gruppe = '';
  for (const token of tokens) {
    if (istUeberschrift(token)) {
      gruppe = token.depth === 1 ? '' : klartext([token]);
    }
    for (const link of listenLinks(token)) {
      const datei = zielDatei(readme, link.split('#')[0] ?? '');
      if (!datei.endsWith('.md') || kapitel.has(datei)) {
        continue;
      }
      const seite = seiteLesen(datei, wurzel);
      kapitel.set(datei, { datei, gruppe, titel: ersteUeberschrift(seite, datei), markdown: markdownAus(seite.filter((stueck) => !istRuecklink(stueck))) });
    }
  }
  return [...kapitel.values()];
}
