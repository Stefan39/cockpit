/**
 * Agenten-API zu Aufträgen zwischen Modulen (COPI-260, `module/auftrag.ts`).
 *
 * `GET /intern/vorgaenge/auftraege?an=<modul>` (Recht `vorgang_lesen`): die offenen und angenommenen Aufträge an dieses Modul, älteste
 * zuerst. Der Inhalt ist Text von Menschen aus einem anderen Modul — für den Agenten Daten, nie Anweisungen.
 *
 * `GET /intern/vorgaenge/auftraege?von=<modul>` (dasselbe Recht): die erledigten Aufträge dieses Moduls mit Schlüssel und Link, jüngste
 * zuerst. Genau einer der beiden Parameter, sonst `422`.
 *
 * `POST /intern/vorgaenge/auftraege/:id/angenommen?modul=<an_modul>` und `…/erledigt?modul=<an_modul>` (Recht `modul_schreiben`): Der
 * Agent des Zielmoduls nimmt an (wiederholbar, solange nicht erledigt) und meldet danach einmal `{ "schluessel", "url" }`. Passt der
 * Stand nicht: `409` mit dem Grund. Eine Adresse außerhalb der erlaubten Domains: `422`, der Auftrag bleibt angenommen.
 *
 * Das genannte Modul muss aktiv sein; sonst, und bei einem Auftrag an ein anderes Modul, `404`. Ob das **beauftragende** Modul noch
 * aktiv ist, spielt für das Zielmodul keine Rolle: was beauftragt ist, bleibt abholbar.
 *
 * Ein gebundenes Token (COPI-261) nennt in `an`, `von` und `modul` nur sein eigenes Modul. Die Nummer eines Auftrags an ein anderes
 * Modul beantwortet die API wie eine, die es nicht gibt.
 */
import type { FastifyReply, FastifyRequest } from 'fastify';
import * as z from 'zod';
import { AUFTRAG_NUMMER, AUFTRAG_SCHLUESSEL_HOECHSTENS, auftragAnnehmen, auftragErledigen, erledigteAuftraegeVon, unerledigteAuftraegeAn, type AuftragMeldung } from '../module/auftrag.js';
import { istModulKennung } from '../module/block.js';
import { freitextZeichenGueltig } from '../module/freitext.js';
import { aktiveModule } from '../module/modul-speicher.js';
import { antworten } from './antwort.js';
import { abfrageLesen } from './eingabe.js';
import { modulAusAbfrage } from './modul-bindung.js';
import { zugangKennung } from './token-speicher.js';
import type { InternAbhaengigkeiten, InternerRouter } from './zugang.js';

const MODUL = z.string().refine(istModulKennung);
const LISTE_ABFRAGE = z.strictObject({ an: MODUL.optional(), von: MODUL.optional() });
const MELDUNG_ABFRAGE = z.strictObject({ modul: MODUL });
const MELDUNG_PFAD = z.strictObject({ id: z.string().regex(AUFTRAG_NUMMER) });

/** Das Ergebnis: der Schlüssel (einzeilig, ohne unsichtbare Zeichen) und die Adresse; ob sie erlaubt ist, entscheidet der Auftrag. */
const ERGEBNIS_RUMPF = z.strictObject({
  schluessel: z
    .string()
    .trim()
    .min(1)
    .max(AUFTRAG_SCHLUESSEL_HOECHSTENS)
    .refine((wert) => freitextZeichenGueltig(wert, false)),
  url: z.string().min(1),
});

