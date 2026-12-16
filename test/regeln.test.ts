import { describe, expect, it } from 'vitest';
import { rechteBerechnen, type Zugang } from '../src/auth/berechtigung.js';
import { aktiveWege, ereignisSichtbar, geltendeKanaele, type RegelZeile, type WegZeile } from '../src/ereignisse/regeln.js';
import type { EreignisArt } from '../src/module/manifest/registry.js';

const INFO: EreignisArt = { schluessel: 'kern.update-verfuegbar', modul: 'kern', name: 'Update verfügbar', schwere: 'info', recht: 'technik_sehen' };
const SICHERHEIT: EreignisArt = { schluessel: 'kern.anmeldung-neu', modul: 'kern', name: 'Neue Anmeldung', schwere: 'sicherheit' };
const MODULEREIGNIS: EreignisArt = { schluessel: 'akquise.treffer-neu', modul: 'akquise', name: 'Neuer Treffer', schwere: 'info' };
const MODULEREIGNIS_MIT_RECHT: EreignisArt = { schluessel: 'akquise.treffer-teuer', modul: 'akquise', name: 'Teurer Treffer', schwere: 'achtung', recht: 'akquise.lesen' };
const KERN_MIT_RECHT_MODULRECHT: EreignisArt = { schluessel: 'kern.x', modul: 'kern', name: 'X', schwere: 'info', recht: 'einladen' };

function zugang(rolle: 'betreuer' | 'betriebs_admin' | 'betrieb_mitarbeiter', id: string, zweiterFaktor = true): Zugang {
  return { angemeldet: true, rolle, zweiterFaktorAktiv: zweiterFaktor, benutzerId: id, rechte: rechteBerechnen({ rolle, zweiterFaktorAktiv: zweiterFaktor, betreiberInstanz: false }) };
}

describe('Instanzregeln', () => {
  const zeilen: RegelZeile[] = [
    { id: 1, schluessel: 'kern.freigabe-offen', kanalId: 10, aktiv: true },
    { id: 2, schluessel: 'kern.freigabe-offen', kanalId: 11, aktiv: true },
    { id: 3, schluessel: 'kern.update-verfuegbar', kanalId: 10, aktiv: true },
    { id: 4, schluessel: 'kern.freigabe-offen', kanalId: 11, aktiv: false },
  ];

  it('trifft nur den Schlüssel des Ereignisses', () => {
    expect(geltendeKanaele(zeilen, 'kern.update-verfuegbar')).toEqual([10]);
    expect(geltendeKanaele(zeilen, 'kern.anmeldung-neu')).toEqual([]);
  });

  it('zählt je Schlüssel und Kanal die jüngste Zeile: abgeschaltet gilt nicht mehr, wieder angeschaltet gilt wieder', () => {
    expect(geltendeKanaele(zeilen, 'kern.freigabe-offen')).toEqual([10]);
    expect(geltendeKanaele([...zeilen, { id: 5, schluessel: 'kern.freigabe-offen', kanalId: 11, aktiv: true }], 'kern.freigabe-offen')).toEqual([10, 11]);
  });

  it('ordnet nach der Nummer, nicht nach der Reihenfolge der Zeilen', () => {
    expect(geltendeKanaele([...zeilen].reverse(), 'kern.freigabe-offen')).toEqual([10]);
  });
});

