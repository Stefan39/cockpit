/**
 * Weitere Betreuer-Personen (COPI-259, E4), Verwaltung › System › Betreuer-Personen.
 *
 *   * `GET  /verwaltung/system/betreuung` — alle Betreuer-Personen mit Ablauf und Stand. Jede Betreuer-Person sieht die Liste;
 *     Einladen gibt es nur für den Hauptbetreuer.
 *   * `POST /verwaltung/system/betreuung/einladen` — nur der Hauptbetreuer: Adresse und optional ein Ablauftag. Ist die Anmeldung
 *     älter als 15 Minuten, geht die Bestätigung mit einem zweiten Faktor direkt in der Aktion (`../frische.ts`).
 *     Die Einladung gilt wie jede 3 Stunden; der zweite Faktor ist Pflicht (Zugang ohne ihn hat keine Rechte).
 *   * `POST /verwaltung/betrieb/betreuung/personen/:id/sperren` — wer `betreuer_zugriff_freigeben` hat (der Betriebs-Admin, auf der
 *     Betreiber-Instanz der Hauptbetreuer, M5): sperrt einen weiteren Betreuer, einmal und dauerhaft. Nie den Hauptbetreuer, nie das eigene Konto.
 *   * `POST /verwaltung/system/betreuung/personen/:id/sperren` — dasselbe für den Hauptbetreuer (Review I2): er nimmt einer weiteren
 *     Person den Zugang, auch wenn es noch keinen Betriebs-Admin gibt. Eine Einschränkung, keine Ausweitung.
 *
 *   * `GET` auf beiden `…/sperren`-Adressen — die Rückfrage davor (COPI-280).
 *
 *   * `POST /verwaltung/system/betreuung/einladungen/:nummer/zurueckziehen` — nur der Hauptbetreuer: zieht eine offene
 *     Einladung in die Betreuung zurück (COPI-279, K4, `einladung-zurueckziehen.ts`).
 *
 * Eine Sperre meldet sich bei allen Betriebs-Admins (`kern.betreuer-neu`, `aktion: gesperrt`) und beendet eine laufende
 * Admin-Vertretung der Person mit der Mail an beide Seiten.
 *
 * Alles Schreibende prüft die Herkunft (`kontoMitHerkunft`) und antwortet mit 303 auf die Seite zurück; wer nichts darf, bekommt
 * die neutrale 404.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { hatRecht, ROLLE_BETREUER, type Zugang, type ZugangLesen } from '../../auth/berechtigung.js';
import { frischAngemeldet } from '../../auth/benutzer-bearbeiten.js';
import { festerHinweis, personenZeilen, SPERREN_HINWEISE, tagesendeLesen, type Hinweis } from '../../auth/betreuer-personen-ansicht.js';
import { BetreuerEinladungFehler, betreuerEinladen, betreuerPersonenLesen, betreuerSperrenMitFolgen } from '../../auth/betreuer-personen.js';
import { einladungsZeilen } from '../../auth/benutzer-liste.js';
import { einladungenLesen } from '../../auth/benutzer-liste-speicher.js';
import { emailNormalisieren, kontoVorhanden } from '../../auth/einladung-speicher.js';
import { EINLADUNG_GUELTIGKEIT_MS } from '../../auth/einladung-token.js';
import { einladungsMailBauen } from '../../mail/einladung-mail.js';
import type { Mailversand } from '../../mail/versand.js';
import { betreuungsWechselMelden } from '../../ereignisse/vertretung-melden.js';
import { EINLADUNG_PFAD } from './einladung.js';
import { registriereEinladungZurueckziehen, zurueckziehenHinweis } from './einladung-zurueckziehen.js';
import { BETREUUNG_PFAD } from './einstellungen.js';
import { emailPlausibel, text } from './formular.js';
import { kontoMitHerkunft } from './konto-pruefen.js';
import { vorpruefungAus, type Frische } from '../frische.js';
import { navigationFuerZugang } from '../navigation.js';
import { nichtGefunden } from './neutral.js';
import { rueckfrageSenden } from './rueckfrage.js';

export const BETREUUNG_SYSTEM_PFAD = '/verwaltung/system/betreuung';

const GUELTIG_STUNDEN = EINLADUNG_GUELTIGKEIT_MS / (60 * 60 * 1000);

export interface BetreuungPersonenAbhaengigkeiten {
  readonly pool: pg.Pool;
  readonly zugangLesen: ZugangLesen;
  readonly jetzt: () => Date;
  readonly frische: Frische;
  /** Beides braucht die Einladung (Mail mit absolutem Link); ohne bietet die Seite sie nicht an. */
  readonly versand?: Mailversand;
  readonly basisUrl?: string;
  /** Ob Einladungen per Mail gehen (aus `app.ts`). */
  readonly einladungsMail: boolean;
}

