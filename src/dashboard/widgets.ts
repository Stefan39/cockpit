/**
 * Die Daten der Widgets (COPI-259): je Widget-Schlüssel ein Leser und die Vorlage, die sie zeigt. Die Route
 * (`server/routes/widget.ts`) rendert sie in den Rahmen `partials/widget.eta`.
 *
 * **Drei Quellen** (`WidgetEintrag.quelle`):
 *   - `kern`: die Leser, die schon die Übersicht nutzt (Meldungen, Agenten, Wachen, Pipeline-Freigaben) und die Summen
 *     des KI-Verbrauchs aus `cockpit.verbrauch_tag`. Dieselbe Trennung je Sicht wie dort: Rohbefunde nur mit
 *     `rohbefunde_sehen`, Kennung und Version der Agenten nur mit `technik_sehen`.
 *   - `bestand`: die Übersicht eines Bestandsmoduls, gerechnet wie das Dashboard der Übersicht
 *     (`dashboardModuleLesen` + `dashboardAnsicht` bzw. die Kennzahlen-Karte), auf das eine Modul gefiltert (E7).
 *   - `modul`: die View aus dem Manifest, `SELECT titel, wert, einheit, hinweis, stand … LIMIT 6` in einer lesenden
 *     Transaktion mit kurzem Timeout (E7). View- und Spaltennamen sind vom Manifest-Schema geprüft und werden trotzdem als
 *     Bezeichner gequotet. Mit `konto` (COPI-260) zählen nur Zeilen, deren Spalte ohne Groß-/Kleinschreibung der E-Mail des
 *     angemeldeten Kontos gleicht, gefiltert vor dem Limit. Die E-Mail liest eine eigene Abfrage des Kerns, die View bekommt sie
 *     nur als Parameter (COPI-261). Ohne Konto, bei gelöschtem Konto oder leerer Spalte bleibt das Widget leer. Mit `verweis` führt eine Zeile auf die Detailseite des Moduls.
 *
 * Rechte prüft hier niemand: dass der Schlüssel im Widget-Katalog des Zugangs steht, prüft die Route vorher.
 * Ein Leser darf werfen; die Route zeigt dann den Fehlerzustand.
 */
import pg from 'pg';
import { hatRecht, type Zugang } from '../auth/berechtigung.js';
import { standText } from '../chat/ansicht.js';
import { berlinerTag } from '../chat/tageslimit.js';
import { LESER_FEHLT, leseTransaktion } from '../module/liste-detail.js';
import type { WidgetEintrag } from '../module/manifest/registry.js';
import { dashboardAnsicht, type Dashboard as ModulAnsicht } from '../module/uebersicht-karten.js';
import { dashboardModuleLesen, kennzahlenKartenLesen } from '../module/uebersicht-lesen.js';
import { istBestand, type ViewZugang } from '../module/view-zugang.js';
import { VORGANG_ID_HOECHSTENS } from '../module/vorgang-sperre.js';
import { offeneFreigaben } from '../pipeline/freigaben.js';
import { pipelineSpalte } from '../posteingang/zu-tun.js';
import { detailPfad } from '../server/routes/modul-ziel.js';
import { agentenLesen } from '../status/agenten-speicher.js';
import { agentenAnsicht } from '../status/agenten.js';
import { betreuerMeldungenLesen, kundenMeldungenLesen } from '../status/meldungen-speicher.js';
import { meldungenAnsicht } from '../status/meldungen.js';
import { betreuerUebersicht, kundenUebersicht } from '../status/uebersicht.js';
import { betreuerWachenLesen, kundenWachenLesen } from '../status/uebersicht-speicher.js';
import type { Dashboard, DashboardWidget } from './dashboard-speicher.js';

const { escapeIdentifier } = pg;

export type WidgetDaten = { readonly ok: true; readonly vorlage: string; readonly daten: Record<string, unknown> } | { readonly ok: false; readonly grund: string };

/** Die Widgets des Dashboards, die der Zugang sehen darf: nur Schlüssel aus seinem Katalog (Recht, Modul sichtbar und aktiv). */
export function sichtbareWidgets(dashboard: Dashboard, katalog: readonly WidgetEintrag[]): readonly DashboardWidget[] {
  const erlaubt = new Set(katalog.map((eintrag) => eintrag.schluessel));
  return dashboard.widgets.filter((widget) => erlaubt.has(widget.schluessel));
}

