/**
 * Ein Widget als Fragment (COPI-259): `GET /widget/:schluessel?w=<widgetId>` liefert nur den Rahmen
 * `partials/widget.eta` mit dem Inhalt — für das Dashboard, das seine Widgets einzeln nachlädt.
 *
 * **Rechte im Handler, nicht im Link.** Der Schlüssel muss im Widget-Katalog des Zugangs stehen (`widgetKatalog`: Sitzung
 * mit zweitem Faktor, Recht, Modul sichtbar — ein Fachmodul für den Betreuer nur mit Freigabe). Mit `w` muss das Widget
 * zu einem Dashboard gehören, das der Zugang sieht (`dashboardsFuerKonto`), und denselben Schlüssel tragen. Alles andere
 * — unbekannt, ohne Recht, fremd, gelöscht, `w` keine Zahl — bekommt dieselbe neutrale 404 ohne Daten.
 *
 * **Fehler beim Lesen** (`ok: false` oder eine Ausnahme) zeigen den Fehlerzustand (`data-widget-fehler`) mit Status 200
 * und landen als Warnung im Log, nie als 500: ein kaputtes Widget nimmt dem Dashboard nicht die übrigen. Rollenabhängig,
 * also `no-store`.
 */
import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import type { Zugang, ZugangLesen } from '../../auth/berechtigung.js';
import { platzAusGroesse } from '../../dashboard/anordnung.js';
import { dashboardsFuerKonto, type DashboardWidget } from '../../dashboard/dashboard-speicher.js';
import { widgetDatenLesen, type WidgetDaten } from '../../dashboard/widgets.js';
import { widgetKatalog, type WidgetEintrag } from '../../module/manifest/registry.js';
import { angemeldetMitFaktor } from '../../module/sichtbarkeit.js';
import type { ViewZugang } from '../../module/view-zugang.js';
import { registryJeAnfrage } from '../registry-je-anfrage.js';
import { nichtGefunden } from './neutral.js';

export interface WidgetAbhaengigkeiten {
  readonly pool: pg.Pool;
  readonly views: ViewZugang;
  readonly zugangLesen: ZugangLesen;
  readonly jetzt: () => Date;
}

/** Eine Widget-ID aus der Adresse: nur eine positive ganze Zahl, alles andere gilt als ungültig. */
const WIDGET_ID = /^[1-9][0-9]{0,15}$/;

/**
 * Das Widget, das die Anfrage meint: ohne `w` das Widget mit den Standardwerten des Katalogs, mit `w` das gespeicherte —
 * `undefined`, wenn es keins ist, das der Zugang sehen darf.
 */
async function widgetAusAnfrage(pool: pg.Pool, zugang: Zugang, eintrag: WidgetEintrag, w: unknown): Promise<DashboardWidget | undefined> {
  if (w === undefined) {
    return { id: undefined, schluessel: eintrag.schluessel, position: 0, groesse: eintrag.groessen.standard, platz: platzAusGroesse(eintrag.groessen.standard), einstellungen: {} };
  }
  if (typeof w !== 'string' || !WIDGET_ID.test(w)) {
    return undefined;
  }
  const id = Number(w);
  const dashboards = await dashboardsFuerKonto(pool, zugang);
  return dashboards.flatMap((dashboard) => dashboard.widgets).find((widget) => widget.id === id && widget.schluessel === eintrag.schluessel);
}

export function registriereWidgetRoute(app: FastifyInstance, abhaengigkeiten: WidgetAbhaengigkeiten): void {
  const { pool, views, zugangLesen, jetzt } = abhaengigkeiten;

  app.get<{ Params: { schluessel: string }; Querystring: Record<string, unknown> }>('/widget/:schluessel', async (request, reply) => {
    const zugang = await zugangLesen(request);
    if (!angemeldetMitFaktor(zugang)) {
      return nichtGefunden(app, reply);
    }
    const eintrag = widgetKatalog(await registryJeAnfrage(request, pool), zugang, jetzt()).find((kandidat) => kandidat.schluessel === request.params.schluessel);
    const widget = eintrag === undefined ? undefined : await widgetAusAnfrage(pool, zugang, eintrag, request.query.w);
    if (eintrag === undefined || widget === undefined) {
      return nichtGefunden(app, reply);
    }
    let daten: WidgetDaten;
    try {
      daten = await widgetDatenLesen(pool, views, zugang, eintrag, widget, jetzt());
    } catch (fehler) {
      daten = { ok: false, grund: fehler instanceof Error ? fehler.message : 'unbekannt' };
    }
    if (!daten.ok) {
      request.log.warn({ grund: daten.grund, widget: eintrag.schluessel }, 'Widget: Daten nicht gelesen');
    }
    const html = await app.render('partials/widget.eta', {
      schluessel: eintrag.schluessel,
      titel: eintrag.titel,
      id: widget.id,
      groesse: widget.groesse,
      raster: request.query.r === '1',
      ...(daten.ok ? { fehler: false, vorlage: daten.vorlage, daten: daten.daten } : { fehler: true, daten: {} }),
    });
    return reply.type('text/html; charset=utf-8').header('cache-control', 'no-store').send(html);
  });
}
