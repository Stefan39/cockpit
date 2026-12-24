/**
 * Eigene Rollen als Rechte-Bündel (COPI-259, `src/auth/eigene-rollen.ts`): die reinen Regeln ohne Datenbank.
 */
import { describe, expect, it } from 'vitest';
import { rechteBerechnen, type Zugang } from '../src/auth/berechtigung.js';
import { buendelPruefen, kernRechteAus, rechteKatalog, sichtbareModulKennungen, vergebenErlaubt, wirksameRolle, type EigeneRolle } from '../src/auth/eigene-rollen.js';
import { modulBlockAusText } from '../src/module/block.js';
import { manifestAusBlock } from '../src/module/manifest/aus-block.js';
import type { RegistriertesModul, RegistryStand } from '../src/module/manifest/registry.js';

function modul(kennung: string, rollen: string, art = 'fach'): RegistriertesModul {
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
    ausBestand: true,
    betreuerZugriff: 'aus',
    viewSchema: 'cockpit',
    installiert: false,
    block: ergebnis.block,
    manifest: { ...manifest, name: kennung.toUpperCase(), rechte: [{ kennung: 'lesen', name: 'Lesen', beschreibung: 'Darf lesen' }] },
  };
}

const STAND: RegistryStand = { module: [modul('akquise', 'betriebs_admin'), modul('geheim', 'betreuer')], fehlerhafte: [] };

function zugang(rolle: 'betriebs_admin' | 'betrieb_mitarbeiter' | 'betreuer'): Zugang {
  return { angemeldet: true, zweiterFaktorAktiv: true, benutzerId: 'x', rolle, betreiberInstanz: false, rechte: rechteBerechnen({ rolle, zweiterFaktorAktiv: true, betreiberInstanz: false }) };
}

const ADMIN = zugang('betriebs_admin');
const sichtbar = (z: Zugang): RegistryStand => ({ ...STAND, module: STAND.module.filter((m) => sichtbareModulKennungen(STAND, z).has(m.kennung)) });

describe('rechteKatalog', () => {
  it('führt Kernrechte ohne Rohbefunde und die Rechte der Module', () => {
    const katalog = rechteKatalog(STAND);
    expect(katalog.kern).toContain('einladen');
    expect(katalog.kern).not.toContain('rohbefunde_sehen');
    expect(katalog.module[0]).toEqual({ kennung: 'akquise', name: 'AKQUISE', rechte: [{ schluessel: 'akquise.lesen', name: 'Lesen' }] });
  });
});

