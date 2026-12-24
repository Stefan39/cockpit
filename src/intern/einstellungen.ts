/**
 * `GET /intern/modul/einstellungen?modul=<kennung>` (COPI-261): die Einstellungen seines Moduls für einen Agenten. Recht
 * `vorgang_lesen`, nur mit einem an dieses Modul gebundenen Token; eines ohne Bindung bekommt `403 nur_gebunden`.
 *
 * `werte` enthält, was gilt (gesetzt oder Standard des Moduls), `fehlend` die Pflichtfelder ohne Wert. Ein Secret bekommt ein Agent
 * nie (G4): es steht in keinem von beiden, auch nicht als „fehlt". Unbekanntes oder nicht aktives Modul: `404`.
 */
import * as z from 'zod';
import { istModulKennung } from '../module/block.js';
import { einstellungenLesen } from '../module/einstellungen-speicher.js';
import { fehlendePflicht, modulEinstellungenAnsicht } from '../module/einstellungen.js';
import { aktiveModule } from '../module/modul-speicher.js';
import { antworten } from './antwort.js';
import { abfrageLesen } from './eingabe.js';
import { modulAusAbfrage } from './modul-bindung.js';
import type { InternAbhaengigkeiten, InternerRouter } from './zugang.js';

const ABFRAGE = z.strictObject({ modul: z.string().refine(istModulKennung) });

export function registriereEinstellungenRoute(router: InternerRouter, abhaengigkeiten: InternAbhaengigkeiten): void {
  const { pool } = abhaengigkeiten;

  router.route({
    methode: 'GET',
    url: '/modul/einstellungen',
    scope: 'vorgang_lesen',
    modulBezug: modulAusAbfrage('modul'),
    handler: async (request, reply) => {
      if (request.internerZugang?.bindung === undefined) {
        return antworten(reply, 403, 'nur_gebunden');
      }
      const abfrage = abfrageLesen(ABFRAGE, request.query, reply);
      if (abfrage === undefined) {
        return reply;
      }
      const manifest = (await aktiveModule(pool)).find((modul) => modul.kennung === abfrage.modul)?.manifest;
      if (manifest === undefined) {
        return antworten(reply, 404, 'nicht_gefunden');
      }
      const ansicht = modulEinstellungenAnsicht(manifest, await einstellungenLesen(pool, abfrage.modul)).filter(({ feld }) => feld.typ !== 'secret');
      return {
        werte: Object.fromEntries(ansicht.flatMap(({ feld, wert }) => (wert === undefined ? [] : [[feld.kennung, wert]]))),
        fehlend: fehlendePflicht(ansicht),
      };
    },
  });
}
