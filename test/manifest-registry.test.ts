/**
 * Die Lesefunktionen der Manifest-Registry (COPI-258, `src/module/manifest/registry.ts`) ohne Datenbank, mit
 * handgebautem `RegistryStand`.
 */
import { describe, expect, it } from 'vitest';
import type { Zugang } from '../src/auth/berechtigung.js';
import { modulBlockAusText } from '../src/module/block.js';
import { manifestAusBlock } from '../src/module/manifest/aus-block.js';
import { ereignisAnzeigeName, ereignisArten, menueEintraege, modulRechte, widgetKatalog, type RegistriertesModul, type RegistryStand } from '../src/module/manifest/registry.js';
import { modulZugriffErlaubt } from '../src/module/sichtbarkeit.js';

function block(kennung: string, rollen: string, art = 'fach') {
  const ergebnis = modulBlockAusText(
    [
      `kennung: ${kennung}`,
      `art: ${art}`,
      'menuename: "Test"',
      'ansicht: liste-detail',
      'view: v_modul_test',
      'spalten:',
      '  - { name: titel, label: "Titel" }',
      `rollen: [${rollen}]`,
      'eingriffe: []',
      '',
    ].join('\n'),
  );
  if (!ergebnis.ok) {
    throw new Error(ergebnis.grund);
  }
  return ergebnis.block;
}

function modul(kennung: string, rollen: string, art = 'fach'): RegistriertesModul {
  const b = block(kennung, rollen, art);
  const manifest = manifestAusBlock(b);
  return {
    kennung,
    version: 1,
    ausBestand: true,
    betreuerZugriff: 'aus',
    block: b,
    viewSchema: 'cockpit',
    installiert: false,
    manifest: {
      ...manifest,
      menue: [
        ...manifest.menue,
        { kennung: 'streng', text: 'Streng', pfad: `/module/${kennung}/streng`, recht: 'benutzer_sehen' },
        { kennung: 'eigen', text: 'Eigen', pfad: `/module/${kennung}/eigen`, recht: 'lesen' },
      ],
      widgets: [
        { kennung: 'offen', titel: 'Offen', groessen: { min: '1x1', standard: '1x1' }, quelle: { view: 'v_modul_test' } },
        { kennung: 'streng', titel: 'Streng', groessen: { min: '1x1', standard: '2x1' }, quelle: { view: 'v_modul_test' }, recht: 'benutzer_sehen' },
      ],
      rechte: [{ kennung: 'lesen', name: 'Lesen', beschreibung: 'Darf lesen' }],
      ereignisse: [{ kennung: 'neu', name: 'Neu', schwere: 'info' }],
    },
  };
}

const STAND: RegistryStand = { module: [modul('alpha', 'betriebs_admin, betrieb_mitarbeiter'), modul('technik', 'betreuer', 'betrieb')], fehlerhafte: [] };

function zugang(rolle: Zugang['rolle'], zusatz: Partial<Zugang> = {}): Zugang {
  return { angemeldet: true, rolle, zweiterFaktorAktiv: true, benutzerId: 'k1', ...zusatz };
}

