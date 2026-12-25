/**
 * Modulrechte wirksam (COPI-260, F4, E4): wer ohne eigene Rolle welches Modulrecht hat, wie eigene Rollen und die Ansicht als
 * Rolle es ändern, und dass `entscheidung.recht` nur mit Manifest und nur als deklariertes Recht gilt. Ohne Datenbank.
 */
import { describe, expect, it } from 'vitest';
import { parse as yamlParsen } from 'yaml';
import { hatModulRecht, rechteBerechnen, type Zugang } from '../src/auth/berechtigung.js';
import { modulRechteBerechnen, type EigeneRolle } from '../src/auth/eigene-rollen.js';
import { sichtEigeneRolle, sichtGrundrolle, vorschauZugang } from '../src/auth/vorschau.js';
import { ereignisSichtbar } from '../src/ereignisse/regeln.js';
import type { ModulBlock } from '../src/module/block.js';
import { blockOhneManifestPruefen, modulBlockAusText, modulBlockPruefen } from '../src/module/block.js';
import { manifestAusBlock } from '../src/module/manifest/aus-block.js';
import { widgetKatalog, type RegistriertesModul, type RegistryStand } from '../src/module/manifest/registry.js';
import { manifestPruefen } from '../src/module/manifest/schema.js';
import { freigabenZuErledigen, modulEingriffErlaubt, modulHandelnErlaubt } from '../src/module/sichtbarkeit.js';
import { bearbeitenKatalog, zugangFuerRolle } from '../src/dashboard/dashboard-rechte.js';
import type { Dashboard } from '../src/dashboard/dashboard-speicher.js';

type Rolle = 'betriebs_admin' | 'betrieb_mitarbeiter' | 'betreuer';

const RECHT = { kennung: 'ideen_entscheiden', name: 'Ideen entscheiden', beschreibung: 'Darf über Ideen entscheiden' };

function modul(kennung: string, rollen: string, art: 'fach' | 'betrieb' = 'fach', betreuerZugriff: RegistriertesModul['betreuerZugriff'] = 'aus'): RegistriertesModul {
  const ergebnis = modulBlockAusText(
    [`kennung: ${kennung}`, `art: ${art}`, 'menuename: "Test"', 'ansicht: liste-detail', 'view: v_modul_test', 'spalten:', '  - { name: titel, label: "Titel" }', `rollen: [${rollen}]`, 'eingriffe: []', ''].join('\n'),
  );
  if (!ergebnis.ok) {
    throw new Error(ergebnis.grund);
  }
  const manifest = manifestAusBlock(ergebnis.block);
  return {
    kennung,
    version: 1,
    ausBestand: false,
    betreuerZugriff,
    viewSchema: 'cockpit',
    installiert: false,
    block: ergebnis.block,
    manifest: {
      ...manifest,
      rechte: [RECHT],
      widgets: [
        { kennung: 'offen', titel: 'Offen', groessen: { min: '1x1', standard: '1x1' }, quelle: { view: 'v_modul_test' } },
        { kennung: 'ideen', titel: 'Ideen', groessen: { min: '1x1', standard: '1x1' }, quelle: { view: 'v_modul_test' }, recht: 'ideen_entscheiden' },
      ],
    },
  };
}

const WISSEN = modul('wissen', 'betriebs_admin, betrieb_mitarbeiter');
const NUR_BETREUER = modul('geheim', 'betreuer');
const TECHNIK = modul('technik', 'betreuer', 'betrieb');
const STAND: RegistryStand = { module: [WISSEN, NUR_BETREUER, TECHNIK], fehlerhafte: [] };

function zugang(rolle: Rolle, zusatz: Partial<Zugang> = {}): Zugang {
  return { angemeldet: true, zweiterFaktorAktiv: true, benutzerId: 'konto-1', rolle, rechte: rechteBerechnen({ rolle, zweiterFaktorAktiv: true, betreiberInstanz: false }), ...zusatz };
}

const rolle = (rechte: readonly string[], module: readonly string[] = []): EigeneRolle => ({ id: 7, name: 'Redaktion', rechte, module });

