import { describe, expect, it } from 'vitest';
import { festerHinweis, personenZeilen, SPERREN_HINWEISE, tagesendeLesen } from '../src/auth/betreuer-personen-ansicht.js';
import type { BetreuerPerson } from '../src/auth/betreuer-personen.js';

const JETZT = new Date('2026-12-16T10:00:00Z');

function person(daten: Partial<BetreuerPerson> & Pick<BetreuerPerson, 'benutzerId' | 'art'>): BetreuerPerson {
  return { name: daten.benutzerId, email: `${daten.benutzerId}@example.org`, gueltigBis: undefined, gesperrtAm: undefined, angelegtAm: JETZT, ...daten };
}

describe('tagesendeLesen', () => {
  it.each([
    ['2026-12-31', '2026-12-31T23:00:00.000Z'],
    ['2026-07-01', '2026-07-01T22:00:00.000Z'],
    ['2026-03-28', '2026-03-28T23:00:00.000Z'],
    ['2026-03-29', '2026-03-29T22:00:00.000Z'],
    ['2026-10-25', '2026-10-25T23:00:00.000Z'],
  ])('liest %s als Ende dieses Tages in der Zeit des Betriebs (%s)', (eingabe, erwartet) => {
    expect(tagesendeLesen(eingabe)?.toISOString()).toBe(erwartet);
  });

  it.each(['', 'morgen', '2026-13-01', '2026-02-30', '31.12.2026', '2026-12-31T10:00', 42, undefined])('lehnt %j ab', (eingabe) => {
    expect(tagesendeLesen(eingabe)).toBeUndefined();
  });
});

describe('personenZeilen', () => {
  const zeilen = personenZeilen(
    [
      person({ benutzerId: 'haupt', art: 'haupt', gueltigBis: new Date('2020-01-01T00:00:00Z') }),
      person({ benutzerId: 'a', art: 'weitere', gueltigBis: new Date('2026-12-31T23:00:00Z') }),
      person({ benutzerId: 'b', art: 'weitere' }),
      person({ benutzerId: 'c', art: 'weitere', gueltigBis: new Date('2026-12-01T23:00:00Z') }),
      person({ benutzerId: 'd', art: 'weitere', gesperrtAm: JETZT }),
    ],
    JETZT,
    'haupt',
  );

  it('zeigt den Hauptbetreuer ohne Ablauf und nie sperrbar, auch mit altem Wert in der Zeile', () => {
    expect(zeilen[0]).toMatchObject({ art: 'Hauptbetreuer', gilt: '', selbst: true, sperrbar: false, stand: { text: 'aktiv', farbe: 'gruen' } });
  });

  it('nennt den letzten Tag des Zugangs und „unbefristet"', () => {
    expect(zeilen[1]).toMatchObject({ gilt: 'bis 31.12.2026', sperrbar: true, stand: { text: 'aktiv' } });
    expect(zeilen[2]?.gilt).toBe('unbefristet');
  });

  it('zeigt abgelaufene und gesperrte Personen, nur die gesperrte ist nicht mehr sperrbar', () => {
    expect(zeilen[3]).toMatchObject({ stand: { text: 'abgelaufen', farbe: 'gelb' }, sperrbar: true });
    expect(zeilen[4]).toMatchObject({ stand: { text: 'gesperrt', farbe: 'rot' }, sperrbar: false });
  });

  it('bietet das Sperren der eigenen Zeile nie an', () => {
    expect(personenZeilen([person({ benutzerId: 'ich', art: 'weitere' })], JETZT, 'ich')[0]?.sperrbar).toBe(false);
  });
});

describe('festerHinweis', () => {
  it('liefert nur Texte aus der Tabelle, nie den Wert aus der Adresse', () => {
    expect(festerHinweis(SPERREN_HINWEISE, 'gesperrt')?.art).toBe('ok');
    expect(festerHinweis(SPERREN_HINWEISE, '<script>')).toBeUndefined();
    expect(festerHinweis(SPERREN_HINWEISE, 'constructor')).toBeUndefined();
    expect(festerHinweis(SPERREN_HINWEISE, ['gesperrt'])).toBeUndefined();
  });
});
