/** Module mit Code (COPI-261, Etappe 4c): Manifest, Erlaubnis und Dateien im Paket. Ohne Netz und ohne Datenbank. */
import { describe, expect, it } from 'vitest';
import { codeErlaubt, fremderCodeAus } from '../src/module/code/signatur.js';
import { paketPruefen, type PruefUmgebung } from '../src/installer/paket.js';
import { manifestPruefen } from '../src/module/manifest/schema.js';
import { loadEnv } from '../src/server/env.js';
import { KENNUNG } from './installer-hilfen.js';
import { CODE, codePaket, schluesselPaar, unterschreiben } from './modul-code-hilfen.js';

const MINIMAL = {
  manifest: 1,
  kennung: 'beispiel',
  name: 'Beispiel',
  version: '1.0.0',
  lizenz: 'Apache-2.0',
  herausgeber: 'Beispiel',
  kern: '>=2.0.0',
  gruppe: { kennung: 'module', name: 'Module' },
  menue: [],
  widgets: [],
  einstellungen: [],
  rechte: [],
  agenten: [],
  ereignisse: [],
};

function grundVon(code: unknown): string {
  const ergebnis = manifestPruefen({ ...MINIMAL, code });
  return ergebnis.ok ? '' : ergebnis.grund;
}

describe('code im Manifest', () => {
  it.each([{ api: 1, einstieg: 'code/index.mjs' }, CODE])('nimmt %j an', (code) => {
    // Ohne ansicht gehört rollen dazu (`modul-ohne-ansicht.test.ts`).
    expect(grundVon({ ...code, rollen: ['betriebs_admin'] })).toBe('');
  });

  it('lehnt eine unbekannte Fassung der Kern-API ab', () => {
    expect(grundVon({ api: 2, einstieg: 'code/index.mjs' })).toContain('code.api: Diese Fassung der Kern-API kennt das Cockpit nicht.');
  });

  it('meldet eine fehlende Fassung als fehlend, nicht als unbekannt', () => {
    expect(grundVon({ einstieg: 'code/index.mjs' })).toBe('Modul-Manifest ungültig: code.api: fehlt, erwartet: 1.');
  });

  it.each([
    { api: 1, einstieg: './code/index.mjs' },
    { api: 1, einstieg: 'code//index.mjs' },
    { api: 1, einstieg: 'i.mjs', ansichten: 'code/./ansichten' },
    { api: 1, einstieg: 'i.mjs', ansichten: 'code/ansichten/' },
    { api: 1, einstieg: 'i.mjs', ansichten: '.' },
    { api: 1, einstieg: 'i.mjs', stil: 'code/./stil.css' },
  ])('nimmt nur Pfade ohne „.“ und leere Teile an: %j', (code) => {
    expect(grundVon(code)).toContain('erwartet: ein Pfad ohne „.“ und ohne leere Teile');
  });

  it.each([
    [{ api: 1 }, 'code.einstieg'],
    [{ api: 1, einstieg: 'code/index.js' }, 'code.einstieg: erwartet: ein Pfad auf .mjs'],
    [{ api: 1, einstieg: '../index.mjs' }, 'code.einstieg: erwartet: ein relativer Pfad'],
    [{ api: 1, einstieg: 'i.mjs', ansichten: '/views' }, 'code.ansichten: erwartet: ein relativer Pfad'],
    [{ api: 1, einstieg: 'i.mjs', stil: 'stil.scss' }, 'code.stil: erwartet: ein Pfad auf .css'],
    [{ api: 1, einstieg: 'i.mjs', mehr: 1 }, 'code.mehr: unbekanntes Feld'],
  ])('lehnt %j ab', (code, grund) => {
    expect(grundVon(code)).toContain(grund);
  });
});

const EIGEN = { art: 'github', host: 'github.com', besitzer: 'Stefan39', repo: 'modul', fremd: false } as const;
const FREMD = { art: 'github', host: 'github.com', besitzer: 'Beispiel', repo: 'Modul', fremd: true } as const;
const OHNE_SIGNATUR = 'Module mit Code von diesem Herausgeber brauchen eine gültige Signatur.';
const NICHT_EINGETRAGEN = 'Code aus fremden Quellen erlaubt nur der Server: COCKPIT_FREMDER_CODE.';

describe('codeErlaubt', () => {
  const ja = ['beispiel/modul'];

  it.each([[[]], [ja]])('erlaubt die eigene Quelle mit gültiger Signatur (eingetragen: %j)', (liste) => {
    expect(codeErlaubt(EIGEN, 'gueltig', liste)).toEqual({ ok: true });
  });

  it.each(['keine', 'ungueltig'] as const)('verlangt von der eigenen Quelle eine gültige Signatur (%s)', (signatur) => {
    expect(codeErlaubt(EIGEN, signatur, ['stefan39/modul'])).toEqual({ ok: false, grund: OHNE_SIGNATUR });
  });

  it.each(['gueltig', 'keine', 'ungueltig'] as const)('lehnt eine nicht eingetragene fremde Quelle ab (%s)', (signatur) => {
    expect(codeErlaubt(FREMD, signatur, ['beispiel/anderes'])).toEqual({ ok: false, grund: NICHT_EINGETRAGEN });
  });

  it.each(['gueltig', 'keine'] as const)('erlaubt eine eingetragene fremde Quelle, Groß- und Kleinschreibung gleich (%s)', (signatur) => {
    expect(codeErlaubt(FREMD, signatur, ['BEISPIEL/modul'])).toEqual({ ok: true });
  });

  it('lehnt auch bei einer eingetragenen fremden Quelle eine ungültige Signatur ab', () => {
    expect(codeErlaubt(FREMD, 'ungueltig', ja)).toEqual({ ok: false, grund: 'Die Signatur in cockpit-modul.sig ist ungültig.' });
  });
});

