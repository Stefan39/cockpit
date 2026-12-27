/**
 * Die Dashboard-Seiten (COPI-259, Task 7): ansehen, bearbeiten, teilen, als Start wählen, und unter Verwaltung → System
 * die Dashboards der Rollen.
 *
 *   * `GET /dashboard/:id` — ein Dashboard, das der Zugang sieht (`dashboardsFuerKonto`: eigenes, das seiner Rolle, mit
 *     seiner Rolle geteilt). Je sichtbarem Widget ein Platzhalter, den `assets/js/dashboard.js` einzeln füllt (E1). Widgets
 *     ohne Recht stehen nicht im HTML, nicht einmal ihr Schlüssel (Review Focus 1). `GET /` zeigt das Start-Dashboard mit
 *     demselben Bereich (`uebersicht.ts`, `dashboardBereich`).
 *   * `GET /dashboard/:id/bearbeiten` — nur, wer es bearbeiten darf (`dashboard-rechte.ts`): das Raster zum Anordnen
 *     (COPI-264: ab `lg` mit Gridstack, `assets/js/dashboard-raster.js`), je Widget die Felder „Platz und Größe genau
 *     einstellen" und Entfernen, Katalog des Zielkreises, Teilen (nur eigene), Entfernen. Lädt keine Widget-Daten.
 *   * `POST /dashboard` (`titel`) legt ein eigenes an; `POST /dashboard/:id/widget` (`schluessel`; die Größe ist immer der
 *     Standard des Widgets); `POST /dashboard/:id/widget/:wid` (`aktion` = `entfernen`|`einstellen`);
 *     `POST /dashboard/:id/anordnung` („Fertig": `anordnung` = JSON `[{id,x,y,b,h}]` für **alle** Widgets der
 *     Bearbeiten-Seite, leer = nichts geändert; zurück wie „Abbrechen"); `POST /dashboard/:id/widget/:wid/platz` (ohne Maus:
 *     `spalte`, `zeile` ab 1, `breite`, `hoehe` — nur dieses Widget, die anderen gelten als fest. Ist das Dashboard noch
 *     im alten Modus, speichert das zugleich den Fluss-Platz aller anderen Widgets, so wechselt es ganz ins Raster);
 *     `POST /dashboard/:id/teilen` (`rollen[]`, ersetzt die Auswahl);
 *     `POST /dashboard/:id/entfernen` (`GET` auf derselben Adresse fragt vorher nach); `POST /dashboard/start` (`dashboard`, leer = das der Rolle; `zurueck` = Rücksprung,
 *     z. B. von Mein Konto).
 *   * Grenzen (Punkt 67): höchstens 30 Widgets je Dashboard, 20 eigene Dashboards je Konto — jenseits davon 422 mit
 *     Hinweis. Legen zwei Anfragen das Rollen-Dashboard gleichzeitig an, fängt die Route die Eindeutigkeitsverletzung
 *     (23505) als 422 ab statt als 500 (Punkt 51).
 *   * `GET`/`POST /verwaltung/system/dashboards` — die Rollen-Dashboards; Anlegen kopiert den Kern-Standard der Rolle.
 *     Recht `erscheinungsbild_aendern` (E4). Eine eigene kleine Seite statt eines Abschnitts der Navigation: Task 8 verlinkt
 *     „Dashboards" aus der Verwaltung, und die 422 braucht eine Seite, die nur das zeigt.
 *
 * **Einstellungen:** `aktion=einstellen` wird angenommen und ändert nichts (YAGNI): noch kein Widget im Katalog trägt
 * Einstellungen. Kommt eines, speichert die Route hier nur die Felder, die das Widget erklärt.
 *
 * **Anordnen** (COPI-264): Die Bearbeiten-Seite zeigt alle Widgets des Dashboards (auch eines, das der Katalog nicht mehr
 * kennt, als „Widget nicht verfügbar" — sonst ließe es sich nicht entfernen). „Fertig" muss genau diese Widgets nennen,
 * jedes einmal; sonst 422 („Seite neu laden"), ebenso bei Überlappung, Grenzen oder Mindestgröße (`AnordnungUngueltig`).
 * Die Mindestgröße kommt aus dem Katalog des Zielkreises (`groessen.min`), für ein dort unbekanntes Widget 1 × 1 Stufe.
 * „Nach vorn/hinten" und die Größenauswahl gibt es nicht mehr (D6); `widgetsOrdnen`/`widgetGroesseSetzen` bleiben nur als
 * Paket-API exportiert.
 *
 * **Regeln jeder Änderung:** zuerst Konto und Herkunft (`kontoMitHerkunft`, sonst 404 bzw. 403), dann das Recht am
 * Dashboard im Handler (fremd, verboten, gelöscht oder keine Zahl: dieselbe neutrale 404), dann die Eingabe (422 mit der
 * Seite und einer Meldung), sonst `303`. Entfernen markiert nur; die Startwahl wird angehängt.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { ALLE_ROLLEN, hatRecht, istRolle, ROLLEN_NAMEN, type Rolle, type Zugang, type ZugangLesen } from '../../auth/berechtigung.js';
import { htmlSenden } from '../../auth/antwort.js';
import { zurueckPfad } from '../darstellung.js';
import { inTransaktion } from '../../datenbank/transaktion.js';
import { bearbeitenKatalog, dashboardZumBearbeiten, darfBearbeiten, zugangFuerRolle } from '../../dashboard/dashboard-rechte.js';
import {
  anordnungSpeichern,
  dashboardAnlegen,
  dashboardEntfernen,
  dashboardsFuerKonto,
  EIGENE_DASHBOARDS_JE_KONTO,
  eigeneDashboardsZaehlen,
  WIDGETS_JE_DASHBOARD,
  dashboardTeilen,
  rollenDashboardsLesen,
  startDashboardLesen,
  startWaehlen,
  widgetEntfernen,
  widgetHinzufuegen,
  type AnordnungEintrag,
  type Dashboard,
  type DashboardWidget,
} from '../../dashboard/dashboard-speicher.js';
import { kernStandardDashboard } from '../../dashboard/kern-standard.js';
import { sichtbareWidgets } from '../../dashboard/widgets.js';
import { AnordnungUngueltig, mindestPlatz, nachPlatzOrdnen, type Platz } from '../../dashboard/anordnung.js';
import { anordnungLesen, platzLesen } from '../../dashboard/anordnung-formular.js';
import { registryLesen, widgetKatalog, type WidgetEintrag, type WidgetGroesse } from '../../module/manifest/registry.js';
import { registryJeAnfrage } from '../registry-je-anfrage.js';
import { angemeldetMitFaktor } from '../../module/sichtbarkeit.js';
import { navigationFuerZugang } from '../navigation.js';
import { kontoMitHerkunft } from './konto-pruefen.js';
import { nichtGefunden } from './neutral.js';
import { rueckfrageSenden } from './rueckfrage.js';

export const DASHBOARDS_VERWALTUNG_PFAD = '/verwaltung/system/dashboards';

export interface DashboardAbhaengigkeiten {
  readonly pool: pg.Pool;
  readonly zugangLesen: ZugangLesen;
}

type Formular = Record<string, unknown> | undefined;

/** Eine Zahl aus Adresse oder Formular: nur eine positive ganze Zahl (wie die Widget-ID der Widget-Route). */
const ID = /^[1-9][0-9]{0,15}$/;
const idLesen = (wert: unknown): number | undefined => (typeof wert === 'string' && ID.test(wert) ? Number(wert) : undefined);

