/**
 * Das Browser-Skript der Dashboards (`assets/js/dashboard.js`, COPI-259) ohne Browser: Platzhalter werden einzeln mit
 * ihrem Fragment gefüllt, ein hängender oder fehlerhafter Abruf zeigt nur bei sich den Fehlerzustand (Review Focus 4),
 * eine 404 nimmt den Platzhalter weg, und Ziehen sendet das Formular „verschieben" mit der Zielposition.
 */
import { describe, expect, it } from 'vitest';
import { widgetsLaden, ziehenVerdrahten, type DashboardDokument } from '../assets/js/dashboard.js';

interface FakeElement {
  attribute: Map<string, string>;
  innerHTML: string;
  entfernt: boolean;
  status: { textContent: string };
  getAttribute(name: string): string | null;
  setAttribute(name: string, wert: string): void;
  removeAttribute(name: string): void;
  hasAttribute(name: string): boolean;
  remove(): void;
  querySelector(auswahl: string): { textContent: string } | null;
}

function platzhalter(src: string): FakeElement {
  const attribute = new Map([
    ['data-widget-src', src],
    ['aria-busy', 'true'],
  ]);
  const status = { textContent: 'Wird geladen …' };
  return {
    attribute,
    innerHTML: '<p data-widget-status>Wird geladen …</p>',
    entfernt: false,
    status,
    getAttribute: (name) => attribute.get(name) ?? null,
    setAttribute: (name, wert) => {
      attribute.set(name, wert);
    },
    removeAttribute: (name) => {
      attribute.delete(name);
    },
    hasAttribute: (name) => attribute.has(name),
    remove() {
      this.entfernt = true;
    },
    querySelector: (auswahl) => (auswahl === '[data-widget-status]' ? status : null),
  };
}

const dokumentMit = (elemente: FakeElement[]) => ({ querySelectorAll: () => elemente }) as unknown as DashboardDokument;

const antwort = (status: number, text: string, redirected = false) => Promise.resolve({ status, redirected, text: () => Promise.resolve(text) } as Response);

