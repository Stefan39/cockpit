/** Der Druck des Handbuchs (COPI-262) ohne Browser: Argumente, Dateinamen, Datum und die Durchgänge für die Seitenzahlen. */
import { describe, expect, it, vi } from 'vitest';
import { argumenteLesen, pdfName, standBestimmen, standText } from '../scripts/handbuch-pdf.js';
import { inDurchgaengenDrucken, type Seitenzahlen } from '../scripts/handbuch/durchgaenge.js';

describe('Handbuch-PDF: Aufruf', () => {
  it('druckt ohne Angaben alle vier Teile nach handbuch-pdf/', () => {
    expect(argumenteLesen([])).toEqual({ teile: ['benutzer', 'admin', 'betreuer', 'entwickler'], ziel: 'handbuch-pdf' });
  });

  it('nimmt einen Teil und einen Ordner', () => {
    expect(argumenteLesen(['--teil', 'admin', '--ziel', 'ablage'])).toEqual({ teile: ['admin'], ziel: 'ablage' });
  });

  it('lehnt unbekannte Teile und Optionen ab', () => {
    expect(() => argumenteLesen(['--teil', 'gast'])).toThrow('Den Teil „gast“ gibt es nicht. Möglich sind: benutzer, admin, betreuer, entwickler.');
    expect(() => argumenteLesen(['--format', 'a5'])).toThrow();
  });

  it('nennt Teil und Version im Dateinamen', () => {
    expect(pdfName('benutzer', '2.14.0')).toBe('cockpit-handbuch-benutzer-2.14.0.pdf');
  });
});

describe('Handbuch-PDF: Stand', () => {
  it('schreibt das Datum aus', () => {
    expect(standText('2026-12-27')).toBe('27. Dezember 2026');
    expect(standText('2027-03-01')).toBe('1. März 2027');
  });

  it.each(['27.12.2026', '2026-02-30', ''])('lehnt „%s“ ab', (datum) => {
    expect(() => standText(datum)).toThrow('JJJJ-MM-TT');
  });

  it('nimmt HANDBUCH_STAND, sonst das Datum des letzten Commits', () => {
    expect(standBestimmen({ HANDBUCH_STAND: '2026-01-02' }, () => '2026-12-27')).toBe('2. Januar 2026');
    expect(standBestimmen({ HANDBUCH_STAND: '' }, () => '2026-12-27')).toBe('27. Dezember 2026');
  });

  it('sagt ohne Git, wie man das Datum setzt', () => {
    const ohneGit = (): string => {
      throw new Error('git fehlt');
    };
    expect(() => standBestimmen({}, ohneGit)).toThrow('HANDBUCH_STAND=2026-12-27');
  });
});

describe('Handbuch-PDF: Durchgänge', () => {
  /** Ein Druck, bei dem die Überschrift nacheinander auf den genannten Seiten steht. */
  const druckAuf = (...seiten: number[]) => {
    let lauf = 0;
    return vi.fn((_seitenzahlen: Seitenzahlen | undefined) => {
      const seite = seiten[lauf] ?? 0;
      lauf += 1;
      return Promise.resolve({ pdf: new Uint8Array([lauf]), seiten: new Map([['k1', seite]]) });
    });
  };

  it('druckt zweimal und gibt die gelesenen Seiten in den zweiten Durchgang', async () => {
    const drucken = druckAuf(3, 3);
    expect((await inDurchgaengenDrucken(drucken)).pdf).toEqual(new Uint8Array([2]));
    expect(drucken.mock.calls).toEqual([[undefined], [new Map([['k1', 3]])]]);
  });

  it('druckt ein drittes Mal, wenn die Zahlen das Verzeichnis verschieben', async () => {
    const drucken = druckAuf(3, 4, 4);
    expect((await inDurchgaengenDrucken(drucken)).pdf).toEqual(new Uint8Array([3]));
    expect(drucken).toHaveBeenLastCalledWith(new Map([['k1', 4]]));
  });

  it('bricht ab, wenn die Zahlen danach immer noch nicht stimmen', async () => {
    const drucken = druckAuf(3, 4, 5, 5);
    await expect(inDurchgaengenDrucken(drucken)).rejects.toThrow('auch nach 3 Durchgängen nicht');
    expect(drucken).toHaveBeenCalledTimes(3);
  });
});
