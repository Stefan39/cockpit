import { describe, expect, it } from 'vitest';
import { tagesendeLesen } from '../src/auth/betreuer-personen-ansicht.js';
import { betreuerNeuMailBauen } from '../src/mail/betreuer-neu-mail.js';

const JETZT = new Date('2026-12-16T10:00:00Z');

describe('betreuerNeuMailBauen', () => {
  it('nennt den Namen und den Ablauf, siezt, und enthält weder Link noch Adresse', () => {
    const mail = betreuerNeuMailBauen({ name: 'Wim Weber', gueltigBis: tagesendeLesen('2027-01-31') }, JETZT);

    expect(mail.betreff).toBe('Neue Person in der Betreuung');
    expect(mail.text).toContain('„Wim Weber“');
    expect(mail.text).toContain('bis zum 31.01.2027');
    expect(mail.text).toContain('Sie');
    expect(mail.text + mail.html).not.toContain('http');
  });

  it('sagt „unbefristet" ohne Ablauf', () => {
    expect(betreuerNeuMailBauen({ name: 'Wim', gueltigBis: undefined }, JETZT).text).toContain('unbefristet');
  });

  it('maskiert einen Namen mit HTML im HTML-Teil', () => {
    const mail = betreuerNeuMailBauen({ name: '<b>x</b>', gueltigBis: undefined }, JETZT);

    expect(mail.html).not.toContain('<b>x</b>');
    expect(mail.html).toContain('&lt;b&gt;');
  });
});
