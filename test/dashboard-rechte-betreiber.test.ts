import { describe, expect, it } from 'vitest';
import { hatRecht } from '../src/auth/berechtigung.js';
import { zugangFuerRolle } from '../src/dashboard/dashboard-rechte.js';
import type { RegistryStand } from '../src/module/manifest/registry.js';

const OHNE_MODULE: RegistryStand = { module: [], fehlerhafte: [] };

describe('zugangFuerRolle und die Betreiber-Instanz (COPI-259)', () => {
  it('gibt dem Betreuer der Betreiber-Instanz betreuer_zugriff_freigeben', () => {
    expect(hatRecht(zugangFuerRolle('betreuer', OHNE_MODULE, true), 'betreuer_zugriff_freigeben')).toBe(true);
  });

  it('gibt dem Betreuer eines Kunden weder das Recht noch benutzer_sehen', () => {
    expect(hatRecht(zugangFuerRolle('betreuer', OHNE_MODULE), 'betreuer_zugriff_freigeben')).toBe(false);
    expect(hatRecht(zugangFuerRolle('betreuer', OHNE_MODULE), 'benutzer_sehen')).toBe(false);
  });
});
