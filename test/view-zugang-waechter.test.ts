/**
 * Wächter (COPI-261): Nur `src/module/view-zugang.ts` setzt den Namen einer Modul-View zusammen, und wer ihn bekommt (`leser.relation`),
 * fragt nur diesen Leser. Sonst läuft Code eines installierten Moduls mit den Rechten des Cockpits. Das meiste erzwingen schon die Typen:
 * den Namen gibt es nur zusammen mit der Verbindung. Der Wächter prüft den Rest am Syntaxbaum jeder Datei, also über Zeilen hinweg.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const ERLAUBT = path.join('src', 'module', 'view-zugang.ts');

/** Feste Quellen des Kerns, die als Ausdruck hinter `FROM` stehen dürfen, und der Dateiname des Stylesheets. */
const AUSNAHMEN: Readonly<Record<string, readonly string[]>> = {
  [path.join('src', 'chat', 'nachricht-speicher.ts')]: ['AUS'],
  [path.join('src', 'module', 'fach-migration.ts')]: ['tabelle'],
  // Buchführung und Leserolle des Installers, gelesen und geändert nur als Rolle des Moduls (COPI-261).
  [path.join('src', 'installer', 'einspielen.ts')]: ['buchfuehrung', 'rolle'],
  [path.join('src', 'assets', 'bauen.ts')]: ['hashVon(css)'],
};

/** Textende, nach dem nur der Name einer Tabelle oder View folgen kann. */
const NAME_FOLGT = [
  /"?\bcockpit\b"?\s*\.\s*"?$/i,
  /\b(?:from|join)\s+(?:only\s+|lateral\s+)?(?:"?\w+"?\s*\.\s*)?"?$/i,
  /\bfrom\b(?:(?!\b(?:select|where|group|order|limit)\b)[^()])*,\s*"?$/i,
];

const VIEW_NAMEN = new Set(['view', 'anhaenge', 'hinweise', 'verlauf', 'viewSchema']);

type Funktion = ts.FunctionLikeDeclaration;

/** `x` in `x.methode(…)`, wenn der Knoten so ein Aufruf ist. */
function empfaenger(knoten: ts.Node, methode: string): string | undefined {
  return ts.isCallExpression(knoten) && ts.isPropertyAccessExpression(knoten.expression) && knoten.expression.name.text === methode
    ? knoten.expression.expression.getText()
    : undefined;
}

function enthaelt(knoten: ts.Node, trifft: (kind: ts.Node) => boolean): boolean {
  return trifft(knoten) || (ts.forEachChild(knoten, (kind) => enthaelt(kind, trifft) || undefined) ?? false);
}

const istFunktion = (knoten: ts.Node): knoten is Funktion => ts.isFunctionLike(knoten) && 'body' in knoten;
const nimmt = (funktion: Funktion, name: string): boolean => funktion.parameters.some((parameter) => parameter.name.getText() === name);

/** Der Text direkt vor einem Ausdruck in einem Template oder einer Verkettung mit `+`; sonst `undefined`. */
function textDavor(knoten: ts.Node): string | undefined {
  const { parent } = knoten;
  if (ts.isTemplateSpan(parent) && parent.expression === knoten) {
    const teile = parent.parent.templateSpans;
    const stelle = teile.indexOf(parent);
    return stelle === 0 ? parent.parent.head.text : teile[stelle - 1]?.literal.text;
  }
  if (ts.isBinaryExpression(parent) && parent.right === knoten && parent.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const links = ts.isBinaryExpression(parent.left) ? parent.left.right : parent.left;
    if (ts.isStringLiteralLike(links)) {
      return links.text;
    }
    return ts.isTemplateExpression(links) ? links.templateSpans.at(-1)?.literal.text : undefined;
  }
  return undefined;
}

/** `escapeIdentifier` nur unter eigenem Namen und nur direkt aufgerufen, nie auf dem Namen oder Schema einer View. */
function maskiertFalsch(knoten: ts.Node): boolean {
  if (!ts.isIdentifier(knoten) || knoten.text !== 'escapeIdentifier') {
    return false;
  }
  const { parent } = knoten;
  if (ts.isBindingElement(parent)) {
    return parent.propertyName !== undefined;
  }
  const aufruf = ts.isPropertyAccessExpression(parent) ? parent.parent : parent;
  if (!ts.isCallExpression(aufruf) || aufruf.arguments.some((argument) => argument === knoten)) {
    return true;
  }
  return aufruf.arguments.some((argument) => enthaelt(argument, (kind) => ts.isIdentifier(kind) && VIEW_NAMEN.has(kind.text)));
}

/** `x.relation(…)` nur, wo `x` als Parameter `leser` hereinkam. */
function nameOhneLeser(knoten: ts.Node): boolean {
  const von = empfaenger(knoten, 'relation');
  if (von === undefined) {
    return false;
  }
  for (let eltern = knoten.parent; !ts.isSourceFile(eltern); eltern = eltern.parent) {
    if (istFunktion(eltern) && nimmt(eltern, von)) {
      return von !== 'leser';
    }
  }
  return true;
}