/** Wie viele Meldungen das Widget „Letzte Meldungen" zeigt. */
const MELDUNGEN_ANZAHL = 5;

/** Höchstens so viele Zeilen liest ein Manifest-Widget aus seiner View (E7). */
export const MODUL_WIDGET_ZEILEN = 6;

const EURO = new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' });

const ok = (vorlage: string, daten: Record<string, unknown>): WidgetDaten => ({ ok: true, vorlage, daten });

/** Eine Zeile der Kennzahlen-Liste (`widget-modul`): ein Manifest-Widget und der KI-Verbrauch zeigen dieselbe Form. */
interface KennzahlZeile {
  readonly titel: string;
  readonly wert: string;
  readonly einheit: string;
  readonly hinweis: string;
  readonly stand: string;
  /** Die Detailseite der Zeile (`quelle.verweis`). */
  readonly href?: string;
}

function text(wert: unknown): string {
  if (wert === null || wert === undefined) {
    return '';
  }
  if (wert instanceof Date) {
    return wert.toLocaleString('de-DE', { timeZone: 'Europe/Berlin', dateStyle: 'short', timeStyle: 'short' });
  }
  if (typeof wert === 'number') {
    return wert.toLocaleString('de-DE');
  }
  return typeof wert === 'string' ? wert : JSON.stringify(wert);
}

interface VerbrauchSumme {
  heute_eur: string;
  heute_einsaetze: string;
  woche_eur: string;
  woche_einsaetze: string;
}

async function kiVerbrauch(pool: pg.Pool, jetzt: Date): Promise<WidgetDaten> {
  const ergebnis = await pool.query<VerbrauchSumme>(
    `SELECT coalesce(sum(e.eur) FILTER (WHERE t.tag = $1::date), 0) AS heute_eur,
            coalesce(sum(t.einsaetze) FILTER (WHERE t.tag = $1::date), 0) AS heute_einsaetze,
            coalesce(sum(e.eur), 0) AS woche_eur,
            coalesce(sum(t.einsaetze), 0) AS woche_einsaetze
       FROM cockpit.verbrauch_tag t
      CROSS JOIN LATERAL (SELECT cockpit.in_eur(t.kosten, t.waehrung, t.tag) AS eur) e
      WHERE t.tag > $1::date - 7 AND t.tag <= $1::date`,
    [berlinerTag(jetzt)],
  );
  const summe = ergebnis.rows[0];
  const zeile = (titel: string, eur: string | undefined, einsaetze: string | undefined): KennzahlZeile => ({
    titel,
    wert: EURO.format(Number(eur ?? 0)),
    einheit: '',
    hinweis: `${Number(einsaetze ?? 0).toLocaleString('de-DE')} Einsätze`,
    stand: '',
  });
  return ok('widget-ki-verbrauch', {
    zeilen: [zeile('Heute', summe?.heute_eur, summe?.heute_einsaetze), zeile('Letzte 7 Tage', summe?.woche_eur, summe?.woche_einsaetze)],
  });
}

/** Die Karten aller sichtbaren Bestandsmodule als Ansicht, für die Widgets „Zustand" und „Woche"; Fachmodule nur mit Freigabe. */
async function modulAnsicht(pool: pg.Pool, views: ViewZugang, zugang: Zugang, jetzt: Date): Promise<{ ansicht: ModulAnsicht; hatKarten: boolean }> {
  const ansicht = dashboardAnsicht(await dashboardModuleLesen(pool, views, zugang, jetzt), jetzt);
  return { ansicht, hatKarten: ansicht.abschnitte.some((abschnitt) => abschnitt.karten.length > 0) };
}

/**
 * Zustand (Punkt 48): die Statuszeile und das Verfügbarkeitsband der Modulkarten, dazu die Wachen als Kacheln — für den
 * Betreuer mit Rohbefund, sonst in der Kundensicht (dieselbe Trennung wie `meldungen-letzte`). Melden keine Module, steht
 * die Statuskarte der Wachen an der Stelle der Statuszeile.
 */
