/**
 * Der Schalter für hell und dunkel (COPI-43) und die Wahl je Instanz und Nutzer (COPI-259) — ohne Skript, damit eine strenge
 * Content-Security-Policy möglich bleibt.
 *
 *   * `POST /darstellung` (ein Formular mit `darstellung` = `hell` | `dunkel` | `auto` und `zurueck`) merkt sich die Wahl ein
 *     Jahr lang in einem Cookie und kehrt zur Seite zurück. `auto` („Wie System", COPI-117) vergisst das Cookie wieder, `instanz` („Wie Instanz", Punkt 81) ebenso und nimmt die
 *     eigene Wahl des Kontos zurück (es gilt der Standard der Instanz).
 *     Mit Anmeldung schreibt es zusätzlich die Wahl des Kontos (`konto_darstellung`, `auto` als `system`): sie gilt auf
 *     jedem Gerät und schlägt den Standard der Instanz. Dazu muss die Anfrage aus dem Cockpit kommen (`herkunftBelegt`).
 *   * Ein `onSend`-Haken setzt die Wahl als `data-theme` auf `<html>` jeder HTML-Seite; die Farben wählt dann das CSS
 *     (`color-scheme`, `light-dark()`, `assets/css/input.css`). Ohne Wahl folgt die Seite dem Gerät.
 *   * Welche Wahl gilt, entscheidet `darstellungWaehlen`: Konto, Instanz-Standard, Cookie, Gerät. Das Konto kennt der
 *     Zugangsleser (`zugangLesenMitDarstellung`): er liest die Wahl höchstens einmal je Anfrage und legt sie schwach an der
 *     Anfrage ab, ohne eigene Sitzungsabfrage, bevor der Handler antwortet. Anfragen ohne Seitenrahmen (Fragmente, Ereignisstrom) lesen sie nicht, sie
 *     haben kein `<html>`. Die Anmeldeseite und alle Seiten ohne Zugangslesen nutzen das Cookie.
 *
 * Die Wahl ist kein Geheimnis und kein Recht. Das Cookie ist trotzdem host-only (`__Host-`), `HttpOnly` und `SameSite=Lax`. In
 * die Seite kommt nie der rohe Wert, nur einer der beiden bekannten. Das Rücksprungziel hat eine feste Form (eine eigene
 * Seite ohne Anfrage), sonst geht es zur Übersicht: das Formular kann nirgendwohin weiterleiten.
 *
 * Seiten, deren Farbe vom Konto abhängt, bekommen `cache-control: private, no-cache` (außer die Route setzt selbst einen
 * Wert): ein gemeinsamer Zwischenspeicher gibt die Seite eines Nutzers nie an einen anderen.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { ohneSeitenrahmen, type Zugang, type ZugangLesen } from '../auth/berechtigung.js';
import { herkunftBelegt } from '../auth/herkunft.js';
import { angemeldetMitFaktor } from '../module/sichtbarkeit.js';
import { fehlerseiteSenden } from './fehlerseite.js';
import { darstellungLesen, darstellungWaehlen, kontoDarstellungSetzen, type DarstellungGelesen } from './darstellung-speicher.js';

export const DARSTELLUNG_COOKIE = '__Host-darstellung';

export const DARSTELLUNGEN = ['hell', 'dunkel'] as const;

export type Darstellung = (typeof DARSTELLUNGEN)[number];

/** „Wie System": keine eigene Wahl, die Seite folgt dem Gerät (COPI-117). Wird nie gespeichert, nur vergessen. */
const WIE_SYSTEM = 'auto';

const EIN_JAHR_SEKUNDEN = 365 * 86_400;

