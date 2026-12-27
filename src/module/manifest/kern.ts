/**
 * Das Kern-Manifest (COPI-258): was der Kern selbst für Übersicht und Ereignisse beisteuert — das Menü (E9), die Widgets der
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

/**
 * Ein Menüeintrag des Kerns (E9). `nurMitRepoWache`: nur, wenn die Repo-Wache konfiguriert ist (`Zugang.freigaben`
 * gesetzt). Kern-Einträge laufen nicht durch `menuePfadGueltig`: ihre Pfade gehören dem Kern, nicht einem Modul.
 */
export interface KernMenueEintrag {
  readonly kennung: string;
  readonly text: string;
  readonly pfad: string;
  readonly recht?: Recht;
  readonly nurMitRepoWache?: boolean;
}

export interface KernManifest {
  readonly gruppe: ManifestGruppe;
  readonly menue: readonly KernMenueEintrag[];
  readonly widgets: readonly KernWidget[];
  readonly ereignisse: readonly ManifestEreignis[];
}

export const KERN_MANIFEST: KernManifest = {
  gruppe: { kennung: 'betrieb', name: 'Betrieb' },
  menue: [
    { kennung: 'agenten', text: 'Agenten', pfad: '/agenten' },
    { kennung: 'zeitplan', text: 'Zeitplan', pfad: '/zeitplan' },
    { kennung: 'freigaben', text: 'Freigaben', pfad: '/freigaben', recht: 'technik_sehen', nurMitRepoWache: true },
  ],
  widgets: [
    { kennung: 'freigaben-offen', titel: 'Offene Freigaben', groessen: { min: '1x1', standard: '1x1' }, recht: 'technik_sehen' },
    { kennung: 'meldungen-letzte', titel: 'Letzte Meldungen', groessen: { min: '1x1', standard: '2x1' } },
    { kennung: 'ki-verbrauch', titel: 'KI-Verbrauch', groessen: { min: '1x1', standard: '1x1' }, recht: 'technik_sehen' },
    { kennung: 'agenten-status', titel: 'Agenten-Status', groessen: { min: '1x1', standard: '1x1' } },
    { kennung: 'server-zustand', titel: 'Server-Zustand', groessen: { min: '1x1', standard: '1x1' }, recht: 'technik_sehen' },
    // Die Inhalte der alten Übersicht (Punkt 48): Statuszeile, Verfügbarkeitsband und Wachen; der Verlauf der letzten sieben Tage.
    { kennung: 'zustand', titel: 'Zustand', groessen: { min: '1x1', standard: '2x1' }, recht: 'technik_sehen' },
    { kennung: 'woche', titel: 'Letzte 7 Tage', groessen: { min: '1x1', standard: '2x1' }, recht: 'technik_sehen' },
  ],
  ereignisse: [
    { kennung: 'anmeldung-neu', name: 'Neue Anmeldung', schwere: 'sicherheit' },
    { kennung: 'betreuer-neu', name: 'Neuer Betreuer', schwere: 'sicherheit' },
    { kennung: 'faktor-geaendert', name: 'Zugangsdaten geändert', schwere: 'sicherheit' },
    { kennung: 'admin-vertretung', name: 'Admin-Vertretung erteilt', schwere: 'sicherheit' },
    { kennung: 'agent-token-neu', name: 'Neues Agenten-Token', schwere: 'sicherheit' },
    { kennung: 'update-verfuegbar', name: 'Update verfügbar', schwere: 'info', recht: 'technik_sehen' },
    { kennung: 'update-fehlgeschlagen', name: 'Update fehlgeschlagen', schwere: 'stoerung', recht: 'technik_sehen' },
    // Nicht `info`: die erschiene nicht in der Glocke (COPI-261).
    { kennung: 'modul-update', name: 'Modul-Update verfügbar', schwere: 'achtung', recht: 'module_installieren' },
    { kennung: 'modul-code-gestoert', name: 'Modul mit Code gestört', schwere: 'stoerung', recht: 'module_installieren' },
    { kennung: 'modul-miete', name: 'Miete eines Moduls', schwere: 'achtung', recht: 'module_installieren' },
    { kennung: 'freigabe-offen', name: 'Freigabe wartet', schwere: 'achtung', recht: 'technik_sehen' },
  ],
};
