/**
 * Das Modul-Manifest (COPI-258, `src/module/manifest/schema.ts`) — ohne Datenbank, ohne Dateisystem:
 * ein gültiges Manifest, jede verletzte Regel einzeln und die Unterscheidung von Manifest und Block.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { istManifestDokument, manifestAusText, manifestPruefen } from '../src/module/manifest/schema.js';

const MINIMAL = {
  manifest: 1,
  kennung: 'beispiel',
  name: 'Beispiel',
  version: '1.0.0',
  lizenz: 'Apache-2.0',
  herausgeber: 'Beispiel GmbH',
  kern: '>=1.9.0',
  gruppe: { kennung: 'beispiel', name: 'Beispiel' },
  menue: [],
  widgets: [],
  einstellungen: [],
  rechte: [],
  agenten: [],
  ereignisse: [],
};

const BLOCK = {
  kennung: 'beispiel',
  menuename: 'Beispiel',
  ansicht: 'liste-detail',
  view: 'v_modul_beispiel',
  spalten: [
    { name: 'titel', label: 'Titel' },
    { name: 'status', label: 'Zustand' },
    { name: 'aktualisiert_am', label: 'Zuletzt', format: 'zeitpunkt' },
  ],
  rollen: ['betriebs_admin'],
  eingriffe: [],
};

const VOLL = {
  ...MINIMAL,
  quelle: 'https://example.org/beispiel',
  art: 'betrieb',
  menue: [{ kennung: 'start', text: 'Start', pfad: '/module/beispiel', recht: 'technik_sehen', badge: true }],
  widgets: [
    {
      kennung: 'zustand',
      titel: 'Zustand',
      groessen: { min: '1x1', standard: '2x1' },
      recht: 'eigenes_recht',
      quelle: { view: 'v_modul_beispiel_zustand' },
      einstellungen: [{ kennung: 'zeitraum', label: 'Zeitraum', typ: 'auswahl', optionen: ['tag', 'woche'], standard: 'tag' }],
    },
  ],
  einstellungen: [
    { kennung: 'basis-url', label: 'Basis-URL', typ: 'url', pflicht: true, standard: 'https://example.org' },
    { kennung: 'token', label: 'Token', typ: 'secret' },
  ],
  rechte: [{ kennung: 'eigenes_recht', name: 'Eigenes Recht', beschreibung: 'Darf das Beispiel sehen.' }],
  agenten: [{ kennung: 'beispiel-agent', name: 'Beispiel-Agent', zweck: 'Prüft das Beispiel.', vorlagen: ['agenten/beispiel.yaml'] }],
  ereignisse: [{ kennung: 'ausfall', name: 'Ausfall', schwere: 'stoerung', recht: 'eigenes_recht' }],
  migrationen: 'db/migrationen',
  ansicht: { ...BLOCK, art: 'betrieb' },
};

function grundVon(daten: unknown): string {
  const ergebnis = manifestPruefen(daten);
  if (ergebnis.ok) {
    throw new Error('erwartet: abgelehnt');
  }
  return ergebnis.grund;
}

describe('manifestPruefen', () => {
  it('akzeptiert ein vollständiges Manifest', () => {
    expect(manifestPruefen(MINIMAL).ok).toBe(true);
    const voll = manifestPruefen(VOLL);
    expect(voll.ok).toBe(true);
    if (voll.ok) {
      expect(voll.manifest.art).toBe('betrieb');
      expect(voll.manifest.ansicht?.kennung).toBe('beispiel');
    }
  });

  it('setzt art standardmäßig auf fach', () => {
    const ergebnis = manifestPruefen(MINIMAL);
    expect(ergebnis.ok && ergebnis.manifest.art).toBe('fach');
  });

  it('lehnt ein unbekanntes Feld ab', () => {
    expect(grundVon({ ...MINIMAL, farbe: 'rot' })).toContain('farbe');
  });

  it('lehnt die Kennung kern ab', () => {
    expect(grundVon({ ...MINIMAL, kennung: 'kern', gruppe: { kennung: 'kern', name: 'Kern' } })).toContain('kern');
  });

  it('lehnt secret mit Standardwert ab', () => {
    const daten = { ...MINIMAL, einstellungen: [{ kennung: 'token', label: 'Token', typ: 'secret', standard: 'geheim' }] };
    expect(grundVon(daten)).toContain('token');
  });

  it('lehnt auswahl ohne optionen ab', () => {
    const daten = { ...MINIMAL, einstellungen: [{ kennung: 'zeitraum', label: 'Zeitraum', typ: 'auswahl' }] };
    expect(grundVon(daten)).toContain('optionen');
  });

  it('lehnt optionen bei einem anderen Typ ab', () => {
    const daten = { ...MINIMAL, einstellungen: [{ kennung: 'name', label: 'Name', typ: 'text', optionen: ['a'] }] };
    expect(grundVon(daten)).toContain('optionen');
  });

  it('lehnt code ab', () => {
    expect(grundVon({ ...MINIMAL, code: { eintritt: 'index.js' } })).toContain('Installer');
  });

  it('lehnt ein Ereignis mit schwere sicherheit ab', () => {
    const daten = { ...MINIMAL, ereignisse: [{ kennung: 'einbruch', name: 'Einbruch', schwere: 'sicherheit' }] };
    expect(grundVon(daten)).toContain('sicherheit');
  });

  it('akzeptiert quelle.konto und quelle.verweis als Spaltennamen (COPI-260)', () => {
    const widget = { kennung: 'w', titel: 'W', groessen: { min: '1x1', standard: '1x1' }, quelle: { view: 'v_modul_w', konto: 'bearbeiter_mail', verweis: 'ticket' } };
    expect(manifestPruefen({ ...MINIMAL, widgets: [widget] }).ok).toBe(true);
  });

  it.each(['konto', 'verweis'])('lehnt quelle.%s ab, wenn es kein Spaltenname ist (COPI-260)', (feld) => {
    for (const wert of ['', 'Mail', 'a b', 'x"; DROP TABLE y', 'a'.repeat(64)]) {
      const widget = { kennung: 'w', titel: 'W', groessen: { min: '1x1', standard: '1x1' }, quelle: { view: 'v_modul_w', [feld]: wert } };
      const grund = grundVon({ ...MINIMAL, widgets: [widget] });
      expect(grund).toContain(`widgets.0.quelle.${feld}`);
      expect(grund).not.toContain('unbekanntes Feld');
    }
  });

  it('lehnt quelle.verweis bei ansicht: kennzahlen ab, denn es gibt keine Detailseiten (COPI-260)', () => {
    const ansicht = {
      ...BLOCK,
      ansicht: 'kennzahlen',
      spalten: [{ name: 'wert', label: 'Wert', format: 'zahl' }],
    };
    const widget = { kennung: 'w', titel: 'W', groessen: { min: '1x1', standard: '1x1' }, quelle: { view: 'v_modul_w', konto: 'mail' } };

    expect(manifestPruefen({ ...MINIMAL, ansicht, widgets: [widget] })).toMatchObject({ ok: true });
    expect(grundVon({ ...MINIMAL, ansicht, widgets: [{ ...widget, quelle: { view: 'v_modul_w', verweis: 'ticket' } }] })).toContain(
      'widgets.0.quelle.verweis: nicht bei ansicht: kennzahlen möglich',
    );
  });

  it('lehnt ein unbekanntes Recht in einem Widget ab', () => {
    const widget = { kennung: 'w', titel: 'W', groessen: { min: '1x1', standard: '1x1' }, recht: 'gibt_es_nicht', quelle: { view: 'v_modul_w' } };
    expect(grundVon({ ...MINIMAL, widgets: [widget] })).toContain('gibt_es_nicht');
  });

  it('akzeptiert ein eigenes Recht aus rechte[] und ein Kernrecht', () => {
    const widget = { kennung: 'w', titel: 'W', groessen: { min: '1x1', standard: '1x1' }, quelle: { view: 'v_modul_w' } };
    const eigen = { ...MINIMAL, rechte: [{ kennung: 'mein_recht', name: 'M', beschreibung: 'M' }], widgets: [{ ...widget, recht: 'mein_recht' }] };
    expect(manifestPruefen(eigen).ok).toBe(true);
    expect(manifestPruefen({ ...MINIMAL, widgets: [{ ...widget, recht: 'technik_sehen' }] }).ok).toBe(true);
  });

  it('lehnt doppelte Widget-Kennungen ab', () => {
    const widget = { kennung: 'w', titel: 'W', groessen: { min: '1x1', standard: '1x1' }, quelle: { view: 'v_modul_w' } };
    expect(grundVon({ ...MINIMAL, widgets: [widget, widget] })).toContain('Kennung „w“');
  });

  it('lehnt ein Widget ab, dessen Standardgröße kleiner ist als das Minimum', () => {
    const widget = { kennung: 'w', titel: 'W', groessen: { min: '2x2', standard: '1x1' }, quelle: { view: 'v_modul_w' } };
    expect(grundVon({ ...MINIMAL, widgets: [widget] })).toContain('groessen');
  });

  it('lehnt einen Menüpfad außerhalb des Moduls ab', () => {
    const menue = [{ kennung: 'x', text: 'X', pfad: '/module/anderes' }];
    expect(grundVon({ ...MINIMAL, menue })).toContain('pfad');
  });

  it('wirft nicht bei ungültiger Kennung mit Menüeintrag', () => {
    const menue = [{ kennung: 'x', text: 'X', pfad: '/module/(' }];
    expect(grundVon({ ...MINIMAL, kennung: '(', menue })).toContain('kennung');
  });

  it('prüft die Kennung einer Einstellung wie die Modulkennung', () => {
    const mit = (kennung: string) => ({ ...MINIMAL, einstellungen: [{ kennung, label: 'L', typ: 'text' }] });
    expect(manifestPruefen(mit('basis-url')).ok).toBe(true);
    expect(grundVon(mit('basis_url'))).toContain('einstellungen.0.kennung');
  });

  it('lehnt ansicht mit abweichender Kennung ab', () => {
    expect(grundVon({ ...MINIMAL, ansicht: { ...BLOCK, kennung: 'anderes' } })).toContain('ansicht');
  });

  it('lehnt einen ungültigen Block in ansicht mit dem Grund des Blocks ab', () => {
    expect(grundVon({ ...MINIMAL, ansicht: { ...BLOCK, view: 'falsch' } })).toContain('view');
  });

  it('lehnt abweichende Arten von Manifest und ansicht ab, in beiden Richtungen', () => {
    const betriebGegenFach = grundVon({ ...MINIMAL, art: 'betrieb', ansicht: BLOCK });
    expect(betriebGegenFach).toContain('ansicht.art');
    expect(betriebGegenFach).toContain('„fach“');
    expect(betriebGegenFach).toContain('„betrieb“');
    const fachGegenBetrieb = grundVon({ ...MINIMAL, ansicht: { ...BLOCK, art: 'betrieb' } });
    expect(fachGegenBetrieb).toContain('ansicht.art');
    expect(manifestPruefen({ ...MINIMAL, art: 'fach', ansicht: { ...BLOCK, art: 'fach' } }).ok).toBe(true);
  });

  it('lehnt eine Einstellung mit dem unbekannten Feld wert ab, auch bei secret', () => {
    const daten = { ...MINIMAL, einstellungen: [{ kennung: 'token', label: 'Token', typ: 'secret', wert: 'geheim' }] };
    expect(grundVon(daten)).toContain('einstellungen.0.wert');
  });

  it('lehnt doppelte Agenten-Kennungen ab', () => {
    const agent = { kennung: 'a', name: 'A', zweck: 'Z' };
    expect(grundVon({ ...MINIMAL, agenten: [agent, agent] })).toContain('agenten.1.kennung');
  });

  it('lehnt ein Modulrecht mit dem Namen eines Kernrechts ab', () => {
    const grund = grundVon({ ...MINIMAL, rechte: [{ kennung: 'technik_sehen', name: 'T', beschreibung: 'T' }] });
    expect(grund).toContain('rechte.0.kennung');
    expect(grund).toContain('Kernrecht');
  });

  it('lehnt vorlagen mit .. ab', () => {
    const agenten = [{ kennung: 'a', name: 'A', zweck: 'Z', vorlagen: ['../geheim.yaml'] }];
    expect(grundVon({ ...MINIMAL, agenten })).toContain('vorlagen');
  });

  it('lehnt migrationen mit .. und absolute Pfade ab', () => {
    expect(grundVon({ ...MINIMAL, migrationen: '../db' })).toContain('migrationen');
    expect(grundVon({ ...MINIMAL, migrationen: '/etc' })).toContain('migrationen');
  });

  it('lehnt eine ungültige Version, einen ungültigen Kernbereich und eine fremde Quelle ab', () => {
    expect(grundVon({ ...MINIMAL, version: '1.0' })).toContain('version');
    expect(grundVon({ ...MINIMAL, kern: 'neuer' })).toContain('kern');
    expect(grundVon({ ...MINIMAL, quelle: 'http://example.org' })).toContain('quelle');
  });

  it('meldet manifest als Text „1“ als Format statt als Typfehler', () => {
    const grund = grundVon({ ...MINIMAL, manifest: '1' });
    expect(grund).toContain('Manifest-Format');
    expect(grund).not.toContain('falscher Typ');
  });

  it('lehnt doppelte Kennungen bei einstellungen, rechte und ereignisse ab', () => {
    const einstellung = { kennung: 'basis', label: 'Basis', typ: 'text' };
    const recht = { kennung: 'eigen', name: 'Eigen', beschreibung: 'Darf eigen.' };
    const ereignis = { kennung: 'ausfall', name: 'Ausfall', schwere: 'stoerung' };
    expect(grundVon({ ...MINIMAL, einstellungen: [einstellung, einstellung] })).toContain('Kennung „basis“');
    expect(grundVon({ ...MINIMAL, rechte: [recht, recht] })).toContain('Kennung „eigen“');
    expect(grundVon({ ...MINIMAL, ereignisse: [ereignis, ereignis] })).toContain('Kennung „ausfall“');
  });

  it('lehnt ein Dokument ohne manifest: 1 ab', () => {
    expect(grundVon({ ...MINIMAL, manifest: 2 })).toContain('manifest');
  });
});

describe('manifestAusText', () => {
  it('liest ein Manifest aus YAML', () => {
    const text = 'manifest: 1\nkennung: beispiel\nname: Beispiel\nversion: 1.0.0\nlizenz: MIT\nherausgeber: X\nkern: ">=1.9.0"\ngruppe:\n  kennung: beispiel\n  name: Beispiel\nmenue: []\nwidgets: []\neinstellungen: []\nrechte: []\nagenten: []\nereignisse: []\n';
    expect(manifestAusText(text).ok).toBe(true);
  });

  it('meldet ungültiges YAML mit deutschem Grund', () => {
    const ergebnis = manifestAusText('a: [');
    expect(!ergebnis.ok && ergebnis.grund).toContain('Kein gültiges YAML');
  });
});

describe('istManifestDokument', () => {
  it('erkennt manifest: 1 und unterscheidet es vom Block', () => {
    expect(istManifestDokument({ manifest: 1 })).toBe(true);
    expect(istManifestDokument(BLOCK)).toBe(false);
    expect(istManifestDokument({ cockpit: BLOCK })).toBe(false);
    expect(istManifestDokument(null)).toBe(false);
    expect(istManifestDokument([1])).toBe(false);
  });
});

describe('Beispielmanifest', () => {
  it('das Beispielmanifest in docs ist gültig', () => {
    const text = readFileSync('docs/beispiele/manifest/beispiel.cockpit-modul.yaml', 'utf8');
    const ergebnis = manifestAusText(text);
    expect(ergebnis.ok).toBe(true);
    if (ergebnis.ok) {
      expect(ergebnis.manifest.kennung).toBe('beispiel');
      expect(ergebnis.manifest.ansicht?.view).toBe('v_modul_beispiel');
    }
  });
});
