/**
 * E-Mail-Einladung (COPI-11, Architektur-Vorschlag Abschnitt 7 und 13.2).
 *
 * Zwei getrennte Hälften in einer Datei, weil sie dieselbe Tabelle und
 * dieselben Begriffe teilen:
 *
 *   1. `registriereEinladungRouten` — das Formular „Nutzer einladen".
 *      Erreichbar für angemeldete Konten mit aktivem zweitem Faktor, die
 *      überhaupt jemanden einladen dürfen (Betreuer, Betriebs-Admin, Mitarbeiter
 *      mit dem Recht aus einer eigenen Rolle, COPI-280: nur Mitarbeiter). Welche
 *      Rollen sie vergeben dürfen, entscheidet `einladbareRollen`
 *      (`src/auth/berechtigung.ts`): der Betreuer nur Betriebs-Admins (auf der
 *      Betreiber-Instanz auch Mitarbeiter), der Betriebs-Admin Mitarbeiter und
 *      weitere Betriebs-Admins, die Vertretung nur Mitarbeiter. Die Bedingung wird über
 *      genau einen `preHandler` vor **beiden** Routen erzwungen — keine Route
 *      dieses Bereichs prüft für sich selbst, damit keine vergessen werden
 *      kann. Ein Rollenwert, den der Einladende nicht vergeben darf (auch ein
 *      von Hand manipulierter), wird wie „kein Zugang" mit der neutralen 404
 *      beantwortet.
 *
 *   2. `registriereEinladungEinloesenRoute` — `/einladung/<token>`: Name und
 *      Passwort, Konto mit der Rolle, die die Einladung trägt. Diese Hälfte ist
 *      bewusst ohne Anmeldung erreichbar; der Besitz des Tokens ist der
 *      Nachweis. Die Rolle kommt aus der Datenbank, nie aus dem Formular.
 *
 * Ablauf beim Einlösen wie beim Erststart (siehe `erststart.ts`): erst
 * prüfen, dann Eingaben prüfen, dann die Einladung mit einer einzelnen
 * bedingten UPDATE-Anweisung entwerten und erst danach das Konto anlegen.
 * Damit kann eine Einladung auch bei gleichzeitigen Anfragen höchstens
 * einmal wirken („fail closed"); ein Tippfehler verbrennt sie nicht.
 *
 * Nach der Kontoanlage greift die zentrale 2FA-Weiche aus COPI-10 von selbst:
 * das neue Konto hat eine Sitzung, aber noch keinen zweiten Faktor, und wird
 * damit von jeder anderen Route auf die Einrichtungsseite umgeleitet. Die
 * Weiche musste dafür nicht angefasst werden — sie lässt Anfragen ohne
 * Sitzung ohnehin durch, und `/einladung/<token>` wird ohne Sitzung
 * aufgerufen.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { cookiesUebernehmen, htmlSenden } from '../../auth/antwort.js';
import { mitBenutzerAnlage } from '../../auth/benutzer-anlage.js';
import { MINDEST_PASSWORTLAENGE, type CockpitAuth } from '../../auth/konfiguration.js';
import {
  istVergebbareRolle,
  ROLLE_ADMIN,
  ROLLE_BETREUER,
  ROLLE_DEFAULT,
  ROLLEN_NAMEN,
  type VergebbareRolle,
  type Zugang,
  type ZugangLesen,
} from '../../auth/berechtigung.js';
import { EINLADUNG_GUELTIGKEIT_MS } from '../../auth/einladung-token.js';
import { kontoAngelegtNotieren } from '../../auth/protokoll.js';
import { unfertigesKontoEntfernen } from '../../auth/erststart-speicher.js';
import { weitererBetreuerAnlegen } from '../../auth/betreuer-personen.js';
import {
  einladungAnlegen,
  einladungEinloesen,
  einladungPruefen,
  emailNormalisieren,
  kontoVorhanden,
  type EingeloesteEinladung,
  rolleSetzen,
} from '../../auth/einladung-speicher.js';
import { ZWEI_FAKTOR_PFAD } from '../../auth/zwei-faktor-tor.js';
import { herkunftBelegt } from '../../auth/herkunft.js';
import { fehlerseiteSenden } from '../fehlerseite.js';
import { adminEinladungBeschraenkt, AktiverAdminVorhandenFehler, einladbareRollenFuer, einladungHinfaellig, type Hinfaellig } from '../../auth/betriebs-admin-einladung.js';
import { kernEreignisMelden } from '../../ereignisse/melden.js';
import { einladungsMailBauen } from '../../mail/einladung-mail.js';
import { vertretungAktionMelden } from '../../ereignisse/vertretung-melden.js';
import type { Mailversand } from '../../mail/versand.js';
import { navigationFuerZugang } from '../navigation.js';
import { emailPlausibel, namePruefen, passwortFehler, text } from './formular.js';
import { nichtGefunden } from './neutral.js';

export const EINLADUNG_PFAD = '/einladung';

/** Eine Betreuer-Einladung ohne Absender (nur ein Eingriff von Hand in die Datenbank erzeugt sie): sie wird nicht eingelöst. */
class EinladungOhneAbsenderFehler extends Error {
  constructor() {
    super('Eine Betreuer-Einladung braucht den einladenden Hauptbetreuer.');
    this.name = 'EinladungOhneAbsenderFehler';
  }
}

