/**
 * Die Routen der Module mit Code (COPI-261) unter `/module/<kennung>/seiten`. Vor jedem Aufruf von Modulcode prüft der Kern:
 * Sitzung und zweiten Faktor (das Tor), dass genau das geladene Paket aktiv ist (Registry je Anfrage), die Freigabe für den
 * Betreuer, das Recht der Route und bei `POST` Herkunft und signierte Bestätigung. Ohne Zugriff kommt die neutrale 404.
 *
 * Der Handler bekommt nur `ModulAnfrage` und `KernApi`, nie Anfrage, Antwort, Sitzung oder Kopfzeilen. Von seinen Ausnahmen
 * steht nur die Art im Log, nie der Text: er könnte ein Secret tragen.
 */
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { hatModulRecht, type Zugang, type ZugangLesen } from '../../auth/berechtigung.js';
import { bestaetigungAusstellen, bestaetigungPruefen } from '../../auth/bestaetigung.js';
import type { Tresor } from '../../geheimnisse/tresor.js';
import type { ModulAnfrage, ModulAntwort, ModulRoute } from '../../modul-api.js';
import { navigationFuerZugang } from '../../server/navigation.js';
import { herkunftPruefen, modulHinweisSenden, modulZielNachKennung, seiteSenden, type ModulZiel } from '../../server/routes/modul-ziel.js';
import { nichtGefunden } from '../../server/routes/neutral.js';
import type { ModulManifest } from '../manifest/schema.js';
import { modulEingriffErlaubt } from '../sichtbarkeit.js';
import type { ViewZugang } from '../view-zugang.js';
import { ansichtenBauen, ModulCodeFehler, type AnsichtHelfer } from './ansichten.js';
import { kernApiBauen } from './kern-api.js';

/** Ein geladenes und geprüftes Modul. */
export interface CodeModul {
  readonly manifest: ModulManifest;
  /** Der Ordner des entpackten Pakets; `code.ansichten` und `code.stil` liegen darin. */
  readonly ordner: string;
  readonly routen: readonly ModulRoute[];
  /** `codePoolBauen` mit der Rolle `<schema>_code`. */
  readonly pool: pg.Pool;
  /** Die Inhaltssumme des geladenen Pakets (`cockpit.modul.inhalt_summe`). */
  readonly summe: string;
}

export interface CodeModulUmgebung {
  readonly pool: pg.Pool;
  readonly views: ViewZugang;
  readonly zugangLesen: ZugangLesen | undefined;
  readonly jetzt: () => Date;
  readonly tresor: Tresor | undefined;
  readonly mail: boolean;
  readonly betreiberInstanz: boolean;
}

const ZEITLIMIT_MS = 10_000;

/** Der Zweck der signierten Bestätigung. */
const ZWECK = 'modul-code';
/** Die versteckten Felder; mit Vorsatz, damit ein Modul eigene Felder wie `bis` haben kann. */
const FELD_BIS = 'cockpit_bis';
const FELD_TOKEN = 'cockpit_token';

const FEHLER_TEXT = 'Dieses Modul konnte die Anfrage nicht beantworten. Falls Sie etwas abgeschickt haben, prüfen Sie bitte, ob es gespeichert ist.';
const ABGELAUFEN_TEXT = 'Die Seite war zu lange geöffnet oder das Formular ist nicht mehr gültig. Es wurde nichts gespeichert; bitte öffnen Sie die Seite neu.';

/** Ein Segment eines Routenpfads: fest (klein) oder ein Parameter. */
const SEGMENT = /^([a-z0-9_-]+|:[A-Za-z][A-Za-z0-9_]*)$/;

/** Die Segmente eines Routenpfads ohne das führende `/`, `[]` für `/`; `undefined`, wenn er unzulässig ist. */
function routenSegmente(pfad: unknown): string[] | undefined {
  if (pfad === '/') {
    return [];
  }
  if (typeof pfad !== 'string' || !pfad.startsWith('/')) {
    return undefined;
  }
  const segmente = pfad.slice(1).split('/');
  const parameter = segmente.filter((segment) => segment.startsWith(':'));
  return segmente.every((segment) => SEGMENT.test(segment)) && new Set(parameter).size === parameter.length ? segmente : undefined;
}