describe('buendelPruefen', () => {
  const katalog = rechteKatalog(sichtbar(ADMIN));

  it('lässt Rechte des Handelnden und ein Modul zu, das er sieht', () => {
    expect(buendelPruefen({ rechte: ['einladen', 'akquise.lesen'], module: ['akquise'] }, ADMIN, katalog)).toEqual({ ok: true });
  });

  it('lehnt rohbefunde_sehen ab, auch beim Betreuer', () => {
    expect(buendelPruefen({ rechte: ['rohbefunde_sehen'], module: [] }, ADMIN, katalog)).toEqual({ ok: false, grund: 'nicht-buendelbar' });
    const betreuer = zugang('betreuer');
    expect(buendelPruefen({ rechte: ['rohbefunde_sehen'], module: [] }, betreuer, rechteKatalog(sichtbar(betreuer)))).toEqual({ ok: false, grund: 'nicht-buendelbar' });
  });

  it('lehnt Rechte jenseits des Betriebs-Admins ab, auch wenn der Handelnde sie hat (Betreiber-Instanz, Vertretung)', () => {
    const betreiber: Zugang = { ...zugang('betreuer'), betreiberInstanz: true, rechte: rechteBerechnen({ rolle: 'betreuer', zweiterFaktorAktiv: true, betreiberInstanz: true }) };
    const kat = rechteKatalog(sichtbar(betreiber));
    expect(kat.kern).not.toContain('technik_sehen');
    for (const recht of ['technik_sehen', 'update_beantragen', 'betriebs_admins_betreuen', 'rollen_aendern']) {
      expect(buendelPruefen({ rechte: [recht], module: [] }, betreiber, kat), recht).toEqual({ ok: false, grund: 'nicht-buendelbar' });
    }
    expect(buendelPruefen({ rechte: ['einladen', 'rollen_verwalten'], module: [] }, betreiber, kat)).toEqual({ ok: true });
  });

  it('lehnt ein Recht ab, das der Handelnde nicht hat', () => {
    expect(buendelPruefen({ rechte: ['einladen'], module: [] }, zugang('betrieb_mitarbeiter'), katalog)).toEqual({ ok: false, grund: 'recht-fehlt' });
  });

  it('lehnt ein unbekanntes Recht und ein unbekanntes Modul ab', () => {
    expect(buendelPruefen({ rechte: ['akquise.loeschen'], module: [] }, ADMIN, katalog)).toEqual({ ok: false, grund: 'unbekannt' });
    expect(buendelPruefen({ rechte: [], module: ['gibt-es-nicht'] }, ADMIN, katalog)).toEqual({ ok: false, grund: 'unbekannt' });
  });

  it('lehnt ein Modul ab, das der Handelnde nicht sehen darf', () => {
    expect(buendelPruefen({ rechte: [], module: ['geheim'] }, ADMIN, katalog)).toEqual({ ok: false, grund: 'unbekannt' });
    expect(buendelPruefen({ rechte: ['geheim.lesen'], module: [] }, ADMIN, katalog)).toEqual({ ok: false, grund: 'unbekannt' });
  });
});

describe('vergebenErlaubt', () => {
  const rolle = (rechte: string[], module: string[]): EigeneRolle => ({ id: 1, name: 'Vertrieb', rechte, module });
  const modulSicht = sichtbareModulKennungen(STAND, ADMIN);

  it('erlaubt eine Rolle, deren Rechte und Module der Handelnde hat', () => {
    expect(vergebenErlaubt(rolle(['einladen', 'akquise.lesen'], ['akquise']), ADMIN, modulSicht)).toBe(true);
  });

  it('verbietet sie, wenn die Rolle ein Recht hat, das der Handelnde nicht hat', () => {
    expect(vergebenErlaubt(rolle(['technik_sehen'], []), ADMIN, modulSicht)).toBe(false);
    expect(vergebenErlaubt(rolle(['einladen'], []), zugang('betrieb_mitarbeiter'), modulSicht)).toBe(false);
  });

  it('wirksameRolle lässt Kernrechte jenseits der Bündel-Grenze weg: sie gewähren nichts und sperren nichts', () => {
    const wirksam = wirksameRolle(rolle(['technik_sehen', 'einladen', 'akquise.lesen'], ['akquise']), STAND);
    expect(wirksam.rechte).toEqual(['einladen', 'akquise.lesen']);
    expect(vergebenErlaubt(wirksam, ADMIN, modulSicht)).toBe(true);
  });

  it('verbietet sie, wenn ein Modul oder Modulrecht außerhalb der Sicht des Handelnden liegt', () => {
    expect(vergebenErlaubt(rolle([], ['geheim']), ADMIN, modulSicht)).toBe(false);
    expect(vergebenErlaubt(rolle(['geheim.lesen'], []), ADMIN, modulSicht)).toBe(false);
  });
});

describe('kernRechteAus', () => {
  it('nimmt nur Kernrechte, einmal, und nie rohbefunde_sehen', () => {
    const rollen: EigeneRolle[] = [
      { id: 1, name: 'A', rechte: ['einladen', 'akquise.lesen', 'rohbefunde_sehen'], module: [] },
      { id: 2, name: 'B', rechte: ['einladen'], module: [] },
    ];
    expect(kernRechteAus(rollen)).toEqual(['einladen']);
  });
});
