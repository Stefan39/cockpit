/**
 * Der Filter der Übersicht „Benachrichtigungen" (COPI-259) — rein, der Zeitpunkt ist ein Parameter.
 */
import { describe, expect, it } from 'vitest';
import { benachrichtigungFilterAus } from '../src/posteingang/benachrichtigungen.js';

const JETZT = new Date('2026-12-10T12:00:00.000Z');

describe('benachrichtigungFilterAus', () => {
  it('ergibt ohne Angaben einen leeren Filter', () => {
    expect(benachrichtigungFilterAus({}, JETZT)).toEqual({
      art: undefined,
      quelle: undefined,
      modul: undefined,
      von: undefined,
      bis: undefined,
      status: undefined,
    });
  });

  it('nimmt bekannte Werte an', () => {
    const filter = benachrichtigungFilterAus({ art: 'meldung', quelle: 'kern', status: 'ungelesen', modul: 'kommunikation', von: '2026-12-01', bis: '2026-12-05' }, JETZT);
    expect(filter).toMatchObject({ art: 'meldung', quelle: 'kern', status: 'ungelesen', modul: 'kommunikation' });
    expect(filter.von?.toISOString()).toBe('2026-12-01T00:00:00.000Z');
    expect(filter.bis?.toISOString()).toBe('2026-12-05T23:59:59.999Z');
  });

  it('macht aus unbekannten Werten undefined', () => {
    const filter = benachrichtigungFilterAus({ art: 'mail', quelle: 'irgendwer', status: 'alles', modul: '../x', von: 'gestern', bis: '2026-02-31' }, JETZT);
    expect(filter).toEqual({ art: undefined, quelle: undefined, modul: undefined, von: undefined, bis: undefined, status: undefined });
  });

  it('tauscht von und bis, wenn von nach bis liegt', () => {
    const filter = benachrichtigungFilterAus({ von: '2026-12-08', bis: '2026-12-02' }, JETZT);
    expect(filter.von?.toISOString()).toBe('2026-12-02T00:00:00.000Z');
    expect(filter.bis?.toISOString()).toBe('2026-12-08T23:59:59.999Z');
  });

  it('kappt ein Datum in der Zukunft auf jetzt', () => {
    const filter = benachrichtigungFilterAus({ von: '2027-01-01', bis: '2030-05-05' }, JETZT);
    expect(filter.von).toEqual(JETZT);
    expect(filter.bis).toEqual(JETZT);
  });
});
