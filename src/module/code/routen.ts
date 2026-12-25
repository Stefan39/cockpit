/**
 * Die Routen der Module mit Code (COPI-261) unter `/module/<kennung>/seiten`. Vor jedem Aufruf von Modulcode prüft der Kern:
 * Sitzung und zweiten Faktor (das Tor), dass genau das geladene Paket aktiv ist (Registry je Anfrage), die Freigabe für den
 * Betreuer, dass das Modul nicht ruht (Miete), das Recht der Route und bei `POST` Herkunft und signierte Bestätigung. Ohne Zugriff kommt die neutrale 404.
 *
 * Der Handler bekommt nur `ModulAnfrage` und `KernApi`, nie Anfrage, Antwort, Sitzung oder Kopfzeilen. Von seinen Ausnahmen
 * steht nur die Art im Log, nie der Text: er könnte ein Secret tragen.
 */
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { isBuiltin } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { hatModulRecht, type Zugang, type ZugangLesen } from '../../auth/berechtigung.js';
import { bestaetigungAusstellen, bestaetigungPruefen } from '../../auth/bestaetigung.js';
import type { Tresor } from '../../geheimnisse/tresor.js';
import type { ModulAnfrage, ModulAntwort, ModulRoute } from '../../modul-api.js';
import { navigationFuerZugang } from '../../server/navigation.js';
import { codeFehltSenden, herkunftPruefen, modulHinweisSenden, modulZielNachKennung, modulZurueck, ruhtBeantwortet, seiteSenden, type ModulZiel } from '../../server/routes/modul-ziel.js';
import type { AktivesModul } from '../modul-speicher.js';
import { nichtGefunden } from '../../server/routes/neutral.js';
import type { ModulManifest } from '../manifest/schema.js';
import { hatAnsicht } from '../block.js';
import { modulEingriffErlaubt, modulLizenzHinweis } from '../sichtbarkeit.js';
import type { ViewZugang } from '../view-zugang.js';
import { ansichtenBauen, ModulCodeFehler, type AnsichtHelfer } from './ansichten.js';
import { kernApiBauen } from './kern-api.js';
import { inAufruf, type PipelineAufruf } from './lesen-pipeline.js';

/** Ein geladenes und geprüftes Modul. */
export interface CodeModul {
  readonly manifest: ModulManifest;
  /** Der Ordner des entpackten Pakets; `code.ansichten` und `code.stil` liegen darin. */
  readonly ordner: string;
  readonly routen: readonly ModulRoute[];
  /** `codePoolBauen` mit der Rolle `<schema>_code`; ein Modul ohne `ansicht` hat keine Datenbank. */
  readonly pool?: pg.Pool | undefined;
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
  /** Je Anfrage; nur für Tests anders als 10 Sekunden. */
  readonly zeitlimitMs?: number | undefined;
}

const ZEITLIMIT_MS = 10_000;
/** Zeilen des Aufrufstapels im Log. */
const STAPEL_HOECHSTENS = 10;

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

type RouteGelesen = { readonly route: ModulRoute; readonly form: string } | { readonly grund: string };

/** Liest jede Eigenschaft genau einmal (auch über den Prototyp): was geprüft ist, ist auch das, was läuft. */
function routeLesen(roh: unknown, rechte: ReadonlySet<string>): RouteGelesen {
  if (typeof roh !== 'object' || roh === null) {
    return { grund: 'kein Objekt' };
  }
  const { methode, pfad, recht, bearbeiten } = roh as Record<string, unknown>;
  if (methode !== 'GET' && methode !== 'POST') {
    return { grund: 'die Methode muss GET oder POST sein' };
  }
  const segmente = routenSegmente(pfad);
  if (segmente === undefined) {
    return { grund: 'unzulässiger Pfad (erlaubt: „/“, feste Teile aus a-z, 0-9, „_“, „-“ und Parameter wie „:id“)' };
  }
  if (typeof bearbeiten !== 'function') {
    return { grund: 'bearbeiten ist keine Funktion' };
  }
  if (recht !== undefined && (typeof recht !== 'string' || !rechte.has(recht))) {
    return { grund: 'das Recht ist nicht in rechte deklariert' };
  }
  if (methode === 'POST' && recht === undefined) {
    return { grund: 'POST braucht ein Recht' };
  }
  const route: ModulRoute = {
    methode,
    pfad: pfad as string,
    ...(recht === undefined ? {} : { recht }),
    bearbeiten: (bearbeiten as ModulRoute['bearbeiten']).bind(roh),
  };
  return { route, form: `${methode} /${segmente.map((segment) => (segment.startsWith(':') ? ':' : segment)).join('/')}` };
}

export type RoutenErgebnis = { readonly ok: true; readonly routen: readonly ModulRoute[] } | { readonly ok: false; readonly grund: string };

