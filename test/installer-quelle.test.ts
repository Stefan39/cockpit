/** `quelleLesen` (COPI-261): nur öffentliche GitHub-Repos in zwei Schreibweisen, alles andere wird abgelehnt. */
import { describe, expect, it } from 'vitest';
import { istQuelle, privaterHostAus, quelleLesen } from '../src/installer/quelle.js';

describe('quelleLesen', () => {
  it.each([
    'git+https://github.com/Stefan39/cockpit-modul-tickets.git',
    'https://github.com/Stefan39/cockpit-modul-tickets',
    'https://github.com/Stefan39/cockpit-modul-tickets.git',
    '  https://github.com/Stefan39/cockpit-modul-tickets ',
  ])('liest %s', (text) => {
    expect(quelleLesen(text)).toEqual({ ok: true, art: 'github', host: 'github.com', besitzer: 'Stefan39', repo: 'cockpit-modul-tickets', fremd: false });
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

const PRIVAT = 'module.example.com';

describe('quelleLesen mit privater Quelle', () => {
  it.each([
    'https://module.example.com/herausgeber/modul',
    'git+https://module.example.com/herausgeber/modul.git',
    ' https://Module.Example.com/herausgeber/modul ',
  ])('liest %s, nie als fremd', (text) => {
    expect(quelleLesen(text, PRIVAT)).toEqual({ ok: true, art: 'privat', host: PRIVAT, besitzer: 'herausgeber', repo: 'modul', fremd: false });
  });

  it('liest GitHub wie ohne private Quelle', () => {
    expect(quelleLesen('https://github.com/andere/modul', PRIVAT)).toEqual(quelleLesen('https://github.com/andere/modul'));
  });

  it.each([
    'http://module.example.com/o/r',
    'https://module.example.com:443/o/r',
    'https://module.example.com:8443/o/r',
    'https://user@module.example.com/o/r',
    'https://sub.module.example.com/o/r',
    'https://module.example.com.evil.example/o/r',
    'https://evil.example/module.example.com/o/r',
    'https://module.example.com/o',
    'https://module.example.com/o/r/',
    'https://module.example.com/o/r/tree/main',
    'https://module.example.com/o/..',
    'https://module.example.com/../r',
    'https://module.example.com/o/r?ref=main',
    `https://module.example.com/o/${'r'.repeat(105)}`,
  ])('lehnt „%s“ ab und nennt beide Wege', (text) => {
    expect(quelleLesen(text, PRIVAT)).toEqual({
      ok: false,
      grund: 'Die Quelle muss ein öffentliches Repo auf github.com oder ein Repo auf module.example.com sein: https://github.com/<besitzer>/<repo> oder https://module.example.com/<besitzer>/<repo>.',
    });
  });

  it('kennt ohne private Quelle keinen anderen Server', () => {
    expect(quelleLesen('https://module.example.com/herausgeber/modul')).toEqual({
      ok: false,
      grund: 'Die Quelle muss ein öffentliches Repo auf github.com sein: https://github.com/<besitzer>/<repo>.',
    });
  });

  it('unterscheidet dasselbe Repo auf zwei Servern', () => {
    const privat = { art: 'privat', host: PRIVAT, besitzer: 'o', repo: 'r' } as const;
    const github = { art: 'github', host: 'github.com', besitzer: 'o', repo: 'r' } as const;
    expect(istQuelle('https://module.example.com/O/R', privat)).toBe(true);
    expect(istQuelle('https://github.com/o/r', privat)).toBe(false);
    expect(istQuelle('https://module.example.com/o/r', github)).toBe(false);
  });
});

describe('COCKPIT_PRIVATE_QUELLE', () => {
  it.each([
    ['https://module.example.com', PRIVAT],
    [' https://Module.Example.com/ ', PRIVAT],
  ])('liest %j', (roh, host) => {
    expect(privaterHostAus(roh)).toBe(host);
  });

  it.each([undefined, '', '  '])('ist ohne Wert keine (%j)', (roh) => {
    expect(privaterHostAus(roh)).toBeUndefined();
  });

  it.each([
    'module.example.com',
    'http://module.example.com',
    'https://module.example.com/forgejo',
    'https://module.example.com:443',
    'https://module.example.com:3000',
    'https://name:geheim@module.example.com',
    'https://module.example.com?x=1',
    'https://module.example.com#x',
    'https://module.example.com.',
    'https://localhost',
    'https://github.com',
    'https://api.github.com',
    'https://codeload.GitHub.com',
  ])('lehnt „%s“ ab, ohne den Wert zu nennen', (roh) => {
    expect(() => privaterHostAus(roh)).toThrow(new Error('COCKPIT_PRIVATE_QUELLE ist ungültig: erwartet https://<server> ohne Pfad, Port und Zugangsdaten, nicht github.com.'));
  });
});