const GUELTIG_STUNDEN = EINLADUNG_GUELTIGKEIT_MS / (60 * 60 * 1000);

/** Warum eine Einladung beim Einlösen nicht mehr gilt, für die Person, die sie einlösen will; angelegt wird dann nichts. */
const HINFAELLIG_TEXT: Readonly<Record<Hinfaellig, string>> = {
  'aktiver-admin': 'Diese Einladung gilt nicht mehr: Es gibt inzwischen einen aktiven Betriebs-Admin. Es wurde nichts angelegt.',
  absender: 'Diese Einladung gilt nicht mehr: Die Person, die sie verschickt hat, darf sie nicht mehr ausstellen (gesperrt, übergeben oder nicht mehr berechtigt). Es wurde nichts angelegt.',
};


export interface EinladungAbhaengigkeiten {
  readonly pool: pg.Pool;
  readonly versand: Mailversand;
  readonly zugangLesen: ZugangLesen;
  /** Öffentliche Basis-URL — die Einlöse-Adresse muss absolut sein. */
  readonly basisUrl: string;
}

export interface EinloesenAbhaengigkeiten {
  readonly pool: pg.Pool;
  readonly auth: CockpitAuth;
  /** Für die Sicherheitsmail „Neue Person in der Betreuung"; ohne Mailversand entfällt sie. */
  readonly versand?: Mailversand;
  readonly jetzt?: () => Date;
  /** Auf der Betreiber-Instanz gilt die Einschränkung der Betriebs-Admin-Einladung nicht (F1N). */
  readonly betreiberInstanz?: boolean;
}

interface EinladungFormular {
  readonly email?: unknown;
  readonly rolle?: unknown;
}

interface EinloesenFormular {
  readonly name?: unknown;
  readonly passwort?: unknown;
  readonly passwortWiederholung?: unknown;
}

interface TokenParams {
  readonly token: string;
}

