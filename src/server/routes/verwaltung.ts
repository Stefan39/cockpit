/**
 * Verwaltung (COPI-259, E5/E6): die Übersicht und die Unterseiten, die aus den Einstellungen hervorgegangen sind.
 *
 *   * `GET /verwaltung` — zwei Bereiche. **System** (Recht `erscheinungsbild_aendern` oder `update_beantragen`):
 *     Erscheinungsbild, Navigation, Dashboards, Rollen, Module, Updates, Betriebs-Admins. **Betrieb und Daten** (Recht `benutzer_sehen`, `einladen` oder
 *     `betreuer_zugriff_freigeben`): Benutzer, Einladen, Betreuung. Die Betreuung hat dort nur auf der Betreiber-Instanz etwas
 *     (COPI-259, F1/F2); sonst hat sie unter System „Betriebs-Admins" (Recht `betriebs_admins_betreuen`).
 *   * `GET /verwaltung/system/erscheinungsbild` — das App-Symbol (`erscheinungsbild_aendern`).
 *   * Kanäle und Regeln für Ereignisse: `verwaltung-kanaele.ts` (`erscheinungsbild_aendern`).
 *   * `GET /verwaltung/system/updates[/module|/agenten]` — die drei Reiter (COPI-261): Cockpit und Installer, Module, Agenten;
 *     je Reiter eigene Rechte (`updates-leiste.ts`).
 *   * `GET /verwaltung/betrieb/betreuung` — der Betreuer-Zugriff auf Fachmodule (`betreuer_zugriff_freigeben` ändert, der
 *     der Betreuer eines Kunden hat die Seite nicht, der der Betreiber-Instanz sieht und setzt sie).
 *
 * Die Rechte sind die der früheren Abschnitte der Einstellungen (E5); wer sie nicht hat, bekommt die neutrale 404 (bei den
 * Reitern der Updates 403, wenn das Konto einen anderen davon sieht). Das
 * Schreiben bleibt auf den alten Pfaden `/einstellungen/…` (E6), ihre Weiterleitungen zeigen auf diese Seiten.
 */
import type { FastifyInstance, FastifyReply } from 'fastify';
import { hatRecht, kontoRolle, ROLLE_BETREUER, ROLLE_DEFAULT, type Zugang } from '../../auth/berechtigung.js';
import { einladenStand, ohneEinladungsMailSatz, type EinladenStand } from '../../auth/betriebs-admin-einladung.js';
import { navigationFuerZugang, verwaltungSichtbar } from '../navigation.js';
import { VERTRETUNG_HINWEISE } from '../../auth/admin-vertretung-ansicht.js';
import { festerHinweis, SPERREN_HINWEISE } from '../../auth/betreuer-personen-ansicht.js';
import { betreuungSenden, darfBetreuung, darfUpdatesSehen, erscheinungsbildSenden, symbolHinweis, updatesHinweise, updatesSenden, zugriffHinweis, seiteSenden, type EinstellungenAbhaengigkeiten, type UpdatesAbfrage } from './einstellungen.js';
import { reiterSperre, updatesStart, UPDATES_AGENTEN_PFAD, UPDATES_MODULE_PFAD, UPDATES_PFAD, type UpdatesReiter } from './updates-leiste.js';
import { agentenReiterSenden, moduleReiterSenden } from './updates-reiter.js';
import { nichtGefunden } from './neutral.js';
import { darfModuleInstallieren, MODULE_VERWALTUNG_PFAD } from './verwaltung-module.js';

export const VERWALTUNG_PFAD = '/verwaltung';

interface VerwaltungEintrag {
  readonly href: string;
  readonly text: string;
  readonly symbol: string;
}

interface VerwaltungBereich {
  readonly kennung: string;
  readonly name: string;
  readonly eintraege: readonly VerwaltungEintrag[];
  /** Ein Satz unter den Einträgen, etwa warum „Einladen“ fehlt. */
  readonly satz?: string | undefined;
}

const darfErscheinungsbild = (zugang: Zugang | undefined): boolean => zugang !== undefined && hatRecht(zugang, 'erscheinungsbild_aendern');
const darfBenutzer = (zugang: Zugang | undefined): boolean => zugang !== undefined && hatRecht(zugang, 'benutzer_sehen');

