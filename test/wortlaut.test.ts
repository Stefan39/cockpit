/**
 * Ein Wort für eine Sache (COPI-280, W5): die alten Wörter stehen in keinem Text mehr, den jemand in der Oberfläche, in
 * einer Mail oder im Push liest. Geprüft werden die Vorlagen ohne Kommentare, die Demo-Module und jede Zeichenkette in
 * `assets/js` und `src` (Navigation, Chat, Kern-Ereignisse, Routen, Mails). Nicht: Kommentare, Log-Meldungen und die Ausgaben der CLI.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const wort = (muster: string): RegExp => new RegExp(`(?<![\\p{L}\\p{N}_])(?:${muster})(?![\\p{L}\\p{N}_])`, 'iu');

const ALTE_WOERTER: readonly RegExp[] = [
  wort('du|dich|dir|dein\\p{L}*|euch|euer\\p{L}*'),
  /Dark[ -]?Mode|Light[ -]?Mode/iu,
  /Wie (System|Instanz)/u,
  /Instanz/u,
  /Inventar(?!isier)/u,
  /Container-Logs/u,
  /Koordinator/u,
  /Faktor geändert/u,
  /Kein Modul nennt/u,
];

const AUSNAHMEN: readonly { datei: string; text: string; grund: string }[] = [
  {
    datei: 'src/einrichtung/ansicht.ts',
    text: 'Der Koordinator-Agent ist ',
    grund: 'Ersteinrichtung, nur für die Betreuung: dort wird genau dieser Agent mit Umgebungsvariablen angebunden.',
  },
  { datei: 'src/server/app.ts', text: 'betreiberInstanz', grund: 'Name einer Eigenschaft der Anwendung, kein Text.' },
  { datei: 'src/installer/einrichten-sql.ts', text: 'Danach in die .env der Instanz', grund: 'SQL-Skript, das die CLI auf dem Server ausgibt.' },
];

interface Fundstelle {
  readonly datei: string;
  readonly text: string;
}

function dateien(ordner: string, endung: string): string[] {
  return readdirSync(ordner, { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith(endung))
    .map((name) => join(ordner, name));
}

function zeilen(datei: string, inhalt: string): Fundstelle[] {
  return inhalt.split('\n').map((text) => ({ datei, text: text.trim() }));
}

/** Kommentare sind Entwicklerprosa: in Vorlagen nur die im Code zwischen `<% … %>` (der übrige Text geht an den Browser), in YAML die Zeilen mit `#`. */
const ohneVorlagenKommentare = (text: string): string => text.replace(/<%[\s\S]*?%>/g, (code) => code.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, ''));
const ohneYamlKommentare = (text: string): string => text.replace(/^\s*#.*$/gm, '');

const istLogAufruf = (knoten: ts.Node): boolean => ts.isCallExpression(knoten) && /(^|\.)log\.(fatal|error|warn|info|debug)$/.test(knoten.expression.getText());

/** Jede Zeichenkette und jedes Textstück einer Vorlagen-Zeichenkette, ohne die Argumente der Log-Aufrufe. */
function zeichenketten(datei: string): Fundstelle[] {
  const quelle = ts.createSourceFile(datei, readFileSync(datei, 'utf8'), ts.ScriptTarget.Latest, true);
  const funde: Fundstelle[] = [];
  const besuchen = (knoten: ts.Node): void => {
    if (istLogAufruf(knoten)) {
      return;
    }
    if (ts.isStringLiteralLike(knoten) || ts.isTemplateHead(knoten) || ts.isTemplateMiddle(knoten) || ts.isTemplateTail(knoten)) {
      funde.push({ datei, text: knoten.text });
    }
    ts.forEachChild(knoten, besuchen);
  };
  besuchen(quelle);
  return funde;
}

const gelesen = (ordner: string, endung: string, ohne: (text: string) => string): Fundstelle[] =>
  dateien(ordner, endung).flatMap((datei) => zeilen(datei, ohne(readFileSync(datei, 'utf8'))));

const vorlagen = [...gelesen('views', '.eta', ohneVorlagenKommentare), ...gelesen('docs/demo', '.yaml', ohneYamlKommentare)];
const quelltexte = [...dateien('src', '.ts').filter((datei) => !datei.startsWith(join('src', 'cli'))), ...dateien(join('assets', 'js'), '.js')].flatMap(zeichenketten);

const alt = (fund: Fundstelle): boolean => ALTE_WOERTER.some((muster) => muster.test(fund.text));
const ausgenommen = (fund: Fundstelle): boolean => AUSNAHMEN.some((a) => a.datei === fund.datei && fund.text.includes(a.text));

describe('Wortlaut (COPI-280)', () => {
  it.each([
    ['in den Vorlagen und Demo-Modulen', vorlagen],
    ['in den Texten des Quellcodes', quelltexte],
  ])('steht kein altes Wort %s', (_wo, funde) => {
    expect(funde.filter((fund) => alt(fund) && !ausgenommen(fund)).map((fund) => `${fund.datei}: ${fund.text.slice(0, 140)}`)).toEqual([]);
  });

  it('braucht jede Ausnahme noch', () => {
    const funde = [...vorlagen, ...quelltexte].filter(alt);

    expect(AUSNAHMEN.filter((a) => !funde.some((fund) => fund.datei === a.datei && fund.text.includes(a.text)))).toEqual([]);
  });

  it('trifft „Du“ nur als ganzes Wort', () => {
    expect(alt({ datei: '', text: 'Durch die Direktwahl induziert' })).toBe(false);
    expect(alt({ datei: '', text: 'Du · 10:15' })).toBe(true);
  });
});
