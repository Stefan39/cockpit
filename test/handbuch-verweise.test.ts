/**
 * Verweise im Handbuch (COPI-262): jeder relative Link und jedes Bild zeigt auf eine vorhandene Datei, mit `#` auf
 * eine vorhandene Überschrift, und jede Seite steht genau einmal in der `README.md` ihres Teils. Die Dokumente direkt unter
 * `docs/` werden ebenso geprüft.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TEILE } from '../scripts/handbuch/regeln.js';

const WURZEL = 'docs/handbuch';
const SEITEN = readdirSync(WURZEL, { recursive: true, encoding: 'utf8' })
  .filter((name) => name.endsWith('.md'))
  .sort();
/** Die Dokumente direkt unter `docs/`. */
const DOKUMENTE = readdirSync('docs').filter((name) => name.endsWith('.md'));

/** Leert Code-Blöcke, die Zeilennummern bleiben erhalten. */
function ohneCodeBloecke(text: string): string {
  let zaun = '';
  return text
    .split('\n')
    .map((zeile) => {
      const marke = /^\s*(`{3,}|~{3,})/.exec(zeile)?.[1] ?? '';
      if (zaun === '') {
        zaun = marke;
        return marke === '' ? zeile : '';
      }
      if (marke.startsWith(zaun) && zeile.trim() === marke) {
        zaun = '';
      }
      return '';
    })
    .join('\n');
}

/** Entfernt außerhalb von Code, was GitHub nicht anzeigt: HTML-Tags und die Unterstriche der Kursivschrift. */
function ohneAuszeichnung(ueberschrift: string): string {
  return ueberschrift
    .split(/(`[^`]*`)/)
    .map((teil, stelle) => (stelle % 2 === 1 ? teil : teil.replace(/<\/?[a-z][^>]*>/gi, '').replace(/(?<![\p{L}\p{N}_])_([^_]+)_(?![\p{L}\p{N}_])/gu, '$1')))
    .join('');
}

/** Anker der Überschriften nach den Regeln von GitHub. */
function anker(text: string): Set<string> {
  const vergeben = new Set<string>();
  for (const treffer of ohneCodeBloecke(text).matchAll(/^ {0,3}#{1,6}[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/gm)) {
    const basis = ohneAuszeichnung(treffer[1] ?? '')
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, '')
      .replace(/ /g, '-');
    let name = basis;
    for (let nummer = 1; vergeben.has(name); nummer += 1) {
      name = `${basis}-${nummer}`;
    }
    vergeben.add(name);
  }
  return vergeben;
}

/** Ziele aller Links und Bilder samt Zeile; Code zählt nicht. */
function ziele(text: string): { zeile: number; ziel: string }[] {
  const ohneCode = ohneCodeBloecke(text).replace(/(`+)(?:(?!\1|\n[ \t]*\n)[^])+\1/g, (code) => code.replace(/[^\n]/g, ' '));
  const muster = /\]\(\s*<?((?:[^()\s>]|\([^()\s]*\))+)>?(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)|^ {0,3}\[[^\]]+\]:\s*<?([^\s>]+)|<(?:a|img)\b[^>]*?\b(?:href|src)="([^"]+)"/gm;
  return [...ohneCode.matchAll(muster)].map((treffer) => ({
    zeile: ohneCode.slice(0, treffer.index).split('\n').length,
    ziel: treffer[1] ?? treffer[2] ?? treffer[3] ?? '',
  }));
}

/** Die Verweise einer Datei, die ins Leere gehen. */
function toteVerweise(datei: string, text: string): string[] {
  return ziele(text)
    .filter(({ ziel }) => !/^([a-z][a-z0-9+.-]*:|\/\/)/i.test(ziel))
    .flatMap(({ zeile, ziel }) => {
      const [pfad = '', sprung] = ziel.split('#');
      const zielDatei = pfad === '' ? datei : resolve(dirname(datei), decodeURI(pfad));
      if (pfad !== '' && !existsSync(zielDatei)) {
        return [`Zeile ${zeile}: Datei fehlt „${ziel}“`];
      }
      if (sprung === undefined || !zielDatei.endsWith('.md')) {
        return [];
      }
      const inhalt = pfad === '' ? text : readFileSync(zielDatei, 'utf8');
      return anker(inhalt).has(decodeURIComponent(sprung)) ? [] : [`Zeile ${zeile}: Überschrift fehlt „${ziel}“`];
    });
}

describe('Handbuch-Verweise: Regeln', () => {
  it('bildet Anker wie GitHub: Umlaute, Satzzeichen, doppelte Überschriften', () => {
    const text = '# Über „Mein Konto“\n## Freigabemodus: Rückfrage oder direkt (ab 2.1)\n## Ende\n## Ende\n### `POST /x`, *jetzt*\n```bash\n# kein Titel\n```';
    expect([...anker(text)]).toEqual(['über-mein-konto', 'freigabemodus-rückfrage-oder-direkt-ab-21', 'ende', 'ende-1', 'post-x-jetzt']);
  });

  it('lässt bei Ankern Kursiv-Zeichen und HTML-Tags weg, Unterstriche in Wörtern und Code nicht', () => {
    const text = '## Das _neue_ Konto\n## Wert <br> und <sup>2</sup>\n## snake_case und `_x_ <token>`';
    expect([...anker(text)]).toEqual(['das-neue-konto', 'wert--und-2', 'snake_case-und-_x_-token']);
  });

  it('erkennt Links mit Titel in jeder Schreibweise', () => {
    const text = "[a](a.md 'Titel')\n[b](b.md \"Titel\")\n[c](c.md (Titel))";
    expect(ziele(text).map(({ ziel }) => ziel)).toEqual(['a.md', 'b.md', 'c.md']);
  });

  it('meldet fehlende Dateien, Bilder und Überschriften mit Zeile', () => {
    const text = '# Titel\n[a](fehlt.md)\n![b](../bilder/fehlt.png)\n[c](#nirgends)';
    expect(toteVerweise(resolve(WURZEL, 'benutzer/x.md'), text)).toEqual([
      'Zeile 2: Datei fehlt „fehlt.md“',
      'Zeile 3: Datei fehlt „../bilder/fehlt.png“',
      'Zeile 4: Überschrift fehlt „#nirgends“',
    ]);
  });

  it('übergeht Webadressen und Code', () => {
    const text = '# Titel\n[a](https://cockpit.example.com/anmelden) [b](#titel)\n`[c](fehlt.md)`\n```md\n[d](fehlt.md)\n```';
    expect(toteVerweise(resolve(WURZEL, 'benutzer/x.md'), text)).toEqual([]);
  });
});

describe('Handbuch-Verweise: Seiten', () => {
  it.each(SEITEN)('%s verweist nur auf Vorhandenes', (seite) => {
    const datei = resolve(WURZEL, seite);
    expect(toteVerweise(datei, readFileSync(datei, 'utf8')), `${WURZEL}/${seite}`).toEqual([]);
  });

  it.each(DOKUMENTE)('docs/%s verweist nur auf Vorhandenes', (name) => {
    const datei = resolve('docs', name);
    expect(toteVerweise(datei, readFileSync(datei, 'utf8')), `docs/${name}`).toEqual([]);
  });

  it.each(TEILE)('%s: jede Seite ist genau einmal aus der README.md verlinkt', (teil) => {
    const readme = resolve(WURZEL, teil, 'README.md');
    const verlinkt = ziele(readFileSync(readme, 'utf8')).map(({ ziel }) => relative(resolve(WURZEL), resolve(dirname(readme), ziel.split('#')[0] ?? '')));
    const abweichend = SEITEN.filter((seite) => seite.startsWith(`${teil}/`) && !seite.endsWith('README.md') && verlinkt.filter((ziel) => ziel === seite).length !== 1);
    expect(abweichend).toEqual([]);
  });
});
