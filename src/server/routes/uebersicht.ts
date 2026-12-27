import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { standText } from '../../chat/ansicht.js';
import { hatRecht, type Zugang, type ZugangLesen } from '../../auth/berechtigung.js';
import { betreuerUebersicht, kundenUebersicht } from '../../status/uebersicht.js';
import { betreuerWachenLesen, kundenWachenLesen } from '../../status/uebersicht-speicher.js';
import { inHauptnavigation } from '../../module/block.js';
import type { Meldung } from '../../module/liste-detail.js';
import { offeneFreigaben } from '../../pipeline/freigaben.js';
import { aktiveModule, mitAnsicht } from '../../module/modul-speicher.js';
import { angemeldetMitFaktor, freigabenZuErledigen, modulZugriffErlaubt } from '../../module/sichtbarkeit.js';
import { startDashboardLesen } from '../../dashboard/dashboard-speicher.js';
import { dashboardBereich, type DashboardBereich } from './dashboard.js';
import { sichtbarePostfaecher } from '../../posteingang/lesen.js';
import { modulQuelle } from '../../posteingang/posteingang.js';
import type { ViewZugang } from '../../module/view-zugang.js';
import { offeneZeilenLesen, standSichern } from '../../posteingang/posteingang-speicher.js';
import { ZU_TUN_HOECHSTENS, zuTunAnsicht, type ZuTunModul, type ZuTunSpalte } from '../../posteingang/zu-tun.js';
import { einrichtungOffenLesen } from '../../einrichtung/speicher.js';
import { betreuerKonto } from './einrichtung.js';
import { navigationFuerZugang } from '../navigation.js';
import { registryJeAnfrage } from '../registry-je-anfrage.js';

export interface UebersichtAbhaengigkeiten {
  /** Ohne Datenbank zeigt die Seite den Leerzustand (Tests und Entwicklung ohne Datenbank). */
  readonly pool?: pg.Pool;
  readonly views?: ViewZugang;
  /** Ohne Zugangsleser (keine Anmeldung eingerichtet) gilt die Kundensicht. */
  readonly zugangLesen?: ZugangLesen;
  readonly jetzt: () => Date;
}

/**
 * Die erste Seite (COPI-37, seit COPI-259 das Start-Dashboard): oben die Statuskarte und die Kacheln der Wachen, darunter
 * „Zu tun", dann das
 * Start-Dashboard des Kontos (`startDashboardLesen`: eigene Wahl → Dashboard der Rolle → Kern-Standard) als Raster aus
 * Platzhaltern, die `assets/js/dashboard.js` einzeln füllt (`dashboardBereich` in `dashboard.ts`). Was früher sonst fest
 * auf dieser Seite stand — „Letzte Meldungen", die Bereiche und Kennzahlen-Karten der Module — sind jetzt Widgets
 * (`widgets.ts`) und kommen aus dem Dashboard. Die Kacheln der Wachen bleiben oben, weil die Kundensicht sonst kein Widget
 * für sie hat (`kern.zustand` und `kern.server-zustand` verlangen `technik_sehen`); zeigt das Dashboard eines dieser Widgets, entfallen sie und die
 * Statuskarte oben, ebenso die Spalte „PR-Freigaben", wenn es „Offene Freigaben" zeigt: nichts steht doppelt.
 *
 * **Zwei Sichten auf dieselben Daten.** Die Statuskarte rechnet für den Betreuer (Recht `rohbefunde_sehen`) über jede
 * Wache, für alle anderen nur über kundensichtbare Befunde; ebenso die Kacheln. Der Unterschied liegt schon in der Abfrage
 * (`uebersicht-speicher.ts`): die Kundensicht lädt keinen Rohbefund. Die Widgets prüfen ihre Rechte selbst.
 *
 * **Zu tun (COPI-122).** Je angeheftetem Modul mit `posteingang:` die offenen Zeilen, die ungelesenen Nachrichten und
 * die wartenden Freigaben (`posteingang/zu-tun.ts`), dazu (COPI-183) die offenen PR-Freigaben der Dev-Pipeline, nur mit
 * `technik_sehen`. Ohne Posteingang (keine Sitzung samt zweitem Faktor) fehlt sie; scheitert das Lesen, fehlt nur sie.
 *
 * Die Rolle kommt aus der Datenbank (`zugangLesen`), nicht aus der Sitzung: eine Herabstufung wirkt sofort.
 * Die Seite ist rollenabhängig und deshalb `no-store`. Ohne Datenbank zeigt sie den Leerzustand.
 */
/**
 * Die Reihe „Zu tun" (siehe Kopf); leer ohne Posteingang oder wenn das Lesen scheitert. `mitPipeline: false`, wenn das
 * Dashboard die PR-Freigaben schon als Widget zeigt.
 */