const EINLADEN_HINWEISE: Readonly<Record<string, Hinweis>> = {
  verschickt: { art: 'ok', text: `Die Einladung ist verschickt und ${String(GUELTIG_STUNDEN)} Stunden gültig.` },
  adresse: { art: 'fehler', text: 'Bitte eine gültige E-Mail-Adresse angeben.' },
  vorhanden: { art: 'fehler', text: 'Für diese Adresse gibt es bereits einen Zugang.' },
  ablauf: { art: 'fehler', text: 'Der Ablauf muss ein Tag in der Zukunft sein.' },
  versand: { art: 'fehler', text: 'Die Einladung konnte nicht verschickt werden.' },
};

type EinladenFelder = { readonly email?: unknown; readonly bis?: unknown };

interface Einladung {
  readonly email: string;
  readonly gueltigBis: Date | undefined;
}

/** Eine Betreuer-Person (mit dem Recht, die Liste zu sehen) und nicht eine Rolle, die dasselbe Recht über ein Bündel hätte. */
function istBetreuerPerson(zugang: Zugang): boolean {
  return zugang.rolle === ROLLE_BETREUER && hatRecht(zugang, 'betriebs_admins_betreuen');
}

/** Der Hauptbetreuer mit aktivem zweitem Faktor. */
function istHauptbetreuer(zugang: Zugang): boolean {
  return istBetreuerPerson(zugang) && zugang.betreuerArt === 'haupt';
}

/** Von hier aus zieht nur der Hauptbetreuer zurück, und nur Einladungen in die Betreuung (K4). */
function zurueckziehbareRollen(zugang: Zugang): readonly (typeof ROLLE_BETREUER)[] | undefined {
  return istHauptbetreuer(zugang) ? [ROLLE_BETREUER] : undefined;
}

function zuruecksenden(reply: FastifyReply, pfad: string, abfrage: string, anker: string): FastifyReply {
  return reply.code(303).header('location', `${pfad}?${abfrage}#${anker}`).header('cache-control', 'no-store').send();
}

