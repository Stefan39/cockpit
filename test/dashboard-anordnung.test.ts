import { describe, expect, it } from 'vitest';
import { anordnungPruefen, flussAnordnung, groesseAusPlatz, mindestPlatz, platzAusGroesse, type Platz } from '../src/dashboard/anordnung.js';
import type { WidgetGroesse } from '../src/module/manifest/registry.js';

const widget = (id: number, position: number, groesse: WidgetGroesse) => ({
  id,
  position,
  groesse,
});
const platz = (x: number, y: number, b: number, h: number): Platz => ({
  x,
  y,
  b,
  h,
});

describe('flussAnordnung', () => {
  it('legt 1x1, 2x1, 1x1 wie das bisherige 3-Spalten-Raster aus', () => {
    const ergebnis = flussAnordnung([widget(1, 0, '1x1'), widget(2, 1, '2x1'), widget(3, 2, '1x1')]);
    expect(ergebnis.get(1)).toEqual(platz(0, 0, 4, 4));
    expect(ergebnis.get(2)).toEqual(platz(4, 0, 8, 4));
    expect(ergebnis.get(3)).toEqual(platz(0, 4, 4, 4));
  });

  it('belegt mit 3x2 die volle Breite und acht Zeilen', () => {
    const ergebnis = flussAnordnung([widget(1, 0, '3x2'), widget(2, 1, '1x1')]);
    expect(ergebnis.get(1)).toEqual(platz(0, 0, 12, 8));
    expect(ergebnis.get(2)).toEqual(platz(0, 8, 4, 4));
  });

  it('folgt der Reihenfolge nach position, nicht der Reihenfolge der Liste', () => {
    const ergebnis = flussAnordnung([widget(7, 1, '1x1'), widget(9, 0, '1x1')]);
    expect(ergebnis.get(9)).toEqual(platz(0, 0, 4, 4));
    expect(ergebnis.get(7)).toEqual(platz(4, 0, 4, 4));
  });

  it('füllt Lücken auf (dicht, wie grid-flow-row-dense)', () => {
    const ergebnis = flussAnordnung([widget(1, 0, '2x1'), widget(2, 1, '2x1'), widget(3, 2, '1x1')]);
    expect(ergebnis.get(1)).toEqual(platz(0, 0, 8, 4));
    expect(ergebnis.get(2)).toEqual(platz(0, 4, 8, 4));
    expect(ergebnis.get(3)).toEqual(platz(8, 0, 4, 4));
  });

  it('läuft um hohe Widgets herum', () => {
    const ergebnis = flussAnordnung([widget(1, 0, '1x2'), widget(2, 1, '1x1'), widget(3, 2, '1x1'), widget(4, 3, '1x1')]);
    expect(ergebnis.get(2)).toEqual(platz(4, 0, 4, 4));
    expect(ergebnis.get(3)).toEqual(platz(8, 0, 4, 4));
    expect(ergebnis.get(4)).toEqual(platz(4, 4, 4, 4));
  });

  it('setzt ein Widget neben ein hohes in die Lücke darunter', () => {
    const ergebnis = flussAnordnung([widget(1, 0, '1x2'), widget(2, 1, '2x1'), widget(3, 2, '1x1'), widget(4, 3, '1x1')]);
    expect(ergebnis.get(2)).toEqual(platz(4, 0, 8, 4));
    expect(ergebnis.get(3)).toEqual(platz(4, 4, 4, 4));
    expect(ergebnis.get(4)).toEqual(platz(8, 4, 4, 4));
  });

  it('weicht bereits belegten Plätzen aus', () => {
    const ergebnis = flussAnordnung([widget(1, 0, '1x1')], [platz(0, 0, 12, 4)]);
    expect(ergebnis.get(1)).toEqual(platz(0, 4, 4, 4));
  });
});

describe('groesseAusPlatz', () => {
  it.each([
    [platz(0, 0, 4, 4), '1x1'],
    [platz(0, 0, 8, 4), '2x1'],
    [platz(0, 0, 12, 8), '3x2'],
    [platz(0, 0, 6, 6), '2x2'],
    [platz(0, 0, 1, 1), '1x1'],
    [platz(0, 0, 12, 16), '3x2'],
    [platz(0, 0, 5, 3), '1x1'],
    [platz(0, 0, 7, 5), '2x1'],
  ] as const)('rundet %j auf %s', (p, erwartet) => {
    expect(groesseAusPlatz(p)).toBe(erwartet);
  });
});

