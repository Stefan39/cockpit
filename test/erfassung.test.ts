/**
 * Eingriff `erfassen` (COPI-260, E3) ohne Datenbank: die Regeln des Abschnitts `erfassen:` im Block, `erfassen.recht` mit und
 * ohne Manifest (E4) und die Prüfung eines abgeschickten Formulars (Review Focus 3).
 */
import { describe, expect, it } from 'vitest';
import { parse as yamlParsen } from 'yaml';
import { blockOhneManifestPruefen, blockRechte, erfassenErlaubt, modulBlockPruefen, type ModulErfassen } from '../src/module/block.js';
import { ERFASSUNG_FELD_PRAEFIX, erfassungPruefen } from '../src/module/erfassung.js';
import { manifestPruefen } from '../src/module/manifest/schema.js';

const GRUND = [
  'kennung: wissen',
  'menuename: "Ideen"',
  'view: v_modul_wissen',
  'spalten:',
  '  - { name: titel, label: "Titel" }',
  'rollen: [betriebs_admin, betrieb_mitarbeiter]',
];

const ERFASSEN = [
  'erfassen:',
  '  titel: "Neue Idee"',
  '  knopf: "Idee erfassen"',
  '  felder:',
  '    - { name: titel, label: "Titel", typ: text }',
  '    - { name: beschreibung, label: "Beschreibung", typ: langtext, pflicht: false }',
  '    - { name: bereich, label: "Bereich", typ: auswahl, werte: [technik, vertrieb] }',
];

function block(zeilen: readonly string[], ansicht = 'liste-detail', eingriffe = '[erfassen]'): Record<string, unknown> {
  return yamlParsen([...GRUND, `ansicht: ${ansicht}`, `eingriffe: ${eingriffe}`, ...zeilen, ''].join('\n')) as Record<string, unknown>;
}

function grund(daten: Record<string, unknown>): string {
  const ergebnis = modulBlockPruefen(daten);
  return ergebnis.ok ? '' : ergebnis.grund;
}

const ABSCHNITT: ModulErfassen = {
  titel: 'Neue Idee',
  knopf: 'Idee erfassen',
  felder: [
    { name: 'titel', label: 'Titel', typ: 'text' },
    { name: 'beschreibung', label: 'Beschreibung', typ: 'langtext', pflicht: false },
    { name: 'bereich', label: 'Bereich', typ: 'auswahl', werte: ['technik', 'vertrieb'] },
  ],
};

function feld(name: string): string {
  return `${ERFASSUNG_FELD_PRAEFIX}${name}`;
}

const GUELTIG = { [feld('titel')]: '  Neue Idee  ', [feld('beschreibung')]: 'Zeile 1\r\nZeile 2', [feld('bereich')]: 'technik', bis: '1', token: 'x' };

describe('Abschnitt erfassen im Block', () => {
  it('nimmt einen vollständigen Abschnitt mit dem Eingriff an', () => {
    const ergebnis = modulBlockPruefen(block(ERFASSEN));

    expect(ergebnis.ok).toBe(true);
    expect(ergebnis.ok && erfassenErlaubt(ergebnis.block)).toBe(true);
    expect(ergebnis.ok && ergebnis.block.erfassen?.felder.map((f) => f.name)).toEqual(['titel', 'beschreibung', 'bereich']);
  });

  it('verlangt Eingriff und Abschnitt zusammen', () => {
    expect(grund(block([]))).toContain('erfassen: fehlt: der Eingriff „erfassen" braucht den Abschnitt erfassen.');
    expect(grund(block(ERFASSEN, 'liste-detail', '[]'))).toContain('erfassen: nur zusammen mit dem Eingriff „erfassen".');
  });

  it('gibt es nur bei Liste+Detail, nicht bei Kennzahlen', () => {
    const kennzahlen = yamlParsen(
      ['kennung: zahlen', 'menuename: "Zahlen"', 'view: v_modul_zahlen', 'spalten:', '  - { name: wert, label: "Wert" }', 'rollen: [betriebs_admin]', 'ansicht: kennzahlen', 'eingriffe: [erfassen]', ...ERFASSEN, ''].join('\n'),
    ) as Record<string, unknown>;

    expect(grund(kennzahlen)).toContain('erfassen: nur für den Ansichtstyp „liste-detail" möglich.');
    expect(grund(kennzahlen)).toContain('Der Ansichtstyp „kennzahlen" kennt keine Eingriffe.');
  });

  it('lehnt unbekannte Feldtypen, ungültige Namen, mehr als 10 Felder und doppelte Namen ab', () => {
    const felder = (zeilen: readonly string[]) => block(['erfassen:', '  titel: "T"', '  knopf: "K"', '  felder:', ...zeilen]);

    expect(grund(felder(['    - { name: titel, label: "Titel", typ: datum }']))).toContain('erfassen.felder.0.typ');
    expect(grund(felder(['    - { name: Titel, label: "Titel", typ: text }']))).toContain('erfassen.felder.0.name');
    expect(grund(felder(Array.from({ length: 11 }, (_, i) => `    - { name: f${String(i)}, label: "F", typ: text }`)))).toContain('erfassen.felder');
    expect(grund(felder(['    - { name: titel, label: "A", typ: text }', '    - { name: titel, label: "B", typ: text }']))).toContain('Das Feld „titel" ist mehrfach deklariert.');
    expect(grund(felder(['    - { name: titel, label: "A", typ: text, farbe: rot }']))).toContain('erfassen.felder.0.farbe: unbekanntes Feld');
  });

  it('verlangt werte genau bei auswahl, ohne doppelte Werte', () => {
    const felder = (zeile: string) => block(['erfassen:', '  titel: "T"', '  knopf: "K"', '  felder:', zeile]);

    expect(grund(felder('    - { name: bereich, label: "B", typ: auswahl }'))).toContain('erfassen.felder.0.werte: fehlt: eine Auswahl braucht ihre Werte.');
    expect(grund(felder('    - { name: titel, label: "T", typ: text, werte: [a] }'))).toContain('erfassen.felder.0.werte: nur beim Typ „auswahl" möglich.');
    expect(grund(felder('    - { name: bereich, label: "B", typ: auswahl, werte: [a, a] }'))).toContain('erfassen.felder.0.werte: Der Wert „a" ist mehrfach vergeben.');
  });
});

