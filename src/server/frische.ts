/**
 * Die Bestätigung mit einem zweiten Faktor direkt in der Aktion (COPI-277). Verlangt eine Route eine frische Anmeldung und die
 * Sitzung ist älter, zeigt sie statt einer Abweisung die Bestätigungsseite (`verlangen`). Deren Formulare gehen an **dieselbe**
 * Adresse und tragen die ursprünglichen Eingaben versiegelt im Feld `__bestaetigung` mit (`auth/versiegelt.ts`). Die `kette` vor der
 * Route prüft den Faktor und setzt die Eingaben wieder ein; danach läuft die Route samt **aller** ihrer Prüfungen, als wäre sie eben erst
 * abgeschickt worden.
 *
 * An einer Route: `preHandler: frische.kette(nurMitRecht)` — Recht und Herkunft vor dem Faktor und danach noch einmal —, und im
 * Handler nach den Prüfungen, die ohne Bestätigung schon abweisen (etwa reine Eingabefehler). Ob es zu einer E-Mail-Adresse schon
 * ein Konto, eine Einladung oder einen Antrag gibt, erfährt man erst nach der Bestätigung:
 *
 *     if (!frischAngemeldet(zugang, jetzt())) {
 *       return frische.verlangen(request, reply, zugang, { anlass: 'Sie möchten …', zurueck: SEITE });
 *     }
 *
 * `anlass` und `zurueck` kommen aus dem Code, nie aus Formulareingaben; beim Token steht im `anlass` zusätzlich der Agentenname aus
 * dem Modulpaket (die Seite maskiert ihn). Den Zugang liest der Handler selbst: nach der Bestätigung gilt er als
 * frisch, weil `bestaetigung` die an der Anfrage gemerkte Bestätigung kennt (das Cookie steht erst in der Antwort).
 *
 * Eingaben, Siegel und Codes stehen nie im Log. Passt ein Siegel nicht, ist die Antwort immer dieselbe; den Grund nennt nur der Log.
 */
import { fromNodeHeaders } from 'better-auth/node';
import type { FastifyInstance, FastifyReply, FastifyRequest, RouteGenericInterface } from 'fastify';
import type pg from 'pg';
import { htmlSenden } from '../auth/antwort.js';
import type { BestaetigungVon, Zugang, ZugangLesen } from '../auth/berechtigung.js';
import { BESTAETIGUNG_GUELTIG_MS } from '../auth/bestaetigung.js';
import { bestaetigungLesen, bestaetigungsCookie, type BestaetigterFaktor, type Bestaetigung, type Sitzungsbezug } from '../auth/faktor-bestaetigung.js';
import { herkunftBelegt } from '../auth/herkunft.js';
import type { CockpitAuth } from '../auth/konfiguration.js';
import { SIEGEL_HOECHSTENS, siegelBauen, type GeoeffnetesVorhaben } from '../auth/versiegelt.js';
import { FEHLER_BESTAETIGUNG, faktorNachweisBauen } from './faktor-nachweis.js';
import { navigationFuerZugang } from './navigation.js';
import { formularAbweisen } from './fehlerseite.js';

/** Das Feld mit dem Siegel; an ihm erkennt die `kette` die Bestätigungsseite. */
export const BESTAETIGUNG_FELD = '__bestaetigung';

/** Was die Formulare der Bestätigungsseite schicken. */
const FELDER_DER_SEITE: ReadonlySet<string> = new Set([BESTAETIGUNG_FELD, 'code', 'antwort']);

/** Wo man sich ohne eine Aktion bestätigt. */
const SELBST_BESTAETIGEN = '/sicherheit/bestaetigen';

const HINWEIS = {
  abgelaufen: 'Die Bestätigung ist abgelaufen, diese Anfrage hat nichts ausgeführt. Bitte prüfen Sie zuerst, ob die Aktion schon erledigt ist, und starten Sie sie sonst neu.',
  verarbeitet: 'Dieses Formular wurde schon verarbeitet und lief kein zweites Mal. Ob die Aktion geklappt hat, sehen Sie auf der Seite, von der Sie kamen.',
  zuerst: 'Es wurde nichts ausgeführt. Bitte bestätigen Sie sich zuerst unter „Anmeldung & Sicherheit“ und wiederholen Sie die Aktion danach.',
} as const;