describe('mindestPlatz und platzAusGroesse', () => {
  it('rechnet Stufen mal vier', () => {
    expect(mindestPlatz('2x1')).toEqual({ minB: 8, minH: 4 });
    expect(mindestPlatz('3x2')).toEqual({ minB: 12, minH: 8 });
    expect(platzAusGroesse('1x2')).toEqual(platz(0, 0, 4, 8));
  });
});

describe('anordnungPruefen', () => {
  const widgets = [
    { id: 1, minB: 4, minH: 4 },
    { id: 2, minB: 4, minH: 4 },
  ];
  const gut = [
    { id: 1, ...platz(0, 0, 6, 4) },
    { id: 2, ...platz(6, 0, 6, 4) },
  ];

  it('nimmt eine gültige Anordnung an', () => {
    expect(anordnungPruefen(gut, widgets)).toEqual({ ok: true });
  });

  it('lässt Widgets nebeneinander und untereinander zu, die sich nur berühren', () => {
    expect(
      anordnungPruefen(
        [
          { id: 1, ...platz(0, 0, 6, 4) },
          { id: 2, ...platz(0, 4, 6, 4) },
        ],
        widgets,
      ),
    ).toEqual({ ok: true });
  });

  it('lehnt Überlappung ab', () => {
    const ergebnis = anordnungPruefen(
      [
        { id: 1, ...platz(0, 0, 6, 4) },
        { id: 2, ...platz(5, 3, 6, 4) },
      ],
      widgets,
    );
    expect(ergebnis).toMatchObject({ ok: false });
  });

  it.each([
    ['x + b > 12', platz(8, 0, 6, 4)],
    ['x negativ', platz(-1, 0, 4, 4)],
    ['x > 11', platz(12, 0, 1, 4)],
    ['b > 12', platz(0, 0, 13, 4)],
    ['y > 199', platz(0, 200, 4, 4)],
    ['y + h > 200', platz(0, 197, 4, 4)],
    ['h > 16', platz(0, 20, 4, 17)],
    ['gebrochen', platz(0.5, 20, 4, 4)],
    ['unter der Mindestbreite', platz(0, 20, 3, 4)],
    ['unter der Mindesthöhe', platz(0, 20, 4, 3)],
  ])('lehnt ab: %s', (_name, p) => {
    expect(
      anordnungPruefen(
        [
          { id: 1, ...platz(0, 0, 4, 4) },
          { id: 2, ...p },
        ],
        widgets,
      ),
    ).toMatchObject({ ok: false });
  });

  it('lässt ein Widget bis genau Zeile 200 zu', () => {
    expect(anordnungPruefen([gut[0] as (typeof gut)[number], { id: 2, ...platz(6, 196, 6, 4) }], widgets)).toEqual({ ok: true });
  });

  it('nennt bei zu kleinem Widget dessen Titel, sonst Spalte und Zeile', () => {
    const mit = [
      { id: 1, minB: 4, minH: 4, name: 'Zustand' },
      { id: 2, minB: 4, minH: 4 },
    ];
    expect(anordnungPruefen([{ id: 1, ...platz(0, 0, 3, 4) }, { id: 2, ...platz(6, 0, 6, 4) }], mit)).toEqual({
      ok: false,
      grund: 'Das Widget „Zustand“ darf nicht kleiner als 4 Spalten mal 4 Zeilen sein.',
    });
    expect(anordnungPruefen([{ id: 1, ...platz(0, 0, 4, 4) }, { id: 2, ...platz(6, 2, 6, 3) }], mit)).toEqual({
      ok: false,
      grund: 'Das Widget an Spalte 7, Zeile 3 darf nicht kleiner als 4 Spalten mal 4 Zeilen sein.',
    });
  });

  it('lehnt eine fehlende, doppelte oder fremde ID ab', () => {
    expect(anordnungPruefen([gut[0] as (typeof gut)[number]], widgets)).toMatchObject({ ok: false });
    expect(anordnungPruefen([gut[0] as (typeof gut)[number], { id: 1, ...platz(6, 0, 6, 4) }], widgets)).toMatchObject({ ok: false });
    expect(anordnungPruefen([...gut, { id: 3, ...platz(0, 8, 4, 4) }], widgets)).toMatchObject({ ok: false });
  });
});
