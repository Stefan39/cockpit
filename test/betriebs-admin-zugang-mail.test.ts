import { describe, expect, it } from 'vitest';
import { betriebsAdminZugangMailBauen } from '../src/mail/betriebs-admin-zugang-mail.js';

describe('betriebsAdminZugangMailBauen', () => {
  const mail = betriebsAdminZugangMailBauen({ name: 'Lena <b>' }, new Date('2026-12-16T08:30:00.000Z'));

  it('nennt das Konto und siezt, ohne Link', () => {
    expect(mail.betreff).toBe('Zugang eines Betriebs-Admins wurde wiederhergestellt');
    expect(mail.text).toContain('„Lena <b>“');
    expect(mail.text).toContain('Haben Sie das nicht erwartet');
    expect(mail.text).not.toContain('http');
  });

  it('nennt nicht, wer zurückgesetzt hat: das kann auch am Server geschehen sein (COPI-279)', () => {
    expect(mail.text).toContain('wurde der zweite Faktor des Betriebs-Admin-Kontos „Lena <b>“ zurückgesetzt.');
    expect(mail.text).not.toContain('die Betreuung hat');
  });

  it('maskiert den Namen im HTML-Teil', () => {
    expect(mail.html).toContain('Lena &lt;b&gt;');
    expect(mail.html).not.toContain('<b>');
  });
});