/** Der Zugang, wie ihn die Zugang-Schicht bildet: mit berechneten Modulrechten. */
function mitModulRechten(basis: Zugang, rollen: readonly EigeneRolle[] = [], stand: RegistryStand = STAND): Zugang {
  return { ...basis, modulRechte: modulRechteBerechnen(basis, rollen, stand) };
}

describe('Modulrechte ohne eigene Rolle (F4)', () => {
  it('der Betriebs-Admin hat jedes Modulrecht der Module, die er sieht, und keines der anderen', () => {
    const admin = mitModulRechten(zugang('betriebs_admin'));

    expect(hatModulRecht(admin, 'wissen', 'ideen_entscheiden')).toBe(true);
    expect(hatModulRecht(admin, 'geheim', 'ideen_entscheiden')).toBe(false);
    expect(hatModulRecht(admin, 'technik', 'ideen_entscheiden')).toBe(false);
  });

  it('ein Mitarbeiter hat ohne eigene Rolle keines, auch wenn er das Modul sieht', () => {
    const mitarbeiter = mitModulRechten(zugang('betrieb_mitarbeiter'));

    expect(modulHandelnErlaubt(mitarbeiter, WISSEN)).toBe(true);
    expect(hatModulRecht(mitarbeiter, 'wissen', 'ideen_entscheiden')).toBe(false);
  });

  it('der Betreuer hat die Rechte der Betriebsmodule und der Fachmodule mit Freigabe „entscheiden“, bei „lesen“ keine', () => {
    const betreuer = zugang('betreuer');
    const stand = (zugriff: RegistriertesModul['betreuerZugriff']): RegistryStand => ({ module: [{ ...WISSEN, betreuerZugriff: zugriff }, TECHNIK], fehlerhafte: [] });

    expect(hatModulRecht(mitModulRechten(betreuer, [], stand('aus')), 'technik', 'ideen_entscheiden')).toBe(true);
    expect(hatModulRecht(mitModulRechten(betreuer, [], stand('aus')), 'wissen', 'ideen_entscheiden')).toBe(false);
    expect(hatModulRecht(mitModulRechten(betreuer, [], stand('lesen')), 'wissen', 'ideen_entscheiden')).toBe(false);
    expect(hatModulRecht(mitModulRechten(betreuer, [], stand('entscheiden')), 'wissen', 'ideen_entscheiden')).toBe(true);
  });

  it('ohne Sitzung oder zweiten Faktor gilt keines', () => {
    const admin = mitModulRechten(zugang('betriebs_admin'));

    expect(hatModulRecht({ ...admin, zweiterFaktorAktiv: false }, 'wissen', 'ideen_entscheiden')).toBe(false);
    expect(hatModulRecht({ ...admin, angemeldet: false }, 'wissen', 'ideen_entscheiden')).toBe(false);
  });

  it('ein handgebauter Zugang ohne berechnete Modulrechte: der Betriebs-Admin hat sie, sonst niemand', () => {
    expect(hatModulRecht(zugang('betriebs_admin'), 'wissen', 'ideen_entscheiden')).toBe(true);
    expect(hatModulRecht(zugang('betrieb_mitarbeiter'), 'wissen', 'ideen_entscheiden')).toBe(false);
    expect(hatModulRecht(zugang('betreuer'), 'technik', 'ideen_entscheiden')).toBe(false);
  });
});

describe('Modulrechte aus eigenen Rollen', () => {
  it('ein Mitarbeiter hat das Recht, wenn eine seiner Rollen es bündelt', () => {
    const mitarbeiter = mitModulRechten(zugang('betrieb_mitarbeiter'), [rolle(['wissen.ideen_entscheiden'])]);

    expect(hatModulRecht(mitarbeiter, 'wissen', 'ideen_entscheiden')).toBe(true);
    expect([...(mitarbeiter.modulRechte ?? [])]).toEqual(['wissen.ideen_entscheiden']);
  });

  it('ein nicht deklariertes Recht oder eines eines Moduls, das er nicht sieht, gewährt nichts', () => {
    const mitarbeiter = mitModulRechten(zugang('betrieb_mitarbeiter'), [rolle(['wissen.unbekannt', 'geheim.ideen_entscheiden', 'einladen'])]);

    expect([...(mitarbeiter.modulRechte ?? [])]).toEqual([]);
  });
});

