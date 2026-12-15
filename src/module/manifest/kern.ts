/**
 * Das Kern-Manifest (COPI-258): was der Kern selbst für Übersicht und Ereignisse beisteuert — die Widgets der
 * Übersicht (Design 5.6) und die Ereignisse, die er meldet. Anders als ein Modul-Manifest geht es nie durch
 * `manifestPruefen`: der Kern darf Ereignisse der Schwere `sicherheit` melden und trägt keine View als Quelle.
 */
import type { Recht } from '../../auth/berechtigung.js';
import type { ManifestEreignis, ManifestGruppe, WIDGET_GROESSEN } from './schema.js';

/** Die Kennung, die dem Kern gehört (ein Modul darf sie nicht tragen). */
export const KERN_KENNUNG = 'kern';

type WidgetGroesse = (typeof WIDGET_GROESSEN)[number];

export interface KernWidget {
  readonly kennung: string;
  readonly titel: string;
  readonly groessen: { readonly min: WidgetGroesse; readonly standard: WidgetGroesse };
  readonly recht?: Recht;
}

export interface KernManifest {
  readonly gruppe: ManifestGruppe;
  readonly widgets: readonly KernWidget[];
  readonly ereignisse: readonly ManifestEreignis[];
}

export const KERN_MANIFEST: KernManifest = {
  gruppe: { kennung: 'betrieb', name: 'Betrieb' },
  widgets: [
    { kennung: 'freigaben-offen', titel: 'Offene Freigaben', groessen: { min: '1x1', standard: '1x1' }, recht: 'technik_sehen' },
    { kennung: 'meldungen-letzte', titel: 'Letzte Meldungen', groessen: { min: '1x1', standard: '2x1' } },
    { kennung: 'ki-verbrauch', titel: 'KI-Verbrauch', groessen: { min: '1x1', standard: '1x1' }, recht: 'technik_sehen' },
    { kennung: 'agenten-status', titel: 'Agenten-Status', groessen: { min: '1x1', standard: '1x1' } },
    { kennung: 'server-zustand', titel: 'Server-Zustand', groessen: { min: '1x1', standard: '1x1' }, recht: 'technik_sehen' },
  ],
  ereignisse: [
    { kennung: 'anmeldung-neu', name: 'Neue Anmeldung', schwere: 'sicherheit' },
    { kennung: 'betreuer-neu', name: 'Neuer Betreuer', schwere: 'sicherheit' },
    { kennung: 'faktor-geaendert', name: 'Faktor geändert', schwere: 'sicherheit' },
    { kennung: 'admin-vertretung', name: 'Admin-Vertretung erteilt', schwere: 'sicherheit' },
    { kennung: 'update-verfuegbar', name: 'Update verfügbar', schwere: 'info' },
    { kennung: 'freigabe-offen', name: 'Freigabe wartet', schwere: 'achtung' },
  ],
};
