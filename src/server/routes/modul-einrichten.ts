/**
 * Verwaltung → System → Module → Einrichten (COPI-261): die Einstellungen eines installierten Moduls.
 *
 *   * `GET  /verwaltung/system/module/:kennung/einrichten` — die Felder aus dem Manifest mit dem, was gilt. Die Seite schreibt nichts.
 *   * `POST …/einrichten` — speichert, was sich geändert hat, in einer Transaktion. Bei einem Fehler wird nichts gespeichert.
 *     Erfolg `303` mit `?stand=gespeichert` oder `?stand=unveraendert`.
 *
 * **Fassung des Formulars:** das versteckte Feld `stand` (`einstellungenStand`). Hat sich seit dem Öffnen ein Wert oder die
 * Version des Moduls geändert, speichert der POST nichts und zeigt mit `409` die geltenden Werte. Nach einem Fehler behält
 * die Seite den abgeschickten Stand.
 *
 * **Wer:** wie auf den übrigen Seiten unter Verwaltung → Module das Recht `module_installieren`, POSTs mit belegter Herkunft. Ein
 * Secret zu setzen oder zu entfernen braucht dazu eine frische Anmeldung.
 *
 * Ein Secret wird nur verschlüsselt gespeichert (`COCKPIT_SCHLUESSEL`) und nie zurückgegeben. Nur ein Modul mit Manifest hat
 * Einstellungen; unbekannte Module und Bestandsmodule sind die neutrale 404.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type pg from 'pg';
import type { Zugang, ZugangLesen } from '../../auth/berechtigung.js';
import { frischAngemeldet } from '../../auth/benutzer-bearbeiten.js';
import type { Tresor } from '../../geheimnisse/tresor.js';
import { einstellungenLesen, einstellungenSpeichern, einstellungenStand, type Aenderung } from '../../module/einstellungen-speicher.js';
import { modulEinstellungenAnsicht, type EinstellungAnsicht } from '../../module/einstellungen.js';
import { aktiveModule } from '../../module/modul-speicher.js';
import { text } from './formular.js';
import { fehlendeNamen, feldAnsicht, schrittAus, type Formular, type Schritt } from './modul-einrichten-ansicht.js';
import { nichtGefunden } from './neutral.js';
import { MODULE_VERWALTUNG_PFAD, moduleSeiten } from './verwaltung-module.js';

export interface ModulEinrichtenAbhaengigkeiten {
  readonly pool: pg.Pool;
  readonly zugangLesen: ZugangLesen;
  readonly jetzt: () => Date;
  readonly tresor?: Tresor | undefined;
}

const ROUTE = `${MODULE_VERWALTUNG_PFAD}/:kennung/einrichten`;

// Eine `Map`: `?stand=` kommt aus der Adresse, `constructor` darf nichts finden.
const STAND_TEXT: ReadonlyMap<unknown, string> = new Map([
  ['gespeichert', 'Gespeichert.'],
  ['unveraendert', 'Es gab nichts zu ändern.'],
]);

const FEHLER = {
  eingabe: 'Es wurde nichts gespeichert. Bitte prüfen Sie die markierten Felder.',
  frisch: 'Es wurde nichts gespeichert. Ein Secret lässt sich nur setzen oder entfernen, wenn die Anmeldung höchstens 15 Minuten alt ist.',
  schluessel: 'Es wurde nichts gespeichert. Auf dieser Instanz fehlt der Schlüssel zum Verschlüsseln (COCKPIT_SCHLUESSEL), deshalb lässt sich kein Secret speichern. Bitte wenden Sie sich an Ihren Betreuer.',
  veraltet: 'Die Einstellungen wurden inzwischen geändert, es wurde nichts gespeichert. Bitte prüfen Sie die Werte und speichern Sie noch einmal.',
  gescheitert: 'Das hat nicht geklappt, es wurde nichts geändert. Bitte versuchen Sie es später noch einmal.',
} as const;

interface Lage {
  readonly kennung: string;
  readonly name: string;
  /** Die Fassung dieser Ansicht. */
  readonly stand: string;
  readonly ansicht: readonly EinstellungAnsicht[];
}

/** Ein abgewiesenes Formular. */
interface Abweisung {
  readonly status: 403 | 409 | 422;
  readonly meldung: string;
  /** Fehlt bei einem veralteten Stand: dann zeigt die Seite, was gilt, samt neuem Stand. */
  readonly formular?: Formular;
  readonly schritte: ReadonlyMap<string, Schritt>;
}

type Anfrage = { Params: { kennung: string }; Querystring: { stand?: unknown }; Body: Formular | undefined };

/** Was zu speichern ist; `undefined`, wenn ein Secret zu setzen ist und der Schlüssel fehlt. */
function aenderungenAus(schritte: ReadonlyMap<string, Schritt>, tresor: Tresor | undefined): Aenderung[] | undefined {
  const aenderungen: Aenderung[] = [];
  for (const [einstellung, schritt] of schritte) {
    if (schritt.art === 'setzen') {
      aenderungen.push({ einstellung, wert: schritt.wert });
    } else if (schritt.art === 'zuruecksetzen' || schritt.art === 'geheim-entfernen') {
      aenderungen.push({ einstellung, wert: null });
    } else if (schritt.art === 'geheim-setzen') {
      if (tresor === undefined) {
        return undefined;
      }
      aenderungen.push({ einstellung, geheimnis: tresor.verschluesseln(schritt.klartext) });
    }
  }
  return aenderungen;
}