describe('modulEingriffErlaubt', () => {
  it('ohne Recht wie modulHandelnErlaubt, mit Recht nur, wer es hat', () => {
    const mitarbeiter = mitModulRechten(zugang('betrieb_mitarbeiter'));
    const berechtigt = mitModulRechten(zugang('betrieb_mitarbeiter'), [rolle(['wissen.ideen_entscheiden'])]);

    expect(modulEingriffErlaubt(mitarbeiter, WISSEN, undefined)).toBe(true);
    expect(modulEingriffErlaubt(mitarbeiter, WISSEN, 'ideen_entscheiden')).toBe(false);
    expect(modulEingriffErlaubt(berechtigt, WISSEN, 'ideen_entscheiden')).toBe(true);
    expect(modulEingriffErlaubt(undefined, WISSEN, undefined)).toBe(false);
  });

  it('ein Betreuer mit nur lesendem Zugriff darf auch mit dem Recht nicht handeln', () => {
    const lesend = { ...WISSEN, betreuerZugriff: 'lesen' as const };
    const betreuer = { ...zugang('betreuer'), modulRechte: new Set(['wissen.ideen_entscheiden']) };

    expect(modulEingriffErlaubt(betreuer, lesend, 'ideen_entscheiden')).toBe(false);
  });
});

describe('Widgets und Ereignisse mit Modulrecht', () => {
  it('ein Widget mit recht: ideen_entscheiden erscheint nur mit dem Recht', () => {
    const ohne = widgetKatalog(STAND, mitModulRechten(zugang('betrieb_mitarbeiter'))).map((widget) => widget.schluessel);
    const mit = widgetKatalog(STAND, mitModulRechten(zugang('betrieb_mitarbeiter'), [rolle(['wissen.ideen_entscheiden'])])).map((widget) => widget.schluessel);

    expect(ohne).toContain('wissen.offen');
    expect(ohne).not.toContain('wissen.ideen');
    expect(mit).toContain('wissen.ideen');
  });

  it('ein Ereignis mit Modulrecht sieht nur, wer das Recht hat', () => {
    const art = { schluessel: 'wissen.idee-neu', modul: 'wissen', name: 'Neue Idee', schwere: 'achtung', recht: 'ideen_entscheiden' };
    const sichtbar = new Set(['wissen']);

    expect(ereignisSichtbar(art, mitModulRechten(zugang('betrieb_mitarbeiter')), sichtbar)).toBe(false);
    expect(ereignisSichtbar(art, mitModulRechten(zugang('betrieb_mitarbeiter'), [rolle(['wissen.ideen_entscheiden'])]), sichtbar)).toBe(true);
    expect(ereignisSichtbar(art, mitModulRechten(zugang('betriebs_admin')), sichtbar)).toBe(true);
  });
});

describe('Rollen-Dashboards', () => {
  const rollenDashboard = (rolle: Dashboard['rolle']): Dashboard => ({ id: 1, titel: 'Rolle', art: 'rolle', rolle, besitzerId: undefined, geteiltMit: [], widgets: [], rasterGespeichert: false });
  const katalog = (rolle: Dashboard['rolle']): string[] => bearbeitenKatalog(STAND, zugang('betriebs_admin'), rollenDashboard(rolle)).map((widget) => widget.schluessel);

  it('der Katalog des Betreuer-Dashboards enthält Widgets mit den Modulrechten, die F4 ihm gibt', () => {
    expect(katalog('betreuer')).toContain('technik.ideen');
    expect(zugangFuerRolle('betreuer', false, STAND).modulRechte).toEqual(new Set(['technik.ideen_entscheiden']));
  });

  it('der Katalog des Mitarbeiter-Dashboards enthält sie nicht, der des Betriebs-Admins schon', () => {
    expect(katalog('betrieb_mitarbeiter')).toContain('wissen.offen');
    expect(katalog('betrieb_mitarbeiter')).not.toContain('wissen.ideen');
    expect(katalog('betriebs_admin')).toContain('wissen.ideen');
  });
});

