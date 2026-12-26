/**
 * Wohin ein Link des Handbuchs im PDF führt: im selben Buch auf ein Sprungziel, in einen anderen Teil als Text („Handbuch
 * für Betreuer, Kapitel …“), sonst ins Repo zum Stand der Version.
 */
import { statSync } from 'node:fs';
import path from 'node:path';
import type { Token, Tokens } from 'marked';
import type { Buch, BuchKapitel, Ueberschrift } from './buch.js';
import { klartext, teilReadme, zielDatei } from './kapitel.js';

const REPO = 'https://github.com/Stefan39/cockpit';

export type Verweis = { readonly art: 'link'; readonly href: string } | { readonly art: 'text'; readonly zusatz: string };

export interface Umgebung {
  readonly buch: Buch;
  /** Alle Teile; erst gelesen, wenn ein Link aus dem Buch hinausführt. */
  readonly alleBuecher: () => readonly Buch[];
  readonly version: string;
  readonly wurzel: string;
}

function abschnittFinden(kapitel: BuchKapitel, sprung: string | undefined, buch: Buch): Ueberschrift | undefined {
  if (sprung === undefined) {
    return undefined;
  }
  const gefunden = kapitel.ueberschriften.find(({ anker }) => anker === decodeURIComponent(sprung));
  // Aus der README fehlen im PDF die Linklisten samt Überschrift; dorthin führt der Anfang der Einführung.
  if (gefunden === undefined && kapitel.datei !== teilReadme(buch.teil)) {
    throw new Error(`${kapitel.datei}: Die Überschrift „#${sprung}“ fehlt.`);
  }
  return gefunden;
}

const enthaelt = (text: string, gesucht: string): boolean => text.toLowerCase().includes(gesucht.toLowerCase());

/** Was hinter dem Linktext stehen muss, damit man die Stelle im anderen Teil findet; `umfeld` ist der Text des Absatzes. */
function fremdesKapitel(buch: Buch, kapitel: BuchKapitel, abschnitt: Ueberschrift | undefined, linktext: string, umfeld: { text: string; inKlammern: boolean }): string {
  const angaben = [
    enthaelt(umfeld.text, buch.titel) ? '' : buch.titel,
    kapitel.datei === teilReadme(buch.teil) || enthaelt(linktext, kapitel.titel) ? '' : `Kapitel „${kapitel.titel}“`,
    abschnitt === undefined || abschnitt === kapitel.ueberschriften[0] || enthaelt(linktext, abschnitt.titel) ? '' : `Abschnitt „${abschnitt.titel}“`,
  ].filter((angabe) => angabe !== '');
  if (angaben.length === 0) {
    return '';
  }
  return umfeld.inKlammern || linktext === buch.titel ? `, ${angaben.join(', ')}` : ` (${angaben.join(', ')})`;
}

function repoAdresse(datei: string, sprung: string | undefined, { version, wurzel }: Umgebung): string | undefined {
  const eintrag = statSync(path.join(wurzel, datei), { throwIfNoEntry: false });
  if (eintrag === undefined) {
    return undefined;
  }
  const ansicht = eintrag.isDirectory() ? 'tree' : 'blob';
  return `${REPO}/${ansicht}/v${version}/${encodeURI(datei)}${sprung === undefined ? '' : `#${sprung}`}`;
}

function verweisBestimmen(link: Tokens.Link, datei: string, umfeld: { text: string; inKlammern: boolean }, umgebung: Umgebung): Verweis {
  if (/^([a-z][a-z0-9+.-]*:|\/\/)/i.test(link.href)) {
    return { art: 'link', href: link.href };
  }
  const [pfad = '', sprung] = link.href.split('#');
  const ziel = pfad === '' ? datei : zielDatei(datei, pfad);
  const eigenes = umgebung.buch.kapitel.find((kapitel) => kapitel.datei === ziel);
  if (eigenes !== undefined) {
    return { art: 'link', href: `#${abschnittFinden(eigenes, sprung, umgebung.buch)?.id ?? eigenes.id}` };
  }
  for (const buch of ziel.endsWith('.md') ? umgebung.alleBuecher() : []) {
    const kapitel = buch.kapitel.find((kandidat) => kandidat.datei === ziel);
    if (kapitel !== undefined) {
      return { art: 'text', zusatz: fremdesKapitel(buch, kapitel, abschnittFinden(kapitel, sprung, buch), klartext([link]), umfeld) };
    }
  }
  const adresse = repoAdresse(ziel, sprung, umgebung);
  if (adresse === undefined) {
    throw new Error(`${datei}: Das Ziel „${link.href}“ gibt es im Repo nicht.`);
  }
  return { art: 'link', href: adresse };
}

const BLOECKE_MIT_TEXT = new Set(['paragraph', 'heading', 'text']);

/** Alle zusammenhängenden Textstücke: Absätze, Überschriften, Listeneinträge und Zellen. */
function textstuecke(tokens: readonly Token[]): Token[][] {
  return tokens.flatMap((token) => {
    if (token.type === 'table') {
      const { header, rows } = token as Tokens.Table;
      return [header, ...rows].flat().map((zelle) => zelle.tokens);
    }
    if (token.type === 'list') {
      return (token as Tokens.List).items.flatMap((eintrag) => textstuecke(eintrag.tokens));
    }
    const kinder = (token as { tokens?: Token[] }).tokens;
    if (kinder === undefined) {
      return [];
    }
    return BLOECKE_MIT_TEXT.has(token.type) ? [kinder] : textstuecke(kinder);
  });
}

/** Bestimmt zu jedem Link einer Seite, was im PDF aus ihm wird. */
export function verweiseBestimmen(kapitel: BuchKapitel, umgebung: Umgebung): Map<Token, Verweis> {
  const verweise = new Map<Token, Verweis>();
  for (const stueck of textstuecke(kapitel.tokens)) {
    const text = klartext(stueck);
    let klammern = 0;
    const durchgehen = (tokens: readonly Token[]): void => {
      for (const token of tokens) {
        if (token.type === 'link') {
          verweise.set(token, verweisBestimmen(token as Tokens.Link, kapitel.datei, { text, inKlammern: klammern > 0 }, umgebung));
        }
        const kinder = (token as { tokens?: Token[] }).tokens;
        if (kinder !== undefined && token.type !== 'link') {
          durchgehen(kinder);
        } else {
          const inhalt = klartext([token]);
          klammern = Math.max(0, klammern + inhalt.split('(').length - inhalt.split(')').length);
        }
      }
    };
    durchgehen(stueck);
  }
  return verweise;
}
