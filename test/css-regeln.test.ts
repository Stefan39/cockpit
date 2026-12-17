import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync('assets/css/input.css', 'utf8');

/** Der Text der Regel mit genau diesem Selektor. */
function regel(selektor: string): string {
  const start = css.indexOf(`${selektor} {`);
  expect(start, selektor).toBeGreaterThanOrEqual(0);
  return css.slice(start, css.indexOf('}', start));
}

describe('Regeln im Komponenten-CSS (COPI-259)', () => {
  it('richtet die Kennzahlen im Widget nach der Zellenbreite, nicht nach dem Fenster', () => {
    const widgetRegel = regel('.widget .kennzahlen');
    expect(widgetRegel).toContain('grid-cols-[repeat(auto-fit,minmax(7rem,1fr))]');
    expect(widgetRegel).not.toMatch(/\blg:/);
  });

  it('richtet die Dienste-Karten im Widget nach der Zellenbreite, nicht nach dem Fenster', () => {
    const widgetRegel = regel('.widget .dienste');
    expect(widgetRegel).toContain('grid-cols-[repeat(auto-fit,minmax(min(18rem,100%),1fr))]');
    expect(widgetRegel).not.toMatch(/\b(md|lg|xl):/);
    expect(regel('.dienste')).toContain('xl:grid-cols-4');
  });

  it('gibt den Darstellungs-Knöpfen auf „Mein Konto" die Farben der Inhaltsfläche, nicht der Sidebar', () => {
    const knopf = regel('.darstellung-inhalt .darstellung-knopf');
    expect(knopf).toMatch(/text-ink\b/);
    expect(knopf).toMatch(/bg-surface\b/);
    expect(knopf).toMatch(/border-field-line\b/);
    expect(knopf).not.toMatch(/side-/);
  });

  it('hält den Inhalt eines Rasterwidgets in einer Spalte der Kartenbreite (COPI-264): kein Überlauf nach rechts', () => {
    const inhalt = regel('.dashboard-gitter .widget-inhalt');
    expect(inhalt).toContain('grid-cols-[minmax(0,1fr)]');
    expect(inhalt).toContain('lg:overflow-x-hidden');
    expect(inhalt).toContain('lg:overflow-y-auto');
  });

  it('nutzt auf „Mein Konto" die Inhalts-Variante', () => {
    expect(readFileSync('views/konto.eta', 'utf8')).toContain("art: 'inhalt'");
  });
});
