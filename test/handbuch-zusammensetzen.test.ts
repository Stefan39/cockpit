/**
 * Das Handbuch als ein Dokument (COPI-262): Reihenfolge und Titel der Kapitel, Verweise, Bilder. Die Regeln laufen gegen ein
 * kleines erfundenes Handbuch, der letzte Block gegen die echten Seiten.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { codeBlockHtml, codeHtml } from '../scripts/handbuch/code-umbruch.js';
import { TEILE } from '../scripts/handbuch/regeln.js';
import { htmlBauen, kapitelLesen, verzeichnisZiele } from '../scripts/handbuch/zusammensetzen.js';

const ANGABEN = { version: '2.14.0', stand: '27. Dezember 2026' };

/** Ein PNG, von dem nur der Kopf mit den Maßen stimmt. */
function png(breite: number, hoehe: number): Buffer {
  const kopf = Buffer.alloc(24);
  kopf.write('89504e470d0a1a0a', 'hex');
  kopf.writeUInt32BE(breite, 16);
  kopf.writeUInt32BE(hoehe, 20);
  return kopf;
}

const SEITEN: Readonly<Record<string, string | Buffer>> = {
  'docs/handbuch/benutzer/README.md':
    '# Handbuch für Benutzer\n\n[Zurück zum Handbuch](../README.md)\n\nEin Satz zur Einführung.\n\n## Begriffe\n\n| Wort | Bedeutung |\n| --- | --- |\n| Agent | Helfer |\n\n## Erste Schritte\n\n- [Los geht es](zwei.md), auch für Eilige\n- [Eins](eins.md)\n\n## Mehr\n\n- [Noch einmal Eins](eins.md#ende)\n- [Vertrag](../../vertrag.md)\n- [Beispiel](../../beispiel.yaml)\n',
  'docs/handbuch/benutzer/eins.md': '# Eins\n\n[Zurück zum Handbuch](../README.md) · [Vertrag](../../vertrag.md)\n\nText.\n\n## Ende\n\nSchluss.\n',
  'docs/handbuch/benutzer/zwei.md': '# Zwei `x: <y>`\n\n[Zurück zum Handbuch für Benutzer](README.md)\n\nText.\n\n## Ende\n\nSchluss.\n\n## Wenn etwas nicht klappt\n\nHilfe.\n',
  'docs/handbuch/admin/README.md': '# Handbuch für Administratoren\n\nText.\n\n## Alles\n\n- [Vertrag](../../vertrag.md)\n',
  'docs/handbuch/betreuer/README.md': '# Handbuch für Betreuer\n\nText.\n\n## Betrieb\n\n- [Updates](updates.md)\n',
  'docs/handbuch/betreuer/updates.md': '# Updates für Betreuer\n\nText.\n\n## Rückweg\n\nText.\n',
  'docs/handbuch/entwickler/README.md': '# Handbuch für Entwickler\n\nText.\n',
  'docs/vertrag.md': '# Der Vertrag\n\nText.\n\n## Felder\n\nText.\n',
  'docs/beispiel.yaml': 'a: 1\n',
  'docs/handbuch/bilder/breit.png': png(1440, 900),
  'docs/handbuch/bilder/lang.png': png(1440, 1800),
  'docs/handbuch/bilder/handy-a.png': png(780, 1688),
  'docs/handbuch/bilder/handy-b.png': png(780, 1688),
};

