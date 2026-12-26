/**
 * Umbruch von Code im Fließtext und in Tabellen: Kurze Wörter bleiben ganz (`vorgang_lesen`, `--quiet`), lange dürfen nur hinter
 * einem Trennzeichen umbrechen, kurze ebenso, wenn die Tabelle viele Spalten hat (`eng`). Ohne diese Vorgaben zerlegt der Browser Namen in schmalen Spalten Buchstabe für Buchstabe.
 */
import { htmlText } from './vorlage.js';

/** Bis zu dieser Länge bleibt ein Wort ganz. */
const GANZ_BIS = 28;
/** Ein Stück ohne Trennzeichen, das länger ist (etwa ein Digest), bricht nach so vielen Zeichen um. */
const STUECK = 20;

function mitTrennstellen(wort: string): string {
  return (wort.match(new RegExp(`[^/_.,:;=&?|-]{1,${STUECK}}[/_.,:;=&?|-]*|[/_.,:;=&?|-]+`, 'g')) ?? []).map(htmlText).join('<wbr>');
}

export function codeHtml(text: string, eng = false): string {
  return text
    .split(/(\s+)/)
    .map((wort) => {
      if (eng || wort.length > GANZ_BIS) {
        return mitTrennstellen(wort);
      }
      // Nur an diesen Zeichen bräche der Browser von sich aus um.
      return /[-/?]/.test(wort) ? `<span class="ganz">${htmlText(wort)}</span>` : htmlText(wort);
    })
    .join('');
}

/** Bis zu dieser Länge passt eine Zeile in den Block, auch in einer Liste. */
const ZEILE = 85;
/** Bis zu dieser Länge bleibt ein Block auf einer Seite. */
const KURZER_BLOCK = 18;
/** Schriftgröße eines Blocks und der Platz darin, in Punkt. Ein Zeichen der IBM Plex Mono ist 0,6 Geviert breit, dazu etwas Reserve:
 * Linien kommen aus einer Ersatzschrift des Rechners. */
const SCHRIFT = 8;
const BLOCKBREITE = 470;
const ZEICHENBREITE = 0.615;

/** Eine Zeichnung aus Linien und Pfeilen darf nie umbrechen; ist sie zu breit, wird ihre Schrift kleiner. */
function zeichnungStil(zeilen: readonly string[]): string {
  const laengste = Math.max(...zeilen.map((zeile) => zeile.length));
  const groesse = Math.min(SCHRIFT, BLOCKBREITE / (laengste * ZEICHENBREITE));
  return ` style="font-size: ${(Math.floor(groesse * 10) / 10).toFixed(1)}pt"`;
}

/** Weiter rechts beginnt eine zweite Spalte zu schmal, um darunter fortzusetzen. */
const SPALTE_BIS = 50;

/** Eine zu lange Zeile bricht um und setzt unter ihrer zweiten Spalte fort (`npm ci     # Kommentar`), sonst leicht eingerückt. */
function langeZeile(zeile: string): string {
  const spalte = /^\s*\S.*?\s{2,}(?=\S)/.exec(zeile)?.[0].length ?? Infinity;
  const einzug = spalte <= SPALTE_BIS ? spalte : (/^\s*/.exec(zeile)?.[0].length ?? 0) + 2;
  return `<span class="lang" style="padding-left: ${einzug}ch; text-indent: -${einzug}ch">${codeHtml(zeile)}</span>`;
}

export function codeBlockHtml(text: string): string {
  const zeilen = text.split('\n');
  const klassen = zeilen.length <= KURZER_BLOCK ? ['kurz'] : [];
  if (/[\u2500-\u257f]/.test(text)) {
    return `<pre class="${['zeichnung', ...klassen].join(' ')}"${zeichnungStil(zeilen)}><code>${htmlText(text)}</code></pre>\n`;
  }
  // Eine lange Zeile ist ein eigener Block und endet ohne Zeilenwechsel; der ergäbe eine Leerzeile.
  const inhalt = zeilen.map((zeile) => (zeile.length > ZEILE ? langeZeile(zeile) : `${htmlText(zeile)}\n`)).join('').replace(/\n$/, '');
  return `<pre${klassen.length === 0 ? '' : ' class="kurz"'}><code>${inhalt}</code></pre>\n`;
}
