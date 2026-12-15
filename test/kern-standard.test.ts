/**
 * Der Kern-Standard der Dashboards (COPI-259): je Rolle die festen Kern-Widgets, nur Schlüssel aus `KERN_MANIFEST`, und
 * die Übersichten der sichtbaren Bestandsmodule, die erst beim Lesen dazukommen (nicht in der Konstante).
 */
import { describe, expect, it } from 'vitest';
import { ALLE_ROLLEN } from '../src/auth/berechtigung.js';
import { KERN_STANDARD_DASHBOARD, kernStandardDashboard } from '../src/dashboard/kern-standard.js';
import { KERN_MANIFEST } from '../src/module/manifest/kern.js';
import type { WidgetEintrag } from '../src/module/manifest/registry.js';

const kern = (kennung: string, titel = kennung): WidgetEintrag => ({ schluessel: `kern.${kennung}`, modul: 'kern', titel, groessen: { min: '1x1', standard: '1x1' }, quelle: 'kern', modulArt: undefined });
const bestand = (modul: string, modulArt: 'fach' | 'betrieb' = 'fach'): WidgetEintrag => ({ schluessel: `${modul}.uebersicht`, modul, titel: modul, groessen: { min: '1x1', standard: '2x1' }, quelle: 'bestand', modulArt });
const manifestWidget: WidgetEintrag = { schluessel: 'lager.zahlen', modul: 'lager', titel: 'Zahlen', groessen: { min: '1x1', standard: '1x1' }, quelle: 'modul', modulArt: 'fach', view: 'v_modul_lager_zahlen' };

describe('KERN_STANDARD_DASHBOARD', () => {
  it('nennt je Rolle die festgeschriebenen Kern-Widgets', () => {
    expect(KERN_STANDARD_DASHBOARD).toEqual({
      betreuer: [
        { schluessel: 'kern.freigaben-offen', groesse: '1x1' },
        { schluessel: 'kern.server-zustand', groesse: '1x1' },
        { schluessel: 'kern.ki-verbrauch', groesse: '1x1' },
        { schluessel: 'kern.agenten-status', groesse: '1x1' },
        { schluessel: 'kern.meldungen-letzte', groesse: '2x1' },
      ],
      betriebs_admin: [
        { schluessel: 'kern.meldungen-letzte', groesse: '2x1' },
        { schluessel: 'kern.agenten-status', groesse: '1x1' },
      ],
      betrieb_mitarbeiter: [{ schluessel: 'kern.meldungen-letzte', groesse: '2x1' }],
    });
  });

  it('nutzt nur Schlüssel aus dem Kern-Manifest', () => {
    const bekannt = new Set(KERN_MANIFEST.widgets.map((widget) => `kern.${widget.kennung}`));
    for (const rolle of ALLE_ROLLEN) {
      for (const eintrag of KERN_STANDARD_DASHBOARD[rolle]) {
        expect(bekannt.has(eintrag.schluessel), `${rolle}: ${eintrag.schluessel}`).toBe(true);
      }
    }
  });
});

describe('kernStandardDashboard', () => {
  const katalog = [kern('meldungen-letzte'), kern('agenten-status'), bestand('lager'), bestand('buero'), bestand('dienste', 'betrieb'), manifestWidget];

  it('hängt beim Betriebs-Admin und Mitarbeiter die Übersichten der sichtbaren Bestandsmodule an (2x1), keine Manifest-Widgets', () => {
    for (const rolle of ['betriebs_admin', 'betrieb_mitarbeiter'] as const) {
      const dashboard = kernStandardDashboard(rolle, katalog);
      const kernTeil = KERN_STANDARD_DASHBOARD[rolle].map((e) => e.schluessel);
      expect(dashboard.widgets.map((w) => w.schluessel)).toEqual([...kernTeil, 'lager.uebersicht', 'buero.uebersicht', 'dienste.uebersicht']);
      expect(dashboard.widgets.slice(kernTeil.length).every((w) => w.groesse === '2x1')).toBe(true);
    }
  });

  it('der Betreuer bekommt zu seinen Kern-Widgets nur die Übersichten der Betriebsmodule (2x1), keine Fachmodule', () => {
    const dashboard = kernStandardDashboard('betreuer', katalog);
    expect(dashboard.widgets.map((w) => w.schluessel)).toEqual([...KERN_STANDARD_DASHBOARD.betreuer.map((e) => e.schluessel), 'dienste.uebersicht']);
    expect(dashboard.widgets.at(-1)?.groesse).toBe('2x1');
  });

  it('ist ein Kern-Dashboard ohne ID, Positionen fortlaufend, Einstellungen leer', () => {
    const dashboard = kernStandardDashboard('betriebs_admin', katalog);
    expect(dashboard).toMatchObject({ id: undefined, art: 'kern', rolle: 'betriebs_admin', besitzerId: undefined, geteiltMit: [] });
    expect(dashboard.widgets.map((w) => w.position)).toEqual(dashboard.widgets.map((_w, i) => i));
    expect(dashboard.widgets.every((w) => w.id === undefined && Object.keys(w.einstellungen).length === 0)).toBe(true);
  });

  it('ohne bekannte Rolle: ein leeres Kern-Dashboard', () => {
    expect(kernStandardDashboard(undefined, katalog).widgets).toEqual([]);
  });
});