function routePruefen(route: unknown, rechte: ReadonlySet<string>, gesehen: Set<string>): string | undefined {
  if (typeof route !== 'object' || route === null) {
    return 'kein Objekt';
  }
  const { methode, pfad, recht, bearbeiten } = route as Record<string, unknown>;
  if (methode !== 'GET' && methode !== 'POST') {
    return 'die Methode muss GET oder POST sein';
  }
  const segmente = routenSegmente(pfad);
  if (segmente === undefined) {
    return 'unzulässiger Pfad (erlaubt: „/“, feste Teile aus a-z, 0-9, „_“, „-“ und Parameter wie „:id“)';
  }
  if (typeof bearbeiten !== 'function') {
    return 'bearbeiten ist keine Funktion';
  }
  if (recht !== undefined && (typeof recht !== 'string' || !rechte.has(recht))) {
    return 'das Recht ist nicht in rechte deklariert';
  }
  if (methode === 'POST' && recht === undefined) {
    return 'POST braucht ein Recht';
  }
  const form = `${methode} /${segmente.map((segment) => (segment.startsWith(':') ? ':' : segment)).join('/')}`;
  if (gesehen.has(form)) {
    return `die Route ${form} ist doppelt`;
  }
  gesehen.add(form);
  return undefined;
}

/** Warum diese Routen nicht angemeldet werden dürfen (`routen` kommt ungeprüft aus dem Modul); sonst `undefined`. */
export function routenPruefen(manifest: ModulManifest, routen: unknown): string | undefined {
  try {
    if (!Array.isArray(routen)) {
      return 'routen ist keine Liste.';
    }
    const rechte = new Set(manifest.rechte.map((recht) => recht.kennung));
    const gesehen = new Set<string>();
    for (const [stelle, route] of (routen as unknown[]).entries()) {
      const grund = routePruefen(route, rechte, gesehen);
      if (grund !== undefined) {
        return `Route ${String(stelle + 1)}: ${grund}.`;
      }
    }
    return undefined;
  } catch {
    return 'routen lässt sich nicht lesen.';
  }
}