export function registriereModulEinrichtenRouten(app: FastifyInstance, abhaengigkeiten: ModulEinrichtenAbhaengigkeiten): void {
  const { pool, zugangLesen, jetzt, tresor } = abhaengigkeiten;
  const { senden, hinweisSeite, nurMitRecht } = moduleSeiten(app, zugangLesen);

  async function lageLesen(kennung: string): Promise<Lage | undefined> {
    // Der Stand zuerst: ändert sich dazwischen etwas, ist er älter als die Werte, und das Speichern weist ab.
    const stand = await einstellungenStand(pool, kennung);
    const manifest = (await aktiveModule(pool)).find((modul) => modul.kennung === kennung)?.manifest;
    if (manifest === undefined) {
      return undefined;
    }
    return { kennung, name: manifest.name, stand, ansicht: modulEinstellungenAnsicht(manifest, await einstellungenLesen(pool, kennung)) };
  }

  function seite(reply: FastifyReply, zugang: Zugang, lage: Lage, zusatz: { stand?: string | undefined; abweisung?: Abweisung }): Promise<FastifyReply> {
    const { abweisung } = zusatz;
    const felder = lage.ansicht.map((ansicht) => {
      const schritt = abweisung?.schritte.get(ansicht.feld.kennung);
      return feldAnsicht(ansicht, abweisung?.formular, schritt?.art === 'fehler' ? schritt.grund : undefined);
    });
    return senden(
      reply,
      zugang,
      'verwaltung-modul-einrichten.eta',
      {
        titel: 'Modul einrichten',
        name: lage.name,
        pfad: `${MODULE_VERWALTUNG_PFAD}/${lage.kennung}/einrichten`,
        felder,
        // Fehlt der abgeschickte Stand oder ist er unbrauchbar, bleibt er ungültig.
        fassung: abweisung?.formular === undefined ? lage.stand : text(abweisung.formular['stand']),
        fehlt: fehlendeNamen(lage.ansicht),
        hinweis: zusatz.stand,
        fehler: abweisung?.meldung,
        neuAnmelden: abweisung?.status === 403,
      },
      abweisung?.status,
    );
  }

  app.get<Anfrage>(ROUTE, { preHandler: nurMitRecht }, async (request, reply) => {
    const lage = await lageLesen(request.params.kennung);
    if (lage === undefined) {
      await nichtGefunden(app, reply);
      return reply;
    }
    return seite(reply, await zugangLesen(request), lage, { stand: STAND_TEXT.get(request.query.stand) });
  });

  async function speichern(request: FastifyRequest<Anfrage>, reply: FastifyReply, zugang: Zugang, konto: string, lage: Lage): Promise<FastifyReply> {
    const formular = request.body ?? {};
    const schritte = new Map(lage.ansicht.map((ansicht) => [ansicht.feld.kennung, schrittAus(ansicht, formular)]));
    const arten = new Set([...schritte.values()].map((schritt) => schritt.art));
    const abweisen = (status: Abweisung['status'], meldung: string): Promise<FastifyReply> => seite(reply, zugang, lage, { abweisung: { status, meldung, formular, schritte } });

    if ((arten.has('geheim-setzen') || arten.has('geheim-entfernen')) && !frischAngemeldet(zugang, jetzt())) {
      return abweisen(403, FEHLER.frisch);
    }
    if (arten.has('fehler')) {
      return abweisen(422, FEHLER.eingabe);
    }
    const aenderungen = aenderungenAus(schritte, tresor);
    if (aenderungen === undefined) {
      return abweisen(409, FEHLER.schluessel);
    }
    try {
      const eingabe = { modul: lage.kennung, konto, stand: text(formular['stand']), aenderungen };
      if (!(await einstellungenSpeichern(pool, eingabe))) {
        return await veraltet(reply, zugang, lage.kennung);
      }
    } catch (fehler) {
      request.log.error({ grund: fehler instanceof Error ? fehler.message : 'unbekannt' }, 'Moduleinstellungen: Schreiben fehlgeschlagen');
      return hinweisSeite(reply, zugang, 500, FEHLER.gescheitert);
    }
    return reply.redirect(`${MODULE_VERWALTUNG_PFAD}/${lage.kennung}/einrichten?stand=${aenderungen.length > 0 ? 'gespeichert' : 'unveraendert'}`, 303);
  }

  /** Die Seite mit dem, was jetzt gilt, ohne die abgeschickten Eingaben. */
  async function veraltet(reply: FastifyReply, zugang: Zugang, kennung: string): Promise<FastifyReply> {
    const lage = await lageLesen(kennung);
    if (lage === undefined) {
      await nichtGefunden(app, reply);
      return reply;
    }
    return seite(reply, zugang, lage, { abweisung: { status: 409, meldung: FEHLER.veraltet, schritte: new Map() } });
  }

  app.post<Anfrage>(ROUTE, { preHandler: nurMitRecht }, async (request, reply) => {
    const zugang = await zugangLesen(request);
    const lage = await lageLesen(request.params.kennung);
    if (lage === undefined || zugang.benutzerId === undefined) {
      await nichtGefunden(app, reply);
      return reply;
    }
    return speichern(request, reply, zugang, zugang.benutzerId, lage);
  });
}