/** Wer einen `leser` hat, fragt darin niemanden sonst. */
function andereVerbindung(knoten: ts.Node): boolean {
  const von = empfaenger(knoten, 'query');
  if (von === undefined || von === 'leser') {
    return false;
  }
  for (let eltern = knoten.parent; !ts.isSourceFile(eltern); eltern = eltern.parent) {
    if (istFunktion(eltern) && nimmt(eltern, 'leser')) {
      return true;
    }
  }
  return false;
}

/** Eine Abfrage nennt nie eine Modul-View und eine Tabelle des Kerns. */
function gemischt(knoten: ts.Node): boolean {
  return ts.isTemplateExpression(knoten) && /\bcockpit"?\s*\./i.test(knoten.getText()) && enthaelt(knoten, (kind) => empfaenger(kind, 'relation') !== undefined);
}

function verstoesse(datei: string, text: string): string[] {
  const quelle = ts.createSourceFile(datei, text, ts.ScriptTarget.Latest, true);
  const zeilen = new Set<number>();
  const pruefen = (knoten: ts.Node): void => {
    const davor = textDavor(knoten);
    const freierName =
      davor !== undefined && NAME_FOLGT.some((muster) => muster.test(davor)) && empfaenger(knoten, 'relation') === undefined && !(AUSNAHMEN[datei] ?? []).includes(knoten.getText());
    if (freierName || maskiertFalsch(knoten) || nameOhneLeser(knoten) || andereVerbindung(knoten) || gemischt(knoten)) {
      zeilen.add(quelle.getLineAndCharacterOfPosition(knoten.getStart()).line + 1);
    }
    ts.forEachChild(knoten, pruefen);
  };
  ts.forEachChild(quelle, pruefen);
  return [...zeilen].sort((a, b) => a - b).map((zeile) => `${datei}:${String(zeile)}`);
}

function quelltexte(): string[] {
  return readdirSync('src', { recursive: true, encoding: 'utf8' })
    .filter((datei) => datei.endsWith('.ts'))
    .map((datei) => path.join('src', datei))
    .filter((datei) => datei !== ERLAUBT);
}

describe('Namen von Modul-Views', () => {
  it('setzt außerhalb von view-zugang.ts niemand zusammen, und niemand liest sie auf einer anderen Verbindung', () => {
    const dateien = quelltexte();
    expect(dateien.length).toBeGreaterThan(100);
    expect(dateien.flatMap((datei) => verstoesse(datei, readFileSync(datei, 'utf8')))).toEqual([]);
  });

  it.each([
    ['Name im Schema cockpit', '`SELECT 1 FROM cockpit.${escapeIdentifier(block.view)}`'],
    ['ohne Maskierung', '`SELECT 1 FROM cockpit.${view} v`'],
    ['Schema in Anführungszeichen', '`SELECT 1 FROM "cockpit".${view}`'],
    ['Name in Anführungszeichen', '`SELECT 1 FROM cockpit."${view}"`'],
    ['verkettet', `'SELECT 1 FROM cockpit.' + view`],
    ['verkettet ohne Schema', `'SELECT 1 FROM ' + name + ' v'`],
    ['über Zeilen', '`SELECT 1\n   FROM\n   cockpit\n   .${\n view}`'],
    ['fertiger Name', '`SELECT 1 FROM ${relation} v`'],
    ['als zweite Quelle', '`SELECT 1 FROM cockpit.freigabe f, ${relation} v WHERE true`'],
    ['maskierter View-Name', 'const view = escapeIdentifier(modul.block.view);'],
    ['maskiertes Schema', 'const s = pg.escapeIdentifier(modul.viewSchema);'],
    ['über Zeilen maskiert', 'const quelle = escapeIdentifier(\n  anhaenge,\n);'],
    ['umbenannt', 'const { escapeIdentifier: q } = pg;'],
    ['weitergereicht', 'const q = pg.escapeIdentifier;'],
    ['als Rückruf', 'namen.map(escapeIdentifier);'],
    ['richtiger Name, falscher Pool', 'function f(pool, views) { return pool.query(`SELECT 1 FROM ${views.relation(m, v)} JOIN cockpit.freigabe f ON true`); }'],
    ['Leser da, aber Pool gefragt', 'lesen((leser) => pool.query(`SELECT 1 FROM ${leser.relation(v)}`));'],
    ['Pool in verschachtelter Funktion', 'lesen((leser) => ids.map((id) => pool.query(sql(leser), [id])));'],
    ['Kerntabelle in der Abfrage des Lesers', 'lesen((leser) => leser.query(`SELECT 1 FROM ${leser.relation(v)} v\n JOIN cockpit.freigabe f ON true`));'],
    ['Leser von außen', 'const n = irgendwas.relation(v);'],
  ])('meldet: %s', (_name, code) => {
    expect(verstoesse('probe.ts', `// Kopf\n${code}`)).not.toEqual([]);
  });

  it.each([
    'const sql = `SELECT 1 FROM cockpit.freigabe f WHERE f.id = ${id}`;',
    'const name = escapeIdentifier(spalte);',
    'const { escapeIdentifier } = pg;',
    'lesen((leser) => leser.query(`SELECT ${spalten} FROM ${leser.relation(modul.block.view)} v`));',
    'const sql = `substring(a.inhalt FROM 1 FOR ${bytes})`;',
  ])('lässt zu: %s', (code) => {
    expect(verstoesse('probe.ts', code)).toEqual([]);
  });
});