export function registriereBetreuungPersonenRouten(app: FastifyInstance, abh: BetreuungPersonenAbhaengigkeiten): void {
  const { pool, zugangLesen, jetzt, frische, versand, basisUrl } = abh;
  const einladenMoeglich = abh.einladungsMail;

  registriereEinladungZurueckziehen(app, { pool, zugangLesen }, { seite: BETREUUNG_SYSTEM_PFAD, bereich: 'Betreuung', rollen: zurueckziehbareRollen });

  app.get<{ Querystring: { einladung?: unknown; person?: unknown; zurueckziehen?: unknown } }>(BETREUUNG_SYSTEM_PFAD, async (request, reply) => {
    const zugang = await zugangLesen(request);
    if (!istBetreuerPerson(zugang)) {
      request.log.warn('Betreuung: Zugriff ohne Berechtigung abgewiesen');
      return nichtGefunden(app, reply);
    }
    const zeitpunkt = jetzt();
    const seite = await app.render('verwaltung-system-betreuung.eta', {
      titel: 'Betreuer-Personen',
      nav: navigationFuerZugang('verwaltung', zugang, request.url),
      personen: personenZeilen(await betreuerPersonenLesen(pool), zeitpunkt, zugang.benutzerId),
      einladungsKarten: einladungsZeilen(await einladungenLesen(pool, zeitpunkt, ROLLE_BETREUER), zeitpunkt, { seite: BETREUUNG_SYSTEM_PFAD, rollen: zurueckziehbareRollen(zugang) ?? [] }),
      einladungsHinweis: zurueckziehenHinweis(request.query.zurueckziehen),
      einladen: istHauptbetreuer(zugang) && einladenMoeglich,
      sperrenPfad: istHauptbetreuer(zugang) ? `${BETREUUNG_SYSTEM_PFAD}/personen` : undefined,
      hinweis: festerHinweis(EINLADEN_HINWEISE, request.query.einladung),
      personHinweis: festerHinweis(SPERREN_HINWEISE, request.query.person),
      pfad: BETREUUNG_SYSTEM_PFAD,
      gueltigStunden: GUELTIG_STUNDEN,
    });
    return reply.code(200).type('text/html; charset=utf-8').header('cache-control', 'no-store').send(seite);
  });

  /** Was eingeladen werden soll, oder der Formfehler (die Kennung in `EINLADEN_HINWEISE`). Liest nichts aus der Datenbank. */
  function eingabeLesen(body: EinladenFelder | undefined): Einladung | string {
    const email = emailNormalisieren(text(body?.email));
    if (!emailPlausibel(email)) {
      return 'adresse';
    }
    const bisEingabe = text(body?.bis);
    const gueltigBis = bisEingabe === '' ? undefined : tagesendeLesen(bisEingabe);
    if (bisEingabe !== '' && (gueltigBis === undefined || gueltigBis.getTime() <= jetzt().getTime())) {
      return 'ablauf';
    }
    return { email, gueltigBis };
  }

  /** Die Einladung des Hauptbetreuers; `versand` und `basisUrl` sind hier gesetzt (sonst gäbe es das Formular nicht). */
  async function einladen(request: FastifyRequest, zugang: Zugang, { email, gueltigBis }: Einladung, alsMail: { versand: Mailversand; basisUrl: string }): Promise<string> {
    let token;
    try {
      token = await betreuerEinladen(pool, { email, gueltigBis, von: zugang.benutzerId ?? '' }, jetzt());
    } catch (fehler) {
      if (fehler instanceof BetreuerEinladungFehler) {
        return fehler.grund === 'ablauf-vergangen' ? 'ablauf' : 'adresse';
      }
      throw fehler;
    }
    try {
      const inhalt = einladungsMailBauen({ einladungsUrl: `${alsMail.basisUrl}${EINLADUNG_PFAD}/${token.token}`, gueltigStunden: GUELTIG_STUNDEN });
      await alsMail.versand.senden({ an: email, ...inhalt });
    } catch (fehler) {
      // Nur die Meldung: das Fehlerobjekt könnte Empfänger oder Inhalt mitführen. Die Einladung verfällt von selbst.
      request.log.error({ grund: fehler instanceof Error ? fehler.message : 'unbekannt' }, 'Betreuung: Einladung nicht verschickt');
      return 'versand';
    }
    return 'verschickt';
  }

  /** Nur der Hauptbetreuer, von dieser Seite aus; sonst ist die Antwort gesendet. */
  const einladender = (request: FastifyRequest, reply: FastifyReply): Promise<string | undefined> =>
    kontoMitHerkunft(app, request, reply, zugangLesen, (zugang) => (istHauptbetreuer(zugang) && einladenMoeglich ? zugang.benutzerId : undefined), 'Betreuung');

  const einladenKette = frische.kette(vorpruefungAus(einladender));

  app.post<{ Body: EinladenFelder | undefined }>(`${BETREUUNG_SYSTEM_PFAD}/einladen`, { preHandler: einladenKette }, async (request, reply) => {
    const benutzerId = await einladender(request, reply);
    if (benutzerId === undefined || versand === undefined || basisUrl === undefined) {
      return reply;
    }
    const antworten = (ergebnis: string): FastifyReply => zuruecksenden(reply, BETREUUNG_SYSTEM_PFAD, `einladung=${ergebnis}`, 'einladen-titel');
    const eingabe = eingabeLesen(request.body);
    if (typeof eingabe === 'string') {
      return antworten(eingabe);
    }
    const zugang = await zugangLesen(request);
    if (!frischAngemeldet(zugang, jetzt())) {
      return frische.verlangen(request, reply, zugang, { anlass: 'Sie möchten eine Person der Betreuung einladen.', zurueck: BETREUUNG_SYSTEM_PFAD });
    }
    // Erst nach der Bestätigung: eine alte Sitzung soll nicht ohne Faktor Adressen durchprobieren.
    if (await kontoVorhanden(pool, eingabe.email)) {
      return antworten('vorhanden');
    }
    return antworten(await einladen(request, zugang, eingabe, { versand, basisUrl }));
  });

  /** Sperrt für `darf` und führt zurück auf `pfad`; die Folgen (Mail an die Betriebs-Admins, beendete Vertretung) meldet es danach. */
  async function sperren(request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply, darf: (zugang: Zugang) => boolean, pfad: string): Promise<FastifyReply> {
    const benutzerId = await kontoMitHerkunft(app, request, reply, zugangLesen, (zugang) => (darf(zugang) ? zugang.benutzerId : undefined), 'Betreuung');
    if (benutzerId === undefined) {
      return reply;
    }
    const { ergebnis, vertretungen } = await betreuerSperrenMitFolgen(pool, { benutzerId: request.params.id, von: benutzerId });
    if (ergebnis === 'gesperrt') {
      await betreuungsWechselMelden({ pool, versand, jetzt: jetzt(), log: request.log, betreiberInstanz: request.server.betreiberInstanz }, { gesperrt: request.params.id, vertretungen });
    }
    return zuruecksenden(reply, pfad, `person=${ergebnis}`, 'personen-titel');
  }

  /** Die Rückfrage vor `sperren`, mit demselben Recht; ohne sperrbare Person führt sie zum Hinweis, den auch der `POST` gäbe. */
  async function sperrenFragen(request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply, darf: (zugang: Zugang) => boolean, pfad: string): Promise<FastifyReply | undefined> {
    const zugang = await zugangLesen(request);
    if (!darf(zugang)) {
      await nichtGefunden(app, reply);
      return reply;
    }
    const personen = await betreuerPersonenLesen(pool);
    const person = personenZeilen(personen, jetzt(), zugang.benutzerId).find((zeile) => zeile.id === request.params.id);
    if (person === undefined || !person.sperrbar) {
      const gesperrt = personen.find((eintrag) => eintrag.benutzerId === request.params.id)?.gesperrtAm !== undefined;
      return zuruecksenden(reply, pfad, `person=${gesperrt ? 'schon-gesperrt' : 'unbekannt'}`, 'personen-titel');
    }
    await rueckfrageSenden(app, reply, {
      titel: 'Person sperren',
      nav: navigationFuerZugang('verwaltung', zugang, request.url),
      zurueck: { href: pfad, ziel: 'Betreuung' },
      frage: `${person.name} sperren?`,
      // Das gesperrte Konto bleibt bestehen und belegt seine Adresse (`kontoVorhanden`).
      saetze: [
        'Die Person hat sofort keinen Zugang mehr. Die Sperre lässt sich nicht zurücknehmen.',
        'Soll sie wieder mitarbeiten, braucht sie eine neue Einladung des Hauptbetreuers an eine andere E-Mail-Adresse.',
      ],
      aktion: `${pfad}/personen/${encodeURIComponent(person.id)}/sperren`,
      knopf: 'Sperren',
    });
    return reply;
  }

  const sperrSeiten = [
    { pfad: BETREUUNG_PFAD, darf: (zugang: Zugang) => hatRecht(zugang, 'betreuer_zugriff_freigeben') },
    { pfad: BETREUUNG_SYSTEM_PFAD, darf: istHauptbetreuer },
  ];
  for (const { pfad, darf } of sperrSeiten) {
    app.get<{ Params: { id: string } }>(`${pfad}/personen/:id/sperren`, (request, reply) => sperrenFragen(request, reply, darf, pfad));
    app.post<{ Params: { id: string } }>(`${pfad}/personen/:id/sperren`, (request, reply) => sperren(request, reply, darf, pfad));
  }
}