describe('Handbuch zusammensetzen: Regeln', () => {
  let wurzel = '';

  const schreiben = (datei: string, inhalt: string | Buffer): void => {
    mkdirSync(path.join(wurzel, path.dirname(datei)), { recursive: true });
    writeFileSync(path.join(wurzel, datei), inhalt);
  };

  /** Das Dokument für Benutzer, mit `text` unter dem Titel der Seite „Eins“. */
  const mitText = (text: string): string => {
    schreiben('docs/handbuch/benutzer/eins.md', `# Eins\n\n${text}\n\n## Ende\n\nSchluss.\n`);
    return htmlBauen('benutzer', ANGABEN, wurzel);
  };

  beforeEach(() => {
    wurzel = mkdtempSync(path.join(tmpdir(), 'handbuch-test-'));
    for (const [datei, inhalt] of Object.entries(SEITEN)) {
      schreiben(datei, inhalt);
    }
  });
  afterEach(() => {
    rmSync(wurzel, { recursive: true, force: true });
  });

  it('nimmt Reihenfolge und Gruppen aus der README.md, den Titel aus der Seite und jede Seite einmal', () => {
    expect(kapitelLesen('benutzer', wurzel).map(({ datei, gruppe, titel }) => [datei, gruppe, titel])).toEqual([
      ['docs/handbuch/benutzer/README.md', '', 'Einführung'],
      ['docs/handbuch/benutzer/zwei.md', 'Erste Schritte', 'Zwei x: <y>'],
      ['docs/handbuch/benutzer/eins.md', 'Erste Schritte', 'Eins'],
      ['docs/vertrag.md', 'Mehr', 'Der Vertrag'],
    ]);
  });

  it('übernimmt aus der README.md den Text, aber keine Linklisten und keine leeren Überschriften', () => {
    const einfuehrung = kapitelLesen('benutzer', wurzel)[0]?.markdown ?? '';
    expect(einfuehrung).toContain('# Einführung\n\nEin Satz zur Einführung.\n\n## Begriffe\n\n| Wort | Bedeutung |');
    expect(einfuehrung).not.toMatch(/Erste Schritte|Mehr|Los geht es|Handbuch für Benutzer/);
  });

  it('lässt „Zurück zum Handbuch“ weg, auch mit Text dahinter', () => {
    expect(htmlBauen('benutzer', ANGABEN, wurzel)).not.toContain('Zurück zum Handbuch');
  });

  it('nennt Titel, Version und Stand auf der Titelseite', () => {
    const html = htmlBauen('benutzer', ANGABEN, wurzel);
    expect(html).toContain('<p class="titel">Handbuch für Benutzer</p>');
    expect(html).toContain('Version 2.14.0');
    expect(html).toContain('Stand: 27. Dezember 2026');
  });

  it('gibt gleichen Überschriften verschiedene Ziele', () => {
    const html = htmlBauen('benutzer', ANGABEN, wurzel);
    const ziele = [...html.matchAll(/<h\d id="([^"]+)"/g)].map((treffer) => treffer[1]);
    expect(new Set(ziele).size).toBe(ziele.length);
    expect(html).toContain('<h2 id="k2-1">Ende</h2>');
    expect(html).toContain('<h2 id="k3-1">Ende</h2>');
  });

  it('führt im Verzeichnis Kapitel und Abschnitte auf, „Wenn etwas nicht klappt“ nicht', () => {
    expect(verzeichnisZiele('benutzer', wurzel)).toEqual(['k1', 'k1-1', 'k2', 'k2-1', 'k3', 'k3-1', 'k4', 'k4-1']);
    const html = htmlBauen('benutzer', { ...ANGABEN, seitenzahlen: new Map([['k3-1', 17]]) }, wurzel);
    expect(html).toContain('<a href="#k3-1"><span class="eintrag">Ende</span><span class="seite">17</span></a>');
    expect(html).toContain('<span class="eintrag">Zwei x: &lt;y&gt;</span><span class="seite">000</span>');
  });

  it.each([
    ['eine Seite im selben Teil', '[Zwei](zwei.md)', '<a href="#k2">Zwei</a>'],
    ['eine Überschrift im selben Teil', '[Ende](zwei.md#ende)', '<a href="#k2-1">Ende</a>'],
    ['die eigene Seite', '[unten](#ende)', '<a href="#k3-1">unten</a>'],
    ['ein Dokument außerhalb des Handbuchs, das Kapitel ist', '[Felder](../../vertrag.md#felder)', '<a href="#k4-1">Felder</a>'],
    ['eine weggelassene Linkliste der README.md', '[Start](README.md#erste-schritte)', '<a href="#k1">Start</a>'],
    ['eine Datei im Repo', '[Beispiel](../../beispiel.yaml)', '<a href="https://github.com/Stefan39/cockpit/blob/v2.14.0/docs/beispiel.yaml">Beispiel</a>'],
    ['einen Ordner im Repo', '[Bilder](../bilder/)', '<a href="https://github.com/Stefan39/cockpit/tree/v2.14.0/docs/handbuch/bilder/">Bilder</a>'],
    ['eine Webadresse', '[Netz](https://example.com/a?b=1&c=2)', '<a href="https://example.com/a?b=1&amp;c=2">Netz</a>'],
  ])('Verweis auf %s', (_fall, markdown, erwartet) => {
    expect(mitText(`Siehe ${markdown}.`)).toContain(`Siehe ${erwartet}.`);
  });

  it.each([
    ['nennt Teil und Kapitel', 'Siehe [Neue Version](../betreuer/updates.md).', 'Siehe Neue Version (Handbuch für Betreuer, Kapitel „Updates für Betreuer“).'],
    ['nennt den Abschnitt', 'Siehe [dort](../betreuer/updates.md#rückweg).', 'Siehe dort (Handbuch für Betreuer, Kapitel „Updates für Betreuer“, Abschnitt „Rückweg“).'],
    ['wiederholt den Kapiteltitel nicht', 'Siehe [Updates für Betreuer](../betreuer/updates.md).', 'Siehe Updates für Betreuer (Handbuch für Betreuer).'],
    ['wiederholt den Teil nicht', 'Siehe [Updates für Betreuer](../betreuer/updates.md) im Handbuch für Betreuer.', 'Siehe Updates für Betreuer im Handbuch für Betreuer.'],
    ['lässt den Verweis auf den ganzen Teil stehen', 'Siehe [Handbuch für Betreuer](../betreuer/README.md).', 'Siehe Handbuch für Betreuer.'],
    ['setzt keine Klammer in eine Klammer', 'Text ([Rückweg](../betreuer/updates.md#rückweg)) weiter.', 'Text (Rückweg, Handbuch für Betreuer, Kapitel „Updates für Betreuer“) weiter.'],
  ])('Verweis in einen anderen Teil %s', (_fall, markdown, erwartet) => {
    expect(mitText(markdown)).toContain(`<p>${erwartet}</p>`);
  });

  it('löst Verweise auch in Tabellen, Listen und Fettschrift auf', () => {
    const html = mitText('- **[Zwei](zwei.md)**\n\n  Absatz mit [Eins](eins.md)\n\n| A |\n| --- |\n| [Zwei](zwei.md#ende) |');
    expect(html).toContain('<strong><a href="#k2">Zwei</a></strong>');
    expect(html).toContain('<a href="#k3">Eins</a>');
    expect(html).toContain('<td><a href="#k2-1">Zwei</a></td>');
  });

  it('trennt kurze Namen nur in Tabellen mit vielen Spalten', () => {
    expect(mitText('| A | B |\n| --- | --- |\n| `konto_id` | 2 |')).toContain('<td><code>konto_id</code></td>');
    const html = mitText('| A | B | C | D | E |\n| --- | --- | --- | --- | --- |\n| `konto_id` | 2 | 3 | 4 | 5 |\n\nDanach `konto_id`.');
    expect(html).toContain('<td><code>konto_<wbr>id</code></td>');
    expect(html).toContain('Danach <code>konto_id</code>.');
  });

  it('bricht bei einer fehlenden Überschrift ab', () => {
    expect(() => mitText('[a](zwei.md#nirgends)')).toThrow('docs/handbuch/benutzer/zwei.md: Die Überschrift „#nirgends“ fehlt.');
  });

  it.each(['../../fehlt.yaml', '../../fehlt.md#felder', '../fehlt/'])('bricht ab, wenn es „%s“ im Repo nicht gibt', (verweis) => {
    expect(() => mitText(`[a](${verweis})`)).toThrow(`docs/handbuch/benutzer/eins.md: Das Ziel „${verweis}“ gibt es im Repo nicht.`);
  });

  it('bricht bei einem fehlenden Bild mit dem Dateinamen ab', () => {
    expect(() => mitText('![Bild](../bilder/fehlt.png)')).toThrow('Das Bild „docs/handbuch/bilder/fehlt.png“ fehlt.');
  });

  it('bricht bei einem anderen Bildformat ab', () => {
    schreiben('docs/handbuch/bilder/kein.png', 'GIF89a');
    expect(() => mitText('![Bild](../bilder/kein.png)')).toThrow('ist keine PNG-Datei');
  });

  it('stellt aufeinanderfolgende Bilder zusammen und kennzeichnet Aufnahmen vom Handy', () => {
    const html = mitText('![Am „Rechner“](../bilder/breit.png)\n\nText\n\n![Lang](../bilder/lang.png)\n\nText\n\n![A](../bilder/handy-a.png)\n\n![B](../bilder/handy-b.png)');
    expect(html).toMatch(/<figure><img src="file:[^"]+breit\.png" width="1440" height="900" alt="Am „Rechner“" class="quer"><\/figure>/);
    expect(html).toContain('alt="Lang" class="hoch"></figure>');
    expect(html).toMatch(/<figure><img src="file:[^"]+handy-a\.png"[^>]* class="handy"><img src="file:[^"]+handy-b\.png"[^>]* class="handy"><\/figure>/);
  });

  it('zeigt HTML als Text und blendet Kommentare aus', () => {
    const html = mitText('<!-- routen:start -->\n\nDas <b>Wort</b> <!-- still --> hier\n\n<script>alert(1)</script>\n\n```html\n<i>&amp;</i>\n```');
    expect(html).not.toMatch(/routen:start|still|<script|<b>|<i>/);
    expect(html).toContain('Das &lt;b&gt;Wort&lt;/b&gt;');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('<code>&lt;i&gt;&amp;amp;&lt;/i&gt;</code>');
  });
});