describe('widgetsLaden', () => {
  it('ersetzt jeden Platzhalter einzeln durch sein Fragment', async () => {
    const a = platzhalter('/widget/kern.a');
    const b = platzhalter('/widget/kern.b?w=7');
    const abgerufen: string[] = [];
    const holen = ((adresse: string) => {
      abgerufen.push(adresse);
      return antwort(200, `<section data-widget="${adresse}"></section>`);
    }) as unknown as typeof fetch;

    await widgetsLaden(dokumentMit([a, b]), holen);

    expect(abgerufen).toEqual(['/widget/kern.a', '/widget/kern.b?w=7']);
    expect(a.innerHTML).toBe('<section data-widget="/widget/kern.a"></section>');
    expect(b.innerHTML).toBe('<section data-widget="/widget/kern.b?w=7"></section>');
    expect(a.hasAttribute('data-widget-src')).toBe(false);
    expect(a.hasAttribute('aria-busy')).toBe(false);
  });

  it('eine umgeleitete Antwort (Sitzung abgelaufen, die Anmeldeseite) zeigt den Fehlerzustand statt der Seite (Punkt 50)', async () => {
    const abgelaufen = platzhalter('/widget/kern.a');
    const holen = (() => antwort(200, '<html><form action="/anmelden"></form></html>', true)) as unknown as typeof fetch;

    await widgetsLaden(dokumentMit([abgelaufen]), holen);

    expect(abgelaufen.innerHTML).toBe('<p data-widget-status>Wird geladen …</p>');
    expect(abgelaufen.hasAttribute('data-widget-fehler')).toBe(true);
    expect(abgelaufen.status.textContent).toBe('Dieses Widget lässt sich gerade nicht laden.');
  });

  it('ein hängender Abruf endet nach dem Zeitlimit im Fehlerzustand, die anderen laden trotzdem (Review Focus 4)', async () => {
    const haengt = platzhalter('/widget/kern.langsam');
    const gut = platzhalter('/widget/kern.gut');
    const holen = ((adresse: string) => (adresse.endsWith('langsam') ? new Promise(() => undefined) : antwort(200, '<section>gut</section>'))) as unknown as typeof fetch;

    const beginn = Date.now();
    await widgetsLaden(dokumentMit([haengt, gut]), holen, 30);

    expect(Date.now() - beginn).toBeLessThan(2000);
    expect(gut.innerHTML).toBe('<section>gut</section>');
    expect(haengt.hasAttribute('data-widget-fehler')).toBe(true);
    expect(haengt.hasAttribute('aria-busy')).toBe(false);
    expect(haengt.status.textContent).toBe('Dieses Widget lässt sich gerade nicht laden.');
  });

  it('Status 404 nimmt den Platzhalter weg; ein anderer Status oder ein Netzfehler zeigt den Fehlerzustand', async () => {
    const weg = platzhalter('/widget/kern.weg');
    const kaputt = platzhalter('/widget/kern.kaputt');
    const netz = platzhalter('/widget/kern.netz');
    const holen = ((adresse: string) => {
      if (adresse.endsWith('weg')) {
        return antwort(404, 'nicht gefunden');
      }
      return adresse.endsWith('kaputt') ? antwort(500, 'Fehler') : Promise.reject(new TypeError('offline'));
    }) as unknown as typeof fetch;

    await widgetsLaden(dokumentMit([weg, kaputt, netz]), holen);

    expect(weg.entfernt).toBe(true);
    expect(kaputt.entfernt).toBe(false);
    expect(kaputt.hasAttribute('data-widget-fehler')).toBe(true);
    expect(kaputt.innerHTML).not.toContain('Fehler');
    expect(netz.hasAttribute('data-widget-fehler')).toBe(true);
  });

  it('hat 10 s als Standard-Zeitlimit', async () => {
    const { ZEITLIMIT_MS } = await import('../assets/js/dashboard.js');
    expect(ZEITLIMIT_MS).toBe(10_000);
  });
});

describe('ziehenVerdrahten', () => {
  type Hoerer = (ereignis: { preventDefault(): void; dataTransfer?: { setData(): void; effectAllowed: string } }) => void;
  function karte(id: string, position: string, gesendet: string[]) {
    const hoerer = new Map<string, Hoerer[]>();
    const nach = { value: '' };
    const formular = {
      requestSubmit: () => {
        gesendet.push(`${id}:${nach.value}`);
      },
      querySelector: (auswahl: string) => (auswahl === 'input[name="nach"]' ? nach : null),
    };
    return {
      ausloesen(art: string) {
        for (const h of hoerer.get(art) ?? []) {
          h({ preventDefault: () => undefined, dataTransfer: { setData: () => undefined, effectAllowed: '' } });
        }
      },
      getAttribute: (name: string) => (name === 'data-position' ? position : null),
      addEventListener: (art: string, h: Hoerer) => {
        hoerer.set(art, [...(hoerer.get(art) ?? []), h]);
      },
      classList: { add: () => undefined, remove: () => undefined },
      querySelector: (auswahl: string) => (auswahl === 'form[data-verschieben]' ? formular : null),
    };
  }

  it('Ziehen auf eine andere Karte sendet deren Formular „verschieben" mit nach=<Zielposition>', () => {
    const gesendet: string[] = [];
    const a = karte('a', '0', gesendet);
    const b = karte('b', '1', gesendet);
    const c = karte('c', '2', gesendet);
    ziehenVerdrahten({ querySelectorAll: (auswahl: string) => (auswahl === '[data-ziehen]' ? [a, b, c] : []) } as unknown as DashboardDokument);

    a.ausloesen('dragstart');
    c.ausloesen('dragover');
    c.ausloesen('drop');
    expect(gesendet).toEqual(['a:2']);

    b.ausloesen('dragstart');
    b.ausloesen('drop');
    expect(gesendet).toEqual(['a:2']);
  });
});
