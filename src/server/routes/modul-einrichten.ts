/**
 * Verwaltung → System → Module → Einrichten (COPI-261): die Einstellungen und die Agenten eines installierten Moduls.
 *
 *   * `GET  /verwaltung/system/module/:kennung/einrichten` — die Felder aus dem Manifest mit dem, was gilt. Die Seite schreibt nichts.
 *   * `POST …/einrichten` — speichert, was sich geändert hat, in einer Transaktion. Bei einem Fehler wird nichts gespeichert.
 *     Erfolg `303` mit `?stand=gespeichert` oder `?stand=unveraendert`.
 *   * `GET  …/vorlage/:nummer` — eine Vorlage aus dem Paket als Download, nie angezeigt.
 *   * `POST …/agent/:agent/token` — ein Token für den Agenten. Es steht nur in dieser einen Antwort (`no-store`, keine Umleitung).
 *   * `POST …/agent/:agent/token/:id/widerrufen` — widerruft ein Token genau dieses Agenten, sonst `404`. Erfolg `303`.
 *
 * **Fassung des Formulars:** das versteckte Feld `stand` (`einstellungenStand`). Hat sich seit dem Öffnen ein Wert oder die
 * Version des Moduls geändert, speichert der POST nichts und zeigt mit `409` die geltenden Werte. Nach einem Fehler behält
 * die Seite den abgeschickten Stand.
 *
 * **Wer:** wie auf den übrigen Seiten unter Verwaltung → Module das Recht `module_installieren`, POSTs mit belegter Herkunft. Ein
 * Secret zu setzen oder zu entfernen und ein Token zu erzeugen braucht dazu eine frische Anmeldung; ist sie älter, geht die
 * Bestätigung mit einem zweiten Faktor direkt in der Aktion (`../frische.ts`). Die Betreuung braucht für ein Token bei einem
 * Fachmodul die Freigabe „entscheiden" (`agentTokenErlaubt`, G3). Widerrufen nimmt nur Zugriff weg: das Recht genügt.
 *
 * Ein Secret wird nur verschlüsselt gespeichert (`COCKPIT_SCHLUESSEL`) und nie zurückgegeben. Nur ein Modul mit Manifest hat
 * Einstellungen; unbekannte Module und Bestandsmodule sind die neutrale 404.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { hatRecht, type Zugang, type ZugangLesen } from '../../auth/berechtigung.js';
import { frischAngemeldet } from '../../auth/benutzer-bearbeiten.js';
import { agentTokenErzeugen, type AgentTokenErgebnis } from '../../intern/agent-token.js';
import { apiTokenWiderrufen, gebundeneZugaenge } from '../../intern/token-speicher.js';
import { KENNUNG as AGENT_KENNUNG } from '../../intern/eingabe.js';
import type { Mailversand } from '../../mail/versand.js';
import type { Tresor } from '../../geheimnisse/tresor.js';
import { agentenPruefliste, agentTokenErlaubt } from '../../module/agenten-pruefliste.js';
import { dateinameBereinigen, inhaltsAngabe } from '../../module/anhang-pruefung.js';
import { istModulKennung } from '../../module/block.js';
import { einstellungenLesen, einstellungenSpeichern, einstellungenStand, type Aenderung } from '../../module/einstellungen-speicher.js';
import { modulEinstellungenAnsicht, type EinstellungAnsicht } from '../../module/einstellungen.js';
import type { ModulManifest } from '../../module/manifest/schema.js';
import { aktiveModule, mitAnsicht, type AktivesModul } from '../../module/modul-speicher.js';
import { genannteVorlagen, vorlageLesen, vorlagenPfade } from '../../module/modul-vorlagen.js';
import { aktiveInhaltSumme } from '../../status/modul-installation-speicher.js';
import type { Frische } from '../frische.js';
import { BETREUUNG_PFAD } from './einstellungen.js';
import { text } from './formular.js';
import { fehlendeNamen, feldAnsicht, schrittAus, type Formular, type Schritt } from './modul-einrichten-ansicht.js';
import { nichtGefunden } from './neutral.js';
import { MODULE_VERWALTUNG_PFAD, moduleSeiten } from './verwaltung-module.js';

export interface ModulEinrichtenAbhaengigkeiten {
  readonly pool: pg.Pool;
  readonly zugangLesen: ZugangLesen;
  readonly jetzt: () => Date;
  readonly frische: Frische;
  readonly tresor?: Tresor | undefined;
  /** Für die Mail zu einem neuen Token. */
  readonly versand?: Mailversand | undefined;
}

