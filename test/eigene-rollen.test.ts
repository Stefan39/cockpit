/**
 * Eigene Rollen als Rechte-Bündel (COPI-259, `src/auth/eigene-rollen.ts`): die reinen Regeln ohne Datenbank.
 */
import { describe, expect, it } from 'vitest';
import { rechteBerechnen, type Zugang } from '../src/auth/berechtigung.js';
import { buendelPruefen, kernRechteAus, rechteKatalog, sichtbareModulKennungen, vergebenErlaubt, type EigeneRolle } from '../src/auth/eigene-rollen.js';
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

  it('lehnt ein Recht ab, das der Handelnde nicht hat', () => {
    expect(buendelPruefen({ rechte: ['technik_sehen'], module: [] }, ADMIN, katalog)).toEqual({ ok: false, grund: 'recht-fehlt' });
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
