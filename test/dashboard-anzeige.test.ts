/**
 * Die Anzeige eines Dashboards als Raster (COPI-264, Task 2): jedes Widget trägt die Klassen seines Platzes
 * (`rx-`, `ry-`, `rb-`, `rh-`), kein `style=`, die Reihenfolge im HTML folgt `y`, dann `x` (Stapelung unter `lg`), und ein
 * entfallenes Widget lässt seine Lücke. Läuft ohne Datenbank.
 */
import { readFileSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mitRasterBlock } from '../scripts/raster-css.js';
import { nachPlatzOrdnen } from '../src/dashboard/anordnung.js';
import type { Dashboard, DashboardWidget } from '../src/dashboard/dashboard-speicher.js';
import { sichtbareWidgets } from '../src/dashboard/widgets.js';
import type { WidgetEintrag } from '../src/module/manifest/registry.js';
import { buildApp } from '../src/server/app.js';
import { navigationFuerZugang } from '../src/server/navigation.js';

const widget = (schluessel: string, platz: DashboardWidget['platz'], id: number): DashboardWidget => ({ id, schluessel, position: id, groesse: '1x1', platz, einstellungen: {} });

const BESTAND = [
  widget('c', { x: 8, y: 0, b: 4, h: 4 }, 3),
  widget('b', { x: 4, y: 4, b: 8, h: 4 }, 2),
  widget('a', { x: 0, y: 0, b: 8, h: 4 }, 1),
];

describe('nachPlatzOrdnen', () => {
  it('ordnet nach y, dann x', () => {
    expect(nachPlatzOrdnen(BESTAND).map((w) => w.schluessel)).toEqual(['a', 'c', 'b']);
  });

  it('lässt die Eingabe unverändert', () => {
    nachPlatzOrdnen(BESTAND);
    expect(BESTAND.map((w) => w.schluessel)).toEqual(['c', 'b', 'a']);
  });
});

describe('entfallenes Widget', () => {
  it('lässt die Plätze der anderen unverändert, es rückt nichts nach', () => {
    const dashboard = { widgets: BESTAND } as unknown as Dashboard;
    const katalog = [{ schluessel: 'a' }, { schluessel: 'b' }] as unknown as readonly WidgetEintrag[];
    const sichtbar = sichtbareWidgets(dashboard, katalog);
    expect(sichtbar.map((w) => w.schluessel)).toEqual(['b', 'a']);
    expect(sichtbar.find((w) => w.schluessel === 'b')?.platz).toEqual({ x: 4, y: 4, b: 8, h: 4 });
  });
});