function textLesen(formular: Formular, feld: string): string | undefined {
  const wert = formular?.[feld];
  return typeof wert === 'string' ? wert : undefined;
}

/** Mehrfachfelder (`rollen[]`): ein Wert kommt als Text, mehrere als Liste; beide Schreibweisen des Namens gelten. */
function listeLesen(formular: Formular, feld: string): readonly unknown[] {
  const wert = formular?.[`${feld}[]`] ?? formular?.[feld];
  return wert === undefined ? [] : Array.isArray(wert) ? wert : [wert];
}

const TITEL_HOECHSTENS = 60;

/** Der Titel eines Widgets, das der Katalog des Zugangs nicht kennt: nie der rohe Schlüssel (Punkt 97). */
const WIDGET_OHNE_TITEL = 'Widget nicht verfügbar';

/** Die Unique-Verletzung von PostgreSQL: das Rollen-Dashboard gibt es schon (Punkt 51). */
const EINDEUTIGKEIT_VERLETZT = '23505';

/** Ein Platzhalter im Raster: wohin `dashboard.js` ihn lädt, wie er heißt und wie groß er ist. */
export interface WidgetPlatzhalter {
  readonly src: string;
  readonly titel: string;
  /** Die Größenstufe, nach der der alte Modus (`frei`) das Widget zeichnet. */
  readonly groesse: WidgetGroesse;
  /** Wo das Widget im Raster sitzt (Klassen `rx-`, `ry-`, `rb-`, `rh-`). */
  readonly platz: Platz;
}

