/**
 * Verwaltung › System › Betriebs-Admins (COPI-259, F1): der Notweg der Betreuung, nachdem sie die Benutzerverwaltung des
 * Kunden verloren hat. Sie sieht die Betriebs-Admins (nie Mitarbeiter) und stellt einen Zugang wieder her, damit sich kein
 * Betrieb aussperrt.
 *
 *   1. `GET  /verwaltung/system/betriebs-admins` — die Betriebs-Admins mit Stand des zweiten Faktors.
 *   2. `POST /verwaltung/system/betriebs-admins/:id/zuruecksetzen` — ändert **nichts**, zeigt die Bestätigungsseite.
 *   3. `POST /verwaltung/system/betriebs-admins/:id/bestaetigen` — setzt den zweiten Faktor zurück.
 *
 * Es gilt dieselbe Kette wie bei `/benutzer/:id/…` (`benutzer-bearbeiten.ts`): Herkunft, frische Anmeldung (höchstens 15
 * Minuten, sonst die Bestätigung mit einem zweiten Faktor direkt in der Aktion, `../frische.ts`), signierte Bestätigung
 * (`auth/bestaetigung.ts`), Prüfung an der gesperrten Zeile, Speicher `faktorZuruecksetzen` mit Protokoll `konto_entsperrt`
 * (Akteur = Betreuer; `zugang_wiederhergestellt` schreibt erst das Einlösen des Links). Zusätzlich geht eine Sicherheitsmail an
 * alle Betriebs-Admins. Ohne das Recht `betriebs_admins_betreuen`, zu einem unbekannten Konto und zu jedem Konto, das kein
 * Betriebs-Admin ist (Mitarbeiter, Betreuer, das eigene), antwortet jede Route mit derselben neutralen 404.
 */
import { randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { hatRecht, ROLLE_ADMIN, type Zugang, type ZugangLesen } from '../../auth/berechtigung.js';
import { adminEinladungBeschraenkt, einladbareRollenFuer } from '../../auth/betriebs-admin-einladung.js';
import { frischAngemeldet } from '../../auth/benutzer-bearbeiten.js';
import { faktorZuruecksetzen } from '../../auth/benutzer-bearbeiten-speicher.js';
import { benutzerListe, type KontoDaten } from '../../auth/benutzer-liste.js';
import { kontenLesen } from '../../auth/benutzer-liste-speicher.js';
import { bestaetigungAusstellen, bestaetigungPruefen } from '../../auth/bestaetigung.js';
import { herkunftBelegt } from '../../auth/herkunft.js';
import { kernEreignisMelden } from '../../ereignisse/melden.js';
import { LINK_GUELTIG_STUNDEN, LINK_MAIL_FEHLER, wiederherstellungsLinkMailen } from '../../mail/betriebs-admin-zugang-mail.js';
import type { Mailversand } from '../../mail/versand.js';
import type { Frische } from '../frische.js';
import { navigationFuerZugang } from '../navigation.js';
import { FEHLER, KONTO_ID } from './benutzer-bearbeiten.js';
import { nichtGefunden } from './neutral.js';

export const BETRIEBS_ADMINS_PFAD = '/verwaltung/system/betriebs-admins';

const ZWECK = 'betriebs-admin-zuruecksetzen';
const AKTION = 'zuruecksetzen';
const OHNE_MAIL = 'Ohne Mailversand nicht möglich: der Link zur Wiederherstellung geht nur per Mail an den Betriebs-Admin. Am Server stellt der Befehl entsperren den Zugang wieder her.';
const KOPF_ZURUECK = { href: BETRIEBS_ADMINS_PFAD, ziel: 'Betriebs-Admins' } as const;

export interface BetriebsAdminsAbhaengigkeiten {
  readonly pool: pg.Pool;
  readonly zugangLesen: ZugangLesen;
  readonly jetzt: () => Date;
  readonly frische: Frische;
  /** Für den Link zur Wiederherstellung; ohne ihn steht nur der Pfad da (Entwicklung). */
  readonly basisUrl?: string;
  /** Ohne Mailversand (kein SMTP) gibt es hier keine Wiederherstellung: der Link geht nur per Mail an den Betriebs-Admin (S1). */
  readonly versand?: Mailversand;
}

/** Die Sicherheitsmail an alle Betriebs-Admins. Ein Fehler hier macht die Wiederherstellung nicht rückgängig. */
async function adminsBenachrichtigen(request: FastifyRequest, abh: BetriebsAdminsAbhaengigkeiten, kontoId: string): Promise<void> {
  await kernEreignisMelden({ pool: abh.pool, versand: abh.versand, jetzt: abh.jetzt(), log: request.log, betreiberInstanz: request.server.betreiberInstanz }, { schluessel: 'kern.admin-vertretung', betrifft: kontoId, daten: { aktion: 'wiederherstellung' } });
}

export function registriereBetriebsAdminsRouten(app: FastifyInstance, abh: BetriebsAdminsAbhaengigkeiten): void {
  const { pool, zugangLesen, jetzt, frische, basisUrl, versand } = abh;
  const zuruecksetzenMoeglich = versand !== undefined && basisUrl !== undefined;
  // Nur im Speicher dieses Prozesses: nach einem Neustart gilt keine alte Bestätigung mehr.
  const schluessel = randomBytes(32);

  function html(reply: FastifyReply, inhalt: string, status = 200): FastifyReply {
    return reply.code(status).type('text/html; charset=utf-8').header('cache-control', 'no-store').send(inhalt);
  }

  async function hinweis(reply: FastifyReply, zugang: Zugang, status: 403 | 500 | 502, text: string): Promise<FastifyReply> {
    const seite = await app.render('benutzer-hinweis.eta', {
      titel: status === 403 ? 'Nicht geändert' : 'Nicht gespeichert',
      nav: navigationFuerZugang('verwaltung', zugang, BETRIEBS_ADMINS_PFAD),
      text,
      zurueck: BETRIEBS_ADMINS_PFAD,
    });
    return html(reply, seite, status);
  }

  /** Das Konto, wenn dieser Zugang es wiederherstellen darf: ein Betriebs-Admin, nicht man selbst. Sonst die neutrale 404. */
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

  /** Recht, Ziel und Herkunft jedes POST, und ob es die Wiederherstellung hier gibt. `undefined`: die Antwort ist gesendet. */
  async function postBeginnen(request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply): Promise<{ zugang: Zugang; konto: KontoDaten } | undefined> {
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
    if (!zuruecksetzenMoeglich) {
      await hinweis(reply, ziel.zugang, 403, OHNE_MAIL);
      return undefined;
    }
    return ziel;
  }

  /** Vor der Bestätigung: ohne Recht, Ziel und Herkunft gibt es keine Bestätigungsseite (`../frische.ts`). */
  const kette = frische.kette(async (request, reply) => ((await postBeginnen(request as FastifyRequest<{ Params: { id: string } }>, reply)) === undefined ? reply : undefined));

  const BESTAETIGEN_ANGABEN = { anlass: 'Sie möchten den Zugang eines Betriebs-Admins wiederherstellen.', zurueck: BETRIEBS_ADMINS_PFAD };

  app.get(BETRIEBS_ADMINS_PFAD, async (request, reply) => {
    const zugang = await zugangLesen(request);
    if (!hatRecht(zugang, 'betriebs_admins_betreuen')) {
      request.log.warn('Betriebs-Admins: Zugriff ohne Berechtigung abgewiesen');
      return nichtGefunden(app, reply);
    }
    const zeitpunkt = jetzt();
    const einladen = (await einladbareRollenFuer(pool, zugang)).includes(ROLLE_ADMIN);
    const konten = (await kontenLesen(pool)).filter((konto) => konto.rolle === ROLLE_ADMIN);
    const seite = await app.render('verwaltung-system-betriebs-admins.eta', {
      titel: 'Betriebs-Admins',
      nav: navigationFuerZugang('verwaltung', zugang, request.url),
      pfad: BETRIEBS_ADMINS_PFAD,
      zuruecksetzenMoeglich,
      einladen,
      einladenGesperrt: !einladen && adminEinladungBeschraenkt(zugang) && hatRecht(zugang, 'einladen'),
      konten: konten.map((konto) => ({ id: konto.id, ...benutzerListe({ konten: [konto], einladungen: [], selbstId: zugang.benutzerId }, zeitpunkt).konten[0] })),
    });
    return html(reply, seite);
  });

  app.post<{ Params: { id: string } }>(`${BETRIEBS_ADMINS_PFAD}/:id/zuruecksetzen`, { preHandler: kette }, async (request, reply) => {
    const ziel = await postBeginnen(request, reply);
    if (ziel === undefined) {
      return reply;
    }
    const { zugang, konto } = ziel;
    if (!frischAngemeldet(zugang, jetzt())) {
      return frische.verlangen(request, reply, zugang, BESTAETIGEN_ANGABEN);
    }
    const felder = bestaetigungAusstellen(schluessel, ZWECK, [zugang.benutzerId ?? '', konto.id, AKTION, ''], jetzt());
    const seite = await app.render('benutzer-bestaetigen.eta', {
      titel: 'Bitte bestätigen',
      nav: navigationFuerZugang('verwaltung', zugang, BETRIEBS_ADMINS_PFAD),
      pfad: `${BETRIEBS_ADMINS_PFAD}/${konto.id}`,
      abbrechen: BETRIEBS_ADMINS_PFAD,
      kopfZurueck: KOPF_ZURUECK,
      aktion: AKTION,
      wert: '',
      konto: { name: konto.name, email: konto.email, rolle: 'Betriebs-Admin' },
      ...felder,
    });
    return html(reply, seite);
  });

  app.post<{ Params: { id: string }; Body: { bis?: unknown; token?: unknown } | undefined }>(`${BETRIEBS_ADMINS_PFAD}/:id/bestaetigen`, { preHandler: kette }, async (request, reply) => {
    const ziel = await postBeginnen(request, reply);
    if (ziel === undefined) {
      return reply;
    }
    const { zugang, konto } = ziel;
    const akteur = zugang.benutzerId;
    if (akteur === undefined || !bestaetigungPruefen(schluessel, request.body ?? {}, ZWECK, [akteur, konto.id, AKTION, ''], jetzt())) {
      request.log.warn('Betriebs-Admins: Bestätigung ungültig oder abgelaufen');
      return hinweis(reply, zugang, 403, FEHLER.bestaetigung);
    }
    if (!frischAngemeldet(zugang, jetzt())) {
      return frische.verlangen(request, reply, zugang, BESTAETIGEN_ANGABEN);
    }
    // An der gesperrten Zeile noch einmal: das Konto ist (weiterhin) ein Betriebs-Admin, und der Handelnde hat das Recht.
    const erlaubt = (z: { id: string; rolle: string }): boolean => z.rolle === ROLLE_ADMIN && z.id !== akteur && hatRecht(zugang, 'betriebs_admins_betreuen');
    let ergebnis;
    try {
      ergebnis = await faktorZuruecksetzen(pool, konto.id, { id: akteur, erlaubt }, jetzt());
    } catch (fehler) {
      request.log.error({ grund: fehler instanceof Error ? fehler.message : 'unbekannt' }, 'Betriebs-Admins: Zurücksetzen fehlgeschlagen');
      return hinweis(reply, zugang, 500, FEHLER.gescheitert);
    }
    if (!ergebnis.ok) {
      if (ergebnis.grund === 'unbekannt') {
        await nichtGefunden(app, reply);
        return reply;
      }
      return hinweis(reply, zugang, 403, FEHLER.verboten);
    }
    request.log.info({ aktion: AKTION }, 'Betriebs-Admins: Zugang wiederhergestellt');
    await adminsBenachrichtigen(request, abh, konto.id);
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
  });
}
