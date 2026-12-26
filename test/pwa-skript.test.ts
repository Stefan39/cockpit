/**
 * Das Browser-Skript der installierbaren App (`assets/js/pwa.js`, COPI-58): ob Benachrichtigungen auf diesem Gerät
 * gehen, und ob es ein iPhone oder iPad ist — auch eines, das sich als Mac ausgibt.
 */
import { describe, expect, it, vi } from 'vitest';
import { bereichOffen, formularBeschaeftigt, glockeEscape, glockeReiterWaehlen, gelesenNachladen, istIos, naechsterReiter, neuLadenFaellig, neuLadenLesen, neuLadenPause, pushZugang, schluesselBytes, schubladeVerdrahten, symbolZahl, aktualisierenVersuchen, erreichbar, wartenUndLaden, type FormularDokument, type PushUmgebung, type SchubladeDokument } from '../assets/js/pwa.js';
import { vapidErzeugen } from '../src/chat/push.js';

const DESKTOP: PushUmgebung = { ios: false, standalone: false, serviceWorker: true, pushManager: true, notification: true, erlaubnis: 'default' };

describe('pushZugang', () => {
  it.each<[string, Partial<PushUmgebung>, string]>([
    ['Desktop-Browser, noch nicht gefragt', {}, 'moeglich'],
    ['erteilte Berechtigung', { erlaubnis: 'granted' }, 'erlaubt'],
    ['verweigerte Berechtigung', { erlaubnis: 'denied' }, 'abgelehnt'],
    ['iPhone im Safari-Tab', { ios: true, standalone: false }, 'home_bildschirm'],
    ['iPhone im Safari-Tab, auch wenn es Push kennte', { ios: true, standalone: false, erlaubnis: 'granted' }, 'home_bildschirm'],
    ['iPhone vom Home-Bildschirm, ab iOS 16.4', { ios: true, standalone: true }, 'moeglich'],
    ['iPhone vom Home-Bildschirm, vor iOS 16.4 (kein PushManager)', { ios: true, standalone: true, pushManager: false }, 'nicht_unterstuetzt'],
    ['Browser ohne Service Worker', { serviceWorker: false }, 'nicht_unterstuetzt'],
    ['Browser ohne Notification', { notification: false, erlaubnis: undefined }, 'nicht_unterstuetzt'],
  ])('%s: %s', (_fall, teil, erwartet) => {
    expect(pushZugang({ ...DESKTOP, ...teil })).toBe(erwartet);
  });
});

describe('schluesselBytes', () => {
  it('macht aus dem öffentlichen VAPID-Schlüssel die 65 Bytes, die applicationServerKey braucht', () => {
    const { oeffentlich } = vapidErzeugen();
    const bytes = schluesselBytes(oeffentlich);
    expect(bytes).toHaveLength(65);
    expect(bytes[0]).toBe(0x04);
    expect(Buffer.from(bytes).toString('base64url')).toBe(oeffentlich);
  });
});