/** Was der Bereich eines Dashboards (Partial `dashboard-bereich-raster`) zeigt. */
export interface DashboardBereich {
  readonly titel: string;
  readonly id: number | undefined;
  readonly widgets: readonly WidgetPlatzhalter[];
  readonly auswahl: readonly { readonly titel: string; readonly href: string; readonly aktuell: boolean }[];
  readonly bearbeitenHref: string | undefined;
  /** Das Dashboard ist schon das Start-Dashboard (dann kein Knopf „Als Start"). */
  readonly istStart: boolean;
  /** Kein Widget hat einen gespeicherten Platz: die Anzeige bleibt wie vor dem Raster (`dashboard-raster`, `widget-<größe>`). */
  readonly frei: boolean;
}

function platzhalter(widget: DashboardWidget, katalog: readonly WidgetEintrag[], raster: boolean): WidgetPlatzhalter {
  const titel = katalog.find((eintrag) => eintrag.schluessel === widget.schluessel)?.titel ?? WIDGET_OHNE_TITEL;
  const abfrage = [...(widget.id === undefined ? [] : [`w=${String(widget.id)}`]), ...(raster ? ['r=1'] : [])].join('&');
  const src = `/widget/${encodeURIComponent(widget.schluessel)}${abfrage === '' ? '' : `?${abfrage}`}`;
  return { src, titel, groesse: widget.groesse, platz: widget.platz };
}

/**
 * Der Bereich eines Dashboards für die Seite: nur die Widgets, die der Zugang sehen darf (`sichtbareWidgets` über seinen
 * Katalog), dazu die Auswahl aller Dashboards, die er sieht. `aktuellerPfad` markiert den Eintrag der Auswahl. Die
 * Registry liest die Anfrage nur einmal (`registryJeAnfrage`).
 */
export async function dashboardBereich(pool: pg.Pool, request: FastifyRequest, zugang: Zugang, dashboard: Dashboard, aktuellerPfad: string): Promise<DashboardBereich> {
  const registry = () => registryJeAnfrage(request, pool);
  const [stand, sichtbar, start] = await Promise.all([registry(), dashboardsFuerKonto(pool, zugang), startDashboardLesen(pool, zugang, registry)]);
  const katalog = widgetKatalog(stand, zugang);
  // Das Start-Dashboard steht schon als „Start“ in der Auswahl, nicht ein zweites Mal unter seinem Titel (Punkt 97).
  const auswahl = [
    { titel: 'Start', href: '/' },
    ...sichtbar.filter((eintrag) => eintrag.id !== start.id).map((eintrag) => ({ titel: eintrag.titel, href: `/dashboard/${String(eintrag.id)}` })),
  ];
  const widgetsSichtbar = sichtbareWidgets(dashboard, katalog);
  const startPfad = start.id === undefined ? '/' : `/dashboard/${String(start.id)}`;
  return {
    titel: dashboard.titel,
    id: dashboard.id,
    frei: !dashboard.rasterGespeichert,
    widgets: (dashboard.rasterGespeichert ? nachPlatzOrdnen(widgetsSichtbar) : widgetsSichtbar).map((widget) => platzhalter(widget, katalog, dashboard.rasterGespeichert)),
    auswahl: auswahl.map((eintrag) => ({ ...eintrag, aktuell: eintrag.href === aktuellerPfad || (eintrag.href === '/' && aktuellerPfad === startPfad) })),
    bearbeitenHref: darfBearbeiten(zugang, dashboard) ? `/dashboard/${String(dashboard.id)}/bearbeiten` : undefined,
    istStart: start.id === dashboard.id,
  };
}

/** Die kleinste Breite und Höhe je Widget (Spalten, Zeilen) aus dem Katalog des Zielkreises; unbekannt: eine Stufe 1 × 1. */
function mindestJeWidget(dashboard: Dashboard, katalog: readonly WidgetEintrag[]): Map<number, { minB: number; minH: number; name?: string | undefined }> {
  return new Map(
    dashboard.widgets.map((widget) => {
      const eintrag = katalog.find((kandidat) => kandidat.schluessel === widget.schluessel);
      return [widget.id ?? 0, { ...mindestPlatz(eintrag?.groessen.min ?? '1x1'), name: eintrag?.titel }];
    }),
  );
}