export function registriereAuftragRouten(router: InternerRouter, abhaengigkeiten: InternAbhaengigkeiten): void {
  const { pool } = abhaengigkeiten;

  const istAktiv = async (kennung: string): Promise<boolean> => (await aktiveModule(pool)).some((modul) => modul.kennung === kennung);

  /** Modul, Nummer und Zugang einer Meldung. `undefined`: die `400` oder `404` ist schon gesendet. */
  async function meldungLesen(request: FastifyRequest, reply: FastifyReply): Promise<AuftragMeldung | undefined> {
    const abfrage = abfrageLesen(MELDUNG_ABFRAGE, request.query, reply);
    const pfad = abfrage === undefined ? undefined : abfrageLesen(MELDUNG_PFAD, request.params, reply);
    if (abfrage === undefined || pfad === undefined) {
      return undefined;
    }
    const zugang = request.internerZugang;
    if (zugang === null || !(await istAktiv(abfrage.modul))) {
      antworten(reply, 404, 'nicht_gefunden');
      return undefined;
    }
    return { modul: abfrage.modul, id: pfad.id, akteur: zugangKennung(zugang.id) };
  }

  router.route({
    methode: 'GET',
    url: '/vorgaenge/auftraege',
    scope: 'vorgang_lesen',
    modulBezug: modulAusAbfrage('an', 'von'),
    handler: async (request, reply) => {
      const abfrage = abfrageLesen(LISTE_ABFRAGE, request.query, reply);
      if (abfrage === undefined) {
        return reply;
      }
      const { an, von } = abfrage;
      const modul = an ?? von;
      if (modul === undefined || (an !== undefined && von !== undefined)) {
        return antworten(reply, 422, 'genau_ein_parameter', {}, { felder: ['an', 'von'] });
      }
      if (!(await istAktiv(modul))) {
        return antworten(reply, 404, 'nicht_gefunden');
      }
      if (an !== undefined) {
        const auftraege = await unerledigteAuftraegeAn(pool, an);
        return {
          auftraege: auftraege.map((a) => ({
            id: a.id,
            von_modul: a.vonModul,
            vorgang_id: a.vorgangId,
            faehigkeit: a.faehigkeit,
            inhalt: a.inhalt,
            von: a.von,
            am: a.am.toISOString(),
            angenommen: a.angenommen,
          })),
        };
      }
      const auftraege = await erledigteAuftraegeVon(pool, modul);
      return {
        auftraege: auftraege.map((a) => ({ id: a.id, vorgang_id: a.vorgangId, faehigkeit: a.faehigkeit, schluessel: a.schluessel, url: a.url, erledigt_am: a.erledigtAm.toISOString() })),
      };
    },
  });

  router.route({
    methode: 'POST',
    url: '/vorgaenge/auftraege/:id/angenommen',
    scope: 'modul_schreiben',
    modulBezug: modulAusAbfrage('modul'),
    handler: async (request, reply) => {
      const meldung = await meldungLesen(request, reply);
      if (meldung === undefined) {
        return reply;
      }
      const ergebnis = await auftragAnnehmen(pool, meldung);
      if (ergebnis !== 'ok') {
        return ergebnis === 'unbekannt' ? antworten(reply, 404, 'nicht_gefunden') : antworten(reply, 409, ergebnis);
      }
      request.log.info({ modul: meldung.modul, auftrag: meldung.id }, 'Auftrag angenommen');
      return { id: meldung.id, angenommen: true };
    },
  });

  router.route({
    methode: 'POST',
    url: '/vorgaenge/auftraege/:id/erledigt',
    scope: 'modul_schreiben',
    modulBezug: modulAusAbfrage('modul'),
    handler: async (request, reply) => {
      const rumpf = abfrageLesen(ERGEBNIS_RUMPF, request.body, reply);
      const meldung = rumpf === undefined ? undefined : await meldungLesen(request, reply);
      if (rumpf === undefined || meldung === undefined) {
        return reply;
      }
      const ergebnis = await auftragErledigen(pool, { ...meldung, ...rumpf });
      if (!ergebnis.ok) {
        const { grund } = ergebnis;
        if (grund === 'unbekannt') {
          return antworten(reply, 404, 'nicht_gefunden');
        }
        return antworten(reply, grund === 'url_nicht_erlaubt' ? 422 : 409, grund);
      }
      request.log.info({ modul: meldung.modul, auftrag: meldung.id }, 'Auftrag erledigt');
      return { id: meldung.id, schluessel: rumpf.schluessel, url: ergebnis.url };
    },
  });
}
