import { describe, expect, it } from 'vitest';
import { AUFNAHMEN, browserPfadAus, dateinameGueltig, dashboardBlaetternSkript, GERAETE } from '../scripts/handbuch-bilder.js';
import { ROUTEN } from './routen-kategorien.js';

/** `/dashboard/1/bearbeiten` und `/dashboard/1` stehen in `ROUTEN` als `/dashboard/:id/bearbeiten` bzw. `/dashboard/:id`. */
function routenMuster(pfad: string): string {
  return `GET ${pfad.replace(/\?.*$/, '').replace('/:zeile', '/:id').replace(/\/\d+/g, '/:id')}`;
}

describe('Handbuch-Bilder', () => {
  it('prüft Dateinamen nach dem Muster <bereich>-<seite>-<zustand>.png', () => {
    expect(dateinameGueltig('dashboard-start-desktop.png')).toBe(true);
    expect(dateinameGueltig('konto-darstellung-dunkel.png')).toBe(true);
    expect(dateinameGueltig('Dashboard-start-desktop.png')).toBe(false);
    expect(dateinameGueltig('dashboard.png')).toBe(false);
    expect(dateinameGueltig('dashboard-start-desktop.jpg')).toBe(false);
    expect(dateinameGueltig('../dashboard-start-desktop.png')).toBe(false);
  });

  it('nennt gültige und eindeutige Dateinamen', () => {
    const namen = AUFNAHMEN.map((aufnahme) => aufnahme.datei);
    expect(namen.every(dateinameGueltig)).toBe(true);
    expect(new Set(namen).size).toBe(namen.length);
  });

  it('nimmt nur Seiten auf, die es als Route gibt', () => {
    for (const aufnahme of AUFNAHMEN) {
      expect(Object.keys(ROUTEN), aufnahme.pfad).toContain(routenMuster(aufnahme.pfad));
    }
  });

  it('deckt den Mindestumfang ab', () => {
    const dateien = AUFNAHMEN.map((aufnahme) => aufnahme.datei);
    expect(dateien).toEqual(
      expect.arrayContaining(['navigation-schublade-offen.png', 'navigation-glocke-offen.png', 'konto-darstellung-hell.png', 'konto-darstellung-dunkel.png']),
    );
    for (const geraet of ['desktop', 'mobil']) {
      const starts = AUFNAHMEN.filter((aufnahme) => aufnahme.pfad === '/' && aufnahme.geraet === geraet && aufnahme.datei.startsWith('dashboard-'));
      expect(new Set(starts.map((aufnahme) => aufnahme.rolle)).size).toBe(3);
    }
    expect(AUFNAHMEN.find((aufnahme) => aufnahme.datei === 'navigation-schublade-offen.png')).toMatchObject({ geraet: 'mobil', vorher: 'schublade-offen' });
  });

  it('kennt vier Gerätegrößen', () => {
    expect(GERAETE).toEqual({ desktop: { width: 1440, height: 900 }, 'desktop-hoch': { width: 1440, height: 1424 }, 'desktop-lang': { width: 1440, height: 1800 }, mobil: { width: 390, height: 844 } });
  });

  it('nennt zu jedem Platzhalter im Pfad, was dort eingesetzt wird', () => {
    for (const aufnahme of AUFNAHMEN) {
      expect(aufnahme.pfad.includes(':kennung'), aufnahme.datei).toBe(aufnahme.modul !== undefined);
      expect(aufnahme.pfad.includes(':id'), aufnahme.datei).toBe(aufnahme.dashboardTitel !== undefined || aufnahme.pruefungQuelle !== undefined);
      expect(aufnahme.pfad.includes(':zeile'), aufnahme.datei).toBe(aufnahme.zeile !== undefined);
    }
  });

  it('weicht auf einen anderen Browser nur aus, wenn HANDBUCH_BROWSER_PFAD ihn nennt (Punkt 85)', () => {
    expect(browserPfadAus({ HANDBUCH_BROWSER_PFAD: '/opt/chrome/chrome-headless-shell' })).toBe('/opt/chrome/chrome-headless-shell');
    expect(browserPfadAus({})).toBeUndefined();
    expect(browserPfadAus({ HANDBUCH_BROWSER_PFAD: '' })).toBeUndefined();
  });

  it('blättert das Dashboard unter die mitlaufende Kopfzeile der mobilen Ansicht (Punkt 102)', () => {
    const skript = dashboardBlaetternSkript();
    expect(skript).toContain('.kopfzeile');
    expect(skript).toContain('getBoundingClientRect().height');
    expect(skript).toContain('.dashboard-kopf');
  });
});