describe('„Zu tun“: Spalte Freigaben', () => {
  const mitAufgabe = (recht: string | undefined): RegistriertesModul => {
    const block = { ...(WISSEN.block as ModulBlock), eingriffe: ['entscheiden' as const], entscheidung: { titel: 'Entscheidung', aufgabe: true, optionen: [{ wert: 'geplant', label: 'Planen', kurz: 'Geplant' }], ...(recht ? { recht } : {}) } };
    return { ...WISSEN, block };
  };

  it('zeigt sie bei einer Aufgabe mit Recht nur Konten mit dem Recht', () => {
    expect(freigabenZuErledigen(mitModulRechten(zugang('betrieb_mitarbeiter')), [mitAufgabe('ideen_entscheiden')])).toBe(false);
    expect(freigabenZuErledigen(mitModulRechten(zugang('betrieb_mitarbeiter'), [rolle(['wissen.ideen_entscheiden'])]), [mitAufgabe('ideen_entscheiden')])).toBe(true);
    expect(freigabenZuErledigen(mitModulRechten(zugang('betriebs_admin')), [mitAufgabe('ideen_entscheiden')])).toBe(true);
  });

  it('ohne Recht an der Aufgabe wie bisher: jedem, der das Modul sieht; ohne Aufgabe niemandem', () => {
    expect(freigabenZuErledigen(mitModulRechten(zugang('betrieb_mitarbeiter')), [mitAufgabe(undefined)])).toBe(true);
    expect(freigabenZuErledigen(mitModulRechten(zugang('betriebs_admin')), [WISSEN])).toBe(false);
  });

  it('für ein ruhendes Modul keine (wie der Posteingang)', () => {
    const jetzt = new Date();
    const lizenz = { art: 'miete' as const, bis: '2000-01-01', gelesenAm: jetzt, installiertAm: jetzt, quelleGelesenAm: jetzt };

    expect(freigabenZuErledigen(mitModulRechten(zugang('betriebs_admin')), [{ ...mitAufgabe(undefined), lizenz }], jetzt)).toBe(false);
    expect(freigabenZuErledigen(mitModulRechten(zugang('betriebs_admin')), [{ ...mitAufgabe(undefined), lizenz: { ...lizenz, art: 'kauf' as const } }], jetzt)).toBe(true);
  });

  it('dem Betreuer mit Freigabe „Lesen“ keine, weder Aufgaben noch Antwort-Freigaben (wie der Posteingang)', () => {
    const lesend = (block: RegistriertesModul['block']): RegistriertesModul => ({ ...WISSEN, betreuerZugriff: 'lesen', block });
    const antwort = { ...(WISSEN.block as ModulBlock), eingriffe: ['antwort_freigeben' as const], freigabe: {} as NonNullable<RegistriertesModul['block']['freigabe']> };
    const betreuer = mitModulRechten(zugang('betreuer'), [], { module: [lesend(WISSEN.block)], fehlerhafte: [] });

    expect(freigabenZuErledigen(betreuer, [lesend(mitAufgabe(undefined).block)])).toBe(false);
    expect(freigabenZuErledigen(betreuer, [lesend(antwort)])).toBe(false);
    expect(freigabenZuErledigen(betreuer, [{ ...lesend(antwort), betreuerZugriff: 'entscheiden' }])).toBe(true);
  });
});

describe('Ansicht als Rolle', () => {
  it('zeigt genau die Modulrechte der eigenen Rolle, nie mehr als die eigenen', () => {
    const admin = mitModulRechten(zugang('betriebs_admin'));
    const sichtbar = new Set(['wissen']);

    const mitRecht = vorschauZugang(admin, sichtEigeneRolle(rolle(['wissen.ideen_entscheiden'], ['wissen'])), sichtbar);
    const ohneRecht = vorschauZugang(admin, sichtEigeneRolle(rolle([], ['wissen'])), sichtbar);

    expect([...(mitRecht.modulRechte ?? [])]).toEqual(['wissen.ideen_entscheiden']);
    expect([...(ohneRecht.modulRechte ?? [])]).toEqual([]);
    expect(hatModulRecht(ohneRecht, 'wissen', 'ideen_entscheiden')).toBe(false);
  });

  it('als Grundrolle: Betriebs-Admin mit den Rechten der sichtbaren Module, Mitarbeiter ohne', () => {
    const admin = mitModulRechten(zugang('betriebs_admin'));
    const sichtbar = new Set(['wissen']);

    expect([...(vorschauZugang(admin, sichtGrundrolle('betriebs_admin', STAND), sichtbar).modulRechte ?? [])]).toEqual(['wissen.ideen_entscheiden']);
    expect([...(vorschauZugang(admin, sichtGrundrolle('betrieb_mitarbeiter', STAND), sichtbar).modulRechte ?? [])]).toEqual([]);
  });

  it('gibt ein Recht der Rolle nicht, das die Person selbst nicht hat', () => {
    const mitarbeiter = { ...mitModulRechten(zugang('betrieb_mitarbeiter')), rechte: new Set(['chat_nutzen', 'rollen_verwalten'] as const) };

    expect([...(vorschauZugang(mitarbeiter, sichtEigeneRolle(rolle(['wissen.ideen_entscheiden'], ['wissen'])), new Set(['wissen'])).modulRechte ?? [])]).toEqual([]);
  });
});

