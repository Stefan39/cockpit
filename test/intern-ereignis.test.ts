import { describe, expect, it, vi } from 'vitest';
import { datenGueltig, ereignisAusloesen } from '../src/ereignisse/ausloesen.js';
import { modulEreignisText } from '../src/ereignisse/glocke.js';
import { KERN_KATALOG } from '../src/ereignisse/kern-ereignisse.js';
import { modulEreignisArt, modulEreignisDaten } from '../src/intern/ereignis.js';
import type { EreignisArt } from '../src/module/manifest/registry.js';

const KATALOG: readonly EreignisArt[] = [
  ...KERN_KATALOG,
  { schluessel: 'wissen.idee-neu', modul: 'wissen', name: 'Neue Idee', schwere: 'achtung' },
  { schluessel: 'wissen.leck', modul: 'wissen', name: 'Leck', schwere: 'sicherheit' },
];

describe('Modul-Ereignisse (COPI-260, E6)', () => {
  it('findet nur Ereignisarten eines Moduls; kern.* und die Schwere sicherheit werden abgelehnt', () => {
    expect(modulEreignisArt('wissen.idee-neu', KATALOG)).toEqual({ ok: true, art: KATALOG.find((art) => art.schluessel === 'wissen.idee-neu') });
    expect(modulEreignisArt('kern.anmeldung-neu', KATALOG)).toEqual({ ok: false, fehler: 'schluessel_kern' });
    expect(modulEreignisArt('kern.gibtsnicht', KATALOG)).toEqual({ ok: false, fehler: 'schluessel_kern' });
    expect(modulEreignisArt('wissen.leck', KATALOG)).toEqual({ ok: false, fehler: 'schwere_nicht_erlaubt' });
    expect(modulEreignisArt('wissen.gibtsnicht', KATALOG)).toEqual({ ok: false, fehler: 'schluessel_unbekannt' });
  });

  it('kürzt den Titel um Leerraum und prüft die Daten; sonst undefined', () => {
    expect(modulEreignisDaten({ titel: '  Idee  ', idee: 'i-1' })).toEqual({ titel: 'Idee', idee: 'i-1' });
    expect(modulEreignisDaten(undefined)).toEqual({});
    expect(modulEreignisDaten({ titel: ' ' })).toBeUndefined();
    expect(modulEreignisDaten({ text: 'Ein Satz' })).toBeUndefined();
  });

  it('erlaubt daten.titel als einzigen Freitext und nur, wenn der Aufrufer es zulässt', () => {
    expect(datenGueltig({ titel: 'Eine <b>Idee</b> mit Leerzeichen' }, true)).toBe(true);
    expect(datenGueltig({ titel: 'x'.repeat(120) }, true)).toBe(true);
    expect(datenGueltig({ titel: '😀'.repeat(120) }, true)).toBe(true);
    expect(datenGueltig({ titel: 'x'.repeat(121) }, true)).toBe(false);
    expect(datenGueltig({ titel: ' x' }, true)).toBe(false);
    expect(datenGueltig({ titel: '' }, true)).toBe(false);
    expect(datenGueltig({ titel: 'a\u0000b' }, true)).toBe(false);
    for (const zeichen of ['\n', '\t', '\u0007', '\u202E', '\u2066', '\u200B', '\uFEFF']) {
      expect(datenGueltig({ titel: `a${zeichen}b` }, true)).toBe(false);
    }
    expect(datenGueltig({ titel: 3 }, true)).toBe(false);
    expect(datenGueltig({ titel: 'Ein Satz' })).toBe(false);
    expect(datenGueltig({ notiz: 'Ein Satz' }, true)).toBe(false);
  });

  it('ereignisAusloesen nimmt den Titel nur für Modul-Ereignisse an, nie für die des Kerns', async () => {
    const db = { query: vi.fn(() => Promise.resolve({ rows: [{ id: '7' }] })) };
    expect(await ereignisAusloesen(db as never, { schluessel: 'kern.update-verfuegbar', daten: { titel: 'Ein Satz' } }, KATALOG)).toBeUndefined();
    expect(await ereignisAusloesen(db as never, { schluessel: 'wissen.idee-neu', daten: { titel: 'Ein Satz' } }, KATALOG, { mail: false })).toBe(7);
  });

  it('nennt in der Glocke den Namen der Ereignisart und den Titel, wenn es einen gibt', () => {
    expect(modulEreignisText('Neue Idee', { titel: 'Dark Mode' })).toBe('Neue Idee: Dark Mode');
    expect(modulEreignisText('Neue Idee', { idee: 'i-1' })).toBe('Neue Idee');
  });
});
