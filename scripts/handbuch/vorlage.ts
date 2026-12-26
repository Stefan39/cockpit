/** Die Druckvorlage des Handbuchs: Titelseite, Inhaltsverzeichnis und Gestaltung (A4, IBM Plex, ohne Logo). */

export const htmlText = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Breite des Satzspiegels in Millimetern; die Prüfung vor dem Druck misst dagegen. */
export const SATZBREITE_MM = 174;
const RAND_SEITE_MM = (210 - SATZBREITE_MM) / 2;

const SCHRIFTEN: readonly { familie: string; datei: string; staerke: string; stil: 'normal' | 'italic' }[] = [
  { familie: 'Handbuch Sans', datei: '@fontsource-variable/ibm-plex-sans/files/ibm-plex-sans-latin-wght-normal.woff2', staerke: '100 700', stil: 'normal' },
  { familie: 'Handbuch Sans', datei: '@fontsource-variable/ibm-plex-sans/files/ibm-plex-sans-latin-wght-italic.woff2', staerke: '100 700', stil: 'italic' },
  { familie: 'Handbuch Mono', datei: '@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff2', staerke: '400', stil: 'normal' },
  { familie: 'Handbuch Mono', datei: '@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-600-normal.woff2', staerke: '600', stil: 'normal' },
];

const schriftRegel = ({ familie, datei, staerke, stil }: (typeof SCHRIFTEN)[number]): string =>
  `@font-face { font-family: '${familie}'; src: url('${new URL(`../../node_modules/${datei}`, import.meta.url).href}') format('woff2'); font-weight: ${staerke}; font-style: ${stil}; }`;

/** Text in Anführungszeichen für `content` in CSS. */
const cssText = (text: string): string => `"${text.replace(/["\\]/g, '\\$&')}"`;

function gestaltung(fusszeile: string): string {
  return `
${SCHRIFTEN.map(schriftRegel).join('\n')}
@page {
  size: A4;
  margin: 18mm ${RAND_SEITE_MM}mm;
  @bottom-left { content: ${cssText(fusszeile)}; font: 8.5pt 'Handbuch Sans'; color: #666; }
  @bottom-right { content: counter(page); font: 9pt 'Handbuch Sans'; }
}
@page :first { @bottom-left { content: none; } @bottom-right { content: none; } }
:root { --sans: 'Handbuch Sans', 'Liberation Sans', Arial, sans-serif; --mono: 'Handbuch Mono', 'Liberation Mono', Menlo, monospace; }
body { font: 10pt/1.5 var(--sans); color: #1a1a1a; margin: 0; overflow-wrap: break-word; orphans: 3; widows: 3; }

.titelseite { height: 220mm; display: flex; flex-direction: column; justify-content: center; }
.titelseite p { margin: 0; }
.titelseite .produkt { font-size: 14pt; color: #555; margin-bottom: 2mm; }
.titelseite .titel { font-size: 28pt; font-weight: 600; line-height: 1.2; margin-bottom: 8mm; }
.titelseite .angabe { font-size: 12pt; line-height: 1.6; }

h1, h2, h3, h4 { line-height: 1.25; break-after: avoid; break-inside: avoid; }
h1 { font-size: 20pt; margin: 0 0 6mm; }
h2 { font-size: 14pt; margin: 6mm 0 2.5mm; }
h3 { font-size: 11.5pt; margin: 5mm 0 2mm; }
h4 { font-size: 10pt; margin: 4mm 0 1.5mm; }
p, ul, ol { margin: 0 0 3mm; }
ul, ol { padding-left: 7mm; }
li { margin-bottom: .8mm; }
li > ul, li > ol { margin: .8mm 0 0; }
li:first-child { break-after: avoid; }
li:last-child, .kapitel > p:last-child { break-before: avoid; }
ol:has(+ table), ul:has(+ table), p:has(+ ul), p:has(+ ol), p:has(+ pre), p:has(+ table), p:has(+ figure) { break-after: avoid; }
a { color: #1f4e8c; text-decoration: underline; text-decoration-thickness: .4pt; text-underline-offset: 1.5pt; }
blockquote { margin: 0 0 3mm; padding-left: 4mm; border-left: 1.5pt solid #bbb; }

.verzeichnis, .kapitel { break-before: page; }
.gruppe { font-size: 9pt; color: #666; margin: 0 0 1.5mm; break-after: avoid; }
.verzeichnis .gruppe { margin: 5mm 0 0; }
.verzeichnis ul { list-style: none; padding: 0; margin: 0; }
.verzeichnis li { margin: 0; break-inside: avoid; }
.verzeichnis li:last-child { break-before: auto; }
.verzeichnis .ebene1 { font-weight: 600; margin-top: 1.5mm; break-after: avoid; }
.verzeichnis .ebene2 { padding-left: 6mm; font-size: 9pt; }
.verzeichnis a { color: inherit; text-decoration: none; display: flex; align-items: flex-end; }
.verzeichnis .eintrag { flex: 1; }
.verzeichnis .seite { flex: none; width: 12mm; text-align: right; font-weight: 400; font-variant-numeric: tabular-nums; }

code, pre { font-family: var(--mono); font-size: 8.5pt; }
code { overflow-wrap: break-word; }
.ganz { white-space: nowrap; }
h1 code, h2 code, h3 code, h4 code { font-size: .85em; }
pre { font-size: 8pt; background: #f4f4f2; padding: 3mm; margin: 0 0 3mm; line-height: 1.45; white-space: pre-wrap; overflow-wrap: anywhere; box-decoration-break: clone; -webkit-box-decoration-break: clone; }
pre code { font-size: inherit; }
pre .lang { display: block; }
pre.zeichnung { white-space: pre; overflow-wrap: normal; }
pre.kurz { break-inside: avoid; }

table { border-collapse: collapse; width: 100%; margin: 0 0 4mm; font-size: 8.5pt; line-height: 1.4; }
th, td { border: .5pt solid #bbb; padding: 1.3mm 2mm; vertical-align: top; text-align: left; }
th { background: #f4f4f2; }
td code, th code { font-size: 7.8pt; }
thead { display: table-header-group; }
tr { break-inside: avoid; }

figure { margin: 1mm 0 4mm; display: flex; flex-wrap: wrap; gap: 6mm; align-items: flex-start; break-inside: avoid; }
img { box-sizing: border-box; width: auto; height: auto; max-width: 100%; max-height: 105mm; border: .5pt solid #ccc; }
img.hoch { max-height: 150mm; }
img.handy { max-width: 60mm; max-height: 100mm; }
`;
}

export interface Dokument {
  readonly titel: string;
  readonly version: string;
  readonly stand: string;
  readonly verzeichnis: string;
  readonly inhalt: string;
}

export function dokument({ titel, version, stand, verzeichnis, inhalt }: Dokument): string {
  return `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<title>${htmlText(`Cockpit ${version}: ${titel}`)}</title>
<style>${gestaltung(`Cockpit · ${titel} · Version ${version}`)}</style>
</head>
<body>
<section class="titelseite">
<p class="produkt">Cockpit</p>
<p class="titel">${htmlText(titel)}</p>
<p class="angabe">Version ${htmlText(version)}</p>
<p class="angabe">Stand: ${htmlText(stand)}</p>
</section>
<nav class="verzeichnis">
<h1>Inhalt</h1>
${verzeichnis}</nav>
${inhalt}</body>
</html>
`;
}
