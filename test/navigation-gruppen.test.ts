import { describe, expect, it } from 'vitest';
import type { Zugang } from '../src/auth/berechtigung.js';
import { modulBlockAusText } from '../src/module/block.js';
import { manifestAusBlock } from '../src/module/manifest/aus-block.js';
import { GRUPPE_ERWEITERUNGEN, NAV_EINSTELLUNGEN_LEER, navGruppenBilden, type NavEinstellungen } from '../src/module/manifest/navigation-gruppen.js';
import { menueEintraege, type MenueEintrag, type RegistriertesModul, type RegistryStand } from '../src/module/manifest/registry.js';

function eintrag(modul: string, gruppe: string, gruppenName: string, kennung = 'start'): MenueEintrag {
  return { schluessel: `${modul}.${kennung}`, modul, gruppe: { kennung: gruppe, name: gruppenName }, text: kennung, pfad: `/module/${modul}`, badge: false };
}

function einstellungen(teil: Partial<NavEinstellungen>): NavEinstellungen {
  return { ...NAV_EINSTELLUNGEN_LEER, ...teil };
}

const gruppe = (kennung: string, zusatz: Partial<NavEinstellungen['gruppen'][number]> = {}) => ({ kennung, name: undefined, reihenfolge: 0, standardOffen: true, ...zusatz });

describe('navGruppenBilden', () => {
  const EINTRAEGE = [eintrag('a', 'vertrieb', 'Vertrieb'), eintrag('b', 'lager', 'Lager'), eintrag('c', 'buero', 'Büro')];

  it('ohne Einstellung: alphabetisch nach Name, alle offen', () => {
    const gruppen = navGruppenBilden(EINTRAEGE, [], NAV_EINSTELLUNGEN_LEER);
    expect(gruppen.map((g) => g.name)).toEqual(['Büro', 'Lager', 'Vertrieb']);
    expect(gruppen.every((g) => g.offen)).toBe(true);
  });

  it('Gruppen mit Einstellung nach reihenfolge, die übrigen danach', () => {
    const gruppen = navGruppenBilden(EINTRAEGE, [], einstellungen({ gruppen: [gruppe('vertrieb', { reihenfolge: 2 }), gruppe('lager', { reihenfolge: 1 })] }));
    expect(gruppen.map((g) => g.kennung)).toEqual(['lager', 'vertrieb', 'buero']);
  });

  it('der Name aus den Einstellungen überschreibt den aus dem Manifest', () => {
    const gruppen = navGruppenBilden(EINTRAEGE, [], einstellungen({ gruppen: [gruppe('lager', { name: 'Logistik' })] }));
    expect(gruppen.find((g) => g.kennung === 'lager')?.name).toBe('Logistik');
  });

  it('standardOffen false schließt die Gruppe', () => {
    const gruppen = navGruppenBilden(EINTRAEGE, [], einstellungen({ gruppen: [gruppe('lager', { standardOffen: false })] }));
    expect(gruppen.find((g) => g.kennung === 'lager')?.offen).toBe(false);
    expect(gruppen.find((g) => g.kennung === 'buero')?.offen).toBe(true);
  });

  it('eine Zuordnung verschiebt ein Modul in eine andere Gruppe, die leere entfällt', () => {
    const gruppen = navGruppenBilden(EINTRAEGE, [], einstellungen({ zuordnung: new Map([['b', 'vertrieb']]) }));
    expect(gruppen.map((g) => g.kennung)).toEqual(['buero', 'vertrieb']);
    expect(gruppen.find((g) => g.kennung === 'vertrieb')?.eintraege.map((e) => e.modul)).toEqual(['a', 'b']);
  });

  it('eine Zuordnung auf eine unbekannte Gruppe legt sie an, Name = Kennung', () => {
    const gruppen = navGruppenBilden(EINTRAEGE, [], einstellungen({ zuordnung: new Map([['b', 'neu']]) }));
    expect(gruppen.find((g) => g.kennung === 'neu')).toMatchObject({ name: 'neu', eintraege: [expect.objectContaining({ modul: 'b' })] });
  });

  it('eine Zuordnung für ein Modul ohne Einträge und eine Einstellung ohne Einträge bleiben still', () => {
    const gruppen = navGruppenBilden(EINTRAEGE, [], einstellungen({ gruppen: [gruppe('weg')], zuordnung: new Map([['fehlt', 'weg']]) }));
    expect(gruppen.map((g) => g.kennung)).toEqual(['buero', 'lager', 'vertrieb']);
  });

  it('Erweiterungen landen in der Gruppe erweiterungen, href als pfad', () => {
    const gruppen = navGruppenBilden([], [{ kennung: 'pipeline', text: 'Pipeline', href: '/pipeline' }], NAV_EINSTELLUNGEN_LEER);
    expect(gruppen).toEqual([
      {
        kennung: GRUPPE_ERWEITERUNGEN,
        name: 'Erweiterungen',
        offen: true,
        eintraege: [expect.objectContaining({ schluessel: 'erweiterung.pipeline', text: 'Pipeline', pfad: '/pipeline', badge: false })],
      },
    ]);
  });

  it('eine Erweiterung mit gruppe pipeline erscheint in eigener Gruppe Pipeline', () => {
    const gruppen = navGruppenBilden([], [{ kennung: 'pipeline-ansicht', text: 'Entwicklung', href: '/entwicklung', gruppe: { kennung: 'pipeline', name: 'Pipeline' } }], NAV_EINSTELLUNGEN_LEER);
    expect(gruppen).toEqual([
      { kennung: 'pipeline', name: 'Pipeline', offen: true, eintraege: [expect.objectContaining({ schluessel: 'erweiterung.pipeline-ansicht', modul: 'erweiterung.pipeline-ansicht', pfad: '/entwicklung' })] },
    ]);
  });

  it('zwei Erweiterungen in verschiedenen Gruppen sind einzeln verschiebbar', () => {
    const erweiterungen = [
      { kennung: 'a', text: 'A', href: '/a', gruppe: { kennung: 'pipeline', name: 'Pipeline' } },
      { kennung: 'b', text: 'B', href: '/b' },
    ];
    const ohne = navGruppenBilden([], erweiterungen, NAV_EINSTELLUNGEN_LEER);
    expect(ohne.map((g) => [g.kennung, g.eintraege.map((e) => e.text)])).toEqual([['erweiterungen', ['B']], ['pipeline', ['A']]]);

    const verschoben = navGruppenBilden([], erweiterungen, einstellungen({ zuordnung: new Map([['erweiterung.b', 'pipeline']]) }));
    expect(verschoben.map((g) => [g.kennung, g.eintraege.map((e) => e.text)])).toEqual([['pipeline', ['A', 'B']]]);
  });

  it('die Gruppe der Erweiterungen lässt sich umbenennen', () => {
    const gruppen = navGruppenBilden([], [{ kennung: 'pipeline', text: 'Pipeline', href: '/pipeline' }], einstellungen({ gruppen: [gruppe(GRUPPE_ERWEITERUNGEN, { name: 'Pipeline' })] }));
    expect(gruppen[0]?.name).toBe('Pipeline');
  });
});

