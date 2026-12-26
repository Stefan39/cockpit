import { describe, expect, it } from 'vitest';
import { AUFNAHMEN, dateinameGueltig, dashboardBlaetternSkript, GERAETE, prozessSchluessel, prozessUmgebung } from '../scripts/handbuch-bilder.js';
import { browserPfadAus } from '../scripts/handbuch/browser.js';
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
      expect(aufnahme.pfad.includes(':zeile'), aufnahme.datei).toBe(aufnahme.zeile !== undefined || aufnahme.zeileTitel !== undefined);
    }
  });

  describe('Umgebung der Prozesse', () => {
    const BETRIEB = {
      PATH: '/usr/bin',
      DATABASE_URL: 'postgres://postgres:dev@localhost:5432/cockpit',
      VORSCHAU_JETZT: '2026-12-01T09:00:00Z',
      COCKPIT_VERSION: '2.14.0',
      SMTP_HOST: 'mail.example.org',
      SMTP_USER: 'cockpit',
      SMTP_PASS: 'geheim',
      SMTP_FROM: 'cockpit@example.org',
      COCKPIT_VAPID_PUBLIC_KEY: 'oeffentlich',
      COCKPIT_VAPID_PRIVATE_KEY: 'privat',
      COCKPIT_KOORDINATOR_URL: 'https://n8n.example.org/webhook/koordinator',
      COCKPIT_KOORDINATOR_SECRET: 'geheim',
      COCKPIT_SCHLUESSEL: 'geheim',
      COCKPIT_DOMAIN: 'cockpit.example.org',
      REPOWACHE_URL: 'https://wache.example.org',
      REPOWACHE_TOKEN: 'geheim',
      BETTER_AUTH_SECRET: 'geheim',
    };

    it.each([['abgemeldet', undefined], ['betreuer', undefined], ['betrieb_mitarbeiter', undefined], ['betrieb_mitarbeiter', 'assistent'], ['betrieb_mitarbeiter', 'konto']] as const)(
      'gibt %s (%s) keinen Zugang nach draußen mit',
      (rolle, ausstattung) => {
        const umgebung = prozessUmgebung(BETRIEB, { rolle, ausstattung }, 3104);

        expect(Object.keys(umgebung).filter((name) => /^(SMTP_|REPOWACHE_|COCKPIT_VAPID_|COCKPIT_SCHLUESSEL|COCKPIT_DOMAIN)/.test(name))).toEqual([]);
        expect(Object.values(umgebung)).not.toContain('geheim');
        expect(umgebung).toMatchObject({ PATH: '/usr/bin', DATABASE_URL: BETRIEB.DATABASE_URL, VORSCHAU_JETZT: BETRIEB.VORSCHAU_JETZT, COCKPIT_VERSION: '2.14.0' });
      },
    );

    it('erbt nur bekannte Variablen, keine unbekannten Zugangsdaten', () => {
      expect(prozessUmgebung({ ...BETRIEB, NEUER_DIENST_TOKEN: 'geheim' }, { rolle: 'betreuer' }, 3104)).not.toHaveProperty('NEUER_DIENST_TOKEN');
    });

    it('nennt auf den Bildern einen neutralen Betrieb statt der Vorschau-Rolle', () => {
      const eigene = { ...BETRIEB, COCKPIT_INSTANZ_NAME: 'Echter Betrieb' };
      for (const aufnahme of AUFNAHMEN) {
        expect(prozessUmgebung(eigene, aufnahme, 3104)).toMatchObject({ COCKPIT_INSTANZ_NAME: 'Musterbetrieb' });
      }
    });

    it('zeigt Kanäle und Betriebs-Admins mit eingerichtetem Mailversand', () => {
      for (const pfad of ['/verwaltung/system/kanaele', '/verwaltung/system/betriebs-admins']) {
        expect(AUFNAHMEN.find((aufnahme) => aufnahme.pfad === pfad)).toMatchObject({ ausstattung: 'konto' });
      }
    });

    it('zeigt die Kennzahlen, wie sie der Betriebs-Admin sieht', () => {
      expect(AUFNAHMEN.find((aufnahme) => aufnahme.modul === 'kundengewinnung')).toMatchObject({ rolle: 'betriebs_admin' });
    });

    it('startet das abgemeldete Cockpit nur auf dem eigenen Rechner', () => {
      expect(prozessUmgebung(BETRIEB, { rolle: 'abgemeldet' }, 3104)).toMatchObject({ HOST: '127.0.0.1', PORT: '3104' });
    });

    it('trägt den Koordinator nur für das Chat-Bild ein, und dort antwortet niemand', () => {
      expect(prozessUmgebung(BETRIEB, { rolle: 'betrieb_mitarbeiter' }, 3104)).not.toHaveProperty('COCKPIT_KOORDINATOR_URL');
      expect(prozessUmgebung(BETRIEB, { rolle: 'betrieb_mitarbeiter', ausstattung: 'assistent' }, 3104)).toMatchObject({ COCKPIT_KOORDINATOR_URL: 'http://127.0.0.1:9/' });
      expect(AUFNAHMEN.filter((aufnahme) => aufnahme.ausstattung === 'assistent').map((aufnahme) => aufnahme.pfad)).toEqual(['/chat']);
    });

    it('nimmt Mein Konto mit Anmeldung, Mailversand und Push auf, in einem eigenen Prozess', () => {
      const konto = AUFNAHMEN.filter((aufnahme) => aufnahme.pfad === '/konto');
      expect(konto.every((aufnahme) => aufnahme.ausstattung === 'konto')).toBe(true);
      expect(prozessUmgebung(BETRIEB, { rolle: 'betrieb_mitarbeiter', ausstattung: 'konto' }, 3104)).toMatchObject({ VORSCHAU_KONTO: 'ja' });
      expect(prozessUmgebung({ ...BETRIEB, VORSCHAU_KONTO: 'ja' }, { rolle: 'betreuer' }, 3104)).not.toHaveProperty('VORSCHAU_KONTO');
      expect(prozessSchluessel({ rolle: 'betrieb_mitarbeiter', ausstattung: 'konto' })).not.toBe(prozessSchluessel({ rolle: 'betrieb_mitarbeiter' }));
    });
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