describe('istIos', () => {
  it.each<[string, string, string, number, boolean]>([
    ['iPhone', 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15', 'iPhone', 5, true],
    ['iPad (alte Kennung)', 'Mozilla/5.0 (iPad; CPU OS 15_0 like Mac OS X)', 'iPad', 5, true],
    ['iPad, das sich als Mac ausgibt', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15', 'MacIntel', 5, true],
    ['echter Mac', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15', 'MacIntel', 0, false],
    ['Android', 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/128.0', 'Linux armv8l', 5, false],
  ])('%s', (_fall, userAgent, plattform, punkte, erwartet) => {
    expect(istIos(userAgent, plattform, punkte)).toBe(erwartet);
  });
});

describe('neuLadenFaellig (COPI-105)', () => {
  const BASIS = { jetzt: 200_000, geladenUm: 100_000, taktSekunden: 60, sichtbar: true, online: true, beschaeftigt: false };

  it('lädt neu, wenn der Stand älter als der Takt ist', () => {
    expect(neuLadenFaellig(BASIS)).toBe(true);
  });

  it.each<[string, Partial<typeof BASIS>]>([
    ['solange der Stand jünger als der Takt ist', { jetzt: 159_999 }],
    ['wenn die Seite nicht sichtbar ist (Hintergrund, anderer Tab)', { sichtbar: false }],
    ['ohne Netz: sonst stünde eine Fehlerseite statt des alten Stands da', { online: false }],
    ['während ein Formular bearbeitet wird', { beschaeftigt: true }],
    ['bei unbrauchbarem Takt', { taktSekunden: Number.NaN }],
    ['bei einem Takt unter 15 s (Tippfehler im Markup)', { taktSekunden: 5 }],
  ])('lädt nicht neu %s', (_fall, teil) => {
    expect(neuLadenFaellig({ ...BASIS, ...teil })).toBe(false);
  });
});

describe('formularBeschaeftigt (COPI-105)', () => {
  const feld = (teil: Record<string, unknown> = {}) => ({ tagName: 'INPUT', type: 'text', value: '', defaultValue: '', checked: false, defaultChecked: false, isContentEditable: false, ...teil });
  const dokument = (felder: unknown[], aktiv: unknown = null) => ({ activeElement: aktiv, querySelectorAll: () => felder }) as unknown as FormularDokument;

  it('ist frei ohne Fokus und ohne Änderung', () => {
    expect(formularBeschaeftigt(dokument([feld(), feld({ type: 'checkbox' })]))).toBe(false);
  });

  it.each<[string, unknown[], unknown]>([
    ['ein Eingabefeld den Fokus hat', [feld()], feld()],
    ['ein Textfeld den Fokus hat', [], feld({ tagName: 'TEXTAREA' })],
    ['eine Auswahl den Fokus hat', [], feld({ tagName: 'SELECT' })],
    ['ein Feld geändert ist', [feld({ value: 'Entwurf' })], null],
    ['ein Häkchen geändert ist', [feld({ type: 'checkbox', checked: true })], null],
    ['eine Auswahl geändert ist', [feld({ tagName: 'SELECT', type: 'select-one', defaultValue: undefined, options: [{ selected: false, defaultSelected: true }, { selected: true, defaultSelected: false }] })], null],
  ])('ist beschäftigt, wenn %s', (_fall, felder, aktiv) => {
    expect(formularBeschaeftigt(dokument(felder, aktiv))).toBe(true);
  });

  it('zählt eine unveränderte Auswahl nicht', () => {
    expect(formularBeschaeftigt(dokument([feld({ tagName: 'SELECT', type: 'select-one', defaultValue: undefined, options: [{ selected: true, defaultSelected: true }] })]))).toBe(false);
  });

  it('zählt versteckte Felder (Token im Formular) nicht', () => {
    expect(formularBeschaeftigt(dokument([feld({ type: 'hidden', value: 'abc', defaultValue: '' })]))).toBe(false);
  });

  it('zählt einen fokussierten Knopf oder Link nicht', () => {
    expect(formularBeschaeftigt(dokument([], feld({ tagName: 'BUTTON' })))).toBe(false);
    expect(formularBeschaeftigt(dokument([], feld({ tagName: 'A' })))).toBe(false);
  });
});

describe('symbolZahl (COPI-116)', () => {
  it('nimmt nur eine ganze Zahl ab 0 aus dem Attribut des Badges', () => {
    expect(symbolZahl('0')).toBe(0);
    expect(symbolZahl('7')).toBe(7);
    expect(symbolZahl('120')).toBe(120);
    expect(symbolZahl('-1')).toBeUndefined();
    expect(symbolZahl('1.5')).toBeUndefined();
    expect(symbolZahl('')).toBeUndefined();
    expect(symbolZahl(undefined)).toBeUndefined();
    expect(symbolZahl('99+')).toBeUndefined();
  });
});

describe('bereichOffen (COPI-122)', () => {
  it.each<[string | null, boolean, boolean]>([
    ['auf', false, true],
    ['zu', true, false],
    [null, true, true],
    [null, false, false],
    ['unsinn', true, true],
  ])('gemerkt %j, Server offen %s → %s', (gemerkt, standard, erwartet) => {
    expect(bereichOffen(gemerkt, standard)).toBe(erwartet);
  });
});

describe('schubladeVerdrahten (COPI-259)', () => {
  type Hoerer = (ereignis: { preventDefault(): void }) => void;
  function element(name: string, protokoll: string[]) {
    const hoerer: Hoerer[] = [];
    const attribute = new Map<string, string>();
    return {
      attribute,
      verhindert: 0,
      klick() {
        const ereignis = {
          preventDefault: () => {
            this.verhindert += 1;
          },
        };
        hoerer.forEach((h) => h(ereignis));
      },
      setAttribute: (schluessel: string, wert: string) => {
        attribute.set(schluessel, wert);
      },
      removeAttribute: (schluessel: string) => {
        attribute.delete(schluessel);
      },
      addEventListener: (_art: 'click', h: Hoerer) => {
        hoerer.push(h);
      },
      focus: () => {
        protokoll.push(`fokus:${name}`);
      },
    };
  }

  function aufbau(mitKnopf = true, startHash = '') {
    const protokoll: string[] = [];
    const knopf = element('knopf', protokoll);
    const hintergrund = element('hintergrund', protokoll);
    const zu = element('zu', protokoll);
    const ersterLink = element('link', protokoll);
    const spalte = element('spalte', protokoll);
    const sprunglink = element('sprunglink', protokoll);
    const schublade = element('schublade', protokoll);
    const elemente = new Map([
      ['[data-schublade-oeffnen]', mitKnopf ? knopf : null],
      ['#schublade a[href]', ersterLink],
      ['#schublade', schublade],
      ['.app-spalte', spalte],
      ['a.ueberspringen', sprunglink],
    ]);
    const klassen = new Set<string>();
    let taste: ((ereignis: { key: string; defaultPrevented?: boolean }) => void) | undefined;
    const abfragen: string[] = [];
    const ersetzt: string[] = [];
    const wurzel = new Set<string>();
    const location = { hash: startHash, pathname: '/seite', search: '?a=1' };
    let breitHoerer: ((ereignis: { matches: boolean }) => void) | undefined;
    const dokument: SchubladeDokument = {
      documentElement: { classList: { add: (k) => wurzel.add(k) } },
      defaultView: {
        location,
        history: {
          replaceState: (_zustand, _titel, adresse) => {
            ersetzt.push(adresse);
            location.hash = '';
          },
        },
        matchMedia: (abfrage) => {
          abfragen.push(abfrage);
          return {
            addEventListener: (_art, h) => {
              breitHoerer = h;
            },
          };
        },
      },
      body: { classList: { add: (k) => klassen.add(k), remove: (k) => klassen.delete(k) } },
      querySelector: (auswahl) => elemente.get(auswahl) ?? null,
      querySelectorAll: () => [hintergrund, zu],
      addEventListener: (_art, h) => {
        taste = h;
      },
    };
    schubladeVerdrahten(dokument);
    return { knopf, hintergrund, zu, spalte, sprunglink, schublade, klassen, protokoll, abfragen, wurzel, ersetzt, location, taste: (key: string, defaultPrevented = false) => taste?.({ key, defaultPrevented }), breit: (matches: boolean) => breitHoerer?.({ matches }) };
  }

  it('öffnet mit dem Knopf: aria-expanded true, Klasse am body, Fokus in die Schublade', () => {
    const { knopf, klassen, protokoll } = aufbau();

    knopf.klick();

    expect(knopf.attribute.get('aria-expanded')).toBe('true');
    expect(klassen.has('schublade-offen')).toBe(true);
    expect(protokoll).toEqual(['fokus:link']);
  });

  it('verhindert den Sprung zu #schublade, den der Link ohne Skript auslöst, beim Öffnen und Schließen', () => {
    const { knopf, zu, hintergrund } = aufbau();

    knopf.klick();
    expect(knopf.verhindert).toBe(1);
    zu.klick();
    expect(zu.verhindert).toBe(1);
    hintergrund.klick();
    expect(hintergrund.verhindert).toBe(1);
  });

  it('schließt beim Wechsel über die lg-Grenze, ohne den Fokus zu bewegen, und hebt inert auf', () => {
    const lage = aufbau();
    expect(lage.abfragen).toEqual(['(min-width: 1024px)']);
    lage.knopf.klick();
    lage.protokoll.length = 0;

    lage.breit(false);
    expect(lage.klassen.has('schublade-offen')).toBe(true);

    lage.breit(true);
    expect(lage.klassen.has('schublade-offen')).toBe(false);
    expect(lage.knopf.attribute.get('aria-expanded')).toBe('false');
    expect(lage.spalte.attribute.has('inert')).toBe(false);
    expect(lage.sprunglink.attribute.has('inert')).toBe(false);
    expect(lage.protokoll).toEqual([]);

    lage.breit(true);
    expect(lage.protokoll).toEqual([]);
  });

  it('markiert <html> mit schublade-js, damit der :target-Rückfall nur ohne Skript gilt', () => {
    expect(aufbau().wurzel.has('schublade-js')).toBe(true);
  });

  it('startet offen, wenn #schublade in der Adresse steht, und entfernt den Anker beim Schließen (Escape und Schließen-Knopf)', () => {
    for (const schliessen of [(l: ReturnType<typeof aufbau>) => l.taste('Escape'), (l: ReturnType<typeof aufbau>) => l.zu.klick()]) {
      const lage = aufbau(true, '#schublade');
      expect(lage.klassen.has('schublade-offen')).toBe(true);
      expect(lage.knopf.attribute.get('aria-expanded')).toBe('true');
      expect(lage.spalte.attribute.get('inert')).toBe('');

      schliessen(lage);

      expect(lage.klassen.has('schublade-offen')).toBe(false);
      expect(lage.spalte.attribute.has('inert')).toBe(false);
      expect(lage.ersetzt).toEqual(['/seite?a=1']);
      expect(lage.location.hash).toBe('');
    }
  });

  it('lässt fremde Anker beim Schließen stehen', () => {
    const lage = aufbau(true, '#andere');
    lage.knopf.klick();
    lage.taste('Escape');
    expect(lage.ersetzt).toEqual([]);
  });

  it('hält den Fokus in der offenen Schublade: Seite und Sprunglink inert, Schublade ein modaler Dialog', () => {
    const { knopf, spalte, sprunglink, schublade } = aufbau();

    knopf.klick();

    expect(spalte.attribute.get('inert')).toBe('');
    expect(sprunglink.attribute.get('inert')).toBe('');
    expect(schublade.attribute.get('role')).toBe('dialog');
    expect(schublade.attribute.get('aria-modal')).toBe('true');
  });

  it('hebt inert und die Dialog-Rolle beim Schließen wieder auf', () => {
    const { knopf, zu, spalte, sprunglink, schublade } = aufbau();
    knopf.klick();

    zu.klick();

    expect(spalte.attribute.has('inert')).toBe(false);
    expect(sprunglink.attribute.has('inert')).toBe(false);
    expect(schublade.attribute.has('role')).toBe(false);
    expect(schublade.attribute.has('aria-modal')).toBe(false);
  });

  it.each(['hintergrund', 'zu'] as const)('schließt mit %s und gibt den Fokus an den Menüknopf zurück', (wer) => {
    const lage = aufbau();
    lage.knopf.klick();
    lage.protokoll.length = 0;

    lage[wer].klick();

    expect(lage.knopf.attribute.get('aria-expanded')).toBe('false');
    expect(lage.klassen.has('schublade-offen')).toBe(false);
    expect(lage.protokoll).toEqual(['fokus:knopf']);
  });

  it('schließt mit Escape, aber nur, wenn sie offen ist, und ignoriert andere Tasten', () => {
    const lage = aufbau();

    lage.taste('Escape');
    expect(lage.protokoll).toEqual([]);

    lage.knopf.klick();
    lage.protokoll.length = 0;
    lage.taste('Enter');
    expect(lage.klassen.has('schublade-offen')).toBe(true);

    lage.taste('Escape');
    expect(lage.klassen.has('schublade-offen')).toBe(false);
    expect(lage.knopf.attribute.get('aria-expanded')).toBe('false');
    expect(lage.protokoll).toEqual(['fokus:knopf']);
  });

  it('lässt sie bei Escape offen, wenn die Glocke den Tastendruck schon genommen hat (nur das oberste Element schließt)', () => {
    const lage = aufbau();
    lage.knopf.klick();

    lage.taste('Escape', true);
    expect(lage.klassen.has('schublade-offen')).toBe(true);

    lage.taste('Escape');
    expect(lage.klassen.has('schublade-offen')).toBe(false);
  });

  it('tut nichts ohne Menüknopf', () => {
    const lage = aufbau(false);

    lage.taste('Escape');

    expect(lage.klassen.size).toBe(0);
  });
});

describe('glockeReiterWaehlen (COPI-259)', () => {
  function reiterReihe() {
    return ['alle', 'nachrichten', 'meldungen'].map((reiter) => {
      const attribute = new Map<string, string>([['aria-selected', String(reiter === 'alle')]]);
      return {
        dataset: { reiter },
        attribute: (name: string) => attribute.get(name),
        setAttribute: (name: string, wert: string) => {
          attribute.set(name, wert);
        },
      };
    });
  }

  it('wählt genau einen Reiter, setzt den Tab-Stopp und blendet die Liste über data-reiter', () => {
    const reiter = reiterReihe();
    const liste: { dataset: { reiter?: string } } = { dataset: {} };

    const gewaehlt = glockeReiterWaehlen(reiter, liste, 'meldungen');

    expect(gewaehlt).toBe(reiter[2]);
    expect(reiter.map((eintrag) => eintrag.attribute('aria-selected'))).toEqual(['false', 'false', 'true']);
    expect(reiter.map((eintrag) => eintrag.attribute('tabindex'))).toEqual(['-1', '-1', '0']);
    expect(liste.dataset.reiter).toBe('meldungen');
  });

  it('verweist das Tabpanel (die Liste) auf den gewählten Reiter', () => {
    const reiter = reiterReihe().map((eintrag) => ({ ...eintrag, id: `posteingang-reiter-${eintrag.dataset.reiter}` }));
    const attribute = new Map<string, string>();
    const liste = { dataset: {} as { reiter?: string }, setAttribute: (name: string, wert: string) => attribute.set(name, wert) };

    glockeReiterWaehlen(reiter, liste, 'nachrichten');

    expect(attribute.get('aria-labelledby')).toBe('posteingang-reiter-nachrichten');
  });

  it('nimmt mit „alle" den Filter wieder weg', () => {
    const reiter = reiterReihe();
    const liste: { dataset: { reiter?: string } } = { dataset: { reiter: 'nachrichten' } };

    glockeReiterWaehlen(reiter, liste, 'alle');

    expect(liste.dataset.reiter).toBeUndefined();
    expect(reiter[0]?.attribute('aria-selected')).toBe('true');
  });

  it('lässt bei einer unbekannten Wahl alles, wie es ist', () => {
    const reiter = reiterReihe();
    const liste: { dataset: { reiter?: string } } = { dataset: { reiter: 'nachrichten' } };

    expect(glockeReiterWaehlen(reiter, liste, 'irgendwas')).toBeUndefined();
    expect(liste.dataset.reiter).toBe('nachrichten');
    expect(reiter[0]?.attribute('aria-selected')).toBe('true');
  });
});

describe('naechsterReiter (COPI-259)', () => {
  it.each<[number, string, number | undefined]>([
    [0, 'ArrowRight', 1],
    [2, 'ArrowRight', 0],
    [0, 'ArrowLeft', 2],
    [1, 'ArrowLeft', 0],
    [1, 'Home', 0],
    [1, 'End', 2],
    [1, 'Enter', undefined],
  ])('von %i mit %s zu %s', (index, taste, erwartet) => {
    expect(naechsterReiter(index, taste, 3)).toBe(erwartet);
  });
});

describe('glockeEscape (Punkt 26)', () => {
  function glocke() {
    const protokoll: string[] = [];
    const zusammenfassung = { focus: () => protokoll.push('fokus:summary') };
    return { open: true, querySelector: () => zusammenfassung, protokoll };
  }
  function ereignis(key: string) {
    return { key, verhindert: 0, preventDefault() { this.verhindert += 1; } };
  }

  it('schließt die offene Glocke, nimmt den Tastendruck und gibt den Fokus zurück', () => {
    const offen = glocke();
    const taste = ereignis('Escape');

    expect(glockeEscape(taste, offen)).toBe(true);

    expect(offen.open).toBe(false);
    expect(taste.verhindert).toBe(1);
    expect(offen.protokoll).toEqual(['fokus:summary']);
  });

  it('lässt andere Tasten und eine geschlossene Glocke in Ruhe', () => {
    const taste = ereignis('Escape');

    expect(glockeEscape(ereignis('Enter'), glocke())).toBe(false);
    expect(glockeEscape(taste, null)).toBe(false);
    expect(taste.verhindert).toBe(0);
  });
});

describe('gelesenNachladen (Punkt 30)', () => {
  function lage(antwort: { ok: boolean; text(): Promise<string> } | Error, offen = true) {
    const ersetzt: string[] = [];
    const panel = { replaceWith: (neu: unknown) => ersetzt.push(String(neu)) };
    const posteingang = { open: offen, dataset: {} as { gelesen?: string }, querySelector: () => panel };
    const adressen: string[] = [];
    const holen = (adresse: string) => {
      adressen.push(adresse);
      return antwort instanceof Error ? Promise.reject(antwort) : Promise.resolve(antwort);
    };
    const verdrahtet: string[] = [];
    return { posteingang, holen, adressen, ersetzt, verdrahtet, parsen: (html: string) => `panel:${html}`, verdrahten: (neu: unknown) => verdrahtet.push(String(neu)) };
  }

  it('holt die gelesenen Einträge einmal und setzt das neue Panel ein', async () => {
    const l = lage({ ok: true, text: () => Promise.resolve('<x>') });

    expect(await gelesenNachladen(l.posteingang, l.holen, l.parsen, l.verdrahten)).toBe(true);
    expect(await gelesenNachladen(l.posteingang, l.holen, l.parsen, l.verdrahten)).toBe(false);

    expect(l.adressen).toEqual(['/posteingang?gelesene=1']);
    expect(l.ersetzt).toEqual(['panel:<x>']);
    expect(l.verdrahtet).toEqual(['panel:<x>']);
  });

  it.each([
    ['Fehlerstatus', { ok: false, text: () => Promise.resolve('') }],
    ['Netzfehler', new Error('offline')],
  ])('lässt bei %s alles stehen und versucht es beim nächsten Öffnen wieder', async (_fall, antwort) => {
    const l = lage(antwort);

    expect(await gelesenNachladen(l.posteingang, l.holen, l.parsen, l.verdrahten)).toBe(false);

    expect(l.ersetzt).toEqual([]);
    expect(l.posteingang.dataset.gelesen).toBeUndefined();
  });

  it('setzt nichts ein, wenn die Glocke inzwischen zu ist', async () => {
    const l = lage({ ok: true, text: () => Promise.resolve('<x>') });
    l.posteingang.open = false;

    expect(await gelesenNachladen(l.posteingang, l.holen, l.parsen, l.verdrahten)).toBe(false);
    expect(l.ersetzt).toEqual([]);
  });
});

describe('Neu laden übersteht den Neustart (COPI-261)', () => {
  const antwort = (status: number) => Promise.resolve({ ok: status >= 200 && status < 300, status });

  it.each<[string, { sekunden: number; ziel: string } | undefined]>([
    ['5; url=/verwaltung/system/module/pruefung/8', { sekunden: 5, ziel: '/verwaltung/system/module/pruefung/8' }],
    ['3', { sekunden: 3, ziel: 'https://cockpit.example.com/seite' }],
    ['', undefined],
    ['0; url=/x', undefined],
    ['bald; url=/x', undefined],
  ])('liest die Angabe „%s“', (inhalt, erwartet) => {
    expect(neuLadenLesen(inhalt, 'https://cockpit.example.com/seite')).toEqual(erwartet);
  });

  it('wartet nach Fehlversuchen länger, höchstens 30 Sekunden', () => {
    expect([0, 1, 2, 3, 20].map((fehlversuche) => neuLadenPause(5, fehlversuche))).toEqual([5_000, 10_000, 20_000, 30_000, 30_000]);
    expect(neuLadenPause(60, 3)).toBe(60_000);
  });

  it.each([
    ['200', () => antwort(200), true],
    ['502 vom Proxy', () => antwort(502), false],
    ['503', () => antwort(503), false],
    ['404 eines Proxys ohne Ziel', () => antwort(404), false],
    ['Netzfehler', () => Promise.reject(new TypeError('fetch failed')), false],
  ])('erreichbar bei %s: %#', async (_fall, holen, erwartet) => {
    expect(await erreichbar('/seite', holen)).toBe(erwartet);
  });

  it('fragt ohne Zwischenspeicher mit der Sitzung an und folgt Umleitungen (Anmeldung)', async () => {
    const holen = vi.fn((_url: string, _angaben: RequestInit) => antwort(200));

    await erreichbar('/seite', holen);

    expect(holen).toHaveBeenCalledWith('/seite', expect.objectContaining({ cache: 'no-store', credentials: 'same-origin' }));
    expect(holen.mock.calls[0]?.[1].redirect).toBeUndefined();
  });

  it('lädt erst, wenn die Seite wieder antwortet, und versucht es vorher seltener', async () => {
    const antworten = [() => Promise.reject(new TypeError('weg')), () => antwort(502), () => antwort(200)];
    const geplant: { weiter: () => Promise<void>; ms: number }[] = [];
    const laden = vi.fn();

    wartenUndLaden({ sekunden: 5, ziel: '/seite', holen: () => (antworten.shift() ?? (() => antwort(500)))(), warten: (weiter, ms) => void geplant.push({ weiter, ms }), laden });
    for (let i = 0; i < geplant.length; i += 1) {
      await geplant[i]?.weiter();
    }

    expect(geplant.map((schritt) => schritt.ms)).toEqual([5_000, 10_000, 20_000]);
    expect(laden.mock.calls).toEqual([['/seite']]);
  });

  it.each([
    ['der Server antwortet 502: der alte Stand bleibt stehen', 502, [true, true], 0],
    ['der Server antwortet wieder', 200, [true, true], 1],
    ['inzwischen wird etwas eingegeben', 200, [true, false], 0],
    ['noch nicht fällig: es wird nicht einmal gefragt', 200, [false], 0],
  ])('selbst aktualisierende Seiten (COPI-105), %s', async (_fall, status, faellig, geladen) => {
    const lagen = [...faellig];
    const holen = vi.fn(() => antwort(status));
    const laden = vi.fn();

    await aktualisierenVersuchen({ faellig: () => lagen.shift() ?? false, ziel: '/', holen, laden });

    expect(holen).toHaveBeenCalledTimes(faellig[0] ? 1 : 0);
    expect(laden).toHaveBeenCalledTimes(geladen);
  });
});
