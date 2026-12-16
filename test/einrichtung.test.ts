/**
 * Die reine Regel des Ersteinrichtungs-Assistenten (COPI-259, E10): welche Schritte es gibt, welche Pflicht sind und in
 * welchem Zustand ein Schritt steht. Ohne Datenbank.
 */
import { describe, expect, it } from 'vitest';
import {
  AKTIONEN,
  domainPasst,
  einrichtungOffen,
  PFLICHT,
  SCHRITTE,
  schrittZustand,
  type EinrichtungsUmgebung,
  type Schritt,
} from '../src/einrichtung/schritte.js';

const ALLES: EinrichtungsUmgebung = { domain: 'cockpit.example.org', smtp: true, ki: true, passkeyVorhanden: false, aktiverAdmin: false };
const nichts = new Set<Schritt>();

describe('Schritte des Assistenten', () => {
  it('kennt die sechs Schritte in der Reihenfolge des Entwurfs; Pflicht sind Domain und SMTP', () => {
    expect(SCHRITTE).toEqual(['domain', 'passkey', 'smtp', 'ki-system', 'kanaele', 'betriebs-admin']);
    expect(PFLICHT).toEqual(['domain', 'smtp']);
  });

  it('ist offen, solange ein Pflichtschritt fehlt, und fertig, sobald alle Pflichtschritte da sind', () => {
    expect(einrichtungOffen(new Set())).toBe(true);
    expect(einrichtungOffen(new Set<Schritt>(['domain']))).toBe(true);
    expect(einrichtungOffen(new Set<Schritt>(['smtp', 'passkey', 'kanaele']))).toBe(true);
    expect(einrichtungOffen(new Set<Schritt>(['domain', 'smtp']))).toBe(false);
  });

  it('nennt einen erledigten Schritt erledigt, auch wenn die Umgebung ihn nicht mehr hergäbe', () => {
    expect(schrittZustand('smtp', { ...ALLES, smtp: false }, new Set<Schritt>(['smtp']))).toBe('erledigt');
  });

  it('nennt Domain und SMTP nicht möglich, wenn die Umgebung sie nicht gesetzt hat', () => {
    expect(schrittZustand('domain', { ...ALLES, domain: undefined }, nichts)).toBe('nicht-moeglich');
    expect(schrittZustand('smtp', { ...ALLES, smtp: false }, nichts)).toBe('nicht-moeglich');
    expect(schrittZustand('domain', ALLES, nichts)).toBe('offen');
    expect(schrittZustand('smtp', ALLES, nichts)).toBe('offen');
  });

  it('zählt einen vorhandenen Passkey und einen aktiven Betriebs-Admin als erledigt', () => {
    expect(schrittZustand('passkey', ALLES, nichts)).toBe('offen');
    expect(schrittZustand('passkey', { ...ALLES, passkeyVorhanden: true }, nichts)).toBe('erledigt');
    expect(schrittZustand('betriebs-admin', ALLES, nichts)).toBe('offen');
    expect(schrittZustand('betriebs-admin', { ...ALLES, aktiverAdmin: true }, nichts)).toBe('erledigt');
  });

  it('lässt KI-System und Kanäle offen, auch ohne Koordinator: sie lassen sich bestätigen oder überspringen', () => {
    expect(schrittZustand('ki-system', { ...ALLES, ki: false }, nichts)).toBe('offen');
    expect(schrittZustand('kanaele', ALLES, nichts)).toBe('offen');
  });

  it('erlaubt Überspringen nur bei optionalen Schritten; SMTP nur über die Testmail', () => {
    for (const schritt of PFLICHT) {
      expect(AKTIONEN[schritt]).not.toContain('ueberspringen');
    }
    expect(AKTIONEN.smtp).toEqual([]);
    expect(AKTIONEN.domain).toEqual(['bestaetigen']);
    expect(AKTIONEN.passkey).toEqual(['ueberspringen']);
    for (const schritt of ['ki-system', 'kanaele', 'betriebs-admin'] as const) {
      expect(AKTIONEN[schritt]).toEqual(['bestaetigen', 'ueberspringen']);
    }
  });
});

describe('domainPasst', () => {
  it('vergleicht nur den Host, ohne Port und ohne Beachtung der Schreibweise', () => {
    expect(domainPasst('cockpit.example.org', 'cockpit.example.org')).toBe(true);
    expect(domainPasst('cockpit.example.org', 'Cockpit.Example.org:443')).toBe(true);
    expect(domainPasst('cockpit.example.org', 'andere.example.org')).toBe(false);
    expect(domainPasst('cockpit.example.org', 'cockpit.example.org.boese.example')).toBe(false);
    expect(domainPasst('cockpit.example.org', undefined)).toBe(false);
    expect(domainPasst(undefined, 'cockpit.example.org')).toBe(false);
  });
});
