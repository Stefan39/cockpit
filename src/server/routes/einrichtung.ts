/**
 * Der Ersteinrichtungs-Assistent (COPI-259, E10) für die Betreuung.
 *
 *   * `GET  /einrichtung` — die sechs Schritte mit Stand (Domain, Passkey, SMTP-Testmail, KI-System, Kanäle, Betriebs-Admin).
 *     Die Seite schreibt nichts.
 *   * `POST /einrichtung/smtp/test` — schickt die Testmail an das eigene Konto; der Schritt ist erst erledigt, wenn der Versand
 *     ohne Fehler hinausgeht. Der Ausgang steht als kurzer Code in der Adresse (`?test=mail-ok|mail-aus|mail-fehler`), nie als Text.
 *   * `POST /einrichtung/:schritt` (`aktion` = `bestaetigen`|`ueberspringen`) — was ein Schritt annimmt, steht in `AKTIONEN`:
 *     die Domain nur bei passendem Host, SMTP nie, Pflichtschritte nie überspringen. Sonst `422` mit der Seite.
 *
 * **Wer:** jede gültige Betreuer-Person (Haupt- und weitere Betreuer) mit aktivem zweiten Faktor; alle anderen und die Vorschau
 * bekommen die neutrale 404. Schreiben braucht die Herkunft (`kontoMitHerkunft`), Erfolg ist `303`.
 *
 * **Kein Zwang:** der Assistent liegt nicht in den Ausnahmen des Tors. Nach dem ersten Faktor führt `nachFaktorZiel` einen
 * Betreuer mit offener Einrichtung hierher, danach ein Hinweis auf der Übersicht (`uebersicht.ts`).
 */
import type { FastifyInstance, FastifyReply, FastifyRequest, RouteGenericInterface } from 'fastify';
import type pg from 'pg';
import { htmlSenden } from '../../auth/antwort.js';
import { ROLLE_ADMIN, ROLLE_BETREUER, type Zugang, type ZugangLesen } from '../../auth/berechtigung.js';
import { aktiverAdminVorhanden, einladenStand, ohneEinladungsMailSatz } from '../../auth/betriebs-admin-einladung.js';
import { DOMAIN_WARNUNG, schrittAnsichten } from '../../einrichtung/ansicht.js';
import { AKTIONEN, domainPasst, einrichtungOffen, istAktion, istSchritt, PFLICHT, type Aktion, type Schritt } from '../../einrichtung/schritte.js';
import { EINRICHTUNG_PFAD, passkeyVorhanden, schrittErledigen, schritteLesen } from '../../einrichtung/speicher.js';
import { testmailSenden, type TestmailAusgang } from '../../ereignisse/kanaele.js';
import { kontoAdresseLesen } from '../../ereignisse/kanal-speicher.js';
import type { Mailversand } from '../../mail/versand.js';
import { angemeldetMitFaktor } from '../../module/sichtbarkeit.js';
import { navigationFuerZugang } from '../navigation.js';
import { kontoMitHerkunft } from './konto-pruefen.js';
import { nichtGefunden } from './neutral.js';

export interface EinrichtungAbhaengigkeiten {
  readonly pool: pg.Pool;
  readonly zugangLesen: ZugangLesen;
  readonly basisUrl: string;
  /** `COCKPIT_DOMAIN`. */
  readonly domain: string | undefined;
  /** Der Koordinator-Agent ist angebunden. */
  readonly koordinatorDa: boolean;
  readonly versand?: Mailversand | undefined;
  /** Ob Einladungen per Mail gehen (aus `app.ts`). */
  readonly einladungsMail: boolean;
}

type Formular = Record<string, unknown> | undefined;
type Meldung = { readonly art: 'ok' | 'fehler'; readonly text: string };

const TESTMELDUNGEN: Readonly<Record<TestmailAusgang, Meldung>> = {
  'mail-ok': { art: 'ok', text: 'Die Testmail ist abgeschickt. Der Schritt ist erledigt; prüfen Sie Ihr Postfach.' },
  'mail-aus': { art: 'fehler', text: 'Mailversand ist in diesem Cockpit nicht eingerichtet (mail-aus). Der Schritt bleibt offen.' },
  'mail-fehler': { art: 'fehler', text: 'Die Testmail ging nicht hinaus (mail-fehler). Der Schritt bleibt offen; die Fehlermeldung des Mailservers steht im Log des Cockpits.' },
};

function testMeldung(code: unknown): Meldung | undefined {
  return typeof code === 'string' && Object.hasOwn(TESTMELDUNGEN, code) ? TESTMELDUNGEN[code as TestmailAusgang] : undefined;
}

/** Die Betreuer-Person mit aktivem zweiten Faktor, außerhalb der Vorschau; sonst `undefined`. */
export function betreuerKonto(zugang: Zugang): string | undefined {
  return angemeldetMitFaktor(zugang) && zugang.rolle === ROLLE_BETREUER && zugang.vorschau === undefined ? zugang.benutzerId : undefined;
}