/** Der Bearbeiten-Modus: je Widget Titel, Platz und Mindestgröße, in Lesereihenfolge; dazu der Katalog des Zielkreises. */
function bearbeitenAnsicht(dashboard: Dashboard, katalog: readonly WidgetEintrag[]) {
  const mindest = mindestJeWidget(dashboard, katalog);
  const widgets = nachPlatzOrdnen(dashboard.widgets).map((widget) => ({
    id: widget.id,
    titel: katalog.find((kandidat) => kandidat.schluessel === widget.schluessel)?.titel ?? WIDGET_OHNE_TITEL,
    platz: widget.platz,
    minB: mindest.get(widget.id ?? 0)?.minB ?? 1,
    minH: mindest.get(widget.id ?? 0)?.minH ?? 1,
  }));
  const gruppe = (quelle: 'kern' | 'modul') => katalog.filter((eintrag) => (quelle === 'kern') === (eintrag.quelle === 'kern'));
  return {
    widgets,
    katalog: [
      { titel: 'Kern', eintraege: gruppe('kern') },
      { titel: 'Module', eintraege: gruppe('modul') },
    ].filter((teil) => teil.eintraege.length > 0),
  };
}

/** Für den Rücksprung der 422: die Seite und die Meldung. */
type Seite = (reply: FastifyReply, status: number, meldung: string) => Promise<FastifyReply>;