describe('erfassen.recht (E4)', () => {
  const mitRecht = block([...ERFASSEN, '  recht: ideen_erfassen']);

  it('trägt sich in blockRechte ein und ist ohne Manifest verboten', () => {
    const ergebnis = modulBlockPruefen(mitRecht);
    if (!ergebnis.ok) {
      throw new Error(ergebnis.grund);
    }

    expect(blockRechte(ergebnis.block)).toEqual([{ pfad: ['erfassen', 'recht'], recht: 'ideen_erfassen' }]);
    expect(blockOhneManifestPruefen(ergebnis.block)).toBe(
      'Modul-Block ungültig: erfassen.recht: nur mit Modul-Manifest möglich, denn das Recht muss dort unter rechte deklariert sein.',
    );
  });

  it('ein Manifest prüft, dass das Recht in rechte deklariert ist', () => {
    const manifest = (rechte: readonly string[]) => ({
      manifest: 1,
      kennung: 'wissen',
      name: 'Wissen',
      version: '1.0.0',
      lizenz: 'Apache-2.0',
      herausgeber: 'Beispiel',
      kern: '>=2.0.0',
      gruppe: { kennung: 'module', name: 'Module' },
      menue: [{ kennung: 'start', text: 'Ideen', pfad: '/module/wissen' }],
      widgets: [],
      einstellungen: [],
      rechte: rechte.map((kennung) => ({ kennung, name: 'Ideen erfassen', beschreibung: 'Darf Ideen erfassen' })),
      agenten: [],
      ereignisse: [],
      ansicht: mitRecht,
    });

    expect(manifestPruefen(manifest(['ideen_erfassen'])).ok).toBe(true);
    expect(manifestPruefen(manifest(['anderes']))).toEqual({ ok: false, grund: expect.stringContaining('ansicht.erfassen.recht: Das Modulrecht „ideen_erfassen“ ist nicht in rechte deklariert.') as string });
  });
});

