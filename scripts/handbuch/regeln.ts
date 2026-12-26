/**
 * Sprachregeln des Handbuchs (COPI-262). Die Muster sind bewusst eng: ein Fehlalarm in einem normalen Satz ist
 * schlimmer als eine Lücke. Sie laufen über den ganzen Text, weil Fundstellen auch über einen Zeilenumbruch gehen.
 */
export const TEILE = ['benutzer', 'admin', 'betreuer', 'entwickler'] as const;
export type Teil = (typeof TEILE)[number];

interface Regel {
  art: string;
  muster: RegExp;
}

/** Gilt in allen Teilen. */
const KUERZEL: readonly Regel[] = [
  { art: 'Ticketnummer', muster: /\b(?:COPI|JAC)-\d+/g },
  { art: 'Epic', muster: /\bEpic\s+E\d+/g },
  { art: 'Punktnummer', muster: /\bPunkt\s+\d+/g },
  { art: 'Vertröstung', muster: /\bFolgt\s+mit\b/g },
];

/** Statuscodes, die kaum je eine Menge sind, und alle, die erst der Zusammenhang dazu macht. */
const SELTEN_ALS_MENGE = '30[1-4]|40[13459]|410|422|429|50[23]';
const STATUSCODE = `(?:20[014]|400|500|${SELTEN_ALS_MENGE})`;
const EINHEIT = 'Zeichen|Zeilen|Einträge|Anfragen|Pixel|px|Stück|Konten|Personen|Sekunden|Minuten|Stunden|Tage|Euro|€|[KMG]B';

/** Gilt nur für Benutzer und Administratoren. */
const INTERNA: readonly Regel[] = [
  { art: 'Quelltext-Pfad', muster: /(?<![\w/.-])(?:\.{1,2}\/)*(?:src|test|scripts|migrations|views|assets|db\/migrations)\/[\w./:*<>-]*[\w*>/]/g },
  // Kleiner Anfangsbuchstabe, damit „Node.js“ durchgeht.
  { art: 'Quelltext-Datei', muster: /(?<![\w.-])[a-z0-9_][\w.-]*\.(?:ts|njk|sql|mjs|js)\b/g },
  // Nicht in Webadressen (`cockpit.example.com`) und nicht in Dateinamen (`eingang.cockpit.yaml`).
  { art: 'Tabellenname', muster: /(?<![\w./@-])cockpit\.(?!(?:yaml|yml|json|md)\b|(?:[\w-]+\.)+(?:com|de|org|net|io|eu|local|test)\b)(?:"\w+"|[a-z_]+)(?:\.[a-z_]+)?(?!\.?[\w-])/g },
  { art: 'HTTP-Route', muster: /\b(?:GET|POST|PUT|PATCH|DELETE|HEAD)[`*]*\s+[`*]*\/[^\s`*),;]*/g },
  { art: 'HTTP-Statuscode', muster: new RegExp(`\`${STATUSCODE}\``, 'g') },
  { art: 'HTTP-Statuscode', muster: new RegExp(`\\b(?:HTTP|Status|Statuscode|neutralen?)[\\s*-]+${STATUSCODE}\\b`, 'g') },
  { art: 'HTTP-Statuscode', muster: new RegExp(`(?<![\\w-])${STATUSCODE}-(?:Seite|Antwort|Fehler)`, 'g') },
  {
    art: 'HTTP-Statuscode',
    muster: new RegExp(`(?<![\\w./:,-]|bis zu |höchstens |Port )(?:${SELTEN_ALS_MENGE})(?![\\w-]|[.,]\\d|\\s+(?:${EINHEIT}))`, 'g'),
  },
  { art: 'Hinweis auf Tests', muster: /\bGetestet\b|\bTestdatenbank\b|(?<![\w-])(?:Unit-|Integrations-|Smoke-)?Tests\b(?!-)|\b(?:[Ee]in|[Dd]er) Test\b(?!-)/g },
];

interface Fund {
  von: number;
  bis: number;
  art: string;
  stelle: string;
}

/** Je Verstoß eine Meldung mit Zeile und Fundstelle. Überschneiden sich zwei Muster, zählt das erste. */
export function handbuchVerstoesse(teil: Teil, text: string): string[] {
  const regeln = teil === 'benutzer' || teil === 'admin' ? [...KUERZEL, ...INTERNA] : KUERZEL;
  const funde: Fund[] = regeln
    .flatMap(({ art, muster }) => [...text.matchAll(muster)].map((treffer) => ({ von: treffer.index, bis: treffer.index + treffer[0].length, art, stelle: treffer[0] })))
    .sort((a, b) => a.von - b.von || b.bis - a.bis);
  let ende = 0;
  return funde.flatMap(({ von, bis, art, stelle }) => {
    if (von < ende) {
      return [];
    }
    ende = bis;
    return [`Zeile ${text.slice(0, von).split('\n').length}: ${art} „${stelle.replace(/\s+/g, ' ')}“`];
  });
}
