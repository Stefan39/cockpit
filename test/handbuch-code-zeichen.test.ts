/**
 * Zeichen in den Codeblöcken der gedruckten Seiten (COPI-262). Fehlt eins in der Schrift, nimmt der Browser eine andere, oft in
 * anderer Breite: Zeichnungen verrutschen oder werden zu breit, und der Druck bricht ab. Der Job am Release druckt immer den Commit
 * des Releases; ein solcher Fehler muss deshalb vorher auffallen.
 */
import { marked, type Token } from 'marked';
import { describe, expect, it } from 'vitest';
import { TEILE } from '../scripts/handbuch/regeln.js';
import { htmlBauen, kapitelLesen } from '../scripts/handbuch/zusammensetzen.js';

/** ASCII, Latin-1 und Satzzeichen aus IBM Plex Mono; Linien, Pfeile und Vergleiche hat die Ersatzschrift Liberation Mono in Zellenbreite. */
const SICHER = /[\n\x20-\x7e\u00a0-\u00ff\u2013\u2014\u2018-\u201e\u2026\u20ac─│┌┐└┘├┤┬┴┼←↑→↓≤≥]/gu;

function unsichereZeichen(markdown: string): string[] {
  const funde: string[] = [];
  marked.walkTokens(marked.lexer(markdown), (token: Token) => {
    if (token.type === 'code') {
      funde.push(...(token.text as string).split('\n').flatMap((zeile) => [...new Set(zeile.replace(SICHER, ''))].map((zeichen) => `${zeichen} in „${zeile.trim()}“`)));
    }
  });
  return funde;
}

describe('Handbuch-PDF: Zeichen in Codeblöcken', () => {
  it('meldet Zeichen ohne sichere Breite, auch in Listen, und nur in Codeblöcken', () => {
    expect(unsichereZeichen('Text ▶\n\n```text\na ──▶ b\nc ──> d\n```\n\n- Punkt\n\n  ```text\n  ◀ „ä“ → …\n  ```\n')).toEqual(['▶ in „a ──▶ b“', '◀ in „◀ „ä“ → …“']);
  });

  it.each(TEILE)('Teil %s hat keine', (teil) => {
    expect(kapitelLesen(teil).flatMap(({ datei, markdown }) => unsichereZeichen(markdown).map((fund) => `${datei}: ${fund}`))).toEqual([]);
  });

  it.each(TEILE)('Teil %s lässt sich zusammensetzen', (teil) => {
    expect(htmlBauen(teil, { version: '1.0.0', stand: '1. Januar 2027' })).toContain('</html>');
  });
});
