/**
 * Der Trichter der Kennzahlen-Seite (COPI-271): Block-Regeln, Seitenmodell und das Partial — ohne Datenbank.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Eta } from 'eta';
import { describe, expect, it } from 'vitest';
import { modulBlockAusText, modulBlockPruefen } from '../src/module/block.js';
import { kennzahlenSeite } from '../src/module/kennzahlen-ansicht.js';
import type { KennzahlenDaten } from '../src/module/kennzahlen-lesen.js';
import { zeitraumAus } from '../src/module/kennzahlen-zeitraum.js';

const BLOCK = {
  kennung: 'kundengewinnung',
  art: 'betrieb',
  menuename: 'Kundengewinnung',
  ansicht: 'kennzahlen',
  view: 'v_modul_kundengewinnung',
  spalten: [
    { name: 'wert', label: 'Werbeausgaben', format: 'euro' },
    { name: 'leads', label: 'Leads' },
    { name: 'termine', label: 'Termine' },
    { name: 'angebote', label: 'Angebote' },
    { name: 'auftraege', label: 'Aufträge' },
    { name: 'umsatz', label: 'Umsatz', format: 'euro' },
    { name: 'versteckt', label: 'Versteckt', verborgen: true },
  ],
  trichter: ['leads', 'termine', 'angebote', 'auftraege'],
  rollen: ['betreuer'],
  eingriffe: [],
};

const LISTE = {
  kennung: 'server-zustand',
  menuename: 'Server & Dienste',
  ansicht: 'liste-detail',
  view: 'v_modul_server_zustand',
  spalten: [{ name: 'titel', label: 'Bereich' }],
  rollen: ['betreuer'],
  eingriffe: [],
};

function grund(daten: unknown): string {
  const ergebnis = modulBlockPruefen(daten);
  return ergebnis.ok ? '' : ergebnis.grund;
}

function mitTrichter(trichter: unknown): unknown {
  return { ...BLOCK, trichter };
}

describe('Modul-Block: Trichter', () => {
  it('nimmt einen Block mit Trichter an', () => {
    expect(grund(BLOCK)).toBe('');
  });

  it('liest das Beispiel aus docs/beispiele aus echtem YAML', () => {
    const ergebnis = modulBlockAusText(readFileSync('docs/beispiele/kundengewinnung.cockpit.yaml', 'utf8'));

    expect(ergebnis.ok, !ergebnis.ok ? ergebnis.grund : undefined).toBe(true);
    expect(ergebnis.ok && ergebnis.block.trichter).toEqual(['leads', 'termine', 'angebote', 'auftraege']);
  });

  it('lehnt eine unbekannte Spalte ab', () => {
    expect(grund(mitTrichter(['leads', 'gibt_es_nicht']))).toContain('trichter.1: Die Spalte „gibt_es_nicht" ist nicht in spalten deklariert.');
  });

  it('lehnt eine verborgene Spalte ab', () => {
    expect(grund(mitTrichter(['leads', 'versteckt']))).toContain('trichter.1: Die Spalte „versteckt" ist verborgen');
  });

  it('lehnt eine Euro-Spalte ab', () => {
    expect(grund(mitTrichter(['leads', 'umsatz']))).toContain('trichter.1: Die Spalte „umsatz" hat das Format „euro"');
  });

  it('lehnt eine doppelte Stufe ab', () => {
    expect(grund(mitTrichter(['leads', 'termine', 'leads']))).toContain('trichter.2: Die Spalte „leads" steht im Trichter mehrfach.');
  });

  it('lehnt weniger als 2 und mehr als 6 Stufen ab', () => {
    expect(grund(mitTrichter(['leads']))).toContain('trichter');
    expect(grund(mitTrichter([]))).toContain('trichter');
    const sieben = ['wert', 'leads', 'termine', 'angebote', 'auftraege', 'umsatz', 'versteckt'];
    expect(grund({ ...BLOCK, spalten: [...BLOCK.spalten, { name: 'x', label: 'X' }], trichter: sieben })).toContain('trichter');
  });

  it('nimmt genau 2 und genau 6 Stufen an', () => {
    expect(grund(mitTrichter(['leads', 'termine']))).toBe('');
    const spalten = ['wert', 'leads', 'termine', 'angebote', 'auftraege', 'x'].map((name) => ({ name, label: name.toUpperCase() }));
    expect(grund({ ...BLOCK, spalten, trichter: spalten.map((spalte) => spalte.name) })).toBe('');
  });

  it('lehnt trichter bei einem anderen Ansichtstyp ab', () => {
    expect(grund({ ...LISTE, trichter: ['titel', 'titel'] })).toContain('trichter: nur für den Ansichtstyp „kennzahlen" möglich.');
  });
});

function tag(datum: string, summen: Record<string, number | null>) {
  return { tag: datum, summen };
}

function seite(tage: KennzahlenDaten['tage'], filter?: { spalte: string; wert: string | null }) {
  const daten: KennzahlenDaten = { tage, vergleich: null, ungefiltert: null, aufteilungen: [] };
  const ergebnis = modulBlockPruefen(BLOCK);
  if (!ergebnis.ok) {
    throw new Error(ergebnis.grund);
  }
  return kennzahlenSeite('kundengewinnung', ergebnis.block, zeitraumAus('7', '2026-09-30'), filter, daten, []);
}

describe('Trichter auf der Kennzahlen-Seite', () => {
  it('rechnet die Übergangsquoten aus den Summen im Zeitraum', () => {
    const trichter = seite([tag('2026-09-29', { leads: 120, termine: 75, angebote: 30, auftraege: 5 }), tag('2026-09-30', { leads: 80, termine: 50, angebote: 20, auftraege: 5 })]).trichter;

    expect(trichter?.stufen.map((stufe) => [stufe.label, stufe.wert, stufe.quote?.text, stufe.quote?.bezug])).toEqual([
      ['Leads', '200', undefined, undefined],
      ['Termine', '125', '62,5 %', 'von Leads'],
      ['Angebote', '50', '40 %', 'von Termine'],
      ['Aufträge', '10', '20 %', 'von Angebote'],
    ]);
  });

  it('zeigt „–", wenn die Stufe davor 0 oder leer ist, und kappt Werte über 100 % nicht', () => {
    const stufen = seite([tag('2026-09-30', { leads: 10, termine: 0, angebote: 4, auftraege: null })]).trichter?.stufen;

    expect(stufen?.[1]?.quote?.text).toBe('0 %');
    expect(stufen?.[2]?.quote?.text).toBe('–');
    expect(stufen?.[3]?.quote?.text).toBe('0 %');
    expect(seite([tag('2026-09-30', { leads: 4, termine: 5, angebote: 0, auftraege: 0 })]).trichter?.stufen[1]?.quote?.text).toBe('125 %');
  });

  it('wirkt mit dem Filter: gerechnet wird über die gefilterten Tage', () => {
    const gefiltert = seite([tag('2026-09-30', { leads: 40, termine: 10, angebote: 5, auftraege: 1 })], { spalte: 'bereich', wert: 'Nord' });

    expect(gefiltert.filter?.text).toBe('Nord');
    expect(gefiltert.trichter?.stufen.map((stufe) => stufe.wert)).toEqual(['40', '10', '5', '1']);
    expect(gefiltert.trichter?.stufen[1]?.quote?.text).toBe('25 %');
  });

  it('hat ohne trichter im Block keinen Trichter', () => {
    const ergebnis = modulBlockPruefen({ ...BLOCK, trichter: undefined });
    const daten: KennzahlenDaten = { tage: [tag('2026-09-30', { leads: 1 })], vergleich: null, ungefiltert: null, aufteilungen: [] };

    expect(ergebnis.ok && kennzahlenSeite('kundengewinnung', ergebnis.block, zeitraumAus('7', '2026-09-30'), undefined, daten, []).trichter).toBeUndefined();
  });
});

describe('Partial Trichter', () => {
  const eta = new Eta({ views: path.join(import.meta.dirname, '..', 'views') });
  const stufen = seite([tag('2026-09-30', { leads: 200, termine: 125, angebote: 50, auftraege: 10 })]).trichter;

  it('zeigt eine geordnete Liste mit Überschrift und der Quote als Text mit Bezug', () => {
    const html = eta.render('partials/trichter', { trichter: stufen });

    expect(html).toContain('<h2 id="kennzahlen-trichter">Trichter</h2>');
    expect(html).toContain('<ol class="trichter">');
    expect(html).toContain('62,5 % von Leads');
    expect(html).toContain('20 % von Angebote');
  });

  it('maskiert alle Texte', () => {
    const html = eta.render('partials/trichter', {
      trichter: { titel: 'Trichter', stufen: [{ label: '<b>A</b>', wert: '1', quote: undefined }, { label: 'B', wert: '2', quote: { text: '<i>x</i>', bezug: 'von <b>A</b>' } }] },
    });

    expect(html).not.toContain('<b>');
    expect(html).not.toContain('<i>');
    expect(html).toContain('&lt;b&gt;A&lt;/b&gt;');
  });
});