async function zuTunLesen(pool: pg.Pool, views: ViewZugang, zugang: Zugang, jetzt: Date, log: Meldung, mitPipeline: boolean): Promise<ZuTunSpalte[]> {
  const benutzerId = zugang.benutzerId;
  if (zugang.posteingang === undefined || benutzerId === undefined) {
    return [];
  }
  try {
    const sichtbar = (await aktiveModule(pool)).filter(mitAnsicht).filter((modul) => modulZugriffErlaubt(zugang, modul));
    const angeheftet = sichtbar.flatMap((modul) => (inHauptnavigation(modul.block) && modul.block.posteingang !== undefined ? [{ modul, posteingang: modul.block.posteingang }] : []));
    const module = await Promise.all(
      angeheftet.map(async ({ modul, posteingang }): Promise<ZuTunModul> => {
        const bis = await standSichern(pool, benutzerId, modulQuelle(modul.kennung), jetzt);
        const gelesen = await offeneZeilenLesen(pool, views, modul, posteingang, { benutzerId, gelesenBis: bis, jetzt }, ZU_TUN_HOECHSTENS, log);
        const { offen, zeilen } = gelesen.ok ? gelesen.wert : { offen: 0, zeilen: [] };
        return { kennung: modul.kennung, menuename: modul.block.menuename, statuswoerter: modul.block.statuswoerter, offen, zeilen };
      }),
    );
    const postfaecher = sichtbarePostfaecher(sichtbar, zugang).filter(({ modul }) => !inHauptnavigation(modul.block));
    return zuTunAnsicht({
      posteingang: zugang.posteingang,
      module,
      nachrichten: hatRecht(zugang, 'chat_nutzen') || postfaecher.length > 0,
      freigaben: freigabenZuErledigen(zugang, sichtbar, jetzt),
      pipelineFreigaben: mitPipeline && hatRecht(zugang, 'technik_sehen') ? await offeneFreigaben(pool) : undefined,
      jetzt,
    });
  } catch (fehler) {
    log.warn({ grund: fehler instanceof Error ? fehler.message : 'unbekannt' }, 'Übersicht: „Zu tun" nicht gelesen');
    return [];
  }
}

/** Ob das Dashboard das Kern-Widget `schluessel` trägt: dann steht sein Inhalt nicht noch einmal oben (eine `id` je Seite). */
function imDashboard(bereich: DashboardBereich | undefined, schluessel: string): boolean {
  return bereich?.widgets.some((widget) => widget.src.split('?')[0] === `/widget/${schluessel}`) === true;
}

export function registerUebersichtRoute(app: FastifyInstance, abhaengigkeiten: UebersichtAbhaengigkeiten): void {
  const { pool, views, zugangLesen, jetzt } = abhaengigkeiten;

  app.get('/', async (request, reply) => {
    const zugang = zugangLesen ? await zugangLesen(request) : undefined;
    const sicht = zugang && hatRecht(zugang, 'rohbefunde_sehen') ? 'betreuer' : 'kunde';
    // Die Statuskarte (COPI-37): dieselbe Trennung je Sicht wie bisher — die Kundensicht lädt keinen Rohbefund.
    const { status, kacheln } =
      sicht === 'betreuer' ? betreuerUebersicht(pool ? await betreuerWachenLesen(pool) : [], jetzt()) : kundenUebersicht(pool ? await kundenWachenLesen(pool) : [], jetzt());
    const bereich = pool && angemeldetMitFaktor(zugang) ? await dashboardBereich(pool, request, zugang, await startDashboardLesen(pool, zugang, () => registryJeAnfrage(request, pool)), '/') : undefined;
    // Zeigt das Dashboard die Wachen schon (Widget „Server-Zustand" mit Statuskarte und Kacheln) oder die PR-Freigaben
    // (Widget „Offene Freigaben"), stehen sie nicht noch einmal oben.
    const wachenImDashboard = imDashboard(bereich, 'kern.server-zustand') || imDashboard(bereich, 'kern.zustand');
    const zuTun = pool && views && zugang ? await zuTunLesen(pool, views, zugang, jetzt(), request.log, !imDashboard(bereich, 'kern.freigaben-offen')) : [];

    // Ein Betreuer mit offener Ersteinrichtung bekommt den Hinweis dorthin (COPI-259, E10); kein Zwang.
    const einrichtungOffen = pool && zugang && betreuerKonto(zugang) !== undefined ? await einrichtungOffenLesen(pool) : false;

    const html = await app.render('uebersicht.eta', {
      titel: 'Dashboard',
      einrichtungOffen,
      sicht,
      status: wachenImDashboard ? undefined : status,
      kacheln: wachenImDashboard ? [] : kacheln,
      zuTun,
      bereich,
      // Sichtbarer Stand der Seite, die sich selbst neu lädt (COPI-105).
      stand: standText(jetzt()),
      nav: navigationFuerZugang('dashboard', zugang, request.url),
    });
    return reply.type('text/html; charset=utf-8').header('cache-control', 'no-store').send(html);
  });
}