const ROUTE = `${MODULE_VERWALTUNG_PFAD}/:kennung/einrichten`;
const ROUTE_TOKEN = `${MODULE_VERWALTUNG_PFAD}/:kennung/agent/:agent/token`;
/** Nummern aus der Adresse; größere gibt es nicht, und die Datenbank nähme sie nicht an. */
const NUMMER = /^[1-9][0-9]{0,8}$/;

// Eine `Map`: `?stand=` kommt aus der Adresse, `constructor` darf nichts finden.
const STAND_TEXT: ReadonlyMap<unknown, string> = new Map([
  ['gespeichert', 'Gespeichert.'],
  ['unveraendert', 'Es gab nichts zu ändern.'],
  ['widerrufen', 'Das Token ist widerrufen und gilt ab sofort nicht mehr.'],
]);

const FEHLER = {
  eingabe: 'Es wurde nichts gespeichert. Bitte prüfen Sie die markierten Felder.',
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
  readonly modul: AktivesModul;
  readonly manifest: ModulManifest;
}

/** Ein abgewiesenes Formular. */
interface Abweisung {
  readonly status: 403 | 409 | 422;
  readonly meldung: string;
  /** Ein Link am Ende der Meldung. */
  readonly link?: HinweisLink | undefined;
  /** Fehlt bei einem veralteten Stand: dann zeigt die Seite, was gilt, samt neuem Stand. */
  readonly formular?: Formular;
  readonly schritte: ReadonlyMap<string, Schritt>;
}

type AgentAnfrage = { Params: { kennung: string; agent: string }; Body: Formular | undefined };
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

interface HinweisLink {
  readonly href: string;
  readonly text: string;
}

/**
 * Wer die fehlende Freigabe selbst setzt, liest, wo das geht: der Hauptbetreuer auf der Betreiber-Instanz (`betreiberInstanz` ist
 * beim Betreuer nur dann gesetzt, `betreiberRechte`). `undefined`: es bleibt beim Text über den Betriebs-Admin.
 */
function freigabeSelbst(zugang: Zugang): { readonly text: string; readonly satzLink: HinweisLink } | undefined {
  return zugang.betreiberInstanz === true && hatRecht(zugang, 'betreuer_zugriff_freigeben')
    ? {
        text: 'Token erzeugen können Sie, sobald Sie für dieses Modul die Freigabe „Lesen und entscheiden“ setzen, unter',
        satzLink: { href: BETREUUNG_PFAD, text: 'Verwaltung → Betrieb und Daten → Betreuung' },
      }
    : undefined;
}

/** Warum kein Token entstanden ist. */
const TOKEN_ABWEISUNG = {
  freigabe: { status: 403, meldung: 'Es wurde kein Token erzeugt. Für dieses Modul braucht die Betreuung dazu die Freigabe „Lesen und entscheiden“ durch den Betriebs-Admin.' },
  veraltet: { status: 409, meldung: 'Es wurde kein weiteres Token erzeugt, weil es seit dem Öffnen der Seite schon ein neues gibt. Haben Sie es nicht notiert, widerrufen Sie es und erzeugen Sie ein neues.' },
} as const;

function tokenAbweisung(zugang: Zugang, grund: keyof typeof TOKEN_ABWEISUNG): Pick<Abweisung, 'status' | 'meldung' | 'link'> {
  const selbst = grund === 'freigabe' ? freigabeSelbst(zugang) : undefined;
  return selbst === undefined ? TOKEN_ABWEISUNG[grund] : { status: TOKEN_ABWEISUNG.freigabe.status, meldung: `Es wurde kein Token erzeugt. ${selbst.text}`, link: selbst.satzLink };
}