describe('Dashboard-Seite als Raster', () => {
  let app: FastifyInstance;
  beforeAll(() => {
    app = buildApp({ nodeEnv: 'test' });
  });
  afterAll(async () => {
    await app.close();
  });

  const nav = navigationFuerZugang('dashboard', { angemeldet: true, rolle: 'betreuer', zweiterFaktorAktiv: true, benutzerId: 'konto-1' });
  const bereich = {
    titel: 'Test',
    id: 7,
    widgets: [
      { src: '/widget/a?w=1', titel: 'A', platz: { x: 0, y: 0, b: 8, h: 4 } },
      { src: '/widget/c?w=3', titel: 'C', platz: { x: 8, y: 0, b: 4, h: 6 } },
      { src: '/widget/b?w=2', titel: 'B', platz: { x: 11, y: 199, b: 1, h: 16 } },
    ],
    auswahl: [{ titel: 'Start', href: '/', aktuell: true }],
    bearbeitenHref: undefined,
    istStart: true,
    frei: false,
  };
  const frei = {
    ...bereich,
    frei: true,
    widgets: [
      { src: '/widget/a?w=1', titel: 'A', groesse: '2x1', platz: { x: 0, y: 0, b: 8, h: 4 } },
      { src: '/widget/b?w=2', titel: 'B', groesse: '1x2', platz: { x: 8, y: 0, b: 4, h: 8 } },
    ],
  };

  it('trägt je Widget die Klassen seines Platzes, in der Reihenfolge der Eingabe', async () => {
    const html = await app.render('dashboard.eta', { titel: 'Test', nav, bereich });
    const klassen = [...html.matchAll(/class="widget ([^"]*)" data-widget-src/g)].map((t) => t[1]);
    expect(klassen).toEqual(['rx-0 rb-8 ry-0 rh-4', 'rx-8 rb-4 ry-0 rh-6', 'rx-11 rb-1 ry-199 rh-16']);
    expect(html).toContain('class="dashboard-gitter"');
  });

  it('gibt kein style-Attribut aus und keine alten Größenklassen', async () => {
    const html = await app.render('dashboard.eta', { titel: 'Test', nav, bereich });
    expect(html).not.toMatch(/\sstyle=/);
    expect(html).not.toMatch(/widget-\d+x\d+/);
  });

  it('ohne gespeicherten Platz bleibt die Anzeige wie vor dem Raster: dashboard-raster und widget-<größe>, keine rx-Klassen', async () => {
    const html = await app.render('dashboard.eta', { titel: 'Test', nav, bereich: frei });
    expect(html).toContain('class="dashboard-raster"');
    expect(html).not.toContain('dashboard-gitter');
    expect([...html.matchAll(/class="widget ([^"]*)" data-widget-src/g)].map((t) => t[1])).toEqual(['widget-2x1', 'widget-1x2']);
    expect(html).not.toMatch(/\brx-\d/);
    expect(html).not.toMatch(/\sstyle=/);
  });

  it('der Widget-Inhalt ist nur im Raster-Modus ein fokussierbarer, benannter Bereich', async () => {
    const mit = await app.render('partials/widget.eta', { schluessel: 'kern.a', titel: 'Agenten', id: 1, groesse: '1x1', fehler: false, vorlage: 'hinweis', daten: { art: 'info', text: 'x' }, raster: true });
    const ohne = await app.render('partials/widget.eta', { schluessel: 'kern.a', titel: 'Agenten', id: 1, groesse: '1x1', fehler: false, vorlage: 'hinweis', daten: { art: 'info', text: 'x' } });
    expect(mit).toMatch(/<div class="widget-inhalt" tabindex="0" role="region" aria-label="Agenten, Inhalt">/);
    expect(ohne).not.toContain('widget-inhalt');
    expect(ohne).not.toContain('tabindex');
  });
});

describe('Widget-Fragment im alten Modus', () => {
  it('trägt die Wurzeln der Vorlage direkt im section-Rahmen (Abstand gap-2.5 wie vor dem Raster)', async () => {
    const app = buildApp({ nodeEnv: 'test' });
    try {
      const html = await app.render('partials/widget.eta', { schluessel: 'kern.a', titel: 'Agenten', id: 1, groesse: '1x1', fehler: false, vorlage: 'hinweis', daten: { art: 'info', text: 'x' } });
      expect(html).not.toContain('widget-inhalt');
      expect(html).toMatch(/<\/div>\s*\n?\s*<(div|p)[^>]*class="[^"]*hinweis/);
    } finally {
      await app.close();
    }
  });
});

describe('Stylesheet-Quelle', () => {
  const css = readFileSync('assets/css/input.css', 'utf8');

  it.each(['.rx-0', '.rx-11', '.rb-1', '.rb-12', '.ry-0', '.ry-199', '.rh-1', '.rh-16'])('enthält %s', (klasse) => {
    expect(css).toContain(`${klasse} {`);
  });

  it('hat den erzeugten Block aktuell (npm run raster-css)', () => {
    expect(mitRasterBlock(css)).toBe(css);
  });

  it('kennt keine Klassen außerhalb der Grenzen', () => {
    expect(css).not.toContain('.rx-12 {');
    expect(css).not.toContain('.ry-200 {');
    expect(css).not.toContain('.rh-17 {');
    expect(css).not.toContain('.rb-13 {');
  });
});
