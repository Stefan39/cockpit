/**
 * Die Rechnung der Quoten (COPI-265) und ihre Kacheln auf der Kennzahlen-Seite — reine Funktionen, ohne Datenbank.
 */
import { describe, expect, it } from 'vitest';
import type { ModulBlock } from '../src/module/block.js';
import { kennzahlenSeite } from '../src/module/kennzahlen-ansicht.js';
import type { KennzahlenDaten } from '../src/module/kennzahlen-lesen.js';
import { quoteText, quoteWert, summeUeber } from '../src/module/kennzahlen-quoten.js';
import { zeitraumAus } from '../src/module/kennzahlen-zeitraum.js';

const HEUTE = '2026-09-30';

const BLOCK = {
  kennung: 'kundengewinnung',
  menuename: 'Kundengewinnung',
  ansicht: 'kennzahlen',
  view: 'v_modul_kundengewinnung',
  spalten: [
    { name: 'wert', label: 'Werbeausgaben', format: 'euro' },
    { name: 'leads', label: 'Leads' },
    { name: 'leads_kennung', label: 'Leads mit Kennung', verborgen: true },
  ],
  quoten: [
    { name: 'kosten_lead', label: 'Kosten pro Lead', zaehler: 'wert', nenner: 'leads_kennung', format: 'euro' },
    { name: 'anteil', label: 'Kennungsquote', zaehler: 'leads_kennung', nenner: 'leads', format: 'prozent' },
    { name: 'je_lead', label: 'Ausgaben je Lead', zaehler: 'wert', nenner: 'leads', format: 'zahl' },
  ],
  rollen: ['betreuer'],
  eingriffe: [],
} satisfies ModulBlock;

function tag(datum: string, wert: number | null, leadsKennung: number | null, leads = 1) {
  return { tag: datum, summen: { wert, leads, leads_kennung: leadsKennung } };
}

function daten(aenderung: Partial<KennzahlenDaten>): KennzahlenDaten {
  return { tage: [], vergleich: null, ungefiltert: null, aufteilungen: [], ...aenderung };
}

function seite(aenderung: Partial<KennzahlenDaten>, block: ModulBlock = BLOCK) {
  return kennzahlenSeite('kundengewinnung', block, zeitraumAus('7', HEUTE), undefined, daten(aenderung), []);
}

function kachel(aenderung: Partial<KennzahlenDaten>, label: string) {
  return seite(aenderung).kennzahlen.find((eintrag) => eintrag.label === label);
}

describe('quoteWert', () => {
  const quote = { zaehler: 'wert', nenner: 'leads' };

  it('teilt die Summe des Zählers durch die Summe des Nenners', () => {
    expect(quoteWert(quote, { wert: 200, leads: 10 })).toBe(20);
  });

  it.each([0, null, undefined])('ergibt ohne Wert bei Nenner %s', (nenner) => {
    expect(quoteWert(quote, { wert: 200, leads: nenner })).toBeNull();
  });

  it('zählt einen leeren Zähler als 0', () => {
    expect(quoteWert(quote, { wert: null, leads: 4 })).toBe(0);
    expect(quoteWert(quote, { leads: 4 })).toBe(0);
  });
});

describe('quoteText', () => {
  it('zeigt euro wie die übrigen Beträge', () => {
    expect(quoteText(42.1, 'euro')).toBe('42,10 €');
  });

  it('zeigt zahl mit höchstens einer Nachkommastelle', () => {
    expect(quoteText(5.769, 'zahl')).toBe('5,8');
    expect(quoteText(5, 'zahl')).toBe('5');
    expect(quoteText(1234.56, 'zahl')).toBe('1.234,6');
  });

  it('zeigt prozent als Quotient mal 100 mit „ %"', () => {
    expect(quoteText(0.125, 'prozent')).toBe('12,5 %');
    expect(quoteText(0.5, 'prozent')).toBe('50 %');
    expect(quoteText(1.2346, 'prozent')).toBe('123,5 %');
  });

  it.each(['euro', 'zahl', 'prozent'] as const)('zeigt ohne Wert „–" (%s)', (format) => {
    expect(quoteText(null, format)).toBe('–');
  });
});

describe('summeUeber', () => {
  it('zählt leere Tage und fehlende Spalten als 0', () => {
    expect(summeUeber([tag('2026-09-29', 5, null), tag('2026-09-30', null, 2)], 'wert')).toBe(5);
    expect(summeUeber([tag('2026-09-29', 5, null)], 'unbekannt')).toBe(0);
  });
});