async function zustandLesen(pool: pg.Pool, views: ViewZugang, zugang: Zugang, jetzt: Date): Promise<WidgetDaten> {
  const sicht = hatRecht(zugang, 'rohbefunde_sehen') ? 'betreuer' : 'kunde';
  const wachen = sicht === 'betreuer' ? betreuerUebersicht(await betreuerWachenLesen(pool), jetzt) : kundenUebersicht(await kundenWachenLesen(pool), jetzt);
  const { ansicht, hatKarten } = await modulAnsicht(pool, views, zugang, jetzt);
  return ok('widget-zustand', {
    zustand: hatKarten ? ansicht.zustand : undefined,
    verfuegbarkeit: hatKarten ? ansicht.kennzahlen : undefined,
    status: wachen.status,
    sicht,
    kacheln: wachen.kacheln,
  });
}

/** Woche (Punkt 48): der Verlauf der letzten sieben Tage über alle Karten der sichtbaren Module; ohne Karten ein Hinweis. */
async function wocheLesen(pool: pg.Pool, views: ViewZugang, zugang: Zugang, jetzt: Date): Promise<WidgetDaten> {
  const { ansicht, hatKarten } = await modulAnsicht(pool, views, zugang, jetzt);
  return ok('widget-woche', { woche: hatKarten ? ansicht.woche : undefined, eigenerKopf: true });
}

type KernLeser = (pool: pg.Pool, zugang: Zugang, jetzt: Date, views: ViewZugang) => Promise<WidgetDaten>;

const KERN_LESER: Readonly<Record<string, KernLeser>> = {
  'freigaben-offen': async (pool, _zugang, jetzt) => {
    const spalte = { ...pipelineSpalte(await offeneFreigaben(pool), jetzt), titel: 'Offene Freigaben', leer: 'Keine offenen Freigaben.' };
    return ok('widget-freigaben-offen', { spalten: [spalte], eigenerKopf: true });
  },
  'meldungen-letzte': async (pool, zugang, jetzt) => {
    const lesen = hatRecht(zugang, 'rohbefunde_sehen') ? betreuerMeldungenLesen : kundenMeldungenLesen;
    const zeilen = await lesen(pool, { art: undefined, suche: undefined, anzahl: MELDUNGEN_ANZAHL });
    return ok('widget-meldungen-letzte', { meldungen: meldungenAnsicht(zeilen, jetzt), eigenerKopf: true });
  },
  'ki-verbrauch': (pool, _zugang, jetzt) => kiVerbrauch(pool, jetzt),
  'agenten-status': async (pool, zugang, jetzt) => {
    const sicht = hatRecht(zugang, 'technik_sehen') ? 'betreuer' : 'kunde';
    return ok('widget-agenten-status', { agenten: agentenAnsicht(await agentenLesen(pool), sicht, jetzt), sicht, href: '/agenten' });
  },
  zustand: (pool, zugang, jetzt, views) => zustandLesen(pool, views, zugang, jetzt),
  woche: (pool, zugang, jetzt, views) => wocheLesen(pool, views, zugang, jetzt),
  'server-zustand': async (pool, _zugang, jetzt) => ok('widget-server-zustand', { uebersicht: betreuerUebersicht(await betreuerWachenLesen(pool), jetzt), href: '/meldungen' }),
};

/** Die Übersicht eines Bestandsmoduls: Karten bzw. Team-Liste (Liste+Detail) oder die Kennzahlen-Karte. */
async function bestandLesen(pool: pg.Pool, views: ViewZugang, zugang: Zugang, eintrag: WidgetEintrag, jetzt: Date): Promise<WidgetDaten> {
  const module = await dashboardModuleLesen(pool, views, zugang, jetzt, undefined, eintrag.modul);
  if (module.length > 0) {
    const ansicht = dashboardAnsicht(module, jetzt);
    const abschnitt = ansicht.abschnitte[0];
    const liste = ansicht.listen[0];
    if (abschnitt?.verfuegbar === false || liste?.verfuegbar === false) {
      return { ok: false, grund: `Die View des Moduls ${eintrag.modul} ist nicht lesbar.` };
    }
    return abschnitt === undefined ? ok('team-liste', { liste, eigenerKopf: true }) : ok('dashboard-bereich', { abschnitt, eigenerKopf: true });
  }
  const karte = (await kennzahlenKartenLesen(pool, views, zugang, jetzt, undefined, eintrag.modul))[0];
  return karte === undefined ? { ok: false, grund: `Das Modul ${eintrag.modul} meldet keine Übersicht.` } : ok('kennzahlen-karte', { karte, stand: standText(jetzt), eigenerKopf: true });
}

/**
 * Die Detailseite zu einer Zeile — nur für eine ID, die eine sein kann. `.` und `..` bleiben ohne Link: ein Browser löst sie
 * als Pfadsegmente auf und verließe damit das Modul.
 */