export function registriereDashboardRouten(app: FastifyInstance, abhaengigkeiten: DashboardAbhaengigkeiten): void {
  const { pool, zugangLesen } = abhaengigkeiten;

  const mitFaktor = (zugang: Zugang): string | undefined => (angemeldetMitFaktor(zugang) ? zugang.benutzerId : undefined);
  const mitRecht = (zugang: Zugang): string | undefined => (hatRecht(zugang, 'erscheinungsbild_aendern') ? zugang.benutzerId : undefined);
  const weiter = (reply: FastifyReply, ziel: string): FastifyReply => reply.code(303).header('location', ziel).header('cache-control', 'no-store').send();
  const bearbeitenPfad = (dashboard: Dashboard): string => `/dashboard/${String(dashboard.id)}/bearbeiten`;
  // Ein Rollen-Dashboard einer anderen Rolle sieht der Bearbeiter nicht (`dashboardsFuerKonto`): zurück geht es in die Verwaltung.
  const zurueckZiel = (dashboard: Dashboard): { href: string; ziel: string } =>
    dashboard.art === 'rolle' ? { href: DASHBOARDS_VERWALTUNG_PFAD, ziel: 'Dashboards' } : { href: `/dashboard/${String(dashboard.id)}`, ziel: dashboard.titel };

  async function senden(reply: FastifyReply, vorlage: string, daten: Record<string, unknown>, status: number): Promise<FastifyReply> {
    await htmlSenden(reply.header('cache-control', 'no-store'), await app.render(vorlage, daten), status);
    return reply;
  }

  async function dashboardSeite(reply: FastifyReply, zugang: Zugang, dashboard: Dashboard, pfad: string, status = 200, meldung?: string): Promise<FastifyReply> {
    const bereich = await dashboardBereich(pool, reply.request, zugang, dashboard, pfad);
    return senden(reply, 'dashboard.eta', { titel: dashboard.titel, nav: navigationFuerZugang('dashboard', zugang, pfad), bereich, meldung }, status);
  }

  async function bearbeitenSeite(reply: FastifyReply, zugang: Zugang, dashboard: Dashboard, status = 200, meldung?: string): Promise<FastifyReply> {
    const katalog = bearbeitenKatalog(await registryJeAnfrage(reply.request, pool), zugang, dashboard);
    return senden(
      reply,
      'dashboard-bearbeiten.eta',
      {
        titel: 'Dashboard bearbeiten',
        nav: navigationFuerZugang('dashboard', zugang, bearbeitenPfad(dashboard)),
        dashboard: { id: dashboard.id, titel: dashboard.titel, art: dashboard.art, rolle: dashboard.rolle === undefined ? undefined : ROLLEN_NAMEN[dashboard.rolle], geteiltMit: dashboard.geteiltMit },
        zurueck: zurueckZiel(dashboard),
        ...bearbeitenAnsicht(dashboard, katalog),
        rollen: ALLE_ROLLEN.map((rolle) => ({ wert: rolle, name: ROLLEN_NAMEN[rolle] })),
        meldung,
      },
      status,
    );
  }

  /** Konto und Herkunft, dann das Dashboard, das der Zugang bearbeiten darf; sonst ist die Antwort gesendet. */
  async function zumBearbeiten(request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply): Promise<{ konto: string; zugang: Zugang; dashboard: Dashboard } | undefined> {
    const konto = await kontoMitHerkunft(app, request, reply, zugangLesen, mitFaktor, 'Dashboard');
    if (konto === undefined) {
      return undefined;
    }
    const zugang = await zugangLesen(request);
    const id = idLesen(request.params.id);
    const dashboard = id === undefined ? undefined : await dashboardZumBearbeiten(pool, zugang, id);
    if (dashboard === undefined) {
      await nichtGefunden(app, reply);
      return undefined;
    }
    return { konto, zugang, dashboard };
  }

  app.get<{ Params: { id: string } }>('/dashboard/:id', async (request, reply) => {
    const zugang = await zugangLesen(request);
    const id = idLesen(request.params.id);
    const dashboard = id === undefined ? undefined : (await dashboardsFuerKonto(pool, zugang)).find((kandidat) => kandidat.id === id);
    if (dashboard === undefined) {
      return nichtGefunden(app, reply);
    }
    return dashboardSeite(reply, zugang, dashboard, `/dashboard/${String(id)}`);
  });

  app.get<{ Params: { id: string } }>('/dashboard/:id/bearbeiten', async (request, reply) => {
    const zugang = await zugangLesen(request);
    const id = idLesen(request.params.id);
    const dashboard = id === undefined ? undefined : await dashboardZumBearbeiten(pool, zugang, id);
    if (dashboard === undefined) {
      return nichtGefunden(app, reply);
    }
    return bearbeitenSeite(reply, zugang, dashboard);
  });

  app.post<{ Body: Formular }>('/dashboard', async (request, reply) => {
    const konto = await kontoMitHerkunft(app, request, reply, zugangLesen, mitFaktor, 'Dashboard');
    if (konto === undefined) {
      return reply;
    }
    const titel = (textLesen(request.body, 'titel') ?? '').trim();
    if (titel === '' || titel.length > TITEL_HOECHSTENS) {
      const zugang = await zugangLesen(request);
      return dashboardSeite(reply, zugang, await startDashboardLesen(pool, zugang, () => registryJeAnfrage(request, pool)), '/', 422, `Der Titel braucht 1 bis ${String(TITEL_HOECHSTENS)} Zeichen.`);
    }
    if ((await eigeneDashboardsZaehlen(pool, konto)) >= EIGENE_DASHBOARDS_JE_KONTO) {
      const zugang = await zugangLesen(request);
      return dashboardSeite(reply, zugang, await startDashboardLesen(pool, zugang, () => registryJeAnfrage(request, pool)), '/', 422, `Sie können höchstens ${String(EIGENE_DASHBOARDS_JE_KONTO)} eigene Dashboards anlegen. Entfernen Sie zuerst eines.`);
    }
    const id = await dashboardAnlegen(pool, { titel, besitzerId: konto, von: konto });
    request.log.info({ dashboard: id }, 'Dashboard: angelegt');
    return weiter(reply, `/dashboard/${String(id)}/bearbeiten`);
  });

  app.post<{ Body: Formular }>('/dashboard/start', async (request, reply) => {
    const konto = await kontoMitHerkunft(app, request, reply, zugangLesen, mitFaktor, 'Dashboard');
    if (konto === undefined) {
      return reply;
    }
    const roh = textLesen(request.body, 'dashboard') ?? '';
    const id = idLesen(roh);
    const zugang = await zugangLesen(request);
    if (roh !== '' && (id === undefined || !(await dashboardsFuerKonto(pool, zugang)).some((dashboard) => dashboard.id === id))) {
      return nichtGefunden(app, reply);
    }
    await startWaehlen(pool, konto, id ?? null);
    // „Zurück zum Standard“ auf Mein Konto kehrt dorthin zurück; `zurueckPfad` lässt nur eigene Seiten zu.
    return weiter(reply, zurueckPfad(textLesen(request.body, 'zurueck')));
  });

  app.post<{ Params: { id: string }; Body: Formular }>('/dashboard/:id/widget', async (request, reply) => {
    const gefunden = await zumBearbeiten(request, reply);
    if (gefunden === undefined) {
      return reply;
    }
    const { zugang, dashboard } = gefunden;
    const fehler: Seite = (antwort, status, meldung) => bearbeitenSeite(antwort, zugang, dashboard, status, meldung);
    if (dashboard.widgets.length >= WIDGETS_JE_DASHBOARD) {
      return fehler(reply, 422, `Ein Dashboard hat höchstens ${String(WIDGETS_JE_DASHBOARD)} Widgets. Entfernen Sie zuerst eines.`);
    }
    const schluessel = textLesen(request.body, 'schluessel') ?? '';
    const eintrag = bearbeitenKatalog(await registryJeAnfrage(request, pool), zugang, dashboard).find((kandidat) => kandidat.schluessel === schluessel);
    if (eintrag === undefined) {
      return fehler(reply, 422, 'Dieses Widget gibt es hier nicht.');
    }
    const gespeichert = await anordnungFangen(() => widgetHinzufuegen(pool, dashboard.id ?? 0, eintrag.schluessel, eintrag.groessen.standard));
    if (gespeichert !== undefined) {
      return fehler(reply, 422, gespeichert);
    }
    request.log.info({ dashboard: dashboard.id, widget: eintrag.schluessel }, 'Dashboard: Widget hinzugefügt');
    return weiter(reply, bearbeitenPfad(dashboard));
  });

  app.post<{ Params: { id: string; wid: string }; Body: Formular }>('/dashboard/:id/widget/:wid', async (request, reply) => {
    const gefunden = await zumBearbeiten(request, reply);
    if (gefunden === undefined) {
      return reply;
    }
    const { konto, zugang, dashboard } = gefunden;
    const wid = idLesen(request.params.wid);
    if (wid === undefined || !dashboard.widgets.some((widget) => widget.id === wid)) {
      return nichtGefunden(app, reply);
    }
    const ergebnis = await widgetAendern(pool, wid, konto, request.body);
    if (ergebnis !== undefined) {
      return bearbeitenSeite(reply, zugang, dashboard, 422, ergebnis);
    }
    return weiter(reply, bearbeitenPfad(dashboard));
  });

  /** Speichert `eintraege` mit der Mindestgröße des Katalogs; eine Meldung bei `AnordnungUngueltig`, sonst `undefined`. */
  async function anordnen(request: FastifyRequest, zugang: Zugang, dashboard: Dashboard, eintraege: readonly AnordnungEintrag[]): Promise<string | undefined> {
    const mindest = mindestJeWidget(dashboard, bearbeitenKatalog(await registryJeAnfrage(request, pool), zugang, dashboard));
    const meldung = await anordnungFangen(() => anordnungSpeichern(pool, dashboard.id ?? 0, eintraege, mindest));
    if (meldung === undefined) {
      request.log.info({ dashboard: dashboard.id, widgets: eintraege.length }, 'Dashboard: angeordnet');
    }
    return meldung;
  }

  app.post<{ Params: { id: string }; Body: Formular }>('/dashboard/:id/anordnung', async (request, reply) => {
    const gefunden = await zumBearbeiten(request, reply);
    if (gefunden === undefined) {
      return reply;
    }
    const { zugang, dashboard } = gefunden;
    const eintraege = anordnungLesen(textLesen(request.body, 'anordnung'));
    if (eintraege === undefined) {
      return bearbeitenSeite(reply, zugang, dashboard, 422, 'Die Anordnung ließ sich nicht lesen; es wurde nichts gespeichert.');
    }
    if (eintraege !== 'leer') {
      const erwartet = dashboard.widgets.map((widget) => widget.id ?? 0).sort((a, b) => a - b);
      const genannt = eintraege.map((eintrag) => eintrag.id).sort((a, b) => a - b);
      if (genannt.length !== erwartet.length || genannt.some((id, index) => id !== erwartet[index])) {
        return bearbeitenSeite(reply, zugang, dashboard, 422, 'Die Anordnung passt nicht zu den Widgets dieses Dashboards; bitte laden Sie die Seite neu. Es wurde nichts gespeichert.');
      }
      const meldung = await anordnen(request, zugang, dashboard, eintraege);
      if (meldung !== undefined) {
        return bearbeitenSeite(reply, zugang, dashboard, 422, `${meldung} Es wurde nichts gespeichert.`);
      }
    }
    return weiter(reply, zurueckZiel(dashboard).href);
  });

  app.post<{ Params: { id: string; wid: string }; Body: Formular }>('/dashboard/:id/widget/:wid/platz', async (request, reply) => {
    const gefunden = await zumBearbeiten(request, reply);
    if (gefunden === undefined) {
      return reply;
    }
    const { zugang, dashboard } = gefunden;
    const wid = idLesen(request.params.wid);
    if (wid === undefined || !dashboard.widgets.some((widget) => widget.id === wid)) {
      return nichtGefunden(app, reply);
    }
    const platz = platzLesen((feld) => textLesen(request.body, feld));
    const meldung = platz === undefined ? 'Spalte, Zeile, Breite und Höhe müssen ganze Zahlen sein.' : await anordnen(request, zugang, dashboard, [{ id: wid, ...platz }]);
    if (meldung !== undefined) {
      return bearbeitenSeite(reply, zugang, dashboard, 422, meldung);
    }
    return weiter(reply, bearbeitenPfad(dashboard));
  });

  app.post<{ Params: { id: string }; Body: Formular }>('/dashboard/:id/teilen', async (request, reply) => {
    const gefunden = await zumBearbeiten(request, reply);
    if (gefunden === undefined) {
      return reply;
    }
    const { konto, zugang, dashboard } = gefunden;
    const rollen = listeLesen(request.body, 'rollen');
    if (dashboard.art !== 'eigenes' || !rollen.every(istRolle)) {
      return bearbeitenSeite(reply, zugang, dashboard, 422, 'Geteilt wird nur ein eigenes Dashboard, und nur mit Rollen.');
    }
    await inTransaktion(pool, async (client) => {
      await dashboardTeilen(client, dashboard.id ?? 0, [...new Set(rollen)], konto);
      return true;
    });
    request.log.info({ dashboard: dashboard.id, rollen }, 'Dashboard: geteilt');
    return weiter(reply, bearbeitenPfad(dashboard));
  });

  app.get<{ Params: { id: string } }>('/dashboard/:id/entfernen', async (request, reply) => {
    const zugang = await zugangLesen(request);
    const id = idLesen(request.params.id);
    const dashboard = id === undefined ? undefined : await dashboardZumBearbeiten(pool, zugang, id);
    if (dashboard === undefined) {
      return nichtGefunden(app, reply);
    }
    const endgueltig = 'Das lässt sich nicht rückgängig machen.';
    // Ein Rollen-Dashboard lässt sich nicht teilen; dafür fällt die Rolle auf den Standard zurück.
    const saetze =
      dashboard.art === 'rolle'
        ? ['Das Dashboard verschwindet.', endgueltig, 'Die Rolle startet danach wieder mit dem Standard.']
        : ['Das Dashboard verschwindet, auch bei allen, mit denen Sie es geteilt haben.', endgueltig];
    return rueckfrageSenden(app, reply, {
      titel: 'Dashboard entfernen',
      nav: navigationFuerZugang('dashboard', zugang, bearbeitenPfad(dashboard)),
      zurueck: { href: bearbeitenPfad(dashboard), ziel: 'Dashboard bearbeiten' },
      frage: `„${dashboard.titel}“ entfernen?`,
      saetze,
      aktion: `/dashboard/${String(dashboard.id)}/entfernen`,
      knopf: 'Dashboard entfernen',
    });
  });

  app.post<{ Params: { id: string } }>('/dashboard/:id/entfernen', async (request, reply) => {
    const gefunden = await zumBearbeiten(request, reply);
    if (gefunden === undefined) {
      return reply;
    }
    await dashboardEntfernen(pool, gefunden.dashboard.id ?? 0, gefunden.konto);
    request.log.info({ dashboard: gefunden.dashboard.id }, 'Dashboard: entfernt');
    // Ein Rollen-Dashboard wird in der Verwaltung angelegt und entfernt: dorthin geht es zurück, nicht auf die Startseite.
    return weiter(reply, gefunden.dashboard.art === 'rolle' ? DASHBOARDS_VERWALTUNG_PFAD : '/');
  });

  async function verwaltungSeite(reply: FastifyReply, zugang: Zugang, status = 200, meldung?: string): Promise<FastifyReply> {
    const vorhanden = await rollenDashboardsLesen(pool);
    const rollen = ALLE_ROLLEN.map((rolle) => {
      const dashboard = vorhanden.find((kandidat) => kandidat.rolle === rolle);
      return { wert: rolle, name: ROLLEN_NAMEN[rolle], dashboard: dashboard === undefined ? undefined : { titel: dashboard.titel, href: bearbeitenPfad(dashboard), widgets: dashboard.widgets.length } };
    });
    return senden(reply, 'verwaltung-dashboards.eta', { titel: 'Dashboards', nav: navigationFuerZugang('verwaltung', zugang, DASHBOARDS_VERWALTUNG_PFAD), rollen, meldung }, status);
  }

  app.get(DASHBOARDS_VERWALTUNG_PFAD, async (request, reply) => {
    const zugang = await zugangLesen(request);
    if (mitRecht(zugang) === undefined) {
      return nichtGefunden(app, reply);
    }
    return verwaltungSeite(reply, zugang);
  });

  app.post<{ Body: Formular }>(DASHBOARDS_VERWALTUNG_PFAD, async (request, reply) => {
    const konto = await kontoMitHerkunft(app, request, reply, zugangLesen, mitRecht, 'Dashboards');
    if (konto === undefined) {
      return reply;
    }
    const zugang = await zugangLesen(request);
    const rolle = textLesen(request.body, 'rolle');
    if (!istRolle(rolle)) {
      return verwaltungSeite(reply, zugang, 422, 'Diese Rolle gibt es nicht.');
    }
    const schonDa = `Für die Rolle „${ROLLEN_NAMEN[rolle]}“ gibt es schon ein Dashboard.`;
    if ((await rollenDashboardsLesen(pool)).some((dashboard) => dashboard.rolle === rolle)) {
      return verwaltungSeite(reply, zugang, 422, schonDa);
    }
    let id: number | undefined;
    try {
      id = await rollenDashboardAnlegen(pool, rolle, konto, zugang.betreiberInstanz === true);
    } catch (fehler) {
      // Zwei Anlegen zugleich: das zweite scheitert am Unique-Index, nicht an der Prüfung davor (Punkt 51).
      if ((fehler as { code?: unknown }).code !== EINDEUTIGKEIT_VERLETZT) {
        throw fehler;
      }
      return verwaltungSeite(reply, zugang, 422, schonDa);
    }
    request.log.info({ dashboard: id, rolle }, 'Dashboard: Rollen-Dashboard angelegt');
    return weiter(reply, `/dashboard/${String(id)}/bearbeiten`);
  });
}