/** Die Segmente eines Pfads unter `seiten`, je einzeln dekodiert; so vergleichen Bestätigung und Weiterleitung. */
function pfadSegmente(pfad: string): string[] {
  const ohneAbfrage = pfad.split(/[?#]/)[0] ?? '';
  return ohneAbfrage === '/' ? [] : ohneAbfrage.slice(1).split('/').map(decodeURIComponent);
}

/** Die Adresse zu `weiter`: nur ein Pfad ab `seiten`, der zu einer eigenen `GET`-Route passt. */
function weiterAdresse(basis: string, pfad: unknown, seiten: readonly (readonly string[])[]): string {
  const abgewiesen = new ModulCodeFehler('Weiterleitung außerhalb der eigenen Seiten');
  if (typeof pfad !== 'string' || !/^\/(?!\/)[^\\\p{Cc}]*$/u.test(pfad)) {
    throw abgewiesen;
  }
  const segmente = pfadSegmente(pfad);
  const eigene = seiten.some(
    (seite) => seite.length === segmente.length && seite.every((teil, i) => (teil.startsWith(':') ? segmente[i] !== '' : teil === segmente[i])),
  );
  if (!eigene || segmente.some((segment) => segment === '.' || segment === '..')) {
    throw abgewiesen;
  }
  const ziel = new URL(pfad, 'http://cockpit.invalid');
  return `${basis}${ziel.pathname === '/' ? '' : ziel.pathname}${ziel.search}${ziel.hash}`;
}

/** Nur Text; bei wiederholten Feldern gilt der letzte Wert. */
function textWerte(quelle: unknown): Record<string, string> {
  if (typeof quelle !== 'object' || quelle === null || Array.isArray(quelle)) {
    return {};
  }
  return Object.fromEntries(
    Object.entries(quelle).flatMap(([name, wert]) => {
      const letzter: unknown = Array.isArray(wert) ? wert.at(-1) : wert;
      return typeof letzter === 'string' ? [[name, letzter] as const] : [];
    }),
  );
}

/** Höchstens `ZEITLIMIT_MS`; ein späteres Ergebnis oder eine spätere Ausnahme verfällt (`Promise.race` hört beides). */
async function mitZeitlimit<T>(arbeit: () => Promise<T>): Promise<T> {
  let uhr: NodeJS.Timeout | undefined;
  const zuSpaet = new Promise<never>((_erfuellen, ablehnen) => {
    uhr = setTimeout(() => ablehnen(new ModulCodeFehler('Zeitlimit überschritten')), ZEITLIMIT_MS);
  });
  try {
    return await Promise.race([Promise.resolve().then(arbeit), zuSpaet]);
  } finally {
    clearTimeout(uhr);
  }
}

/** Was vom Fehler ins Log darf. */
function fehlerFuerLog(fehler: unknown): { readonly grund: string; readonly sqlstate?: string } {
  if (fehler instanceof ModulCodeFehler) {
    return { grund: fehler.message };
  }
  const code: unknown = (fehler as { code?: unknown } | null | undefined)?.code;
  const grund = fehler instanceof Error ? fehler.constructor.name : typeof fehler;
  return typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) ? { grund, sqlstate: code } : { grund };
}

async function kontoName(pool: pg.Pool, id: string): Promise<string> {
  const ergebnis = await pool.query<{ name: string }>('SELECT name FROM cockpit."user" WHERE id = $1', [id]);
  return ergebnis.rows[0]?.name ?? '';
}

/** Darf der Zugang, der das Modul schon sehen darf, diese Route? Senden verlangt beim Betreuer „entscheiden“. */
function routeErlaubt(zugang: Zugang, modul: ModulZiel['modul'], route: ModulRoute): boolean {
  if (route.methode === 'POST') {
    return modulEingriffErlaubt(zugang, modul, route.recht);
  }
  return route.recht === undefined || hatModulRecht(zugang, modul.kennung, route.recht);
}

function modulRegistrieren(app: FastifyInstance, modul: CodeModul, umgebung: CodeModulUmgebung, schluessel: Buffer): void {
  const { kennung } = modul.manifest;
  const basis = `/module/${kennung}/seiten`;
  const zielFinden = modulZielNachKennung(app, umgebung.pool, umgebung.views, umgebung.zugangLesen);
  const rendern = ansichtenBauen(modul);
  const kern = kernApiBauen(modul, umgebung);
  const stil = modul.manifest.code?.stil;
  // Kopien: eine spätere Änderung am Objekt des Moduls ändert weder Recht noch Handler.
  const routen = modul.routen.map((route) => ({ ...route }));
  const seiten = routen.filter((route) => route.methode === 'GET').map((route) => routenSegmente(route.pfad) ?? []);

  /** Das Modul, wenn dieser Zugang es sieht und genau das geladene Paket aktiv ist. */
  async function geladenesZiel(request: FastifyRequest, reply: FastifyReply): Promise<ModulZiel | undefined> {
    const ziel = await zielFinden(request, reply, kennung);
    if (ziel === undefined || ziel.modul.inhaltSumme === modul.summe) {
      return ziel;
    }
    request.log.warn({ modul: kennung }, 'Modulcode: aktiv ist ein anderes Paket als das geladene');
    await nichtGefunden(app, reply);
    return undefined;
  }

  function helfer(konto: string, aktuell: readonly string[]): AnsichtHelfer {
    return {
      pfad: (pfad) => `${basis}${pfad === '/' ? '' : pfad}`,
      formular: (pfad) => {
        const segmente = pfad === undefined ? aktuell : pfadSegmente(pfad);
        const { bis, token } = bestaetigungAusstellen(schluessel, ZWECK, [konto, kennung, ...segmente], umgebung.jetzt());
        return `<input type="hidden" name="${FELD_BIS}" value="${bis}"><input type="hidden" name="${FELD_TOKEN}" value="${token}">`;
      },
    };
  }

  async function antworten(request: FastifyRequest, reply: FastifyReply, ziel: ModulZiel, antwort: ModulAntwort, ansicht: AnsichtHelfer): Promise<unknown> {
    switch (antwort.art) {
      case 'weiter':
        return reply.redirect(weiterAdresse(basis, antwort.pfad, seiten), 303);
      case 'nicht-gefunden':
        await nichtGefunden(app, reply);
        return reply;
      case 'seite': {
        const html = await app.render('modul-seite.eta', {
          titel: String(antwort.titel),
          nav: navigationFuerZugang('modul', ziel.zugang, request.url),
          stil: stil === undefined ? undefined : `${basis}/stil.css?${modul.summe}`,
          inhalt: await rendern(antwort.ansicht, antwort.daten, ansicht),
        });
        return seiteSenden(reply, html);
      }
      default:
        throw new ModulCodeFehler('unbekannte Antwort');
    }
  }

  async function bearbeiten(route: ModulRoute, request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    const ziel = await geladenesZiel(request, reply);
    if (ziel === undefined) {
      return reply;
    }
    const { zugang } = ziel;
    const konto = zugang?.benutzerId;
    if (zugang === undefined || konto === undefined || !routeErlaubt(zugang, ziel.modul, route)) {
      request.log.warn({ modul: kennung }, 'Modulcode: Recht fehlt');
      await nichtGefunden(app, reply);
      return reply;
    }
    const parameter = { ...(request.params as Record<string, string>) };
    const aktuell = (routenSegmente(route.pfad) ?? []).map((segment) => (segment.startsWith(':') ? (parameter[segment.slice(1)] ?? '') : segment));
    let formular: Record<string, string> = {};
    if (route.methode === 'POST') {
      if (!(await herkunftPruefen(app, request, reply, zugang, 'Modulcode', basis))) {
        return reply;
      }
      const { [FELD_BIS]: bis, [FELD_TOKEN]: token, ...felder } = textWerte(request.body);
      if (!bestaetigungPruefen(schluessel, { bis, token }, ZWECK, [konto, kennung, ...aktuell], umgebung.jetzt())) {
        request.log.warn({ modul: kennung }, 'Modulcode: Bestätigung ungültig oder abgelaufen');
        return modulHinweisSenden(app, reply, zugang, 403, ABGELAUFEN_TEXT, basis);
      }
      formular = felder;
    }
    try {
      const anfrage: ModulAnfrage = { parameter, abfrage: textWerte(request.query), formular, konto: { id: konto, name: await kontoName(umgebung.pool, konto) } };
      const antwort = await mitZeitlimit(() => route.bearbeiten(anfrage, kern(konto, request.log)));
      return await antworten(request, reply, ziel, antwort, helfer(konto, aktuell));
    } catch (fehler) {
      request.log.error({ modul: kennung, route: `${route.methode} ${route.pfad}`, ...fehlerFuerLog(fehler) }, 'Modulcode: Anfrage gescheitert');
      return modulHinweisSenden(app, reply, zugang, 500, FEHLER_TEXT, basis);
    }
  }

  for (const route of routen) {
    app.route({
      method: route.methode,
      url: `${basis}${route.pfad === '/' ? '' : route.pfad}`,
      handler: (request, reply) => bearbeiten(route, request, reply),
    });
  }

  if (stil !== undefined) {
    app.get(`${basis}/stil.css`, async (request, reply) => {
      if ((await geladenesZiel(request, reply)) === undefined) {
        return reply;
      }
      const inhalt = await readFile(path.join(modul.ordner, stil), 'utf8');
      // Die Adresse trägt die Inhaltssumme: ein anderes Paket ist eine andere Adresse.
      return reply.type('text/css; charset=utf-8').header('cache-control', 'private, max-age=31536000, immutable').send(inhalt);
    });
  }
}

/** Meldet die Seiten geprüfter Module an (`routenPruefen` beim Laden). Muss nach dem Tor aufgerufen werden. */
export function registriereCodeModule(app: FastifyInstance, module: readonly CodeModul[], umgebung: CodeModulUmgebung): void {
  // Nur im Speicher dieses Prozesses: nach einem Neustart gilt keine alte Bestätigung mehr.
  const schluessel = randomBytes(32);
  for (const modul of module) {
    modulRegistrieren(app, modul, umgebung, schluessel);
  }
}