describe('Quoten auf der Kennzahlen-Seite', () => {
  it('zeigt die Spalten, „Je Tag" und dann die Quoten in deklarierter Reihenfolge — ohne die verborgene Spalte', () => {
    const labels = seite({ tage: [tag('2026-09-29', 100, 1), tag('2026-09-30', 100, 9)] }).kennzahlen.map((eintrag) => eintrag.label);

    expect(labels).toEqual(['Werbeausgaben', 'Leads', 'Je Tag', 'Kosten pro Lead', 'Kennungsquote', 'Ausgaben je Lead']);
  });

  it('rechnet aus den Summen, nicht aus dem Mittel der Tagesquoten (100 € bei 1 Lead, 100 € bei 9 Leads)', () => {
    const tage = [tag('2026-09-29', 100, 1), tag('2026-09-30', 100, 9)];

    // Tagesquoten 100 € und 11,11 € (Mittel 55,56 €); aus den Summen 200 € / 10 Leads.
    expect(kachel({ tage }, 'Kosten pro Lead')?.wert).toBe('20,00 €');
  });

  it('zeigt „–" bei Nenner 0 und bei leerem Nenner, ohne Zusatz', () => {
    const nullen = { tage: [tag('2026-09-30', 100, 0)], vergleichSummen: { wert: 50, leads: 1, leads_kennung: 5 } };
    const leer = { tage: [tag('2026-09-30', 100, null)] };

    expect(kachel(nullen, 'Kosten pro Lead')).toMatchObject({ wert: '–', zusatz: 'Zeitraum davor: 10,00 €' });
    expect(kachel(leer, 'Kosten pro Lead')).toMatchObject({ wert: '–', zusatz: undefined });
  });

  it('zeigt ohne Tage in der Quote „–"', () => {
    expect(kachel({}, 'Kosten pro Lead')?.wert).toBe('–');
  });

  it('zeigt alle drei Formate', () => {
    const tage = [tag('2026-09-29', 100, 1, 4), tag('2026-09-30', 100, 3, 3)];

    expect(kachel({ tage }, 'Kosten pro Lead')?.wert).toBe('50,00 €');
    expect(kachel({ tage }, 'Kennungsquote')?.wert).toBe('57,1 %');
    expect(kachel({ tage }, 'Ausgaben je Lead')?.wert).toBe('28,6');
  });

  it('nennt im Zusatz die Vorperiode mit demselben Text wie der Hauptwert', () => {
    const tage = [tag('2026-09-30', 100, 5)];
    const vergleichSummen = { wert: 84.2, leads: 3, leads_kennung: 2 };

    const ergebnis = seite({ tage, vergleich: 84.2, vergleichSummen });

    expect(ergebnis.kennzahlen[0]?.zusatz).toBe('Zeitraum davor: 84,20 €');
    expect(ergebnis.kennzahlen.find((eintrag) => eintrag.label === 'Kosten pro Lead')).toMatchObject({ wert: '20,00 €', zusatz: 'Zeitraum davor: 42,10 €' });
  });

  it('lässt den Zusatz weg, wenn die Vorperiode „–" ergibt oder fehlt', () => {
    const tage = [tag('2026-09-30', 100, 5)];

    expect(kachel({ tage, vergleichSummen: { wert: 10, leads: 1, leads_kennung: 0 } }, 'Kosten pro Lead')?.zusatz).toBeUndefined();
    expect(kachel({ tage, vergleichSummen: { wert: null, leads: null, leads_kennung: null } }, 'Kosten pro Lead')?.zusatz).toBeUndefined();
    expect(kachel({ tage }, 'Kosten pro Lead')?.zusatz).toBeUndefined();
  });

  it('zeigt ohne quoten und ohne verborgen genau die bisherigen Kacheln', () => {
    const einfach: ModulBlock = { ...BLOCK, spalten: [{ name: 'wert', label: 'Werbeausgaben', format: 'euro' }, { name: 'leads', label: 'Leads' }], quoten: undefined };

    const labels = seite({ tage: [tag('2026-09-29', 1, 1), tag('2026-09-30', 1, 1)] }, einfach).kennzahlen.map((eintrag) => eintrag.label);

    expect(labels).toEqual(['Werbeausgaben', 'Leads', 'Je Tag']);
  });
});