export function registriereEinladungRouten(
  app: FastifyInstance,
  abhaengigkeiten: EinladungAbhaengigkeiten,
): void {
  const { pool, versand, zugangLesen, basisUrl } = abhaengigkeiten;

  async function formularZeigen(
    reply: FastifyReply,
    zugang: Zugang,
    rollen: readonly VergebbareRolle[],
    daten: { fehler?: string; erfolgFuer?: string; erfolgRolle?: VergebbareRolle },
    status = 200,
  ): Promise<void> {
    const html = await app.render('einladung.eta', {
      titel: 'Nutzer einladen',
      // Das Formular wird nur nach der Zugangsprüfung gezeigt: angemeldet und einladen dürfen ist hier gegeben.
      nav: navigationFuerZugang('verwaltung', zugang, EINLADUNG_PFAD),
      fehler: daten.fehler,
      erfolgFuer: daten.erfolgFuer,
      erfolgRolle: daten.erfolgRolle ? ROLLEN_NAMEN[daten.erfolgRolle] : undefined,
      gueltigStunden: GUELTIG_STUNDEN,
      // Nur, was der Einladende vergeben darf; Mitarbeiter ist vorausgewählt (kleinstes Recht).
      rollen: rollen.map((rolle) => ({
        wert: rolle,
        name: ROLLEN_NAMEN[rolle],
        vorgabe: rolle === ROLLE_DEFAULT,
      })),
    });
    await htmlSenden(reply, html, status);
  }

  /**
   * Die eine Zugangsprüfung dieses Bereichs. Sie läuft als `preHandler` vor
   * GET und POST.
   *
   * Wichtig: ein asynchroner Fastify-Haken bricht die Anfrage nur dann ab,
   * wenn er die Antwort **zurückgibt**. Ohne das `return reply` liefe der
   * eigentliche Handler nach der 404 weiter — deshalb steht es hier und wird
   * von einem Test abgesichert, der nach dem abgewiesenen Versuch prüft, dass
   * keine Einladung entstanden ist.
   */
  async function nurEinladende(
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<FastifyReply | undefined> {
    const zugang = await zugangLesen(request);
    if ((await einladbareRollenFuer(pool, zugang)).length > 0) {
      return undefined;
    }
    // Bewusst ohne Kennung im Log: abgewiesen wird hier auch jeder
    // unangemeldete Zugriff, der sonst nur Rauschen erzeugen würde.
    request.log.warn('Einladung: Zugriff ohne Berechtigung abgewiesen');
    await nichtGefunden(app, reply);
    return reply;
  }

  app.get(EINLADUNG_PFAD, { preHandler: nurEinladende }, async (request, reply) => {
    const zugang = await zugangLesen(request);
    const rollen = await einladbareRollenFuer(pool, zugang);
    if (rollen.length === 0) {
      return nichtGefunden(app, reply);
    }
    return formularZeigen(reply, zugang, rollen, {});
  });

  app.post<{ Body: EinladungFormular }>(
    EINLADUNG_PFAD,
    { preHandler: nurEinladende },
    async (request, reply) => {
      // Zweite Prüfung derselben zentralen Regel, unmittelbar an der Stelle,
      // die etwas verändert. Sie kostet eine Abfrage und schließt das Fenster
      // zwischen Haken und Handler (z. B. zwischenzeitlich entzogene Rolle).
      const zugang = await zugangLesen(request);
      const rollen = await einladbareRollenFuer(pool, zugang);
      if (rollen.length === 0) {
        return nichtGefunden(app, reply);
      }

      // Ohne Angabe gilt das kleinste Recht. Ein Wert, den dieser Einladende
      // nicht vergeben darf — auch `betreuer` oder ein erfundener —, führt zur
      // neutralen 404 wie fehlende Berechtigung: das Formular bietet ihn nie an,
      // er kommt also nur von Hand.
      const gewuenscht = text(request.body.rolle);
      const rolle = gewuenscht === '' ? ROLLE_DEFAULT : gewuenscht;
      if (!istVergebbareRolle(rolle) || !rollen.includes(rolle)) {
        request.log.warn('Einladung: nicht erlaubte Rolle abgewiesen');
        return nichtGefunden(app, reply);
      }
      // Erst das Recht (neutrale 404), dann die Herkunft, wie bei den anderen Formularen.
      const { origin, referer, host } = request.headers;
      if (!herkunftBelegt(origin, referer, host)) {
        request.log.warn('Einladung: Herkunft nicht belegt');
        await fehlerseiteSenden(app, request, reply, 403, 'herkunft');
        return reply;
      }

      const email = emailNormalisieren(text(request.body.email));
      if (!emailPlausibel(email)) {
        return formularZeigen(
          reply,
          zugang,
          rollen,
          { fehler: 'Bitte eine gültige E-Mail-Adresse angeben.' },
          400,
        );
      }
      if (await kontoVorhanden(pool, email)) {
        return formularZeigen(
          reply,
          zugang,
          rollen,
          { fehler: 'Für diese Adresse gibt es bereits einen Zugang.' },
          400,
        );
      }

      let token;
      try {
        token = await einladungAnlegen(pool, email, zugang.benutzerId, rolle, { ohneAktivenAdmin: rolle === ROLLE_ADMIN && adminEinladungBeschraenkt(zugang) });
      } catch (fehler) {
        if (fehler instanceof AktiverAdminVorhandenFehler) {
          request.log.warn('Einladung: Betriebs-Admin bei aktivem Betriebs-Admin abgewiesen');
          return nichtGefunden(app, reply);
        }
        throw fehler;
      }
      try {
        // Der Klartext-Token existiert nur in dieser Variablen und in der
        // Mail — er wird weder gespeichert noch protokolliert.
        const inhalt = einladungsMailBauen({
          einladungsUrl: `${basisUrl}${EINLADUNG_PFAD}/${token.token}`,
          gueltigStunden: GUELTIG_STUNDEN,
        });
        await versand.senden({
          an: email,
          betreff: inhalt.betreff,
          text: inhalt.text,
          html: inhalt.html,
        });
      } catch (fehler) {
        // Nur die Meldung, nie das Fehlerobjekt: es könnte Empfänger oder
        // Inhalt der Nachricht mitführen. Die angelegte Einladung bleibt
        // stehen und verfällt nach Ablauf von selbst — ohne die Mail kennt
        // niemand ihr Token.
        request.log.error(
          { grund: fehler instanceof Error ? fehler.message : 'unbekannt' },
          'Einladung: Versand fehlgeschlagen',
        );
        return formularZeigen(
          reply,
          zugang,
          rollen,
          { fehler: 'Die Einladung konnte nicht verschickt werden.' },
          502,
        );
      }
      const umgebung = { pool, versand, jetzt: new Date(), log: request.log, betreiberInstanz: request.server.betreiberInstanz };
      await vertretungAktionMelden(umgebung, zugang, 'einladung', { rolle });
      if (rolle === ROLLE_ADMIN && zugang.rolle === ROLLE_ADMIN && zugang.benutzerId !== undefined) {
        // Ein Betriebs-Admin holt einen weiteren dazu (I4): alle Betriebs-Admins erfahren es, ohne Adresse und ohne Link.
        await kernEreignisMelden(umgebung, { schluessel: 'kern.admin-vertretung', betrifft: zugang.benutzerId, daten: { aktion: 'admin-eingeladen' } });
      }
      return formularZeigen(reply, zugang, rollen, { erfolgFuer: email, erfolgRolle: rolle });
    },
  );
}

export function registriereEinladungEinloesenRoute(
  app: FastifyInstance,
  abhaengigkeiten: EinloesenAbhaengigkeiten,
): void {
  const { pool, auth, versand } = abhaengigkeiten;
  const jetzt = abhaengigkeiten.jetzt ?? (() => new Date());

  /**
   * Die Rolle der Einladung am neuen Konto, aus der Datenbank: nie ein Formularfeld. Ein weiterer Betreuer (COPI-259) bekommt
   * Rolle, Art und Ablauf in einer Transaktion; danach bekommen alle Betriebs-Admins eine Sicherheitsmail.
   */
  /** Ein Konto, das die Betreuer-Rolle nicht bekam, bliebe als Mitarbeiter zurück (sieht Module): wie beim Erststart als gelöscht markiert. */
  async function kontoZuruecknehmen(request: FastifyRequest, benutzerId: string): Promise<void> {
    await unfertigesKontoEntfernen(pool, benutzerId).catch((rueckfehler: unknown) => {
      request.log.error({ grund: rueckfehler instanceof Error ? rueckfehler.message : 'unbekannt' }, 'Einladung: Konto ohne Betreuerrolle konnte nicht zurückgenommen werden');
    });
  }

  async function rolleVergeben(request: FastifyRequest, benutzerId: string, eingeloest: EingeloesteEinladung): Promise<void> {
    if (eingeloest.rolle !== ROLLE_BETREUER) {
      await rolleSetzen(pool, benutzerId, eingeloest.rolle);
      if (eingeloest.rolle === ROLLE_ADMIN) {
        // Jeder neue Betriebs-Admin meldet sich bei allen Betriebs-Admins (I4), gleich wer eingeladen hat.
        await kernEreignisMelden(
          { pool, versand, jetzt: jetzt(), log: request.log, betreiberInstanz: request.server.betreiberInstanz },
          { schluessel: 'kern.admin-vertretung', betrifft: benutzerId, daten: { aktion: 'admin-angelegt' } },
        );
      }
      return;
    }
    if (eingeloest.eingeladenVon === undefined) {
      await kontoZuruecknehmen(request, benutzerId);
      throw new EinladungOhneAbsenderFehler();
    }
    try {
      await weitererBetreuerAnlegen(pool, benutzerId, { eingeladenVon: eingeloest.eingeladenVon, gueltigBis: eingeloest.gueltigBis });
    } catch (fehler) {
      await kontoZuruecknehmen(request, benutzerId);
      throw fehler;
    }
    await kernEreignisMelden(
      { pool, versand, jetzt: jetzt(), log: request.log, betreiberInstanz: request.server.betreiberInstanz },
      { schluessel: 'kern.betreuer-neu', betrifft: benutzerId, daten: eingeloest.gueltigBis ? { gueltig_bis: Math.floor(eingeloest.gueltigBis.getTime() / 1000) } : {} },
    );
  }

  async function einloesenFormular(
    reply: FastifyReply,
    daten: { token: string; email: string; name?: string; fehler?: string },
    status = 200,
  ): Promise<void> {
    const html = await app.render('einladung-einloesen.eta', {
      titel: 'Zugang einrichten',
      token: daten.token,
      email: daten.email,
      name: daten.name ?? '',
      fehler: daten.fehler,
      mindestlaenge: MINDEST_PASSWORTLAENGE,
    });
    await htmlSenden(reply, html, status);
  }

  app.get(
    `${EINLADUNG_PFAD}/:token`,
    async (request: FastifyRequest<{ Params: TokenParams }>, reply) => {
      const pruefung = await einladungPruefen(pool, request.params.token);
      if (!pruefung.gueltig || !pruefung.email) {
        return nichtGefunden(app, reply);
      }
      return einloesenFormular(reply, {
        token: request.params.token,
        email: pruefung.email,
      });
    },
  );

  app.post(
    `${EINLADUNG_PFAD}/:token`,
    async (
      request: FastifyRequest<{ Params: TokenParams; Body: EinloesenFormular }>,
      reply,
    ) => {
      const token = request.params.token;
      const pruefung = await einladungPruefen(pool, token);
      if (!pruefung.gueltig || !pruefung.id || !pruefung.email) {
        return nichtGefunden(app, reply);
      }

      const name = text(request.body.name);
      const passwort = text(request.body.passwort);
      const eingabefehler =
        namePruefen(name) ?? passwortFehler(passwort, text(request.body.passwortWiederholung));
      if (eingabefehler) {
        return einloesenFormular(
          reply,
          { token, email: pruefung.email, name, fehler: eingabefehler },
          400,
        );
      }
      // Ein zwischenzeitlich angelegtes Konto würde die Kontoanlage unten
      // scheitern lassen — hier abgefangen, damit die Einladung dabei nicht
      // verbrannt wird.
      if (await kontoVorhanden(pool, pruefung.email)) {
        return einloesenFormular(
          reply,
          {
            token,
            email: pruefung.email,
            name,
            fehler: 'Für diese Adresse gibt es bereits einen Zugang.',
          },
          400,
        );
      }

      // Die Betreuung darf einen Betriebs-Admin nur einladen, solange keiner aktiv ist (F1N); und eine Einladung der Betreuung gilt
      // nur, solange ihr Absender noch zur Betreuung gehört (Review I2).
      const hinfaellig = await einladungHinfaellig(pool, pruefung.id, abhaengigkeiten.betreiberInstanz === true, jetzt());
      if (hinfaellig !== undefined) {
        return einloesenFormular(reply, { token, email: pruefung.email, name, fehler: HINFAELLIG_TEXT[hinfaellig] }, 403);
      }

      // Ab hier ist die Einladung unwiderruflich verbraucht. Maßgeblich ist
      // die Adresse aus der Datenbank, nie ein Formularfeld.
      const eingeloest = await einladungEinloesen(pool, pruefung.id);
      if (!eingeloest) {
        return nichtGefunden(app, reply);
      }
      const { email, rolle } = eingeloest;

      try {
        const { headers, response } = await mitBenutzerAnlage(() =>
          auth.api.signUpEmail({
            body: { email, password: passwort, name },
            returnHeaders: true,
          }),
        );
        // Die Rolle der Einladung, aus der Datenbank: nie ein Formularfeld. `betreuer` trägt nur eine Einladung des Hauptbetreuers.
        await rolleVergeben(request, response.user.id, eingeloest);
        await kontoAngelegtNotieren(pool, request.log, {
          weg: 'einladung',
          kontoId: response.user.id,
          rolle,
        });
        cookiesUebernehmen(reply, headers);
        return reply.redirect(ZWEI_FAKTOR_PFAD, 303);
      } catch (fehler) {
        // Weder Passwort noch Token in den Log — und auch nicht das
        // Fehlerobjekt, das die Eingaben mitführen könnte.
        request.log.error(
          { grund: fehler instanceof Error ? fehler.message : 'unbekannt' },
          'Einladung: Kontoanlage fehlgeschlagen',
        );
        const html = await app.render('einladung-fehler.eta', {
          titel: 'Einrichtung fehlgeschlagen',
        });
        return htmlSenden(reply, html, 500);
      }
    },
  );
}