export function registriereModulEinrichtenRouten(app: FastifyInstance, abhaengigkeiten: ModulEinrichtenAbhaengigkeiten): void {
  const { pool, zugangLesen, jetzt, frische, tresor, versand } = abhaengigkeiten;
  const { senden, hinweisSeite, nurMitRecht } = moduleSeiten(app, zugangLesen);

  async function lageLesen(kennung: string): Promise<Lage | undefined> {
    if (!istModulKennung(kennung)) {
      return undefined;
    }
    // Der Stand zuerst: ändert sich dazwischen etwas, ist er älter als die Werte, und das Speichern weist ab.
    const stand = await einstellungenStand(pool, kennung);
    const modul = (await aktiveModule(pool)).find((eintrag) => eintrag.kennung === kennung);
    const manifest = modul?.manifest;
    if (modul === undefined || manifest === undefined) {
      return undefined;
    }
    return { kennung, name: manifest.name, stand, modul, manifest, ansicht: modulEinstellungenAnsicht(manifest, await einstellungenLesen(pool, kennung)) };
  }

  async function agentenAnsicht(zugang: Zugang, { kennung, modul, manifest }: Lage) {
    const summe = await aktiveInhaltSumme(pool, kennung);
    const vorhanden = summe === undefined ? new Set<string>() : await vorlagenPfade(pool, summe);
    return {
      ...agentenPruefliste(manifest, { zugaenge: await gebundeneZugaenge(pool, kennung), vorhanden, schema: modul.installiert && mitAnsicht(modul) ? modul.viewSchema : undefined, jetzt: jetzt() }),
      erzeugen: agentTokenErlaubt(zugang, modul),
      ausPaket: modul.installiert,
    };
  }

  async function seite(reply: FastifyReply, zugang: Zugang, lage: Lage, zusatz: { stand?: string | undefined; abweisung?: Abweisung }): Promise<FastifyReply> {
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
        fehlerLink: abweisung?.link,
        freigabeSelbst: freigabeSelbst(zugang),
        kennung: lage.kennung,
        basis: `${MODULE_VERWALTUNG_PFAD}/${lage.kennung}`,
        liste: await agentenAnsicht(zugang, lage),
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

    if (arten.has('fehler')) {
      return abweisen(422, FEHLER.eingabe);
    }
    const aenderungen = aenderungenAus(schritte, tresor);
    if (aenderungen === undefined) {
      return abweisen(409, FEHLER.schluessel);
    }
    // Erst nach den Eingabefehlern: für ein Formular, das nicht speichert, soll sich niemand bestätigen.
    if ((arten.has('geheim-setzen') || arten.has('geheim-entfernen')) && !frischAngemeldet(zugang, jetzt())) {
      return frische.verlangen(request, reply, zugang, { anlass: 'Sie möchten ein Secret ändern.', zurueck: `${MODULE_VERWALTUNG_PFAD}/${lage.kennung}/einrichten` });
    }
    try {
      const eingabe = { modul: lage.kennung, konto, stand: text(formular['stand']), aenderungen };
      if (!(await einstellungenSpeichern(pool, eingabe))) {
        return await seiteJetzt(reply, zugang, lage.kennung, { status: 409, meldung: FEHLER.veraltet });
      }
    } catch (fehler) {
      request.log.error({ grund: fehler instanceof Error ? fehler.message : 'unbekannt' }, 'Moduleinstellungen: Schreiben fehlgeschlagen');
      return hinweisSeite(reply, zugang, 500, FEHLER.gescheitert);
    }
    return reply.redirect(`${MODULE_VERWALTUNG_PFAD}/${lage.kennung}/einrichten?stand=${aenderungen.length > 0 ? 'gespeichert' : 'unveraendert'}`, 303);
  }

  /** Die Seite mit dem, was jetzt gilt, ohne die abgeschickten Eingaben; ist das Modul nicht mehr aktiv, `404`. */
  async function seiteJetzt(reply: FastifyReply, zugang: Zugang, kennung: string, abweisung: Pick<Abweisung, 'status' | 'meldung' | 'link'>): Promise<FastifyReply> {
    const lage = await lageLesen(kennung);
    if (lage === undefined) {
      await nichtGefunden(app, reply);
      return reply;
    }
    return seite(reply, zugang, lage, { abweisung: { ...abweisung, schritte: new Map() } });
  }

  app.post<Anfrage>(ROUTE, { preHandler: frische.kette(nurMitRecht) }, async (request, reply) => {
    const zugang = await zugangLesen(request);
    const lage = await lageLesen(request.params.kennung);
    if (lage === undefined || zugang.benutzerId === undefined) {
      await nichtGefunden(app, reply);
      return reply;
    }
    return speichern(request, reply, zugang, zugang.benutzerId, lage);
  });

  app.get<{ Params: { kennung: string; nummer: string } }>(`${MODULE_VERWALTUNG_PFAD}/:kennung/vorlage/:nummer`, { preHandler: nurMitRecht }, async (request, reply) => {
    const { kennung, nummer } = request.params;
    const lage = NUMMER.test(nummer) ? await lageLesen(kennung) : undefined;
    const pfad = lage === undefined ? undefined : genannteVorlagen(lage.manifest.agenten)[Number(nummer) - 1];
    const summe = pfad === undefined ? undefined : await aktiveInhaltSumme(pool, kennung);
    const inhalt = pfad === undefined || summe === undefined ? undefined : await vorlageLesen(pool, summe, pfad);
    if (pfad === undefined || inhalt === undefined) {
      await nichtGefunden(app, reply);
      return reply;
    }
    return reply
      .type('application/octet-stream')
      .header('content-disposition', inhaltsAngabe(dateinameBereinigen(pfad.split('/').at(-1) ?? '')))
      .header('x-content-type-options', 'nosniff')
      .header('cache-control', 'no-store')
      .send(Buffer.from(inhalt));
  });

  /** Das Token gilt schon. Scheitert die Seite, muss die Antwort das sagen: niemand kennt es, und es gehört widerrufen. */
  async function tokenZeigen(request: FastifyRequest, reply: FastifyReply, zugang: Zugang, lage: Lage, agent: string, { id, token }: { readonly id: number; readonly token: string }): Promise<FastifyReply> {
    const zurueck = `${MODULE_VERWALTUNG_PFAD}/${lage.kennung}/einrichten`;
    try {
      return await senden(reply, zugang, 'verwaltung-modul-token.eta', { titel: 'Neues Token', name: lage.name, kennung: lage.kennung, agent, token, zurueck });
    } catch (fehler) {
      // Ohne die Meldung: sie könnte Daten der Seite enthalten.
      request.log.error({ fehler: fehler instanceof Error ? fehler.name : 'unbekannt', token_id: id }, 'Agenten-Token: erzeugt, aber die Seite ließ sich nicht anzeigen');
      const meldung = `Das Token Nr. ${String(id)} ist erzeugt und gilt, ließ sich aber nicht anzeigen. Widerrufen Sie es unter „Einrichten“ und erzeugen Sie ein neues.`;
      return senden(reply, zugang, 'benutzer-hinweis.eta', { titel: 'Token nicht angezeigt', text: meldung, zurueck }, 500);
    }
  }

  app.post<AgentAnfrage>(ROUTE_TOKEN, { preHandler: frische.kette(nurMitRecht) }, async (request, reply) => {
    const zugang = await zugangLesen(request);
    const lage = await lageLesen(request.params.kennung);
    const agent = lage?.manifest.agenten.find((eintrag) => eintrag.kennung === request.params.agent);
    if (lage === undefined || agent === undefined || zugang.benutzerId === undefined) {
      await nichtGefunden(app, reply);
      return reply;
    }
    if (!agentTokenErlaubt(zugang, lage.modul)) {
      return seiteJetzt(reply, zugang, lage.kennung, tokenAbweisung(zugang, 'freigabe'));
    }
    if (!frischAngemeldet(zugang, jetzt())) {
      return frische.verlangen(request, reply, zugang, { anlass: `Sie möchten ein Token für „${agent.name}“ erzeugen.`, zurueck: `${MODULE_VERWALTUNG_PFAD}/${lage.kennung}/einrichten` });
    }
    let ergebnis: AgentTokenErgebnis;
    try {
      const umgebung = { pool, versand, jetzt: jetzt(), log: request.log, betreiberInstanz: app.betreiberInstanz };
      const bindung = { modul: lage.kennung, agent: agent.kennung };
      ergebnis = await agentTokenErzeugen(umgebung, { bindung, zugang, konto: zugang.benutzerId, bisher: text(request.body?.['bisher']) });
    } catch (fehler) {
      request.log.error({ grund: fehler instanceof Error ? fehler.message : 'unbekannt' }, 'Agenten-Token: Erzeugen fehlgeschlagen');
      return hinweisSeite(reply, zugang, 500, FEHLER.gescheitert);
    }
    if (ergebnis.ok) {
      return tokenZeigen(request, reply, zugang, lage, agent.name, ergebnis);
    }
    if (ergebnis.grund === 'unbekannt') {
      // Zwischen dem Lesen und dem Erzeugen abgeschaltet, oder ein Update nennt den Agenten nicht mehr.
      await nichtGefunden(app, reply);
      return reply;
    }
    return seiteJetzt(reply, zugang, lage.kennung, tokenAbweisung(zugang, ergebnis.grund));
  });

  app.post<{ Params: { kennung: string; agent: string; id: string } }>(`${ROUTE_TOKEN}/:id/widerrufen`, { preHandler: nurMitRecht }, async (request, reply) => {
    const { kennung, agent, id } = request.params;
    const zugang = await zugangLesen(request);
    const lage = NUMMER.test(id) && AGENT_KENNUNG.test(agent) ? await lageLesen(kennung) : undefined;
    // Der Agent muss nicht mehr im Manifest stehen: sein Token gilt weiter, also muss es sich auch widerrufen lassen.
    if (lage === undefined || zugang.benutzerId === undefined || (await apiTokenWiderrufen(pool, Number(id), zugang.benutzerId, { modul: kennung, agent })) === 'unbekannt') {
      await nichtGefunden(app, reply);
      return reply;
    }
    return reply.redirect(`${MODULE_VERWALTUNG_PFAD}/${kennung}/einrichten?stand=widerrufen`, 303);
  });
}