/**
 * Eine eigene Seite: `/` oder `/<kleinbuchstaben-und-bindestriche>`, darunter weitere Stufen aus Kleinbuchstaben, Ziffern und
 * Bindestrichen (`/module/akquise`, COPI-259) — ohne Anfrage und ohne Pfadtricks.
 *
 * `_` und `.` fehlen mit Absicht: Modul-Kennungen (`KENNUNG`) und jedes Segment eines Menüpfads (`menuePfadGueltig`) im
 * Manifest-Schema sind `[a-z0-9-]`, und der Agent-Schlüssel in `/agenten/<schluessel>` ist ein Hash. Nur die Kennung eines
 * Agenten (`AGENT_KENNUNG`) darf `_` und `.` enthalten; sie steht nie in einer Adresse. Weiter zu öffnen hieße, `..`-Pfade
 * und Dateiendungen zuzulassen, ohne dass eine echte Seite sie braucht.
 */
const EIGENE_SEITE = /^\/(?:[a-z-]+(?:\/[a-z0-9-]+)*)?$/;

function istDarstellung(wert: unknown): wert is Darstellung {
  return typeof wert === 'string' && (DARSTELLUNGEN as readonly string[]).includes(wert);
}

/** Die Wahl aus dem Cookie-Kopf; alles andere als ein bekannter Wert ist keine Wahl. */
export function darstellungAusCookie(kopf: string | undefined): Darstellung | undefined {
  for (const teil of (kopf ?? '').split(';')) {
    const gleich = teil.indexOf('=');
    if (gleich > 0 && teil.slice(0, gleich).trim() === DARSTELLUNG_COOKIE) {
      const wert = teil.slice(gleich + 1).trim();
      return istDarstellung(wert) ? wert : undefined;
    }
  }
  return undefined;
}

/** Wohin der Schalter zurückkehrt: eine eigene Seite, sonst die Übersicht. */
export function zurueckPfad(wert: unknown): string {
  return typeof wert === 'string' && EIGENE_SEITE.test(wert) ? wert : '/';
}

/** Je Anfrage die laufende Abfrage (damit mehrere Aufrufe des Zugangslesers nur einmal lesen) und ihr Ergebnis. */
const abfragen = new WeakMap<FastifyRequest, Promise<DarstellungGelesen | undefined>>();
const gelesen = new WeakMap<FastifyRequest, DarstellungGelesen | undefined>();

/**
 * Reichert einen `ZugangLesen` um die Wahl der Darstellung an: für jede Anfrage mit Seitenrahmen und angemeldetem Konto
 * liest er sie einmal (`darstellungLesen`) und legt das Ergebnis an der Anfrage ab, **bevor** der Zugang zurückkehrt. Der
 * `onSend`-Haken liest dann nur noch den abgelegten Wert und bleibt synchron: ein Handler, der `reply.send` ohne `return`
 * aufruft, bekommt so keine zweite, leere Antwort. Der Zugang selbst bleibt unverändert. Scheitert das Lesen, gilt das Cookie
 * und die Seite lädt trotzdem.
 */
export function zugangLesenMitDarstellung(basis: ZugangLesen, pool: pg.Pool): ZugangLesen {
  return async (request): Promise<Zugang> => {
    const zugang = await basis(request);
    // Nur eine angezeigte Seite braucht die Wahl: ein POST oder JSON-Aufruf liest sie nicht (Punkt 79).
    if (ohneSeitenrahmen(request) || (request.method !== 'GET' && request.method !== 'HEAD') || !angemeldetMitFaktor(zugang)) {
      return zugang;
    }
    let abfrage = abfragen.get(request);
    if (abfrage === undefined) {
      abfrage = darstellungLesen(pool, zugang.benutzerId).catch((fehler: unknown): undefined => {
        request.log.warn({ grund: fehler instanceof Error ? fehler.message : 'unbekannt' }, 'Darstellung: Wahl konnte nicht gelesen werden');
        return undefined;
      });
      abfragen.set(request, abfrage);
    }
    gelesen.set(request, await abfrage);
    return zugang;
  };
}

