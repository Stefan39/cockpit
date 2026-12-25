/**
 * Der Lizenzschlüssel gehört nur zum Installer (COPI-261): Kommt er trotzdem in die Umgebung des Cockpits, etwa über eine `env_file`
 * für alle Dienste, nimmt das Cockpit ihn vor allem anderen heraus. Modulcode läuft sonst im selben Prozess und könnte ihn lesen.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cockpitStarten } from '../src/server/index.js';
import { jsonLog } from '../src/server/json-log.js';
import { lizenzschluesselEntfernen } from '../src/server/lizenzschluessel.js';

const WERT = 'kunde:probewert-nur-hier';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('lizenzschluesselEntfernen', () => {
  it('entfernt ihn und warnt einmal, ohne den Wert', () => {
    const warnen = vi.spyOn(jsonLog, 'warn').mockImplementation(() => undefined);
    const umgebung: NodeJS.ProcessEnv = { COCKPIT_LIZENZSCHLUESSEL: WERT, COCKPIT_PRIVATE_QUELLE: 'https://module.example.com' };

    lizenzschluesselEntfernen(umgebung);
    lizenzschluesselEntfernen(umgebung);

    expect(umgebung).toEqual({ COCKPIT_PRIVATE_QUELLE: 'https://module.example.com' });
    expect(warnen).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warnen.mock.calls)).toContain('nur zum Installer');
    expect(JSON.stringify(warnen.mock.calls)).not.toContain('probewert');
  });

  it.each([{}, { COCKPIT_LIZENZSCHLUESSEL: '' }])('schweigt ohne Wert (%j)', (vorher) => {
    const warnen = vi.spyOn(jsonLog, 'warn').mockImplementation(() => undefined);
    const umgebung: NodeJS.ProcessEnv = { ...vorher };

    lizenzschluesselEntfernen(umgebung);

    expect(umgebung).toEqual({});
    expect(warnen).not.toHaveBeenCalled();
  });

  it('nimmt ihn beim Start des Cockpits heraus, bevor irgendetwas anderes geschieht', () => {
    vi.spyOn(jsonLog, 'warn').mockImplementation(() => undefined);
    vi.stubEnv('COCKPIT_LIZENZSCHLUESSEL', WERT);
    vi.stubEnv('DATABASE_URL', '');

    expect(() => cockpitStarten()).toThrow('DATABASE_URL ist nicht gesetzt');

    expect(process.env.COCKPIT_LIZENZSCHLUESSEL).toBeUndefined();
  });
});
