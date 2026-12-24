/** `quelleLesen` (COPI-261): nur öffentliche GitHub-Repos in zwei Schreibweisen, alles andere wird abgelehnt. */
import { describe, expect, it } from 'vitest';
import { quelleLesen } from '../src/installer/quelle.js';

describe('quelleLesen', () => {
  it.each([
    'git+https://github.com/Stefan39/cockpit-modul-tickets.git',
    'https://github.com/Stefan39/cockpit-modul-tickets',
    'https://github.com/Stefan39/cockpit-modul-tickets.git',
    '  https://github.com/Stefan39/cockpit-modul-tickets ',
  ])('liest %s', (text) => {
    expect(quelleLesen(text)).toEqual({ ok: true, besitzer: 'Stefan39', repo: 'cockpit-modul-tickets', fremd: false });
  });

  it('nur Stefan39 ist eigen, ohne Rücksicht auf Groß- und Kleinschreibung', () => {
    expect(quelleLesen('https://github.com/stefan39/x')).toMatchObject({ ok: true, fremd: false });
    expect(quelleLesen('https://github.com/Stefan390/x')).toMatchObject({ ok: true, fremd: true });
    expect(quelleLesen('https://github.com/andere/Stefan39')).toMatchObject({ ok: true, fremd: true });
  });

  it.each([
    '',
    'Stefan39/x',
    'http://github.com/o/r',
    'git://github.com/o/r.git',
    'ssh://git@github.com/o/r.git',
    'git+ssh://github.com/o/r.git',
    'https://gitlab.com/o/r',
    'https://github.com.evil.example/o/r',
    'https://evil.example/github.com/o/r',
    'https://www.github.com/o/r',
    'https://github.com:443/o/r',
    'https://github.com:8443/o/r',
    'https://user@github.com/o/r',
    'https://user:geheim@github.com/o/r',
    'https://github.com/o/r?ref=main',
    'https://github.com/o/r#v1',
    'https://github.com/o/r/',
    'https://github.com/o/r/tree/main',
    'https://github.com/o',
    'https://github.com/o/..',
    'https://github.com/../r',
    'https://github.com/o/.',
    'https://github.com/o/.git',
    'https://github.com/o/%2e%2e',
    'https://github.com/o/r\\x',
    'https://github.com/o/r\nhttps://github.com/a/b',
  ])('lehnt „%s“ ab', (text) => {
    const ergebnis = quelleLesen(text);
    expect(ergebnis.ok).toBe(false);
    expect(ergebnis).toHaveProperty('grund', expect.stringContaining('github.com'));
  });
});