/** Die Einträge, die das Konto aufrufen darf; ein Bereich ohne Eintrag entfällt. */
function bereicheFuer(zugang: Zugang | undefined, einladen: EinladenStand): VerwaltungBereich[] {
  const eintrag = (href: string, text: string, symbol: string, darf: boolean): VerwaltungEintrag[] => (darf ? [{ href, text, symbol }] : []);
  const aenderer = darfErscheinungsbild(zugang);
  const system: VerwaltungEintrag[] = [
    ...eintrag('/verwaltung/system/erscheinungsbild', 'Erscheinungsbild', 'stift', aenderer),
    ...eintrag('/verwaltung/system/navigation', 'Navigation', 'menue', aenderer),
    ...eintrag('/verwaltung/system/dashboards', 'Dashboards', 'haus', aenderer),
    ...eintrag('/verwaltung/system/kanaele', 'Kanäle', 'glocke', aenderer),
    ...eintrag('/verwaltung/system/rollen', 'Rollen', 'person', zugang !== undefined && hatRecht(zugang, 'rollen_verwalten')),
    // Ohne das Recht zum Installieren bleibt der Weg zur Modulübersicht, wie bisher für alle, die „System“ sehen.
    ...eintrag(darfModuleInstallieren(zugang) ? MODULE_VERWALTUNG_PFAD : '/module', 'Module', 'module', darfModuleInstallieren(zugang) || darfUpdatesSehen(zugang)),
    ...eintrag(updatesStart(zugang) ?? UPDATES_PFAD, 'Updates', 'update', updatesStart(zugang) !== undefined),
    ...eintrag('/verwaltung/system/betreuung', 'Betreuer-Personen', 'schloss', zugang !== undefined && zugang.rolle === ROLLE_BETREUER && hatRecht(zugang, 'betriebs_admins_betreuen')),
    ...eintrag('/verwaltung/system/betriebs-admins', 'Betriebs-Admins', 'personen', zugang !== undefined && hatRecht(zugang, 'betriebs_admins_betreuen')),
  ];
  const betrieb: VerwaltungEintrag[] = [
    ...eintrag('/benutzer', 'Benutzer', 'personen', darfBenutzer(zugang)),
    ...eintrag('/einladung', 'Einladen', 'person', einladen === 'ja'),
    ...eintrag('/verwaltung/betrieb/betreuung', 'Betreuung', 'schloss', darfBetreuung(zugang)),
  ];
  return [
    { kennung: 'system', name: 'System', eintraege: system },
    { kennung: 'betrieb', name: 'Betrieb und Daten', eintraege: betrieb, satz: einladen === 'kein-mailversand' && zugang !== undefined ? ohneEinladungsMailSatz(zugang) : undefined },
  ].filter((bereich) => bereich.eintraege.length > 0 || bereich.satz !== undefined);
}

/**
 * Bietet die Übersicht „Einladen“ an? Wer die Benutzerverwaltung hat, und der Mitarbeiter mit dem Recht aus einer eigenen Rolle
 * (COPI-280), auch ohne „Benutzer“. Die Betreuung eines Kunden lädt über „Betriebs-Admins“ ein.
 */
async function einladenHier(zugang: Zugang, { pool, einladungsMail }: EinstellungenAbhaengigkeiten): Promise<EinladenStand> {
  return darfBenutzer(zugang) || kontoRolle(zugang) === ROLLE_DEFAULT ? einladenStand(pool, zugang, einladungsMail === true) : 'nein';
}

export function registerVerwaltungRoutes(app: FastifyInstance, abhaengigkeiten: EinstellungenAbhaengigkeiten): void {
  const { zugangLesen } = abhaengigkeiten;
  const zugangVon = async (request: Parameters<NonNullable<typeof zugangLesen>>[0]): Promise<Zugang | undefined> => (zugangLesen ? zugangLesen(request) : undefined);

  app.get(VERWALTUNG_PFAD, async (request, reply) => {
    const zugang = await zugangVon(request);
    if (!verwaltungSichtbar(zugang)) {
      return nichtGefunden(app, reply);
    }
    const html = await app.render('verwaltung.eta', {
      titel: 'Verwaltung',
      nav: navigationFuerZugang('verwaltung', zugang, VERWALTUNG_PFAD),
      bereiche: bereicheFuer(zugang, await einladenHier(zugang, abhaengigkeiten)),
    });
    return reply.code(200).type('text/html; charset=utf-8').header('cache-control', 'no-store').send(html);
  });

  app.get<{ Querystring: { symbol?: unknown } }>('/verwaltung/system/erscheinungsbild', async (request, reply) => {
    const zugang = await zugangVon(request);
    if (!(await erscheinungsbildSenden(app, reply, zugang, abhaengigkeiten, symbolHinweis(request.query.symbol)))) {
      return nichtGefunden(app, reply);
    }
    return reply;
  });

  /** Die Abweisung eines Reiters: 404 für Konten ohne jeden, sonst 403. */
  async function reiterAbweisen(reply: FastifyReply, zugang: Zugang | undefined, status: 403 | 404): Promise<FastifyReply> {
    if (status === 404 || zugang === undefined) {
      await nichtGefunden(app, reply);
      return reply;
    }
    await seiteSenden(app, reply, 'benutzer-hinweis.eta', { titel: 'Nicht erlaubt', nav: navigationFuerZugang('verwaltung', zugang, UPDATES_PFAD), text: 'Dieser Reiter ist für dieses Konto nicht erlaubt.', zurueck: VERWALTUNG_PFAD }, 403);
    return reply;
  }

  const reiter: readonly [UpdatesReiter, string, typeof updatesSenden][] = [
    ['system', UPDATES_PFAD, updatesSenden],
    ['module', UPDATES_MODULE_PFAD, moduleReiterSenden],
    ['agenten', UPDATES_AGENTEN_PFAD, agentenReiterSenden],
  ];
  for (const [kennung, pfad, reiterSenden] of reiter) {
    app.get<{ Querystring: UpdatesAbfrage }>(pfad, async (request, reply) => {
      const zugang = await zugangVon(request);
      const sperre = reiterSperre(zugang, kennung);
      if (sperre !== undefined) {
        return reiterAbweisen(reply, zugang, sperre);
      }
      await reiterSenden(app, reply, zugang, abhaengigkeiten, updatesHinweise(request.query));
      return reply;
    });
  }

  app.get<{ Querystring: { zugriff?: unknown; person?: unknown; vertretung?: unknown } }>('/verwaltung/betrieb/betreuung', async (request, reply) => {
    const zugang = await zugangVon(request);
    const hinweise = { zugriff: zugriffHinweis(request.query.zugriff), person: festerHinweis(SPERREN_HINWEISE, request.query.person), vertretung: festerHinweis(VERTRETUNG_HINWEISE, request.query.vertretung) };
    if (!(await betreuungSenden(app, reply, zugang, abhaengigkeiten, hinweise))) {
      return nichtGefunden(app, reply);
    }
    return reply;
  });
}
