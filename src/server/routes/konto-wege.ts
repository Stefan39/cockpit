/**
 * Mein Konto › Meldungen an Sie (COPI-259, E8/E9): welche Ereignisse das Konto per Mail oder Push bekommt.
 *
 *   * Der Abschnitt auf `GET /konto` (`wegeAbschnitt`): je Ereignisart, die das Konto sehen darf (`wegeAngebot`), „Mail an mich" und
 *     „Push". Die Mail zu einem Sicherheitsereignis ist fest („immer") und nicht abschaltbar; Push ist wählbar.
 *   * `POST /konto/wege` — setzt die Wahl (`weg` = `<Schlüssel>|<mail|push>`, mehrfach): je Änderung eine neue Zeile in
 *     `konto_weg`, für Unverändertes keine. Alles, was das Konto nicht wählen kann (unbekannt, nicht sichtbar, die feste Sicherheitsmail,
 *     ein fremder Weg), verwirft die ganze Auswahl mit `422`. Erfolg: `303` zu `/konto?wege=gespeichert`.
 *
 * **Wer:** jedes angemeldete Konto mit zweitem Faktor, nur für sich; Herkunft Pflicht (`kontoMitHerkunft`).
 */
import type { FastifyInstance, FastifyReply } from 'fastify';
import type pg from 'pg';
import { sichtbareModulKennungen } from '../../auth/eigene-rollen.js';
import { hatRecht, type Zugang, type ZugangLesen } from '../../auth/berechtigung.js';
import { wegeLesen, wegeSetzen } from '../../ereignisse/kanal-speicher.js';
import { aktiveWege, wegeAngebot, type WegAngebot } from '../../ereignisse/regeln.js';
import { ereignisAnzeigeName, ereignisArten, registryLesen } from '../../module/manifest/registry.js';
import { angemeldetMitFaktor } from '../../module/sichtbarkeit.js';
import { kontoMitHerkunft } from './konto-pruefen.js';
import { nichtGefunden } from './neutral.js';

export const WEGE_PFAD = '/konto/wege';
export const WEGE_HINWEISE: Readonly<Record<string, string>> = { gespeichert: 'Ihre Auswahl ist gespeichert.' };
const WEGE_FEHLER = 'Die Auswahl enthält etwas, das Sie nicht wählen können. Es wurde nichts gespeichert.';
const EINTRAEGE_HOECHSTENS = 500;

export interface WegeMoeglichkeiten {
  /** Es gibt Mailversand: nur dann wirkt „Mail an mich". */
  readonly mail: boolean;
  /** Push ist auf der Instanz eingerichtet (VAPID-Paar). */
  readonly push: boolean;
}

/** Was dieses Konto wählen kann, als Einträge `<Schlüssel>|<Weg>`, samt der Angebote für die Anzeige. */
async function angebotLesen(pool: pg.Pool, zugang: Zugang, geht: WegeMoeglichkeiten): Promise<{ readonly angebote: WegAngebot[]; readonly moeglich: Set<string> }> {
  const stand = await registryLesen(pool);
  // Was die Instanz nicht kann (kein Mailversand, kein Push), wird weder angeboten noch angenommen.
  const angebote = wegeAngebot(ereignisArten(stand), zugang, sichtbareModulKennungen(stand, zugang)).map((angebot) => ({
    ...angebot,
    art: { ...angebot.art, name: ereignisAnzeigeName(stand, angebot.art) },
    mail: geht.mail ? angebot.mail : 'nein' as const,
    push: geht.push && angebot.push,
  }));
  const moeglich = new Set(angebote.flatMap((angebot) => [...(angebot.mail === 'waehlbar' ? [`${angebot.art.schluessel}|mail`] : []), ...(angebot.push ? [`${angebot.art.schluessel}|push`] : [])]));
  return { angebote, moeglich };
}

/** Der Abschnitt für `konto.eta`; `undefined` für ein Konto ohne Sitzung und zweiten Faktor. */
export async function wegeAbschnitt(pool: pg.Pool, zugang: Zugang | undefined, moeglich: WegeMoeglichkeiten, rueckmeldung: { readonly hinweis?: string | undefined; readonly fehler?: string | undefined }) {
  if (!angemeldetMitFaktor(zugang) || zugang.benutzerId === undefined) {
    return undefined;
  }
  const { angebote } = await angebotLesen(pool, zugang, moeglich);
  const zeilen = await wegeLesen(pool, { benutzerId: zugang.benutzerId });
  return {
    zeilen: angebote.map((angebot) => {
      const an = aktiveWege(zeilen, angebot.art.schluessel).map((aktiv) => aktiv.weg);
      return { schluessel: angebot.art.schluessel, name: angebot.art.name, mail: angebot.mail, mailAn: an.includes('mail'), pushAn: an.includes('push') };
    }),
    mailMoeglich: moeglich.mail,
    pushMoeglich: moeglich.push,
    // Den Schalter unter „Benachrichtigungen“ gibt es nur mit diesem Recht (`pushAbschnitt`).
    pushSchalter: hatRecht(zugang, 'chat_nutzen'),
    hinweis: rueckmeldung.hinweis,
    fehler: rueckmeldung.fehler,
  };
}

export interface KontoWegeAbhaengigkeiten {
  readonly pool: pg.Pool;
  readonly zugangLesen: ZugangLesen;
  /** Was die Instanz an Wegen kann: Mailversand, Push (VAPID). */
  readonly moeglich: WegeMoeglichkeiten;
  /** Zeigt `/konto` mit der Fehlermeldung zur Auswahl (Status 422). */
  readonly kontoSenden: (reply: FastifyReply, zugang: Zugang, fehler: string) => Promise<void>;
}

export function registriereKontoWegeRoute(app: FastifyInstance, abh: KontoWegeAbhaengigkeiten): void {
  const { pool, zugangLesen } = abh;

  app.post<{ Body: Record<string, unknown> | undefined }>(WEGE_PFAD, async (request, reply) => {
    const konto = await kontoMitHerkunft(app, request, reply, zugangLesen, (zugang) => (angemeldetMitFaktor(zugang) ? zugang.benutzerId : undefined), 'Meldungen an Sie');
    if (konto === undefined) {
      return reply;
    }
    const zugang = await zugangLesen(request);
    if (!angemeldetMitFaktor(zugang)) {
      return nichtGefunden(app, reply);
    }
    const roh = request.body?.['weg'];
    const werte = roh === undefined ? [] : Array.isArray(roh) ? roh : [roh];
    const wahl = werte.length <= EINTRAEGE_HOECHSTENS && werte.every((wert) => typeof wert === 'string') ? new Set(werte as string[]) : undefined;
    const geaendert = wahl === undefined ? undefined : await wegeSetzen(pool, konto, (await angebotLesen(pool, zugang, abh.moeglich)).moeglich, wahl);
    if (geaendert === undefined) {
      await abh.kontoSenden(reply, zugang, WEGE_FEHLER);
      return reply;
    }
    return reply.code(303).header('location', '/konto?wege=gespeichert').header('cache-control', 'no-store').send();
  });
}
