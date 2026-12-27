/**
 * Verwaltung › System › Betriebs-Admins (COPI-259, F1): der Notweg der Betreuung, nachdem sie die Benutzerverwaltung des
 * Kunden verloren hat. Sie sieht die Betriebs-Admins (nie Mitarbeiter), stellt einen Zugang wieder her, damit sich kein
 * Betrieb aussperrt, und entfernt auf Wunsch ein Konto (COPI-279, K1).
 *
 *   1. `GET  /verwaltung/system/betriebs-admins` — die Betriebs-Admins mit Stand des zweiten Faktors.
 *   2. `POST /verwaltung/system/betriebs-admins/:id/zuruecksetzen` und `…/:id/entfernen` — ändern **nichts**, zeigen die
 *      Bestätigungsseite.
 *   3. `POST /verwaltung/system/betriebs-admins/:id/bestaetigen` — führt aus; welche Aktion, steht in den signierten Feldern.
 *   4. `POST /verwaltung/system/betriebs-admins/einladungen/:nummer/zurueckziehen` — zieht eine offene Einladung an einen
 *      Betriebs-Admin zurück, ohne Bestätigung (K4, `einladung-zurueckziehen.ts`).
 *
 * Es gilt dieselbe Kette wie bei `/benutzer/:id/…` (`benutzer-bearbeiten.ts`): Herkunft, frische Anmeldung (höchstens 15
 * Minuten, sonst die Bestätigung mit einem zweiten Faktor direkt in der Aktion, `../frische.ts`), signierte Bestätigung
 * (`auth/bestaetigung.ts`), Prüfung an der gesperrten Zeile.
 *
 *   * **Wiederherstellen:** Speicher `faktorZuruecksetzen` mit Protokoll `konto_entsperrt` (Akteur = Betreuer;
 *     `zugang_wiederhergestellt` schreibt erst das Einlösen des Links). Nur mit Mailversand.
 *   * **Entfernen:** Speicher `adminEntfernen` (es bleibt ein Betriebs-Admin mit Zugang, außer der Hauptbetreuer der
 *     Betreiber-Instanz handelt). Auch ohne Mailversand.
 *
 * Beides meldet eine Sicherheitsmail an alle Betriebs-Admins. Ohne das Recht `betriebs_admins_betreuen`, zu einem
 * unbekannten Konto und zu jedem Konto, das kein Betriebs-Admin ist (Mitarbeiter, Betreuer, das eigene), antwortet jede
 * Route mit derselben neutralen 404.
 */
import { randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { hatRecht, ROLLE_ADMIN, type Zugang, type ZugangLesen } from '../../auth/berechtigung.js';
import { adminEinladungBeschraenkt, einladenStand, ohneEinladungsMailSatz } from '../../auth/betriebs-admin-einladung.js';
import { adminEntfernen } from '../../auth/admin-entfernen.js';
import { adminAusnahme, frischAngemeldet } from '../../auth/benutzer-bearbeiten.js';
import { faktorZuruecksetzen, type BearbeitenErgebnis, type Handelnder } from '../../auth/benutzer-bearbeiten-speicher.js';
import { benutzerListe, einladungsZeilen, type KontoDaten } from '../../auth/benutzer-liste.js';
import { einladungenLesen, kontenLesen } from '../../auth/benutzer-liste-speicher.js';
import { bestaetigungAusstellen, bestaetigungPruefen } from '../../auth/bestaetigung.js';
import { herkunftBelegt } from '../../auth/herkunft.js';
import { kernEreignisMelden } from '../../ereignisse/melden.js';
import { LINK_GUELTIG_STUNDEN, LINK_MAIL_FEHLER, wiederherstellungsLinkMailen } from '../../mail/betriebs-admin-zugang-mail.js';
import type { Mailversand } from '../../mail/versand.js';
import { vorpruefungAus, type Frische } from '../frische.js';
import { navigationFuerZugang } from '../navigation.js';
import { FEHLER, KONTO_ID } from './benutzer-bearbeiten.js';
import { registriereEinladungZurueckziehen, zurueckziehenHinweis } from './einladung-zurueckziehen.js';
import { nichtGefunden } from './neutral.js';
import { speichernVersuchen } from './speichern.js';

export const BETRIEBS_ADMINS_PFAD = '/verwaltung/system/betriebs-admins';

const ZWECK = 'betriebs-admin';
type Aktion = 'zuruecksetzen' | 'entfernen';
const ANLASS: Readonly<Record<Aktion, string>> = {
  zuruecksetzen: 'Sie möchten den Zugang eines Betriebs-Admins wiederherstellen.',
  entfernen: 'Sie möchten einen Betriebs-Admin entfernen.',
};
const angaben = (aktion: Aktion): { anlass: string; zurueck: string } => ({ anlass: ANLASS[aktion], zurueck: BETRIEBS_ADMINS_PFAD });
const OHNE_MAIL = 'Ohne Mailversand nicht möglich: der Link zur Wiederherstellung geht nur per Mail an den Betriebs-Admin. Am Server stellt der Befehl entsperren den Zugang wieder her.';
const KOPF_ZURUECK = { href: BETRIEBS_ADMINS_PFAD, ziel: 'Betriebs-Admins' } as const;

/** Von hier aus lassen sich nur Einladungen an Betriebs-Admins zurückziehen (K4), auch solange keiner eingeladen werden darf. */
function zurueckziehbareRollen(zugang: Zugang): readonly (typeof ROLLE_ADMIN)[] | undefined {
  return hatRecht(zugang, 'betriebs_admins_betreuen') ? [ROLLE_ADMIN] : undefined;
}

export interface BetriebsAdminsAbhaengigkeiten {
  readonly pool: pg.Pool;
  readonly zugangLesen: ZugangLesen;
  readonly jetzt: () => Date;
  readonly frische: Frische;
  /** Für den Link zur Wiederherstellung; ohne ihn steht nur der Pfad da (Entwicklung). */
  readonly basisUrl?: string;
  /** Ohne Mailversand (kein SMTP) gibt es hier keine Wiederherstellung: der Link geht nur per Mail an den Betriebs-Admin (S1). */
  readonly versand?: Mailversand;
  /** Ob Einladungen und Links per Mail gehen (aus `app.ts`). */
  readonly einladungsMail: boolean;
}

/** Die Sicherheitsmail an alle Betriebs-Admins. Ein Fehler hier macht die Handlung nicht rückgängig. */
async function adminsBenachrichtigen(request: FastifyRequest, abh: BetriebsAdminsAbhaengigkeiten, kontoId: string, aktion: 'wiederherstellung' | 'admin-entfernt'): Promise<void> {
  await kernEreignisMelden({ pool: abh.pool, versand: abh.versand, jetzt: abh.jetzt(), log: request.log, betreiberInstanz: request.server.betreiberInstanz }, { schluessel: 'kern.admin-vertretung', betrifft: kontoId, daten: { aktion } });
}

export function registriereBetriebsAdminsRouten(app: FastifyInstance, abh: BetriebsAdminsAbhaengigkeiten): void {
  const { pool, zugangLesen, jetzt, frische, basisUrl, versand } = abh;
  const zuruecksetzenMoeglich = abh.einladungsMail;
  // Nur im Speicher dieses Prozesses: nach einem Neustart gilt keine alte Bestätigung mehr.
  const schluessel = randomBytes(32);

  function html(reply: FastifyReply, inhalt: string, status = 200): FastifyReply {
    return reply.code(status).type('text/html; charset=utf-8').header('cache-control', 'no-store').send(inhalt);
  }

  async function hinweis(reply: FastifyReply, zugang: Zugang, status: 403 | 409 | 500 | 502, text: string): Promise<FastifyReply> {
    const seite = await app.render('benutzer-hinweis.eta', {
      titel: status < 500 ? 'Nicht geändert' : 'Nicht gespeichert',
      nav: navigationFuerZugang('verwaltung', zugang, BETRIEBS_ADMINS_PFAD),
      text,
      zurueck: BETRIEBS_ADMINS_PFAD,
    });
    return html(reply, seite, status);
  }

  /** Das Konto, wenn dieser Zugang es wiederherstellen oder entfernen darf: ein Betriebs-Admin, nicht man selbst. Sonst die neutrale 404. */
  async function zielKonto(request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply): Promise<{ zugang: Zugang; konto: KontoDaten } | undefined> {
    const zugang = await zugangLesen(request);
    const { id } = request.params;
    const konto = hatRecht(zugang, 'betriebs_admins_betreuen') && KONTO_ID.test(id) ? (await kontenLesen(pool, id))[0] : undefined;
    if (konto === undefined || konto.rolle !== ROLLE_ADMIN || konto.id === zugang.benutzerId) {
      request.log.warn('Betriebs-Admins: Zugriff ohne Berechtigung abgewiesen');
      await nichtGefunden(app, reply);
      return undefined;
    }
    return { zugang, konto };
  }

  type Ziel = { zugang: Zugang; konto: KontoDaten };

  /** Recht, Ziel und Herkunft jedes POST. `undefined`: die Antwort ist gesendet. */
  async function postBeginnen(request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply): Promise<Ziel | undefined> {
    const ziel = await zielKonto(request, reply);
    if (ziel === undefined) {
      return undefined;
    }
    const { origin, referer, host } = request.headers;
    if (!herkunftBelegt(origin, referer, host)) {
      request.log.warn('Betriebs-Admins: fremde Herkunft abgewiesen');
      await hinweis(reply, ziel.zugang, 403, FEHLER.herkunft);
      return undefined;
    }
    return ziel;
  }

  /** Wie `postBeginnen`, dazu: ob es die Wiederherstellung hier gibt. */
  async function zuruecksetzenBeginnen(request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply): Promise<Ziel | undefined> {
    const ziel = await postBeginnen(request, reply);
    if (ziel !== undefined && !zuruecksetzenMoeglich) {
      await hinweis(reply, ziel.zugang, 403, OHNE_MAIL);
      return undefined;
    }
    return ziel;
  }

  /** Vor der Bestätigung: ohne Recht, Ziel und Herkunft gibt es keine Bestätigungsseite (`../frische.ts`). */
  const kette = frische.kette(vorpruefungAus(postBeginnen));

  /** Der erste Schritt beider Aktionen: nach frischer Anmeldung die Bestätigungsseite mit den signierten Feldern. */
  async function fragen(request: FastifyRequest, reply: FastifyReply, { zugang, konto }: Ziel, aktion: Aktion): Promise<FastifyReply> {
    if (!frischAngemeldet(zugang, jetzt())) {
      return frische.verlangen(request, reply, zugang, angaben(aktion));
    }
    const felder = bestaetigungAusstellen(schluessel, ZWECK, [zugang.benutzerId ?? '', konto.id, aktion, ''], jetzt());
    const seite = await app.render('benutzer-bestaetigen.eta', {
      titel: 'Bitte bestätigen',
      nav: navigationFuerZugang('verwaltung', zugang, BETRIEBS_ADMINS_PFAD),
      pfad: `${BETRIEBS_ADMINS_PFAD}/${konto.id}`,
      abbrechen: BETRIEBS_ADMINS_PFAD,
      kopfZurueck: KOPF_ZURUECK,
      aktion,
      wert: '',
      konto: { name: konto.name, email: konto.email, rolle: 'Betriebs-Admin' },
      ...felder,
    });
    return html(reply, seite);
  }

  /** Die Antwort auf ein Speicher-Ergebnis, das nichts geändert hat. */
  async function nichtAusgefuehrt(reply: FastifyReply, zugang: Zugang, grund: 'unbekannt' | 'verboten' | 'letzter'): Promise<FastifyReply> {
    if (grund === 'unbekannt') {
      await nichtGefunden(app, reply);
      return reply;
    }
    return grund === 'letzter' ? hinweis(reply, zugang, 409, FEHLER.letzter) : hinweis(reply, zugang, 403, FEHLER.verboten);
  }

  /** Schreibt; `undefined`: es ging nicht, und die Antwort ist gesendet. */
  async function schreiben<T>(
    request: FastifyRequest,
    reply: FastifyReply,
    zugang: Zugang,
    arbeit: () => Promise<BearbeitenErgebnis<T> | { readonly ok: false; readonly grund: 'letzter' }>,
  ): Promise<{ readonly wert: T } | undefined> {
    const ergebnis = await speichernVersuchen(request.log, 'Betriebs-Admins: Schreiben fehlgeschlagen', arbeit);
    if (ergebnis === undefined) {
      await hinweis(reply, zugang, 500, FEHLER.gescheitert);
      return undefined;
    }
    if (!ergebnis.ok) {
      await nichtAusgefuehrt(reply, zugang, ergebnis.grund);
      return undefined;
    }
    return { wert: ergebnis.wert };
  }

  /** An der gesperrten Zeile noch einmal: das Konto ist (weiterhin) ein Betriebs-Admin, und der Handelnde hat das Recht. */
  function handelnderFuer(zugang: Zugang, akteur: string): Handelnder {
    return { id: akteur, erlaubt: (z) => z.rolle === ROLLE_ADMIN && z.id !== akteur && hatRecht(zugang, 'betriebs_admins_betreuen') };
  }

  async function entfernen(request: FastifyRequest, reply: FastifyReply, { zugang, konto }: Ziel, akteur: string): Promise<FastifyReply> {
    const ergebnis = await schreiben(request, reply, zugang, () => adminEntfernen(pool, konto.id, handelnderFuer(zugang, akteur), { ausnahme: adminAusnahme(zugang) }));
    if (ergebnis === undefined) {
      return reply;
    }
    request.log.info({ aktion: 'entfernen' }, 'Betriebs-Admins: Konto entfernt');
    await adminsBenachrichtigen(request, abh, konto.id, 'admin-entfernt');
    return reply.redirect(`${BETRIEBS_ADMINS_PFAD}?entfernt=1`, 303);
  }

  async function wiederherstellen(request: FastifyRequest, reply: FastifyReply, { zugang, konto }: Ziel, akteur: string): Promise<FastifyReply> {
    const ergebnis = await schreiben(request, reply, zugang, () => faktorZuruecksetzen(pool, konto.id, handelnderFuer(zugang, akteur), jetzt()));
    if (ergebnis === undefined) {
      return reply;
    }
    request.log.info({ aktion: 'zuruecksetzen' }, 'Betriebs-Admins: Zugang wiederhergestellt');
    await adminsBenachrichtigen(request, abh, konto.id, 'wiederherstellung');
    // Der Link geht nur an die Adresse des Betriebs-Admins und wird nie angezeigt (S1): die Betreuung könnte ihn sonst selbst einlösen.
    if (versand !== undefined && !(await wiederherstellungsLinkMailen(versand, { an: konto.email, basisUrl, token: ergebnis.wert.token }, jetzt(), request.log))) {
      return hinweis(reply, zugang, 502, LINK_MAIL_FEHLER);
    }
    const seite = await app.render('benutzer-zurueckgesetzt.eta', {
      titel: 'Zweiter Faktor zurückgesetzt',
      nav: navigationFuerZugang('verwaltung', zugang, BETRIEBS_ADMINS_PFAD),
      pfad: `${BETRIEBS_ADMINS_PFAD}/${konto.id}`,
      kopfZurueck: KOPF_ZURUECK,
      weiter: { href: BETRIEBS_ADMINS_PFAD, text: 'Zurück zu den Betriebs-Admins' },
      name: konto.name,
      gemailt: true,
      gueltigStunden: LINK_GUELTIG_STUNDEN,
    });
    return html(reply, seite);
  }

  registriereEinladungZurueckziehen(app, { pool, zugangLesen }, { seite: BETRIEBS_ADMINS_PFAD, bereich: 'Betriebs-Admins', rollen: zurueckziehbareRollen });

  app.get<{ Querystring: { entfernt?: string; zurueckziehen?: unknown } }>(BETRIEBS_ADMINS_PFAD, async (request, reply) => {
    const zugang = await zugangLesen(request);
    if (!hatRecht(zugang, 'betriebs_admins_betreuen')) {
      request.log.warn('Betriebs-Admins: Zugriff ohne Berechtigung abgewiesen');
      return nichtGefunden(app, reply);
    }
    const zeitpunkt = jetzt();
    const einladen = await einladenStand(pool, zugang, zuruecksetzenMoeglich, ROLLE_ADMIN);
    const konten = (await kontenLesen(pool)).filter((konto) => konto.rolle === ROLLE_ADMIN);
    const seite = await app.render('verwaltung-system-betriebs-admins.eta', {
      titel: 'Betriebs-Admins',
      nav: navigationFuerZugang('verwaltung', zugang, request.url),
      pfad: BETRIEBS_ADMINS_PFAD,
      zuruecksetzenMoeglich,
      erledigt: request.query.entfernt === '1' ? 'Das Konto ist entfernt.' : undefined,
      einladungsKarten: einladungsZeilen(await einladungenLesen(pool, zeitpunkt, ROLLE_ADMIN), zeitpunkt, { seite: BETRIEBS_ADMINS_PFAD, rollen: zurueckziehbareRollen(zugang) ?? [] }),
      einladungsHinweis: zurueckziehenHinweis(request.query.zurueckziehen),
      einladen,
      ohneMailSatz: ohneEinladungsMailSatz(zugang),
      einladenGesperrt: einladen === 'nein' && adminEinladungBeschraenkt(zugang) && hatRecht(zugang, 'einladen'),
      konten: konten.map((konto) => ({ id: konto.id, ...benutzerListe({ konten: [konto], einladungen: [], selbstId: zugang.benutzerId }, zeitpunkt).konten[0] })),
    });
    return html(reply, seite);
  });

  app.post<{ Params: { id: string } }>(`${BETRIEBS_ADMINS_PFAD}/:id/zuruecksetzen`, { preHandler: frische.kette(vorpruefungAus(zuruecksetzenBeginnen)) }, async (request, reply) => {
    const ziel = await zuruecksetzenBeginnen(request, reply);
    return ziel === undefined ? reply : fragen(request, reply, ziel, 'zuruecksetzen');
  });

  app.post<{ Params: { id: string } }>(`${BETRIEBS_ADMINS_PFAD}/:id/entfernen`, { preHandler: kette }, async (request, reply) => {
    const ziel = await postBeginnen(request, reply);
    return ziel === undefined ? reply : fragen(request, reply, ziel, 'entfernen');
  });

  app.post<{ Params: { id: string }; Body: { aktion?: unknown; bis?: unknown; token?: unknown } | undefined }>(`${BETRIEBS_ADMINS_PFAD}/:id/bestaetigen`, { preHandler: kette }, async (request, reply) => {
    const ziel = await postBeginnen(request, reply);
    if (ziel === undefined) {
      return reply;
    }
    const { zugang, konto } = ziel;
    // Die Aktion ist Teil der Signatur: eine geänderte passt nicht mehr.
    const aktion: Aktion = request.body?.aktion === 'entfernen' ? 'entfernen' : 'zuruecksetzen';
    if (aktion === 'zuruecksetzen' && !zuruecksetzenMoeglich) {
      return hinweis(reply, zugang, 403, OHNE_MAIL);
    }
    const akteur = zugang.benutzerId;
    if (akteur === undefined || !bestaetigungPruefen(schluessel, request.body ?? {}, ZWECK, [akteur, konto.id, aktion, ''], jetzt())) {
      request.log.warn('Betriebs-Admins: Bestätigung ungültig oder abgelaufen');
      return hinweis(reply, zugang, 403, FEHLER.bestaetigung);
    }
    if (!frischAngemeldet(zugang, jetzt())) {
      return frische.verlangen(request, reply, zugang, angaben(aktion));
    }
    return aktion === 'entfernen' ? entfernen(request, reply, ziel, akteur) : wiederherstellen(request, reply, ziel, akteur);
  });
}
