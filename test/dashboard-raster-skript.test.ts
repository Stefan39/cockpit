/**
 * Das Browser-Skript fürs Anordnen (`assets/js/dashboard-raster.js`, COPI-264) ohne Browser: Gridstack startet nur ab
 * `lg`, klappt dann die Felder ein und schreibt bei „Fertig" die Anordnung in das versteckte Feld; wird das Fenster
 * schmaler, baut es Gridstack wieder ab. Den echten Browser prüft `dashboard-raster-browser.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import { anordnungAus, RASTER_OPTIONEN, rasterVerdrahten } from '../assets/js/dashboard-raster.js';

type Hoerer = () => void;

function seite(breitAnfangs: boolean) {
  const klassen = new Set(['dashboard-gitter']);
  const details = [{ open: true }, { open: true }];
  const eintrag = { removeAttribute: (name: string) => entfernt.push(name) };
  const entfernt: string[] = [];
  const feld = { value: '' };
  const text = { textContent: '' };
  const zahlen: Record<string, { value: string }> = { spalte: { value: '' }, zeile: { value: '' }, breite: { value: '' }, hoehe: { value: '' } };
  const karte = { querySelector: (auswahl: string) => (auswahl === '[data-raster-platz]' ? text : (zahlen[/"(\w+)"/.exec(auswahl)?.[1] ?? ''] ?? null)) };
  const behaelter = {
    classList: { replace: (alt: string, neu: string) => klassen.delete(alt) && klassen.add(neu) },
    querySelectorAll: (auswahl: string) => (auswahl === '.grid-stack-item' ? [eintrag] : details),
    removeAttribute: (name: string) => entfernt.push(name),
  };
  let absenden: Hoerer = () => undefined;
  const formular = { querySelector: () => feld, addEventListener: (_art: string, h: Hoerer) => (absenden = h) };
  const hinweis = { hidden: true };
  const dokument = { querySelector: (auswahl: string) => ({ '[data-raster]': behaelter, 'form[data-anordnung]': formular, '[data-raster-hinweis]': hinweis })[auswahl] ?? null };
  const medien = { matches: breitAnfangs, wechsel: (() => undefined) as Hoerer, addEventListener: (_art: string, h: Hoerer) => (medien.wechsel = h) };
  const fenster = { matchMedia: () => medien };
  const aufrufe: unknown[] = [];
  let aenderung: (e: unknown, knoten: unknown[]) => void = () => undefined;
  const knoten = [{ id: '7', x: 2, y: 3, w: 6, h: 5, el: karte }];
  const GridStack = {
    init: (optionen: unknown, element: unknown) => {
      aufrufe.push([optionen, element === behaelter]);
      return { engine: { nodes: knoten }, on: (_art: string, h: typeof aenderung) => (aenderung = h), destroy: (dom: boolean) => aufrufe.push(['destroy', dom]) };
    },
  };
  return { hinweis, dokument, fenster, GridStack, klassen, details, feld, text, zahlen, entfernt, aufrufe, medien, knoten, absenden: () => absenden(), aendern: () => aenderung({}, knoten) };
}

describe('dashboard-raster.js', () => {
  it('anordnungAus macht aus Knoten {id,x,y,b,h} mit Zahlen-ID', () => {
    expect(anordnungAus([{ id: '4', x: 1, y: 2, w: 6, h: 5 }, { id: 9 }])).toEqual([
      { id: 4, x: 1, y: 2, b: 6, h: 5 },
      { id: 9, x: 0, y: 0, b: 1, h: 1 },
    ]);
  });

  it('ohne Gridstack, Raster oder Formular tut es nichts', () => {
    const s = seite(true);
    expect(rasterVerdrahten(s.dokument, s.fenster, undefined)).toBeUndefined();
    expect(rasterVerdrahten({ querySelector: () => null }, s.fenster, s.GridStack)).toBeUndefined();
  });

  it('unter lg startet Gridstack nicht; Fertig lässt das Feld leer, die Felder bleiben offen', () => {
    const s = seite(false);
    const verdrahtet = rasterVerdrahten(s.dokument, s.fenster, s.GridStack);
    s.absenden();
    expect(verdrahtet?.aktiv()).toBe(false);
    expect(s.aufrufe).toEqual([]);
    expect(s.feld.value).toBe('');
    expect(s.details.every((d) => d.open)).toBe(true);
  });

  it('ab lg: Gridstack mit 12 Spalten, Griff am Kopf und Ecke rechts unten; Felder zu, nach dem Ziehen aktuell; Fertig füllt das Feld', () => {
    const s = seite(true);
    rasterVerdrahten(s.dokument, s.fenster, s.GridStack);

    expect(s.aufrufe).toEqual([[RASTER_OPTIONEN, true]]);
    expect(RASTER_OPTIONEN).toMatchObject({ column: 12, float: true, handle: '.raster-kopf', resizable: { handles: 'se' } });
    expect([...s.klassen]).toEqual(['grid-stack']);
    expect(s.details.some((d) => d.open)).toBe(false);
    expect(s.hinweis.hidden).toBe(false);

    s.aendern();
    expect(s.text.textContent).toBe('Spalte 3 · Zeile 4 · 6 × 5');
    expect(Object.values(s.zahlen).map((z) => z.value)).toEqual(['3', '4', '6', '5']);
  });

  it('Fertig ohne Änderung sendet leer', () => {
    const s = seite(true);
    rasterVerdrahten(s.dokument, s.fenster, s.GridStack);
    s.absenden();
    expect(s.feld.value).toBe('');
  });

  it('Fertig nach Verschieben sendet die Anordnung; zurückgeschoben wieder leer', () => {
    const s = seite(true);
    rasterVerdrahten(s.dokument, s.fenster, s.GridStack);
    s.knoten[0]!.x = 5;
    s.absenden();
    expect(JSON.parse(s.feld.value)).toEqual([{ id: 7, x: 5, y: 3, b: 6, h: 5 }]);
    s.knoten[0]!.x = 2;
    s.absenden();
    expect(s.feld.value).toBe('');
  });

  it('wird das Fenster schmaler, merkt es die Anordnung fürs Fertig und baut Gridstack ab (ohne style-Reste), breiter wieder auf', () => {
    const s = seite(true);
    const verdrahtet = rasterVerdrahten(s.dokument, s.fenster, s.GridStack);
    s.knoten[0]!.w = 7;

    s.medien.matches = false;
    s.medien.wechsel();
    expect(verdrahtet?.aktiv()).toBe(false);
    expect(JSON.parse(s.feld.value)).toEqual([{ id: 7, x: 2, y: 3, b: 7, h: 5 }]);
    s.absenden();
    expect(JSON.parse(s.feld.value)).toEqual([{ id: 7, x: 2, y: 3, b: 7, h: 5 }]);
    expect(s.aufrufe.at(-1)).toEqual(['destroy', false]);
    expect([...s.klassen]).toEqual(['dashboard-gitter']);
    expect(s.entfernt).toEqual(['style', 'style']);
    expect(s.hinweis.hidden).toBe(true);
    expect(s.details.every((d) => d.open)).toBe(true);

    s.medien.matches = true;
    s.medien.wechsel();
    expect(verdrahtet?.aktiv()).toBe(true);
  });
});
