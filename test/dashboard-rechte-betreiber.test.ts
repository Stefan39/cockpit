import { describe, expect, it } from 'vitest';
import { hatRecht } from '../src/auth/berechtigung.js';
import { zugangFuerRolle } from '../src/dashboard/dashboard-rechte.js';

describe('zugangFuerRolle und die Betreiber-Instanz (COPI-259)', () => {
  it('gibt dem Betreuer der Betreiber-Instanz betreuer_zugriff_freigeben', () => {
    expect(hatRecht(zugangFuerRolle('betreuer', true), 'betreuer_zugriff_freigeben')).toBe(true);
  });

  it('gibt dem Betreuer eines Kunden weder das Recht noch benutzer_sehen', () => {
    expect(hatRecht(zugangFuerRolle('betreuer'), 'betreuer_zugriff_freigeben')).toBe(false);
    expect(hatRecht(zugangFuerRolle('betreuer'), 'benutzer_sehen')).toBe(false);
  });
});