/** Die Routen eines Moduls (`roh` kommt ungeprüft aus seinem Code) oder der Grund, warum sie nicht angemeldet werden dürfen. */
export function routenLesen(manifest: ModulManifest, roh: unknown): RoutenErgebnis {
  try {
    if (!Array.isArray(roh)) {
      return { ok: false, grund: 'routen ist keine Liste.' };
    }
    const rechte = new Set(manifest.rechte.map((recht) => recht.kennung));
    const gesehen = new Set<string>();
    const routen: ModulRoute[] = [];
    for (const [stelle, eintrag] of (roh as unknown[]).entries()) {
      const gelesen = routeLesen(eintrag, rechte);
      const grund = 'grund' in gelesen ? gelesen.grund : gesehen.has(gelesen.form) ? `die Route ${gelesen.form} ist doppelt` : undefined;
      if (grund !== undefined || 'grund' in gelesen) {
        return { ok: false, grund: `Route ${String(stelle + 1)}: ${String(grund)}.` };
      }
      gesehen.add(gelesen.form);
      routen.push(gelesen.route);
    }
    // Ohne ansicht führt `/module/<kennung>` nur auf die eigene Startseite.
    if (manifest.ansicht === undefined && !gesehen.has('GET /')) {
      return { ok: false, grund: 'Ohne ansicht braucht das Modul eine Route GET „/“.' };
    }
    return { ok: true, routen };
  } catch {
    return { ok: false, grund: 'routen lässt sich nicht lesen.' };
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

/** Ein Ergebnis oder eine Ausnahme nach `hoechstensMs` verfällt (`Promise.race` hört beides). */
export async function mitZeitlimit<T>(arbeit: () => Promise<T>, hoechstensMs = ZEITLIMIT_MS): Promise<T> {
  let uhr: NodeJS.Timeout | undefined;
  const zuSpaet = new Promise<never>((_erfuellen, ablehnen) => {
    uhr = setTimeout(() => ablehnen(new ModulCodeFehler('Zeitlimit überschritten')), hoechstensMs);
  });
  try {
    return await Promise.race([Promise.resolve().then(arbeit), zuSpaet]);
  } finally {
    clearTimeout(uhr);
  }
}

/** Was vom Fehler ins Log darf. Der Wert kommt aus dem Modul: schon das Ansehen kann werfen, und auch ein Klassenname kann Text tragen. */
export function fehlerFuerLog(fehler: unknown): { readonly grund: string; readonly sqlstate?: string } {
  try {
    if (fehler instanceof ModulCodeFehler) {
      return { grund: fehler.message };
    }
    const code: unknown = (fehler as { code?: unknown } | null | undefined)?.code;
    const name = fehler instanceof Error ? String(fehler.constructor.name) : typeof fehler;
    // Der Klassenname stammt vom Modul: nur kurz und ohne freie Zeichen ins Log.
    const grund = /^[A-Za-z0-9_$.]{1,60}$/.test(name) ? name : 'unbekannt';
    return typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) ? { grund, sqlstate: code } : { grund };
  } catch {
    return { grund: 'unbekannt' };
  }
}

/** Was im Stapel vor dem Text steht, etwa `TypeError [ERR_X]: `. */
const NAME = /^[\w$.]+(?: \[\w+\])?(?:: )?$/;
/** Eine Zeile des Stapels mit einer Stelle im Code: die Datei oder ein Modul von Node, dann Zeile und Spalte. */
const AUFRUF = /^at (?:async )?(?:[^\n]+ \()?((?:file:\/\/)?\/[^()\n]+|node:[^()\n]+):(\d{1,7}:\d{1,7})\)?$/;
/** Eine Zeile des Stapels ohne Stelle. */
const AUFRUF_OHNE_STELLE = /^at [^\n]+ \((?:<anonymous>|native|index \d+)\)$/;

/**
 * Was von einer Zeile des Stapels ins Log darf: nur Datei und Stelle, denn der Name davor kann aus einem Text stammen. Leer bei einem Aufruf,
 * der keine nennt oder im Inneren von Node liegt; `undefined`, wenn die Zeile kein Aufruf ist oder die Datei fehlt.
 */
function aufrufLesen(zeile: string): string | undefined {
  const [, stelle, position] = AUFRUF.exec(zeile) ?? [];
  if (stelle === undefined || position === undefined) {
    return AUFRUF_OHNE_STELLE.test(zeile) ? '' : undefined;
  }
  if (stelle.startsWith('node:')) {
    return isBuiltin(stelle) ? `at ${stelle}:${position}` : '';
  }
  // Als Pfad: Eine Adresse könnte hinter `?` oder `#` noch Text tragen.
  const datei = stelle.startsWith('file:') ? fileURLToPath(stelle) : stelle;
  return existsSync(datei) ? `at ${datei}:${position}` : undefined;
}

/**
 * Die Stellen aus dem Stapel des Fehlers, ohne seinen Text und ohne Namen. Der Stapel beginnt mit Name und Text, danach folgen nur Aufrufe.
 * Ist es nicht genau so, wurde `message` nachträglich geändert: dann keine. Ein nur gekürzter Text kann eine Zeile hinterlassen, die wie ein
 * Aufruf aussieht; ins Log kommt auch davon nur eine Datei, die es gibt.
 */
export function stapelFuerLog(fehler: unknown): string[] {
  try {
    const { stack, message } = fehler as { stack?: unknown; message?: unknown };
    if (typeof stack !== 'string' || typeof message !== 'string') {
      return [];
    }
    const beginn = stack.indexOf('\n    at ', stack.indexOf(message) + message.length);
    const kopf = stack.slice(0, beginn);
    if (beginn < 0 || !kopf.endsWith(message) || !NAME.test(kopf.slice(0, kopf.length - message.length))) {
      return [];
    }
    const stellen = stack.slice(beginn + 1).split('\n').map((zeile) => aufrufLesen(zeile.trim()));
    return stellen.every((stelle) => stelle !== undefined) ? stellen.filter((stelle) => stelle !== '').slice(0, STAPEL_HOECHSTENS) : [];
  } catch {
    return [];
  }
}

async function kontoName(pool: pg.Pool, id: string): Promise<string> {
  const ergebnis = await pool.query<{ name: string }>('SELECT name FROM cockpit."user" WHERE id = $1', [id]);
  return ergebnis.rows[0]?.name ?? '';
}

/** Darf der Zugang, der das Modul schon sehen darf, diese Route? Senden verlangt beim Betreuer „entscheiden“. */
function routeErlaubt(zugang: Zugang, modul: AktivesModul, route: ModulRoute): boolean {
  if (route.methode === 'POST') {
    return modulEingriffErlaubt(zugang, modul, route.recht);
  }
  return route.recht === undefined || hatModulRecht(zugang, modul.kennung, route.recht);
}

function modulRegistrieren(app: FastifyInstance, modul: CodeModul, umgebung: CodeModulUmgebung, schluessel: Buffer): void {
  const { kennung } = modul.manifest;
  const basis = `/module/${kennung}/seiten`;
  const zielFinden = modulZielNachKennung(app, umgebung.pool, umgebung.views, umgebung.zugangLesen, umgebung.jetzt);
  const rendern = ansichtenBauen(modul);
  const kern = kernApiBauen(modul, umgebung);
  const stil = modul.manifest.code?.stil;
  const gelesen = routenLesen(modul.manifest, modul.routen);
  if (!gelesen.ok) {
    app.log.error({ modul: kennung, grund: gelesen.grund }, 'Modulcode: Routen abgewiesen');
    return;
  }
  const { routen } = gelesen;
  const seiten = routen.filter((route) => route.methode === 'GET').map((route) => routenSegmente(route.pfad) ?? []);
  const startseite = routen.find((route) => route.methode === 'GET' && route.pfad === '/');

  /** Wohin „Zurück“ führt: auf die Startseite der Seiten, sonst auf die Modulseite. */
  function zurueck(zugang: Zugang, ziel: ModulZiel<AktivesModul>): string {
    return startseite !== undefined && routeErlaubt(zugang, ziel.modul, startseite) ? basis : modulZurueck(ziel.modul);
  }

  /** Das Modul, wenn dieser Zugang es sieht und genau das geladene Paket aktiv ist. */
  async function geladenesZiel(request: FastifyRequest, reply: FastifyReply): Promise<ModulZiel<AktivesModul> | undefined> {
    const ziel = await zielFinden(request, reply, kennung);
    if (ziel === undefined || ziel.modul.inhaltSumme === modul.summe) {
      return ziel;
    }
    request.log.warn({ modul: kennung }, 'Modulcode: aktiv ist ein anderes Paket als das geladene');
    await (hatAnsicht(ziel.modul.block) ? nichtGefunden(app, reply) : codeFehltSenden(app, reply, ziel.zugang));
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

  /**
   * Macht aus der Antwort des Codes, was zu senden ist, samt Rendern, aber sendet noch nichts: so liegt alles im Zeitlimit.
   */
  async function vorbereiten(request: FastifyRequest, ziel: ModulZiel<AktivesModul>, antwort: ModulAntwort, ansicht: AnsichtHelfer): Promise<(reply: FastifyReply) => unknown> {
    switch (antwort.art) {
      case 'weiter': {
        const adresse = weiterAdresse(basis, antwort.pfad, seiten);
        return (reply) => reply.redirect(adresse, 303);
      }
      case 'nicht-gefunden':
        return async (reply) => {
          await nichtGefunden(app, reply);
          return reply;
        };
      case 'seite': {
        const html = await app.render('modul-seite.eta', {
          titel: String(antwort.titel),
          nav: navigationFuerZugang('modul', ziel.zugang, request.url),
          stil: stil === undefined ? undefined : `${basis}/stil.css?${modul.summe}`,
          // Ohne ansicht gibt es keine Liste, auf der die Warnung der Miete sonst steht.
          lizenzHinweis: hatAnsicht(ziel.modul.block) ? undefined : modulLizenzHinweis(ziel.modul, umgebung.jetzt()),
          inhalt: await rendern(antwort.ansicht, antwort.daten, ansicht),
        });
        return (reply) => seiteSenden(reply, html);
      }
      default:
        throw new ModulCodeFehler('unbekannte Antwort');
    }
  }

  async function bearbeiten(route: ModulRoute, request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    const ziel = await geladenesZiel(request, reply);
    if (ziel === undefined || (await ruhtBeantwortet(app, request, reply, ziel))) {
      return reply;
    }
    const { zugang } = ziel;
    const konto = zugang?.benutzerId;
    const parameter = { ...(request.params as Record<string, string>) };
    // Fastify passt `/x/` auf `/x/:id` mit leerer `id`.
    if (zugang === undefined || konto === undefined || !routeErlaubt(zugang, ziel.modul, route) || Object.values(parameter).includes('')) {
      request.log.warn({ modul: kennung }, 'Modulcode: Recht oder Parameter fehlt');
      await nichtGefunden(app, reply);
      return reply;
    }
    const aktuell = (routenSegmente(route.pfad) ?? []).map((segment) => (segment.startsWith(':') ? (parameter[segment.slice(1)] ?? '') : segment));
    let formular: Record<string, string> = {};
    if (route.methode === 'POST') {
      if (!(await herkunftPruefen(app, request, reply, zugang, 'Modulcode', zurueck(zugang, ziel)))) {
        return reply;
      }
      const { [FELD_BIS]: bis, [FELD_TOKEN]: token, ...felder } = textWerte(request.body);
      if (!bestaetigungPruefen(schluessel, { bis, token }, ZWECK, [konto, kennung, ...aktuell], umgebung.jetzt())) {
        request.log.warn({ modul: kennung }, 'Modulcode: Bestätigung ungültig oder abgelaufen');
        return modulHinweisSenden(app, reply, zugang, 403, ABGELAUFEN_TEXT, zurueck(zugang, ziel));
      }
      formular = felder;
    }
    const aufruf: PipelineAufruf = { zugang, offen: true, verweigert: false };
    /** Ohne das Recht einer Lesefunktion gibt es die Seite nicht, was auch immer der Code daraus gemacht hat. */
    const verweigert = async (): Promise<FastifyReply> => {
      request.log.warn({ modul: kennung }, 'Modulcode: Recht für eine Lesefunktion fehlt');
      await nichtGefunden(app, reply);
      return reply;
    };
    try {
      const anfrage: ModulAnfrage = { parameter, abfrage: textWerte(request.query), formular, konto: { id: konto, name: await kontoName(umgebung.pool, konto) } };
      const antworten = (): Promise<ModulAntwort> => inAufruf(aufruf, () => route.bearbeiten(anfrage, kern(konto, request.log)));
      const senden = await mitZeitlimit(async () => vorbereiten(request, ziel, await antworten(), helfer(konto, aktuell)), umgebung.zeitlimitMs);
      return aufruf.verweigert ? await verweigert() : await senden(reply);
    } catch (fehler) {
      if (aufruf.verweigert) {
        return verweigert();
      }
      request.log.error({ modul: kennung, route: `${route.methode} ${route.pfad}`, ...fehlerFuerLog(fehler) }, 'Modulcode: Anfrage gescheitert');
      return modulHinweisSenden(app, reply, zugang, 500, FEHLER_TEXT, zurueck(zugang, ziel));
    } finally {
      // Auch nach dem Zeitlimit: Der Handler läuft dann weiter, liest aber nichts mehr.
      aufruf.offen = false;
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

/** Meldet die Seiten geprüfter Module an (`routenLesen` beim Laden). Muss nach dem Tor aufgerufen werden. */
export function registriereCodeModule(app: FastifyInstance, module: readonly CodeModul[], umgebung: CodeModulUmgebung): void {
  // Nur im Speicher dieses Prozesses: nach einem Neustart gilt keine alte Bestätigung mehr.
  const schluessel = randomBytes(32);
  for (const modul of module) {
    modulRegistrieren(app, modul, umgebung, schluessel);
  }
}