describe('Kern-Menü (E9)', () => {
  const STAND: RegistryStand = { module: [], fehlerhafte: [] };
  const zugang = (rolle: Zugang['rolle'], zusatz: Partial<Zugang> = {}): Zugang => ({ angemeldet: true, rolle, zweiterFaktorAktiv: true, benutzerId: 'k1', ...zusatz });
  const texte = (z: Zugang) => navGruppenBilden(menueEintraege(STAND, z), [], NAV_EINSTELLUNGEN_LEER).flatMap((g) => g.eintraege.map((e) => e.text));

  it('Gruppe betrieb mit Agenten und Zeitplan, Einträge laufen unter dem Modul kern', () => {
    const eintraege = menueEintraege(STAND, zugang('betriebs_admin'));
    expect(eintraege.map((e) => e.schluessel)).toEqual(['kern.agenten', 'kern.zeitplan']);
    expect(eintraege.every((e) => e.modul === 'kern' && e.gruppe.kennung === 'betrieb' && e.gruppe.name === 'Betrieb')).toBe(true);
    expect(eintraege.map((e) => e.pfad)).toEqual(['/agenten', '/zeitplan']);
  });

  it('Freigaben nur mit technik_sehen und nur mit konfigurierter Repo-Wache', () => {
    expect(texte(zugang('betreuer'))).toEqual(['Agenten', 'Zeitplan']);
    expect(texte(zugang('betreuer', { freigaben: { offen: 2 } }))).toEqual(['Agenten', 'Zeitplan', 'Freigaben']);
    expect(texte(zugang('betriebs_admin', { freigaben: { offen: 2 } }))).toEqual(['Agenten', 'Zeitplan']);
  });

  it('ohne Sitzung oder zweiten Faktor kein Kern-Eintrag', () => {
    expect(menueEintraege(STAND, zugang('betreuer', { zweiterFaktorAktiv: false }))).toEqual([]);
    expect(menueEintraege(STAND, zugang(undefined, { angemeldet: false }))).toEqual([]);
  });

  it('ein Modul in der Gruppe betrieb teilt sich die Gruppe mit dem Kern', () => {
    const block = modulBlockAusText(['kennung: tech', 'art: betrieb', 'menuename: "T"', 'ansicht: liste-detail', 'view: v_modul_t', 'spalten:', '  - { name: titel, label: "Titel" }', 'rollen: [betreuer]', 'eingriffe: []', ''].join('\n'));
    if (!block.ok) {
      throw new Error(block.grund);
    }
    const manifest = manifestAusBlock(block.block);
    const modul: RegistriertesModul = { kennung: 'tech', version: 1, ausBestand: true, betreuerZugriff: 'aus', viewSchema: 'cockpit', installiert: false, block: block.block, manifest: { ...manifest, gruppe: { kennung: 'betrieb', name: 'Betrieb' } } };
    const gruppen = navGruppenBilden(menueEintraege({ module: [modul], fehlerhafte: [] }, zugang('betreuer')), [], NAV_EINSTELLUNGEN_LEER);
    expect(gruppen.map((g) => g.kennung)).toEqual(['betrieb']);
    expect(gruppen[0]?.eintraege.map((e) => e.modul)).toContain('tech');
  });
});