describe('Registry-Lesefunktionen', () => {
  it('Schlüssel sind modul.kennung', () => {
    const admin = zugang('betriebs_admin');
    expect(menueEintraege(STAND, admin).map((e) => e.schluessel)).toContain('alpha.start');
    expect(widgetKatalog(STAND, admin).map((w) => w.schluessel)).toContain('alpha.offen');
    expect(ereignisArten(STAND).map((e) => e.schluessel)).toContain('alpha.neu');
    expect(modulRechte(STAND).map((r) => r.schluessel)).toEqual(['alpha.lesen', 'technik.lesen']);
  });

  it('Kern-Widgets tragen kern.', () => {
    const schluessel = widgetKatalog(STAND, zugang('betreuer')).map((w) => w.schluessel);
    expect(schluessel).toContain('kern.freigaben-offen');
    expect(schluessel).toContain('kern.server-zustand');
    expect(schluessel).toEqual(expect.arrayContaining(['kern.zustand', 'kern.woche']));
  });

  it('Kern-Widgets fehlen ohne Anmeldung oder ohne zweiten Faktor', () => {
    expect(widgetKatalog(STAND, zugang('betriebs_admin', { zweiterFaktorAktiv: false }))).toEqual([]);
    expect(widgetKatalog(STAND, zugang(undefined, { angemeldet: false }))).toEqual([]);
  });

  it('Widget mit Recht, das der Zugang nicht hat, fehlt im Katalog', () => {
    const mitarbeiter = widgetKatalog(STAND, zugang('betrieb_mitarbeiter')).map((w) => w.schluessel);
    expect(mitarbeiter).toContain('alpha.offen');
    expect(mitarbeiter).not.toContain('alpha.streng');
    expect(widgetKatalog(STAND, zugang('betriebs_admin')).map((w) => w.schluessel)).toContain('alpha.streng');
  });

  it('Menüeintrag mit Recht, das der Zugang nicht hat, fehlt', () => {
    const mitarbeiter = menueEintraege(STAND, zugang('betrieb_mitarbeiter')).map((e) => e.schluessel);
    expect(mitarbeiter).toContain('alpha.start');
    expect(mitarbeiter).not.toContain('alpha.streng');
  });

  it('Eigenes Modulrecht gilt nur mit dem Recht: Betriebs-Admin ohne eigene Rolle, Mitarbeiter nur mit dem Modulrecht (COPI-260)', () => {
    expect(menueEintraege(STAND, zugang('betrieb_mitarbeiter')).map((e) => e.schluessel)).not.toContain('alpha.eigen');
    expect(menueEintraege(STAND, zugang('betrieb_mitarbeiter', { modulRechte: new Set(['alpha.lesen']) })).map((e) => e.schluessel)).toContain('alpha.eigen');
    expect(menueEintraege(STAND, zugang('betriebs_admin')).map((e) => e.schluessel)).toContain('alpha.eigen');
  });

  it('Mitarbeiter sieht Betriebsmodul nicht', () => {
    const mitarbeiter = zugang('betrieb_mitarbeiter');
    const technik = STAND.module[1]!;
    expect(modulZugriffErlaubt(mitarbeiter, technik)).toBe(false);
    expect(menueEintraege(STAND, mitarbeiter).some((e) => e.modul === 'technik')).toBe(false);
    expect(widgetKatalog(STAND, mitarbeiter).some((w) => w.modul === 'technik')).toBe(false);
  });

  it('Betreuer sieht das Betriebsmodul, ein Fachmodul ohne Freigabe nicht', () => {
    const betreuer = zugang('betreuer');
    expect(menueEintraege(STAND, betreuer).map((e) => e.modul)).toContain('technik');
    expect(menueEintraege(STAND, betreuer).map((e) => e.modul)).not.toContain('alpha');
  });

  it('Betreuer mit Freigabe lesen: gleichnamige Einträge zweier Module bleiben getrennt', () => {
    const stand: RegistryStand = { module: [{ ...modul('alpha', 'betriebs_admin'), betreuerZugriff: 'lesen' }, modul('technik', 'betreuer', 'betrieb')], fehlerhafte: [] };
    const betreuer = zugang('betreuer');
    const menue = menueEintraege(stand, betreuer).map((e) => e.schluessel);
    expect(menue).toEqual(expect.arrayContaining(['alpha.start', 'technik.start']));
    const widgets = widgetKatalog(stand, betreuer).map((w) => w.schluessel);
    expect(widgets).toEqual(expect.arrayContaining(['alpha.offen', 'technik.offen']));
    expect(new Set(menue).size).toBe(menue.length);
    expect(new Set(widgets).size).toBe(widgets.length);
  });

  it('Kern-Widgets mit technik_sehen fehlen dem Mitarbeiter, der Betreuer sieht sie', () => {
    const technik = ['kern.ki-verbrauch', 'kern.server-zustand', 'kern.freigaben-offen', 'kern.zustand', 'kern.woche'];
    const mitarbeiter = widgetKatalog(STAND, zugang('betrieb_mitarbeiter')).map((w) => w.schluessel);
    for (const schluessel of technik) {
      expect(mitarbeiter).not.toContain(schluessel);
    }
    expect(mitarbeiter).toEqual(expect.arrayContaining(['kern.agenten-status', 'kern.meldungen-letzte']));
    expect(widgetKatalog(STAND, zugang('betreuer')).map((w) => w.schluessel)).toEqual(expect.arrayContaining(technik));
  });

  it('Menüeintrag trägt Gruppe, Text, Pfad und Badge', () => {
    const eintrag = menueEintraege(STAND, zugang('betriebs_admin')).find((e) => e.schluessel === 'alpha.start');
    expect(eintrag).toEqual({ schluessel: 'alpha.start', modul: 'alpha', gruppe: { kennung: 'module', name: 'Module' }, text: 'Test', pfad: '/module/alpha', badge: false });
  });

  it('Ohne Anmeldung ist das Menü leer', () => {
    expect(menueEintraege(STAND, zugang(undefined, { angemeldet: false }))).toEqual([]);
  });

  it('ereignisArten enthält Kern-Sicherheitsereignisse', () => {
    const arten = ereignisArten({ module: [], fehlerhafte: [] });
    expect(arten.filter((a) => a.schwere === 'sicherheit').map((a) => a.schluessel)).toEqual([
      'kern.anmeldung-neu',
      'kern.betreuer-neu',
      'kern.faktor-geaendert',
      'kern.admin-vertretung',
      'kern.agent-token-neu',
    ]);
  });

  it('modulRechte listet nur Modulrechte', () => {
    expect(modulRechte({ module: [], fehlerhafte: [] })).toEqual([]);
    expect(modulRechte(STAND)[0]).toEqual({ schluessel: 'alpha.lesen', name: 'Lesen', beschreibung: 'Darf lesen' });
  });
});

describe('ereignisAnzeigeName (COPI-280)', () => {
  it('zieht Leerraum und Zeilenumbrüche in Modul- und Ereignisname zusammen', () => {
    const alpha = modul('alpha', 'betriebs_admin');
    const stand: RegistryStand = { module: [{ ...alpha, manifest: { ...alpha.manifest, name: 'Lager\n  Süd' } }], fehlerhafte: [] };

    const name = ereignisAnzeigeName(stand, { schluessel: 'alpha.neu', modul: 'alpha', name: ' Neuer\r\n\tEintrag ', schwere: 'info' });

    expect(name).toBe('Lager Süd: Neuer Eintrag');
  });
});