/** Das Dashboard der Rolle als Kopie ihres Kern-Standards (mit den Übersichten der Module, die die Rolle sieht). */
async function rollenDashboardAnlegen(pool: pg.Pool, rolle: Rolle, von: string, betreiberInstanz: boolean): Promise<number | undefined> {
  const stand = await registryLesen(pool);
  const standard = kernStandardDashboard(rolle, widgetKatalog(stand, zugangFuerRolle(rolle, betreiberInstanz, stand)));
  return inTransaktion(pool, (client) =>
    dashboardAnlegen(client, { titel: `Dashboard ${ROLLEN_NAMEN[rolle]}`, rolle, von, widgets: standard.widgets.map(({ schluessel, groesse }) => ({ schluessel, groesse })) }),
  );
}

/** `AnordnungUngueltig` aus `schreiben` als Meldung für die Seite; jeder andere Fehler fliegt weiter. */
async function anordnungFangen(schreiben: () => Promise<void>): Promise<string | undefined> {
  try {
    await schreiben();
    return undefined;
  } catch (fehler) {
    if (fehler instanceof AnordnungUngueltig) {
      return fehler.message;
    }
    throw fehler;
  }
}

/** Führt die Aktion an einem Widget aus; eine Meldung bei ungültiger Eingabe, sonst `undefined`. */
async function widgetAendern(pool: pg.Pool, widgetId: number, konto: string, formular: Formular): Promise<string | undefined> {
  const aktion = textLesen(formular, 'aktion') ?? '';
  if (aktion === 'entfernen') {
    await widgetEntfernen(pool, widgetId, konto);
    return undefined;
  }
  if (aktion === 'einstellen') {
    return undefined; // YAGNI, siehe Kopf: noch kein Widget erklärt Einstellungen.
  }
  return 'Diese Aktion gibt es nicht.';
}