/** Ein Manifest mit Block, dessen Entscheidung `recht` nennt. */
function manifestMit(rechte: readonly (typeof RECHT)[], recht: string): Record<string, unknown> {
  return {
    manifest: 1,
    kennung: 'wissen',
    name: 'Wissen',
    version: '1.0.0',
    lizenz: 'Apache-2.0',
    herausgeber: 'Beispiel',
    kern: '>=2.0.0',
    gruppe: { kennung: 'module', name: 'Module' },
    menue: [{ kennung: 'start', text: 'Ideen', pfad: '/module/wissen' }],
    widgets: [],
    einstellungen: [],
    rechte,
    agenten: [],
    ereignisse: [],
    ansicht: blockMitRecht(recht),
  };
}

function blockMitRecht(recht: string): Record<string, unknown> {
  return yamlParsen(
    [
      'kennung: wissen',
      'menuename: "Ideen"',
      'ansicht: liste-detail',
      'view: v_modul_wissen',
      'spalten:',
      '  - { name: titel, label: "Titel" }',
      'rollen: [betriebs_admin, betrieb_mitarbeiter]',
      'eingriffe: [entscheiden]',
      'entscheidung:',
      '  titel: "Entscheidung"',
      `  recht: ${recht}`,
      '  optionen:',
      '    - { wert: geplant, label: "Planen", kurz: "Geplant" }',
      '',
    ].join('\n'),
  ) as Record<string, unknown>;
}

describe('entscheidung.recht (E4)', () => {
  it('ein Manifest nimmt ein Recht an, das es in rechte deklariert', () => {
    const geprueft = manifestPruefen(manifestMit([RECHT], 'ideen_entscheiden'));

    expect(geprueft.ok).toBe(true);
    expect(geprueft.ok && geprueft.manifest.ansicht?.entscheidung?.recht).toBe('ideen_entscheiden');
  });

  it('ein Manifest lehnt ein Recht ab, das nicht in rechte steht, auch ein Kernrecht', () => {
    const fremd = manifestPruefen(manifestMit([RECHT], 'anderes_recht'));
    const kern = manifestPruefen(manifestMit([RECHT], 'einladen'));

    expect(fremd).toEqual({ ok: false, grund: expect.stringContaining('ansicht.entscheidung.recht: Das Modulrecht „anderes_recht“ ist nicht in rechte deklariert.') as string });
    expect(kern.ok).toBe(false);
  });

  it('ein Block ohne Manifest mit recht wird abgelehnt, mit deutschem Grund', () => {
    const block = modulBlockPruefen(blockMitRecht('ideen_entscheiden'));
    if (!block.ok) {
      throw new Error(block.grund);
    }

    expect(blockOhneManifestPruefen(block.block)).toBe(
      'Modul-Block ungültig: entscheidung.recht: nur mit Modul-Manifest möglich, denn das Recht muss dort unter rechte deklariert sein.',
    );
  });

  it('ein Block ohne recht bleibt ohne Manifest gültig', () => {
    const ohne = blockMitRecht('x');
    delete (ohne.entscheidung as Record<string, unknown>).recht;
    const block = modulBlockPruefen(ohne);

    expect(block.ok && blockOhneManifestPruefen(block.block)).toBeUndefined();
  });
});
