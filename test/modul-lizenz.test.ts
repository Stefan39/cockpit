/**
 * Die Rechnung zu Kauf und Miete (COPI-261, `src/module/lizenz.ts`): Grenztage in Kalendertagen für Berlin, ohne Uhr und Datenbank.
 */
import { describe, expect, it } from 'vitest';
import { datumText } from '../src/chat/ansicht.js';
import { lizenzStand, lizenzText, vorrang, type ModulLizenz } from '../src/module/lizenz.js';

/** 12 Uhr UTC ist in Berlin immer derselbe Tag. */
const am = (tag: string, uhrzeit = '12:00:00Z'): Date => new Date(`${tag}T${uhrzeit}`);
const plus = (tag: string, tage: number): string => new Date(am(tag).getTime() + tage * 86_400_000).toISOString().slice(0, 10);

const miete = (zusatz: Partial<ModulLizenz> = {}): ModulLizenz => ({ art: 'miete', bis: undefined, gelesenAm: am('2027-03-01'), installiertAm: am('2027-01-01'), quelleGelesenAm: undefined, ...zusatz });

/** Art und, falls vorhanden, Grund am Tag `tag`. */
const stand = (lizenz: ModulLizenz, tag: string): string => {
  const gelesen = lizenzStand(lizenz, am(tag));
  return gelesen.art === 'ruht' ? `ruht:${gelesen.grund}` : gelesen.art;
};

describe('lizenzStand: gekündigte Miete', () => {
  const gekuendigt = miete({ bis: '2027-03-31', gelesenAm: am('2027-03-31') });

  it.each([
    ['letzter bezahlter Tag', 0, 'endet'],
    ['erster Tag der Nachfrist', 1, 'endet'],
    ['14. Tag', 14, 'endet'],
    ['15. Tag', 15, 'ruht:beendet'],
  ])('%s', (_name, tage, erwartet) => {
    expect(stand({ ...gekuendigt, gelesenAm: am(plus('2027-03-31', tage)) }, plus('2027-03-31', tage))).toBe(erwartet);
  });

  it('nennt den letzten bezahlten Tag und den Tag, ab dem das Modul ruht', () => {
    const gelesen = lizenzStand(gekuendigt, am('2027-04-01'));
    expect(gelesen.art === 'endet' ? [datumText(gelesen.bis), datumText(gelesen.ruhtAb)] : gelesen).toEqual(['31.03.2027', '15.04.2027']);
  });

  it('wechselt um Mitternacht in Berlin, auch in der Sommerzeit und über ihre Umstellung', () => {
    // 15.04. 00:00 in Berlin ist 14.04. 22:00 UTC.
    expect(lizenzStand(gekuendigt, am('2027-04-14', '21:59:59Z')).art).toBe('endet');
    expect(lizenzStand(gekuendigt, am('2027-04-14', '22:00:00Z')).art).toBe('ruht');
    // Die Uhr springt am 28.03.2027: vorher ist Mitternacht 23:00 UTC, danach 22:00 UTC.
    const ueber = miete({ bis: '2027-03-13', gelesenAm: am('2027-03-20') });
    expect(lizenzStand(ueber, am('2027-03-27', '22:59:59Z')).art).toBe('endet');
    expect(lizenzStand(ueber, am('2027-03-27', '23:00:00Z')).art).toBe('ruht');
  });
});

describe('lizenzStand: ohne gelungenes Lesen', () => {
  it.each([
    [29, 'laeuft'],
    [30, 'keine-verbindung'],
    [60, 'keine-verbindung'],
    [61, 'ruht:keine-verbindung'],
  ])('am %i. Tag', (tage, erwartet) => {
    expect(stand(miete(), plus('2027-03-01', tage))).toBe(erwartet);
  });

  it('nennt, seit wann nicht gelesen wurde und ab wann das Modul ruht', () => {
    const gelesen = lizenzStand(miete(), am('2027-04-10'));
    expect(gelesen.art === 'keine-verbindung' ? [datumText(gelesen.seit), datumText(gelesen.ruhtAb)] : gelesen).toEqual(['01.03.2027', '01.05.2027']);
  });

  it('zählt ohne Zeile der Lizenz ab der Installation', () => {
    const fehlt = miete({ gelesenAm: undefined, installiertAm: am('2027-03-01') });
    expect(stand(fehlt, plus('2027-03-01', 60))).toBe('keine-verbindung');
    expect(stand(fehlt, plus('2027-03-01', 61))).toBe('ruht:keine-verbindung');
  });

  it('nimmt ein Datum in der Zukunft als nie gelesen', () => {
    const zukunft = miete({ gelesenAm: am('2028-01-01'), installiertAm: am('2027-01-01') });
    expect(stand(zukunft, '2027-03-10')).toBe('ruht:keine-verbindung');
  });

  it('verzeiht eine Uhr, die ein wenig nachgeht', () => {
    const eben = miete({ gelesenAm: am('2027-05-01', '12:01:00Z'), installiertAm: am('2027-01-01') });
    expect(stand(eben, '2027-05-01')).toBe('laeuft');
  });
});