function zeilenVerweis(modul: string, id: unknown): { href?: string } {
  return typeof id === 'string' && !['', '.', '..'].includes(id) && id.length <= VORGANG_ID_HOECHSTENS ? { href: detailPfad(modul, id) } : {};
}

/** Die Abfrage eines Manifest-Widgets; mit `konto` vor dem Limit auf die kleingeschriebene E-Mail `$1` begrenzt. */
function modulSql(relation: string, { konto, verweis }: WidgetEintrag): string {
  const spalte = verweis === undefined ? '' : `, ${escapeIdentifier(verweis)}::text AS verweis_id`;
  const bedingung = konto === undefined ? '' : ` WHERE lower(${escapeIdentifier(konto)}::text) = $1`;
  return `SELECT titel, wert, einheit, hinweis, stand${spalte} FROM ${relation}${bedingung} LIMIT ${String(MODUL_WIDGET_ZEILEN)}`;
}

/** Die kleingeschriebene E-Mail eines lebenden Kontos; `undefined`, wenn es keines ist. */
async function kontoEmail(pool: pg.Pool, benutzerId: string | undefined): Promise<string | undefined> {
  if (benutzerId === undefined) {
    return undefined;
  }
  const ergebnis = await pool.query<{ email: string }>('SELECT lower(email) AS email FROM cockpit."user" WHERE id = $1 AND geloescht_am IS NULL', [benutzerId]);
  return ergebnis.rows[0]?.email;
}

/** Ein Manifest-Widget: höchstens `MODUL_WIDGET_ZEILEN` Zeilen aus der View des Manifests (siehe Kopf). */
async function modulLesen(pool: pg.Pool, views: ViewZugang, zugang: Zugang, eintrag: WidgetEintrag): Promise<WidgetDaten> {
  const { view, viewSchema } = eintrag;
  if (view === undefined || viewSchema === undefined) {
    return { ok: false, grund: `Das Widget ${eintrag.schluessel} nennt keine View.` };
  }
  const leser = views.pool({ viewSchema });
  if (leser === undefined) {
    return { ok: false, grund: `Die View des Moduls ${eintrag.modul} ist nicht lesbar: ${LESER_FEHLT}.` };
  }
  const sql = modulSql(views.relation({ viewSchema }, view), eintrag);
  const email = eintrag.konto === undefined ? undefined : await kontoEmail(pool, zugang.benutzerId);
  // Ohne E-Mail (kein oder gelöschtes Konto) gehört dem Zugang keine Zeile.
  const zeilen =
    eintrag.konto !== undefined && email === undefined
      ? []
      : await leseTransaktion(leser, async (client) => (await client.query<Record<string, unknown>>(sql, email === undefined ? [] : [email])).rows, '2s', !istBestand({ viewSchema }));
  return ok('widget-modul', {
    zeilen: zeilen.map((zeile): KennzahlZeile => ({
      titel: text(zeile.titel),
      wert: text(zeile.wert),
      einheit: text(zeile.einheit),
      hinweis: text(zeile.hinweis),
      stand: text(zeile.stand),
      ...zeilenVerweis(eintrag.modul, zeile.verweis_id),
    })),
    ...(eintrag.konto === undefined ? {} : { leer: 'Keine Einträge für Sie.' }),
  });
}

/** Die Daten eines Widgets aus dem Katalog des Zugangs (siehe Kopf). `widget` trägt Größe und Einstellungen. */
export async function widgetDatenLesen(pool: pg.Pool, views: ViewZugang, zugang: Zugang, eintrag: WidgetEintrag, widget: DashboardWidget, jetzt: Date): Promise<WidgetDaten> {
  if (widget.schluessel !== eintrag.schluessel) {
    return { ok: false, grund: 'Widget und Katalogeintrag passen nicht zusammen.' };
  }
  if (eintrag.quelle === 'bestand') {
    return bestandLesen(pool, views, zugang, eintrag, jetzt);
  }
  if (eintrag.quelle === 'modul') {
    return modulLesen(pool, views, zugang, eintrag);
  }
  const leser = KERN_LESER[eintrag.schluessel.slice(eintrag.schluessel.indexOf('.') + 1)];
  return leser === undefined ? { ok: false, grund: `Für ${eintrag.schluessel} gibt es keinen Leser.` } : leser(pool, zugang, jetzt, views);
}
