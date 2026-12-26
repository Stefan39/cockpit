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
  // Auch mit geschütztem oder typografischem Bindestrich.
  { art: 'Ticketnummer', muster: /\b(?:COPI|JAC)[-\u2010\u2011]\d+/g },
  { art: 'Epic', muster: /\bEpic\s+E\d+/g },
  // Allein stehend; nicht in Farben (`#E5`), Kennungen (`X-E1`) oder `E2E`.
  { art: 'Epic', muster: /(?<![\p{L}\p{N}_#/.-])E\d{1,2}(?![\p{L}\p{N}_-])/gu },
  // Nummern der internen ADR. Als Linktext zeigt die Nummer auf eine Datei in `docs/adr` und ist erlaubt.
  { art: 'ADR ohne Link', muster: /\bADR[\s-]+(?:Abschnitt\s+)?\d+(?:\.\d+)?(?!\d|[^[\]]*\]\()/g },
  { art: 'Internes Dokument', muster: /\bArchitektur-Vorschlag/g },
  // Handelnde heißen nach ihrer Rolle. `Stefan39/…` und `@stefan39/…` sind Repo- und Paketnamen.
  { art: 'Personenname', muster: /\b(?:Stefans?(?:\s+Jacomeit)?|Alex|Tims?)\b/g },
  { art: 'Punktnummer', muster: /\bPunkt\s+\d+/g },
  // Klein geschrieben nur vor „Cockpit“: „danach folgt mit Abstand …“ ist ein normaler Satz.
  { art: 'Vertröstung', muster: /\bFolgt\s+mit\b|\bfolgt\s+mit\s+Cockpit\b/g },
];

/** Ein Statuscode zählt nur mit Zusammenhang; nackte Zahlen sind meist Mengen. */
const FEHLERCODE = '(?:30[1-4]|40[013459]|410|422|429|50[023])';
const STATUSCODE = `(?:20[014]|${FEHLERCODE})`;
const statuscode = (muster: string): Regel => ({ art: 'HTTP-Statuscode', muster: new RegExp(muster, 'g') });

/** Dateiendungen und Domains, mit denen `cockpit.…` keine Tabelle ist. */
const KEINE_TABELLE = '(?:yaml|yml|json|md|log|env|service|tar|gz|zip|png|conf|sh)\\b|(?:[\\w-]+\\.)+(?:com|de|org|net|io|eu|app|dev|local|test|gz)\\b';

/** Gilt nur für Benutzer und Administratoren. */
const INTERNA: readonly Regel[] = [
  { art: 'Quelltext-Pfad', muster: /(?<![\w/.-])(?:\.{1,2}\/)*(?:src|test|scripts|migrations|views|assets|db\/migrations)\/[\w./:*<>-]*[\w*>/]/g },
  // Kleiner Anfangsbuchstabe, damit „Node.js“ durchgeht.
  { art: 'Quelltext-Datei', muster: /(?<![\w.-])[a-z0-9_][\w.-]*\.(?:ts|njk|sql|mjs|js)\b/g },
  // Nicht in Webadressen (`cockpit.example.com`) und nicht in Dateinamen (`eingang.cockpit.yaml`).
  { art: 'Tabellenname', muster: new RegExp(`(?<![\\w./@-])cockpit\\.(?!${KEINE_TABELLE})(?:"\\w+"|[a-z_]+)(?:\\.[a-z_]+)?(?!\\.?[\\w-])`, 'g') },
  { art: 'Tabellenname', muster: /\b(?:Tabelle|Spalte)n?\s+`[a-z_][a-z0-9_]*`/g },
  // Nur klein geschrieben: Umgebungsvariablen in Großbuchstaben richtet der Betrieb selbst ein.
  { art: 'Interner Name', muster: /`[a-z][a-z0-9]*(?:_[a-z0-9]+)+(?:\(\))?`/g },
  { art: 'HTTP-Route', muster: /\b(?:GET|POST|PUT|PATCH|DELETE|HEAD)[`*]*\s+[`*]*\/[^\s`*),;]*/g },
  // Ohne Verb nur, was niemand in die Adresszeile tippt: Platzhalter (`/:id`, `/<token>`), `/api/` und `/intern/`.
  { art: 'HTTP-Route', muster: /(?<![\w.@/<-])\/(?:[\w.-]+\/)*(?::[a-z]\w*|<[^\s>`]+>)[^\s`*),;"“]*/g },
  { art: 'HTTP-Route', muster: /(?<![\w.@/<-])\/(?:api|intern)\/[^\s`*),;"“]*/g },
  statuscode(`\`${STATUSCODE}\``),
  statuscode(`\\b(?:HTTP|Status|Statuscode|Fehler|Antwort|neutralen?)[\\s*-]+${STATUSCODE}(?![\\w-]|[.,]\\d)`),
  statuscode(`(?<![\\w-])${STATUSCODE}-(?:Seite|Antwort|Fehler)`),
  statuscode(`\\bmit\\s+${STATUSCODE}\\s+(?:antwortet|beantwortet|abgewiesen)`),
  statuscode(`\\b(?:antwortet|beantwortet|abgewiesen)\\s+mit\\s+${STATUSCODE}(?![\\w-]|[.,]\\d)`),
  // „endet mit 200 Einträgen“ ist eine Menge, deshalb hier nur Fehlercodes ohne die runden.
  statuscode(`\\bendet\\s+mit\\s+(?:30[1-4]|40[13459]|410|422|429|50[23])\\b`),
  // Aufzählung wie „(404/410)“.
  statuscode(`\\(${FEHLERCODE}(?:/${FEHLERCODE})+\\)`),
  {
    art: 'Hinweis auf Tests',
    muster: /\bGetestet\s+in\b|\b(?:Testdatenbank|Testsuite|Testfall|Testfälle[n]?|Vitest)\b|\b(?:Unit|Integrations|Smoke)-?[Tt]ests?\b|\b[Aa]utomati(?:sch|siert)e[nrs]?\s+Tests?\b|\bnpm\s+(?:run\s+)?test\b/g,
  },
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
