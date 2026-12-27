import { describe, expect, it } from 'vitest';
import { RECHTE, rechteBerechnen } from '../src/auth/berechtigung.js';
import { VERTRETUNG_HOECHSTENS_TAGE, VERTRETUNG_RECHTE, hoechsterTag } from '../src/auth/admin-vertretung.js';
import { VERTRETUNG_HINWEISE, vertretungAnsicht } from '../src/auth/admin-vertretung-ansicht.js';
import { tagesendeLesen } from '../src/auth/betreuer-personen-ansicht.js';
import type { BetreuerPerson } from '../src/auth/betreuer-personen.js';
import { vertretungMailBauen } from '../src/mail/admin-vertretung-mail.js';
import { navigationFuerZugang } from '../src/server/navigation.js';

const JETZT = new Date('2026-12-16T10:00:00Z');

describe('VERTRETUNG_RECHTE', () => {
  it('sind die Rechte des Betriebs-Admins ohne betreuer_zugriff_freigeben', () => {
    const admin = rechteBerechnen({ rolle: 'betriebs_admin', zweiterFaktorAktiv: true, betreiberInstanz: false });

    expect(new Set(VERTRETUNG_RECHTE)).toEqual(new Set([...admin].filter((recht) => recht !== 'betreuer_zugriff_freigeben')));
    expect(VERTRETUNG_RECHTE).toContain('benutzer_sehen');
    expect(VERTRETUNG_RECHTE).not.toContain('betreuer_zugriff_freigeben');
  });

  it('geben einem Betreuer eines Kunden, was ihm sonst fehlt, ausser der Freigabe der Fachdaten', () => {
    const betreuer = rechteBerechnen({ rolle: 'betreuer', zweiterFaktorAktiv: true, betreiberInstanz: false });
    const dazu = VERTRETUNG_RECHTE.filter((recht) => !betreuer.has(recht));

    expect(dazu).toEqual(expect.arrayContaining(['benutzer_sehen', 'benutzer_bearbeiten']));
    expect(RECHTE).toContain('betreuer_zugriff_freigeben');
    expect([...betreuer, ...VERTRETUNG_RECHTE]).not.toContain('betreuer_zugriff_freigeben');
  });

  it('gelten höchstens 30 Tage', () => {
    expect(VERTRETUNG_HOECHSTENS_TAGE).toBe(30);
  });
});

describe('hoechsterTag', () => {
  it('ist der letzte Tag, dessen Ende noch innerhalb von 30 Tagen liegt', () => {
    expect(hoechsterTag(JETZT)).toBe('2027-01-14');
    const tagesende = tagesendeLesen(hoechsterTag(JETZT));
    expect(tagesende?.getTime()).toBeLessThanOrEqual(JETZT.getTime() + 30 * 24 * 3600 * 1000);
    expect(tagesendeLesen('2027-01-15')?.getTime()).toBeGreaterThan(JETZT.getTime() + 30 * 24 * 3600 * 1000);
  });
});

describe('vertretungMailBauen', () => {
  const bis = tagesendeLesen('2027-01-10');

  it('meldet der vertretenden Person die Frist und siezt, ohne Link', () => {
    const mail = vertretungMailBauen({ art: 'erteilt', an: 'person', name: 'Wim Weber', bis }, JETZT);

    expect(mail.betreff).toBe('Vertretung des Betriebs-Admins erteilt');
    expect(mail.text).toContain('bis zum 10.01.2027');
    expect(mail.text).toContain('Sie');
    expect(mail.text + mail.html).not.toContain('http');
  });

  it('nennt den Betriebs-Admins den Namen der Person und was sie nicht darf', () => {
    const mail = vertretungMailBauen({ art: 'erteilt', an: 'admins', name: 'Wim Weber', bis }, JETZT);

    expect(mail.text).toContain('„Wim Weber“');
    expect(mail.text).toContain('Fachdaten');
  });

  it('meldet das vorzeitige Ende beiden Seiten', () => {
    const mail = vertretungMailBauen({ art: 'beendet', an: 'person', name: 'Wim Weber', bis }, JETZT);

    expect(mail.betreff).toBe('Vertretung des Betriebs-Admins beendet');
    expect(mail.text).toContain('beendet');
  });

  it('maskiert einen Namen mit HTML', () => {
    const mail = vertretungMailBauen({ art: 'erteilt', an: 'admins', name: '<b>x</b>', bis }, JETZT);

    expect(mail.html).not.toContain('<b>x</b>');
  });
});

describe('vertretungAnsicht', () => {
  const person = (benutzerId: string, name: string, extra: Partial<BetreuerPerson> = {}): BetreuerPerson => ({
    benutzerId,
    name,
    email: `${benutzerId}@example.org`,
    art: 'weitere',
    gueltigBis: undefined,
    gesperrtAm: undefined,
    angelegtAm: JETZT,
    ...extra,
  });
  const personen = [person('h', 'Hanna', { art: 'haupt' }), person('w', 'Wim'), person('g', 'Gerda', { gesperrtAm: JETZT }), person('a', 'Alt', { gueltigBis: new Date('2026-12-01T00:00:00Z') })];

  it('bietet nur Personen mit Zugang an, nicht sich selbst und nicht, wer schon vertritt', () => {
    const ansicht = vertretungAnsicht(personen, [{ id: 3, an: 'w', bis: tagesendeLesen('2027-01-05') ?? JETZT }], { jetzt: JETZT, selbst: 'h', hinweis: undefined });

    expect(ansicht.kandidaten).toEqual([]);
    expect(ansicht.aktive).toEqual([{ id: 3, name: 'Wim', gilt: 'bis 05.01.2027' }]);
    // The hint of the date field is visible text, so it reads like every other date (COPI-280).
    expect(ansicht.hoechsterTag).toBe('14.01.2027');
  });

  it('nennt die wählbaren Personen und kennt nur feste Hinweise', () => {
    const ansicht = vertretungAnsicht(personen, [], { jetzt: JETZT, selbst: 'x', hinweis: VERTRETUNG_HINWEISE.erteilt });

    expect(ansicht.kandidaten.map((kandidat) => kandidat.wert)).toEqual(['h', 'w']);
    expect(ansicht.hinweis?.art).toBe('ok');
    expect(Object.keys(VERTRETUNG_HINWEISE)).toEqual(expect.arrayContaining(['zu-lang', 'schon-aktiv', 'kein-betreuer']));
  });
});

describe('Kopfzeilenhinweis', () => {
  it('nennt den letzten Tag der Vertretung, nur für den, der vertritt', () => {
    const basis = { angemeldet: true, rolle: 'betreuer', zweiterFaktorAktiv: true, benutzerId: 'b' } as const;

    expect(navigationFuerZugang('dashboard', { ...basis, vertretungBis: tagesendeLesen('2027-01-10') ?? JETZT }).vertretungHinweis).toBe('Vertretung bis 10.01.2027');
    expect(navigationFuerZugang('dashboard', basis).vertretungHinweis).toBeUndefined();
  });
});