/**
 * Der Haken, der die Wahl in jede HTML-Seite schreibt. Er muss **vor** `@fastify/etag` hängen, damit das ETag die
 * Seite mit `data-theme` beschreibt — sonst bekäme ein Browser nach dem Umschalten ein 304 für die alte. Er ist
 * synchron und liest nur, was `zugangLesenMitDarstellung` vor dem Handler abgelegt hat.
 */
export function registriereDarstellungsHaken(app: FastifyInstance): void {
  app.addHook('onSend', (request, reply, payload, fertig) => {
    if (typeof payload !== 'string' || !String(reply.getHeader('content-type') ?? '').startsWith('text/html')) {
      fertig(null, payload);
      return;
    }
    reply.header('vary', 'cookie');
    const wahl = gelesen.get(request);
    if (wahl !== undefined && reply.getHeader('cache-control') === undefined) {
      reply.header('cache-control', 'private, no-cache');
    }
    const darstellung = darstellungWaehlen(wahl?.konto, wahl?.instanz, darstellungAusCookie(request.headers.cookie));
    const attribute = [
      darstellung === undefined ? '' : ` data-theme="${darstellung}"`,
      // Dem CSS: die Instanz hat einen festen Standard (dann kein „Wie System“) und das Konto eine eigene Wahl (dann „Wie Instanz“).
      wahl?.instanz === 'hell' || wahl?.instanz === 'dunkel' ? ` data-standard="${wahl.instanz}"` : '',
      wahl?.konto !== undefined && wahl.konto !== 'instanz' ? ' data-eigene' : '',
    ].join('');
    fertig(null, attribute === '' ? payload : payload.replace('<html lang="de">', `<html lang="de"${attribute}>`));
  });
}

/** „Wie Instanz“ (Punkt 81): nimmt die eigene Wahl zurück; im Cookie bleibt nichts, wie bei „Wie System“. */
const WIE_INSTANZ = 'instanz';

interface SchalterFormular {
  readonly darstellung?: unknown;
  readonly zurueck?: unknown;
}

function darstellungsCookie(wert: string, maxAlter: number): string {
  return `${DARSTELLUNG_COOKIE}=${wert}; Max-Age=${String(maxAlter)}; Path=/; HttpOnly; Secure; SameSite=Lax`;
}

export interface DarstellungsRouteAbhaengigkeiten {
  readonly pool?: pg.Pool;
  readonly zugangLesen?: ZugangLesen;
}

export function registriereDarstellungsRoute(app: FastifyInstance, abhaengigkeiten: DarstellungsRouteAbhaengigkeiten = {}): void {
  const { pool, zugangLesen } = abhaengigkeiten;

  app.post<{ Body: SchalterFormular | undefined }>('/darstellung', async (request, reply) => {
    const darstellung = request.body?.darstellung;
    const modus = darstellung === WIE_SYSTEM ? 'system' : darstellung === WIE_INSTANZ ? WIE_INSTANZ : istDarstellung(darstellung) ? darstellung : undefined;
    const zugang = pool !== undefined && zugangLesen !== undefined && modus !== undefined ? await zugangLesen(request) : undefined;
    if (modus !== undefined && pool !== undefined && angemeldetMitFaktor(zugang) && zugang.benutzerId !== undefined) {
      const { origin, referer, host } = request.headers;
      if (!herkunftBelegt(origin, referer, host)) {
        request.log.warn('Darstellung: Anfrage abgewiesen (Herkunft)');
        await fehlerseiteSenden(app, request, reply, 403, 'herkunft');
        return reply;
      }
      await kontoDarstellungSetzen(pool, zugang.benutzerId, modus);
    }
    if (istDarstellung(darstellung)) {
      reply.header('set-cookie', darstellungsCookie(darstellung, EIN_JAHR_SEKUNDEN));
    } else if (darstellung === WIE_SYSTEM || darstellung === WIE_INSTANZ) {
      reply.header('set-cookie', darstellungsCookie('', 0));
    }
    return reply.redirect(zurueckPfad(request.body?.zurueck), 303);
  });
}