/** Ein `preHandler`, der entweder antwortet oder die Anfrage weiterlässt. */
export type Vorpruefung = (request: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply | undefined>;

/** Eine `Vorpruefung` aus dem Anfang einer Route, der `undefined` liefert, wenn er selbst schon geantwortet hat. */
export function vorpruefungAus<Anfrage extends RouteGenericInterface>(beginnen: (request: FastifyRequest<Anfrage>, reply: FastifyReply) => Promise<unknown>): Vorpruefung {
  return async (request, reply) => ((await beginnen(request as FastifyRequest<Anfrage>, reply)) === undefined ? reply : undefined);
}

export interface Frische {
  /** Die Bestätigungsseite für diese Anfrage (403); bei zu großen Eingaben der Hinweis, sich zuerst zu bestätigen (413). */
  verlangen(request: FastifyRequest, reply: FastifyReply, zugang: Zugang, angaben: { readonly anlass: string; readonly zurueck: string }): Promise<FastifyReply>;
  /**
   * Die `preHandler` einer Route, die `verlangen` benutzt, aus ihrer Prüfung von Recht und Herkunft: diese Prüfung, dann die
   * Bestätigung und nach einem Faktor die Prüfung noch einmal, denn das Recht kann inzwischen entzogen sein.
   */
  kette(recht: Vorpruefung): Vorpruefung[];
  /** Die Bestätigung dieser Anfrage: die eben gegebene, sonst die aus dem Cookie. */
  readonly bestaetigung: BestaetigungVon;
}

export interface FrischeAbhaengigkeiten {
  /** Ohne Anmeldung (nur in Tests und in der lokalen Vorschau) gibt es keine Bestätigung in der Aktion. */
  readonly auth?: CockpitAuth | undefined;
  readonly pool?: pg.Pool | undefined;
  readonly jetzt: () => Date;
  readonly basisUrl?: string | undefined;
  /** Der Schlüssel des Bestätigungs-Cookies, derselbe wie unter `/sicherheit`. */
  readonly bestaetigungsSchluessel: Buffer;
  readonly zugangLesen: ZugangLesen;
}

type Felder = Readonly<Record<string, unknown>>;

const felderAus = (koerper: unknown): Felder => (typeof koerper === 'object' && koerper !== null && !Array.isArray(koerper) ? (koerper as Felder) : {});

/** Was versiegelt wird: die Eingaben der Aktion. Kämen sie von der Bestätigungsseite, gehörten deren Felder nicht dazu. */
function eingabenDerAktion(koerper: unknown): Felder {
  const felder = felderAus(koerper);
  if (!Object.hasOwn(felder, BESTAETIGUNG_FELD)) {
    return felder;
  }
  return Object.fromEntries(Object.entries(felder).filter(([name]) => !FELDER_DER_SEITE.has(name)));
}

/** Warum ein geöffnetes Siegel nicht zu dieser Anfrage gehört; `undefined`: es passt. */
function abweichung(vorhaben: GeoeffnetesVorhaben, bezug: Sitzungsbezug, adresse: string): string | undefined {
  if (vorhaben.benutzerId !== bezug.benutzerId) {
    return 'konto';
  }
  if (vorhaben.sitzungId !== bezug.sitzungId) {
    return 'sitzung';
  }
  return vorhaben.adresse === adresse ? undefined : 'adresse';
}

export function frischeBauen(app: FastifyInstance, abhaengigkeiten: FrischeAbhaengigkeiten): Frische {
  const { auth, pool, jetzt, basisUrl, bestaetigungsSchluessel: schluessel, zugangLesen } = abhaengigkeiten;
  const siegel = siegelBauen(jetzt);
  const nachweis = auth && pool ? faktorNachweisBauen({ auth, pool, jetzt, ...(basisUrl === undefined ? {} : { basisUrl }) }) : undefined;
  /** Eben gegebene Bestätigungen samt der Sitzung, für die sie gelten; verschwinden mit ihrer Anfrage. */
  const gemerkt = new WeakMap<FastifyRequest, Sitzungsbezug & { readonly bestaetigung: Bestaetigung }>();

  async function bezugLesen(request: FastifyRequest): Promise<Sitzungsbezug | undefined> {
    const sitzung = await auth?.api.getSession({ headers: fromNodeHeaders(request.headers) });
    return sitzung ? { sitzungId: sitzung.session.id, benutzerId: sitzung.user.id } : undefined;
  }

  async function seite(reply: FastifyReply, zugang: Zugang, vorlage: string, pfad: string, status: number, daten: object): Promise<FastifyReply> {
    const html = await app.render(vorlage, { nav: navigationFuerZugang('verwaltung', zugang, pfad), ...daten });
    await htmlSenden(reply.header('cache-control', 'no-store'), html, status);
    return reply;
  }

  function hinweis(reply: FastifyReply, zugang: Zugang, status: number, text: string, zurueck: string, zurueckText?: string): Promise<FastifyReply> {
    return seite(reply, zugang, 'benutzer-hinweis.eta', zurueck, status, { titel: 'Bestätigen', text, zurueck, zurueckText });
  }

  async function bestaetigungsSeite(reply: FastifyReply, zugang: Zugang, wert: string, vorhaben: Pick<GeoeffnetesVorhaben, 'adresse' | 'anlass' | 'zurueck' | 'benutzerId'>, fehler?: string): Promise<FastifyReply> {
    const { adresse, anlass, zurueck, benutzerId } = vorhaben;
    return seite(reply, zugang, 'aktion-bestaetigen.eta', zurueck, 403, {
      titel: 'Bestätigen',
      anlass,
      adresse,
      felder: { [BESTAETIGUNG_FELD]: wert },
      zurueck,
      passkeyMoeglich: (await nachweis?.passkeyMoeglich(benutzerId)) === true,
      fehler,
    });
  }

  /** Ab hier zählt die Bestätigung: in dieser Anfrage gemerkt, für die nächsten als Cookie. */
  function bestaetigungSetzen(request: FastifyRequest, reply: FastifyReply, bezug: Sitzungsbezug, faktor: BestaetigterFaktor): void {
    const nun = jetzt();
    reply.header('set-cookie', bestaetigungsCookie(schluessel, bezug, faktor, nun));
    gemerkt.set(request, { ...bezug, bestaetigung: { faktor, bis: new Date(nun.getTime() + BESTAETIGUNG_GUELTIG_MS) } });
  }

  /** Das Siegel dieser Anfrage, wenn es zu Sitzung, Konto und Adresse passt; der Grund einer Abweisung geht nur in den Log. */
  function vorhabenLesen(request: FastifyRequest, bezug: Sitzungsbezug, wert: unknown): GeoeffnetesVorhaben | undefined {
    const vorhaben = siegel.oeffnen(wert);
    const grund = vorhaben === undefined ? 'siegel' : abweichung(vorhaben, bezug, request.url);
    if (grund === undefined) {
      return vorhaben;
    }
    request.log.warn({ grund }, 'Bestätigung in der Aktion: Siegel abgewiesen');
    return undefined;
  }

  /** Ohne das Feld `__bestaetigung` tut er nichts. */
  async function vorHandler(request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply | undefined> {
    const felder = felderAus(request.body);
    if (!Object.hasOwn(felder, BESTAETIGUNG_FELD)) {
      return undefined;
    }
    if (!herkunftBelegt(request.headers.origin, request.headers.referer, request.headers.host)) {
      return formularAbweisen(app, request, reply);
    }
    const bezug = await bezugLesen(request);
    if (bezug === undefined || nachweis === undefined) {
      return reply.header('cache-control', 'no-store').redirect('/anmelden', 303);
    }
    const wert = felder[BESTAETIGUNG_FELD];
    const vorhaben = vorhabenLesen(request, bezug, wert);
    if (vorhaben === undefined) {
      return hinweis(reply, await zugangLesen(request), 400, HINWEIS.abgelaufen, '/', 'Zur Startseite');
    }
    const schonVerarbeitet = async (): Promise<FastifyReply> => hinweis(reply, await zugangLesen(request), 409, HINWEIS.verarbeitet, vorhaben.zurueck);
    // Vor dem Faktor: Wer die Ergebnisseite neu lädt, schickt den alten Code mit. Das ist kein Fehlversuch.
    if (siegel.verbraucht(vorhaben.nummer)) {
      return schonVerarbeitet();
    }
    // Genau das Feld des abgeschickten Formulars: `antwort` hat nur das des Passkeys.
    const eingabe = Object.hasOwn(felder, 'antwort') ? { antwort: felder['antwort'] } : { code: felder['code'] };
    const ergebnis = await nachweis.pruefen(request, bezug.benutzerId, eingabe);
    if (!ergebnis.ok) {
      return bestaetigungsSeite(reply, await zugangLesen(request), String(wert), vorhaben, FEHLER_BESTAETIGUNG);
    }
    if (!siegel.verbrauchen(vorhaben.nummer)) {
      return schonVerarbeitet();
    }
    bestaetigungSetzen(request, reply, bezug, ergebnis.faktor);
    // Ohne Prototyp wie das Formular selbst: ein Feldname wie `constructor` findet nichts.
    request.body = Object.assign(Object.create(null) as Record<string, unknown>, vorhaben.koerper);
    return undefined;
  }

  return {
    async verlangen(request, reply, zugang, { anlass, zurueck }) {
      const bezug = await bezugLesen(request);
      if (bezug === undefined || bezug.benutzerId !== zugang.benutzerId) {
        return hinweis(reply, zugang, 403, HINWEIS.zuerst, SELBST_BESTAETIGEN, 'Jetzt bestätigen');
      }
      const vorhaben = { ...bezug, adresse: request.url, koerper: eingabenDerAktion(request.body), anlass, zurueck };
      const wert = siegel.versiegeln(vorhaben);
      if (wert.length > SIEGEL_HOECHSTENS) {
        return hinweis(reply, zugang, 413, HINWEIS.zuerst, SELBST_BESTAETIGEN, 'Jetzt bestätigen');
      }
      return bestaetigungsSeite(reply, zugang, wert, vorhaben);
    },

    // Der letzte Schritt nur nach einem Faktor: sonst hat sich seit der ersten Prüfung nichts getan.
    kette: (recht) => [recht, vorHandler, (request, reply) => (gemerkt.has(request) ? recht(request, reply) : Promise.resolve(undefined))],

    bestaetigung(request, bezug) {
      const eben = gemerkt.get(request);
      if (eben?.sitzungId === bezug.sitzungId && eben.benutzerId === bezug.benutzerId) {
        return eben.bestaetigung;
      }
      return bestaetigungLesen(schluessel, request.headers.cookie, bezug, jetzt());
    },
  };
}