describe('lizenzStand: zwei Gründe', () => {
  it.each([
    // Gekündigt zum 31.03. (ruht ab 15.04.), gelesen zuletzt am 01.01. (ruht ab 03.03.).
    ['die Verbindung früher', miete({ bis: '2027-03-31', gelesenAm: am('2027-01-01') }), '2027-02-15', 'keine-verbindung', 'ruht:keine-verbindung', '2027-03-03'],
    ['das Mietende früher', miete({ bis: '2027-01-31', gelesenAm: am('2027-01-01') }), '2027-02-10', 'endet', 'ruht:beendet', '2027-02-15'],
  ])('der mit dem früheren Ruhen gilt: %s', (_name, lizenz, vorher, davor, danach, ab) => {
    expect(stand(lizenz, vorher)).toBe(davor);
    expect(stand(lizenz, plus(ab, -1))).toBe(davor);
    expect(stand(lizenz, ab)).toBe(danach);
    expect(stand(lizenz, '2027-12-01')).toBe(danach);
  });
});

describe('lizenzStand: Kauf', () => {
  it.each([miete({ art: 'kauf' }), miete({ art: 'kauf', gelesenAm: undefined })])('ruht nie', (lizenz) => {
    expect(stand(lizenz, '2031-01-01')).toBe('laeuft');
  });
});

describe('Vorrang für das Lesen nach einem Rückspielen', () => {
  const start = am('2027-05-01');
  const minuten = (anzahl: number): Date => new Date(start.getTime() + anzahl * 60_000);

  it.each([
    ['nie gelungen gelesen', undefined, 59, true],
    ['alter Erfolg, in der ersten Stunde', am('2027-03-01'), 59, true],
    ['alter Erfolg, nach der Stunde', am('2027-03-01'), 60, false],
    // Ob der Installer es seither schon versucht hat, zählt nicht: nur ein Erfolg beendet den Vorrang.
    ['Erfolg kurz vor dem Start', minuten(-5 * 60), 10, false],
    ['Erfolg seit dem Start', minuten(1), 10, false],
    ['Erfolg in der Zukunft (die Uhr ging vor)', minuten(24 * 60), 10, true],
  ])('%s', (_name, quelleGelesenAm, nach, erwartet) => {
    expect(vorrang(miete({ quelleGelesenAm }), minuten(nach), start)).toBe(erwartet);
  });
});

describe('lizenzText', () => {
  const text = (lizenz: ModulLizenz, tag: string): string => lizenzText(lizenz, 'Beispiel', am(tag));

  it.each([
    [miete({ art: 'kauf' }), '2027-05-01', 'Gekauft.'],
    [miete(), '2027-03-02', 'Gemietet.'],
    [miete({ bis: '2027-03-31' }), '2027-03-31', 'Miete endet am 31.03.2027.'],
    [miete({ bis: '2027-03-31' }), '2027-04-01', 'Miete endete am 31.03.2027. Ab dem 15.04.2027 ruht das Modul.'],
    [miete(), '2027-03-31', 'Die Lizenz konnte seit dem 01.03.2027 nicht geprüft werden. Ab dem 01.05.2027 ruht das Modul.'],
    [miete({ bis: '2027-03-31' }), '2027-04-15', 'Die Mietzeit dieses Moduls ist am 31.03.2027 abgelaufen. Ihre Daten bleiben erhalten und lesbar. Zum Verlängern wenden Sie sich an Beispiel.'],
    [miete(), '2027-05-01', 'Die Lizenz konnte seit dem 01.03.2027 nicht geprüft werden. Deshalb ruht das Modul. Ihre Daten bleiben erhalten und lesbar.'],
  ])('%#', (lizenz, tag, erwartet) => {
    expect(text(lizenz, tag)).toBe(erwartet);
  });
});