export function registriereEinrichtungRouten(app: FastifyInstance, abh: EinrichtungAbhaengigkeiten): void {
  const { pool, zugangLesen, domain } = abh;
  const pruefen = (request: FastifyRequest, reply: FastifyReply): Promise<string | undefined> => kontoMitHerkunft(app, request, reply, zugangLesen, betreuerKonto, 'Einrichtung');
  const zurSeite = (reply: FastifyReply, abfrage = ''): FastifyReply => reply.code(303).header('location', `${EINRICHTUNG_PFAD}${abfrage}`).header('cache-control', 'no-store').send();

  async function seiteSenden(request: FastifyRequest, reply: FastifyReply, zugang: Zugang, meldung: Meldung | undefined, status = 200): Promise<FastifyReply> {
    const konto = zugang.benutzerId ?? '';
    const erledigt = await schritteLesen(pool);
    const umgebung = {
      domain,
      smtp: abh.versand !== undefined,
      ki: abh.koordinatorDa,
      passkeyVorhanden: await passkeyVorhanden(pool, konto),
      aktiverAdmin: await aktiverAdminVorhanden(pool),
    };
    const einladen = await einladenStand(pool, zugang, abh.einladungsMail, ROLLE_ADMIN);
    const schritte = schrittAnsichten({ umgebung, erledigt, host: request.headers.host, einladen, ohneMailSatz: ohneEinladungsMailSatz(zugang) });
    const html = await app.render('einrichtung.eta', {
      titel: 'Ersteinrichtung',
      nav: navigationFuerZugang('dashboard', zugang, EINRICHTUNG_PFAD),
      pfad: EINRICHTUNG_PFAD,
      schritte,
      pflichtZahl: PFLICHT.length,
      pflichtErledigt: PFLICHT.filter((schritt) => erledigt.has(schritt)).length,
      offen: einrichtungOffen(new Set(erledigt.keys())),
      meldung,
    });
    await htmlSenden(reply.header('cache-control', 'no-store'), html, status);
    return reply;
  }

  app.get<{ Querystring: { test?: unknown } }>(EINRICHTUNG_PFAD, async (request, reply) => {
    const zugang = await zugangLesen(request);
    if (betreuerKonto(zugang) === undefined) {
      return nichtGefunden(app, reply);
    }
    return seiteSenden(request, reply, zugang, testMeldung(request.query.test));
  });

  /** Ein schreibender Handler für die Betreuung: Konto und Herkunft zuerst, sonst ist die Antwort schon gesendet. */
  const alsBetreuer =
    <A extends RouteGenericInterface = RouteGenericInterface>(arbeit: (request: FastifyRequest<A>, reply: FastifyReply, konto: string) => Promise<FastifyReply>) =>
    async (request: FastifyRequest<A>, reply: FastifyReply): Promise<FastifyReply> => {
      const konto = await pruefen(request, reply);
      return konto === undefined ? reply : arbeit(request, reply, konto);
    };

  app.post(
    `${EINRICHTUNG_PFAD}/smtp/test`,
    alsBetreuer(async (_request, reply, konto) => {
      const ausgang = await testmailSenden(abh.versand, await kontoAdresseLesen(pool, konto), abh.basisUrl);
      if (ausgang === 'mail-ok') {
        await schrittErledigen(pool, 'smtp', konto);
      }
      return zurSeite(reply, `?test=${ausgang}`);
    }),
  );

  /** Die Aktion, wenn sie gilt, sonst der Grund der Ablehnung. */
  function aktionPruefen(schritt: Schritt, aktion: unknown, host: string | undefined): { aktion: Aktion } | { grund: string } {
    if (!istAktion(aktion) || !AKTIONEN[schritt].includes(aktion)) {
      return { grund: 'Diese Aktion gibt es für den Schritt nicht. SMTP wird nur über die Testmail erledigt, Domain und SMTP lassen sich nicht überspringen.' };
    }
    if (schritt === 'domain' && !domainPasst(domain, host)) {
      return { grund: domain === undefined ? 'COCKPIT_DOMAIN ist nicht gesetzt; die Domain lässt sich nicht bestätigen.' : `${DOMAIN_WARNUNG}. Öffnen Sie das Cockpit unter ${domain} und bestätigen Sie dort.` };
    }
    return { aktion };
  }

  app.post<{ Params: { schritt: string }; Body: Formular }>(
    `${EINRICHTUNG_PFAD}/:schritt`,
    alsBetreuer<{ Params: { schritt: string }; Body: Formular }>(async (request, reply, konto) => {
      const { schritt } = request.params;
      if (!istSchritt(schritt)) {
        await nichtGefunden(app, reply);
        return reply;
      }
      const roh = request.body?.['aktion'];
      const urteil = aktionPruefen(schritt, roh, request.headers.host);
      if ('grund' in urteil) {
        return seiteSenden(request, reply, await zugangLesen(request), { art: 'fehler', text: `${urteil.grund} Es wurde nichts gespeichert.` }, 422);
      }
      await schrittErledigen(pool, schritt, konto, urteil.aktion === 'bestaetigen' ? 'erledigt' : 'uebersprungen');
      return zurSeite(reply);
    }),
  );
}