describe('erfassungPruefen (Review Focus 3)', () => {
  it('nimmt gültige Werte an: gekürzt, Zeilenumbrüche als \\n, nur deklarierte Felder', () => {
    expect(erfassungPruefen(ABSCHNITT, GUELTIG)).toEqual({ ok: true, werte: { titel: 'Neue Idee', beschreibung: 'Zeile 1\nZeile 2', bereich: 'technik' }, eingabe: expect.any(Object) as object });
  });

  it('lässt ein leeres freiwilliges Feld weg', () => {
    expect(erfassungPruefen(ABSCHNITT, { ...GUELTIG, [feld('beschreibung')]: '   ' })).toEqual({ ok: true, werte: { titel: 'Neue Idee', bereich: 'technik' }, eingabe: expect.any(Object) as object });
  });

  it('lehnt ein unbekanntes Feld ab, statt es still zu verwerfen', () => {
    const ergebnis = erfassungPruefen(ABSCHNITT, { ...GUELTIG, [feld('geheim')]: 'x' });

    expect(ergebnis).toMatchObject({ ok: false, unbekannt: true });
    expect(erfassungPruefen(ABSCHNITT, { ...GUELTIG, anderes: 'x' })).toMatchObject({ ok: false, unbekannt: true });
  });

  it('meldet ein fehlendes oder leeres Pflichtfeld', () => {
    const ohne: Record<string, unknown> = { ...GUELTIG };
    delete ohne[feld('titel')];

    expect(erfassungPruefen(ABSCHNITT, ohne)).toMatchObject({ ok: false, fehler: { titel: 'fehlt' } });
    expect(erfassungPruefen(ABSCHNITT, { ...GUELTIG, [feld('titel')]: ' \n ' })).toMatchObject({ ok: false, fehler: { titel: 'fehlt' } });
  });

  it('prüft die Längen: text bis 200, langtext bis 10.000 Zeichen', () => {
    expect(erfassungPruefen(ABSCHNITT, { ...GUELTIG, [feld('titel')]: 'ä'.repeat(200) }).ok).toBe(true);
    expect(erfassungPruefen(ABSCHNITT, { ...GUELTIG, [feld('titel')]: 'x'.repeat(201) })).toMatchObject({ ok: false, fehler: { titel: 'zu_lang' } });
    expect(erfassungPruefen(ABSCHNITT, { ...GUELTIG, [feld('beschreibung')]: 'x'.repeat(10_000) }).ok).toBe(true);
    expect(erfassungPruefen(ABSCHNITT, { ...GUELTIG, [feld('beschreibung')]: 'x'.repeat(10_001) })).toMatchObject({ ok: false, fehler: { beschreibung: 'zu_lang' } });
  });

  it('lehnt einen Auswahlwert außerhalb der Liste ab', () => {
    expect(erfassungPruefen(ABSCHNITT, { ...GUELTIG, [feld('bereich')]: 'marketing' })).toMatchObject({ ok: false, fehler: { bereich: 'ungueltig' } });
  });

  it('lehnt U+0000 und einen Zeilenumbruch im einzeiligen Text ab, ebenso mehrfach gesendete Felder', () => {
    expect(erfassungPruefen(ABSCHNITT, { ...GUELTIG, [feld('titel')]: 'a\u0000b' })).toMatchObject({ ok: false, fehler: { titel: 'ungueltig' } });
    expect(erfassungPruefen(ABSCHNITT, { ...GUELTIG, [feld('beschreibung')]: 'a\u0000b' })).toMatchObject({ ok: false, fehler: { beschreibung: 'ungueltig' } });
    expect(erfassungPruefen(ABSCHNITT, { ...GUELTIG, [feld('titel')]: 'a\nb' })).toMatchObject({ ok: false, fehler: { titel: 'ungueltig' } });
    expect(erfassungPruefen(ABSCHNITT, { ...GUELTIG, [feld('titel')]: ['a', 'b'] })).toMatchObject({ ok: false, fehler: { titel: 'ungueltig' } });
  });

  it('lehnt Steuer-, Bidi- und unsichtbare Zeichen in text und langtext ab (gemeinsamer Freitext-Prüfer)', () => {
    for (const zeichen of ['\u0007', '\u202E', '\u2066', '\u200B', '\uFEFF']) {
      expect(erfassungPruefen(ABSCHNITT, { ...GUELTIG, [feld('titel')]: `a${zeichen}b` })).toMatchObject({ ok: false, fehler: { titel: 'ungueltig' } });
      expect(erfassungPruefen(ABSCHNITT, { ...GUELTIG, [feld('beschreibung')]: `a${zeichen}b` })).toMatchObject({ ok: false, fehler: { beschreibung: 'ungueltig' } });
    }
  });

  it('nimmt einen Tabulator im langtext an, im einzeiligen text nicht', () => {
    expect(erfassungPruefen(ABSCHNITT, { ...GUELTIG, [feld('beschreibung')]: 'Spalte 1\tSpalte 2\r\nWert\tWert' })).toMatchObject({
      ok: true,
      werte: { beschreibung: 'Spalte 1\tSpalte 2\nWert\tWert' },
    });
    expect(erfassungPruefen(ABSCHNITT, { ...GUELTIG, [feld('titel')]: 'a\tb' })).toMatchObject({ ok: false, fehler: { titel: 'ungueltig' } });
  });

  it('gibt die Eingabe zurück, damit das Formular sie wieder zeigt (ohne U+0000)', () => {
    const ergebnis = erfassungPruefen(ABSCHNITT, { ...GUELTIG, [feld('bereich')]: 'marketing', [feld('titel')]: '<b>x</b>\u0000' });

    expect(ergebnis).toMatchObject({ ok: false, eingabe: { titel: '<b>x</b>', bereich: 'marketing' } });
  });
});
