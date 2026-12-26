/**
 * Die Verdrahtung des Neuladens (COPI-261): Das Skript wird mit nachgebautem `document` und `window` geladen, wie im Browser.
 * Die Bausteine einzeln prüft `pwa-skript.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const SEITE = 'https://cockpit.example.com/verwaltung/system/module/pruefung/1';

/** Der Server antwortet auf `/gesund`, die Seite selbst aber mit 404 (etwa weil das Recht entzogen ist). */
let gesund: boolean;
const fetchen = vi.fn((ziel: string) => Promise.resolve({ ok: ziel === '/gesund' && gesund, status: ziel === '/gesund' ? 200 : 404 }));
const replace = vi.fn();
const reload = vi.fn();
let geplant: (() => Promise<void>)[];
let takte: (() => Promise<void>)[];

async function laden(elemente: Record<string, unknown>): Promise<void> {
  vi.stubGlobal('document', {
    visibilityState: 'visible',
    activeElement: null,
    querySelector: (auswahl: string) => elemente[auswahl] ?? null,
    querySelectorAll: () => [],
    addEventListener: () => undefined,
  });
  vi.stubGlobal('window', {
    location: { href: SEITE, hash: '', replace, reload },
    fetch: fetchen,
    setTimeout: (weiter: () => Promise<void>) => void geplant.push(weiter),
    setInterval: (weiter: () => Promise<void>) => void takte.push(weiter),
  });
  vi.stubGlobal('navigator', { onLine: true });
  vi.resetModules();
  await import('../assets/js/pwa.js');
}

beforeEach(() => {
  gesund = true;
  geplant = [];
  takte = [];
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('wartende Seite (meta neu-laden)', () => {
  it('fragt nach dem Takt /gesund und lädt dann das Ziel, auch wenn die Seite selbst 404 gäbe', async () => {
    await laden({ 'meta[name="neu-laden"]': { content: '3; url=/seite' } });

    expect(geplant).toHaveLength(1);
    await geplant[0]?.();

    expect(fetchen.mock.calls.map(([ziel]) => ziel)).toEqual(['/gesund']);
    expect(replace.mock.calls).toEqual([['/seite']]);
  });
});

describe('selbst aktualisierende Seite (data-aktualisieren)', () => {
  it('lädt erst neu, wenn /gesund antwortet', async () => {
    const jetzt = vi.spyOn(Date, 'now').mockReturnValue(0);
    await laden({ '[data-aktualisieren]': { dataset: { aktualisieren: '60' } } });
    jetzt.mockReturnValue(61_000);

    gesund = false;
    await takte[0]?.();
    expect(fetchen.mock.calls.map(([ziel]) => ziel)).toEqual(['/gesund']);
    expect(reload).not.toHaveBeenCalled();

    gesund = true;
    await takte[0]?.();
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