describe('COCKPIT_FREMDER_CODE', () => {
  it.each([
    [undefined, []],
    ['  ', []],
    ['beispiel/modul', ['beispiel/modul']],
    [' A-b/c.d_e , beispiel/zwei,', ['A-b/c.d_e', 'beispiel/zwei']],
  ])('liest %j', (roh, erwartet) => {
    expect(fremderCodeAus(roh)).toEqual(erwartet);
  });

  it.each(['beispiel', 'beispiel/modul/mehr', 'https://github.com/beispiel/modul', 'beispiel/modul.git', 'beispiel/..', 'a b/modul', 'a/modul;b/modul'])('lehnt %j ab', (roh) => {
    expect(() => fremderCodeAus(roh)).toThrowError(/COCKPIT_FREMDER_CODE/);
  });

  it('hält den Start des Servers bei falscher Form an und liefert sonst die Liste', () => {
    const vorher = process.env.COCKPIT_FREMDER_CODE;
    try {
      process.env.COCKPIT_FREMDER_CODE = 'falsch';
      expect(() => loadEnv()).toThrowError(/COCKPIT_FREMDER_CODE/);
      process.env.COCKPIT_FREMDER_CODE = 'beispiel/modul';
      expect(loadEnv().fremderCode).toEqual(['beispiel/modul']);
    } finally {
      if (vorher === undefined) {
        delete process.env.COCKPIT_FREMDER_CODE;
      } else {
        process.env.COCKPIT_FREMDER_CODE = vorher;
      }
    }
  });
});

describe('ein Paket mit Code', () => {
  const paar = schluesselPaar();
  const umgebung: PruefUmgebung = { kernVersion: '2.10.0', belegteSchemata: new Map(), rollen: new Set(), herausgeberSchluessel: [paar.oeffentlich] };
  const eigen = { quelle: EIGEN };

  it('wird mit gültiger Signatur angenommen und nennt sie', () => {
    expect(paketPruefen(unterschreiben(codePaket(eigen), paar.privat), umgebung)).toMatchObject({ ok: true, code: { signatur: 'gueltig' } });
  });

  it('wird aus einer eingetragenen fremden Quelle auch ohne Signatur angenommen', () => {
    expect(paketPruefen(codePaket(), { ...umgebung, fremderCode: ['beispiel/modul'] })).toMatchObject({ ok: true, code: { signatur: 'keine' } });
  });

  it('wird ohne Erlaubnis mit dem Grund abgelehnt', () => {
    expect(paketPruefen(codePaket(eigen), umgebung)).toEqual({ ok: false, grund: OHNE_SIGNATUR });
    expect(paketPruefen(codePaket(), umgebung)).toEqual({ ok: false, grund: NICHT_EINGETRAGEN });
  });

  it('braucht ohne code keine Signatur und keinen Eintrag', () => {
    const ergebnis = paketPruefen(codePaket({ ...eigen, manifest: { code: undefined } }), umgebung);

    expect(ergebnis).toMatchObject({ ok: true });
    expect(ergebnis).not.toHaveProperty('code');
  });

  it('verlangt sie auch ohne code, wenn die installierte Version eines eigenen Moduls welchen hat', () => {
    const ohneCode = codePaket({ ...eigen, version: '1.1.0', manifest: { code: undefined } });
    const installiert = { ...umgebung, mitCodeInstalliert: new Set([KENNUNG]) };

    for (const paket of [ohneCode, unterschreiben(ohneCode, schluesselPaar().privat), unterschreiben(ohneCode, paar.privat, 'andere Version')]) {
      expect(paketPruefen(paket, installiert)).toEqual({ ok: false, grund: 'Die installierte Version dieses Moduls hat eigenen Code. Auch ein Update ohne Code braucht deshalb eine gültige Signatur des Herausgebers.' });
    }
    expect(paketPruefen(unterschreiben(ohneCode, paar.privat), installiert).ok).toBe(true);
    expect(paketPruefen(ohneCode, { ...umgebung, mitCodeInstalliert: new Set(['anderes']) }).ok).toBe(true);
    expect(paketPruefen(codePaket({ manifest: { code: undefined } }), installiert).ok).toBe(true);
  });

  it.each(['code/index.mjs', 'code/stil.css', 'code/ansichten/liste.eta'])('nennt den Pfad, wenn %s fehlt', (datei) => {
    const ergebnis = paketPruefen(codePaket({ ...eigen, ohne: datei }), umgebung);

    expect(ergebnis).toMatchObject({ ok: false });
    expect(ergebnis.ok ? '' : ergebnis.grund).toContain(datei === 'code/ansichten/liste.eta' ? 'code/ansichten' : datei);
  });
});