describe('Persönliche Wege', () => {
  const zeilen: WegZeile[] = [
    { id: 1, benutzerId: 'anna', schluessel: 'kern.update-verfuegbar', weg: 'mail', aktiv: true },
    { id: 2, benutzerId: 'anna', schluessel: 'kern.update-verfuegbar', weg: 'push', aktiv: true },
    { id: 3, benutzerId: 'bert', schluessel: 'kern.update-verfuegbar', weg: 'mail', aktiv: true },
    { id: 4, benutzerId: 'anna', schluessel: 'kern.update-verfuegbar', weg: 'push', aktiv: false },
    { id: 5, benutzerId: 'anna', schluessel: 'kern.freigabe-offen', weg: 'mail', aktiv: true },
  ];

  it('ein abgeschalteter Weg zählt nicht', () => {
    expect(aktiveWege(zeilen, 'kern.update-verfuegbar')).toEqual([
      { benutzerId: 'anna', weg: 'mail' },
      { benutzerId: 'bert', weg: 'mail' },
    ]);
  });

  it('trifft nur den Schlüssel', () => {
    expect(aktiveWege(zeilen, 'kern.freigabe-offen')).toEqual([{ benutzerId: 'anna', weg: 'mail' }]);
    expect(aktiveWege(zeilen, 'kern.anmeldung-neu')).toEqual([]);
  });
});

describe('Sichtbarkeit eines Ereignisses für einen Nutzer', () => {
  const kern = new Set<string>();
  const mitAkquise = new Set(['akquise']);

  it('ein Kernereignis mit Recht sieht nur, wer das Recht hat', () => {
    expect(ereignisSichtbar(INFO, zugang('betreuer', 'b'), kern)).toBe(true);
    expect(ereignisSichtbar(INFO, zugang('betrieb_mitarbeiter', 'm'), kern)).toBe(false);
  });

  it('ein Kernereignis ohne Recht sieht jeder mit Sitzung und zweitem Faktor, sonst niemand', () => {
    expect(ereignisSichtbar({ schluessel: 'kern.y', modul: 'kern', name: 'Y', schwere: 'info' }, zugang('betrieb_mitarbeiter', 'm'), kern)).toBe(true);
    expect(ereignisSichtbar({ schluessel: 'kern.y', modul: 'kern', name: 'Y', schwere: 'info' }, zugang('betrieb_mitarbeiter', 'm', false), kern)).toBe(false);
    expect(ereignisSichtbar(INFO, { angemeldet: false, rolle: undefined, zweiterFaktorAktiv: false, benutzerId: undefined }, kern)).toBe(false);
  });

  it('ein Modulereignis sieht nur, wer das Modul sehen darf; ein Kernrecht im Ereignis gilt zusätzlich', () => {
    expect(ereignisSichtbar(MODULEREIGNIS, zugang('betriebs_admin', 'a'), mitAkquise)).toBe(true);
    expect(ereignisSichtbar(MODULEREIGNIS, zugang('betriebs_admin', 'a'), kern)).toBe(false);
    expect(ereignisSichtbar(KERN_MIT_RECHT_MODULRECHT, zugang('betrieb_mitarbeiter', 'm'), kern)).toBe(false);
    expect(ereignisSichtbar(KERN_MIT_RECHT_MODULRECHT, zugang('betriebs_admin', 'a'), kern)).toBe(true);
  });

  it('ein Modulrecht im Ereignis gilt mit dem sichtbaren Modul', () => {
    expect(ereignisSichtbar(MODULEREIGNIS_MIT_RECHT, zugang('betriebs_admin', 'a'), mitAkquise)).toBe(true);
    expect(ereignisSichtbar(MODULEREIGNIS_MIT_RECHT, zugang('betriebs_admin', 'a'), kern)).toBe(false);
  });

  it('ein Sicherheitsereignis sieht nur das eigene Konto', () => {
    expect(ereignisSichtbar(SICHERHEIT, zugang('betrieb_mitarbeiter', 'anna'), kern, 'anna')).toBe(true);
    expect(ereignisSichtbar(SICHERHEIT, zugang('betrieb_mitarbeiter', 'bert'), kern, 'anna')).toBe(false);
    expect(ereignisSichtbar(SICHERHEIT, zugang('betriebs_admin', 'admin'), kern, 'anna')).toBe(false);
  });

  it('ohne bestimmtes Ereignis (Liste unter Mein Konto) gelten Sicherheitsereignisse als die eigenen', () => {
    expect(ereignisSichtbar(SICHERHEIT, zugang('betrieb_mitarbeiter', 'anna'), kern)).toBe(true);
  });
});