describe('Handbuch zusammensetzen: Umbruch von Code', () => {
  it.each([
    ['lässt kurze Namen ganz', 'vorgang_lesen', 'vorgang_lesen'],
    ['hält Optionen zusammen, trennt aber zwischen Wörtern', 'config --quiet <x>', 'config <span class="ganz">--quiet</span> &lt;x&gt;'],
    ['trennt lange Namen hinter Trennzeichen', 'COCKPIT_PIPELINE_PAUSCHALE_FREIGABE_MIN', 'COCKPIT_<wbr>PIPELINE_<wbr>PAUSCHALE_<wbr>FREIGABE_<wbr>MIN'],
    ['trennt lange Pfade', '/intern/pipeline/jobs/:id/freigabe', '/<wbr>intern/<wbr>pipeline/<wbr>jobs/:<wbr>id/<wbr>freigabe'],
    ['trennt Digests nach 20 Zeichen', 'a'.repeat(45), `${'a'.repeat(20)}<wbr>${'a'.repeat(20)}<wbr>aaaaa`],
  ])('%s', (_fall, text, erwartet) => {
    expect(codeHtml(text)).toBe(erwartet);
  });

  it('hält kurze Blöcke zusammen und lässt Zeilen, die passen, wie sie sind', () => {
    expect(codeBlockHtml('docker compose up --no-deps')).toBe('<pre class="kurz"><code>docker compose up --no-deps</code></pre>\n');
    expect(codeBlockHtml('a\n'.repeat(18))).toMatch(/^<pre><code>/);
    expect(codeBlockHtml(`${'befehl '.repeat(12)}--no-deps`)).toContain('<span class="ganz">--no-deps</span>');
  });

  it('setzt eine zu lange Zeile unter ihrer zweiten Spalte fort', () => {
    const html = codeBlockHtml(`npm ci\nsrc/status/     ${'Wort '.repeat(20)}\n  curl ${'wort '.repeat(20)}`);
    expect(html).toContain('npm ci\n<span class="lang" style="padding-left: 16ch; text-indent: -16ch">');
    expect(html).toContain('</span><span class="lang" style="padding-left: 4ch; text-indent: -4ch">  curl');
  });

  it('bricht Zeichnungen nie um und verkleinert zu breite', () => {
    expect(codeBlockHtml('a ──▶ b')).toBe('<pre class="zeichnung kurz" style="font-size: 8.0pt"><code>a ──▶ b</code></pre>\n');
    expect(codeBlockHtml('─'.repeat(110))).toContain('style="font-size: 7.1pt"');
  });

  it('verliert kein Zeichen', () => {
    const text = 'curl -X POST https://<kuerzel>.example.com/intern/befund?a=1&b=2 {"status":"freigegeben"}';
    expect(codeHtml(text).replace(/<[^>]+>/g, '')).toBe(text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'));
  });
});

describe('Handbuch zusammensetzen: die echten Seiten', () => {
  it.each(TEILE)('%s: jeder Sprung im Dokument hat ein Ziel, und kein Verweis blieb relativ', (teil) => {
    const html = htmlBauen(teil, ANGABEN);
    const ziele = new Set(Array.from(html.matchAll(/ id="([^"]+)"/g), (treffer) => treffer[1]));
    const verweise = Array.from(html.matchAll(/<a href="([^"]+)"/g), (treffer) => treffer[1] ?? '');
    expect(verweise.length).toBeGreaterThan(20);
    expect(verweise.filter((verweis) => (verweis.startsWith('#') ? !ziele.has(verweis.slice(1)) : !/^https?:/.test(verweis)))).toEqual([]);
    expect(html).not.toContain('Zurück zum Handbuch');
  });

  it.each(TEILE)('%s: jeder Link der README.md auf eine Seite des Teils ist ein Kapitel', (teil) => {
    const readme = readFileSync(`docs/handbuch/${teil}/README.md`, 'utf8');
    const verlinkt = Array.from(readme.matchAll(/^- \[[^\]]*\]\(([^)#]+\.md)/gm), (treffer) => path.posix.join('docs/handbuch', teil, treffer[1] ?? ''));
    expect(kapitelLesen(teil).map(({ datei }) => datei)).toEqual([`docs/handbuch/${teil}/README.md`, ...new Set(verlinkt)]);
  });
});
