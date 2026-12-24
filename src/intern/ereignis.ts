/**
 * `POST /intern/ereignis` (COPI-260, E5/E6): Ein Modul-Agent löst eine Ereignisart aus, die das Manifest seines **aktiven**
 * Moduls unter `ereignisse[]` deklariert. Recht `modul_schreiben`; ein gebundenes Token (COPI-261) nur für Schlüssel seines Moduls, sonst `403`.
 *
 * Rumpf `{ "schluessel": "<modul>.<art>", "betrifft"?: "<konto-id>", "daten"?: { … } }`, Antwort `201 { "id": "<nummer>" }`.
 * Danach gilt, was für jedes Ereignis gilt (`ereignisAusloesen`): Zustellungen nach den Regeln der Instanz (Kanäle) und den
 * persönlichen Wegen der Konten, die es sehen dürfen; in der Glocke erscheinen nur `achtung` und `stoerung` (`glocke.ts`).
 *
 * **Abgelehnt mit `422` und einem festen Code, ohne dass etwas gespeichert wird:**
 *
 *   * `schluessel_kern` — `kern.*` löst nur der Kern selbst aus;
 *   * `schluessel_unbekannt` — die Art steht in keinem Manifest eines aktiven Moduls (auch: Modul deaktiviert);
 *   * `schwere_nicht_erlaubt` — Schwere `sicherheit` (das Manifest verbietet sie schon; hier noch einmal, im Zweifel zu);
 *   * `konto_unbekannt` — `betrifft` ist kein bestehendes, nicht gelöschtes Konto;
 *   * `daten_ungueltig` — mehr als 20 Felder, ein Feldname außerhalb `[a-z][a-z0-9_]{0,30}`, ein Wert, der weder Kennung, Zahl noch
 *     Wahrheitswert ist, oder ein ungültiger `titel` (Text, 1–120 Zeichen nach Entfernen des Leerraums am Rand, ohne U+0000).
 *     `titel` ist der einzige Freitext; er wird ohne den Leerraum am Rand gespeichert und überall maskiert gezeigt.
 *
 * Ein Rumpf in falscher Form (unbekanntes Feld, fehlender Schlüssel, verschachtelte Werte) ist `400 ungueltige_anfrage` mit den
 * Namen der Felder, wie überall in der Agenten-API. Fällt die Datenbank beim Speichern aus, `503`.
 *
 * **Begrenzung:** die des Routers je Zugang (300 Anfragen in der Minute, `zugang.ts`); mehr braucht es nicht, ein Agent meldet
 * Ereignisse beim Wechsel, nicht im Takt.
 */
import * as z from 'zod';
import { istKennung } from '../auth/protokoll.js';
import { datenGueltig, ereignisAusloesen, TITEL_FELD, type EreignisDaten } from '../ereignisse/ausloesen.js';
import { KERN_KENNUNG } from '../module/manifest/kern.js';
import { ereignisArten, registryLesen, type EreignisArt } from '../module/manifest/registry.js';
import { antworten } from './antwort.js';
import { fehlerhafteFelder } from './eingabe.js';
import { modulAusSchluessel } from './modul-bindung.js';
import type { InternAbhaengigkeiten, InternerRouter } from './zugang.js';

/** Größter Rumpf: 20 Felder mit Kennungen und ein Titel passen weit hinein. */
const RUMPF_HOECHSTENS = 8 * 1024;

const RUMPF = z.strictObject({
  schluessel: z.string().min(1).max(127),
  betrifft: z.string().min(1).max(200).optional(),
  daten: z.record(z.string().max(64), z.union([z.string().max(2000), z.number(), z.boolean()])).optional(),
});

export type ArtPruefung = { readonly ok: true; readonly art: EreignisArt } | { readonly ok: false; readonly fehler: 'schluessel_kern' | 'schluessel_unbekannt' | 'schwere_nicht_erlaubt' };

/** Die Ereignisart eines Moduls zum Schlüssel aus dem Katalog der aktiven Module — oder der Grund, warum es keine gibt. */
export function modulEreignisArt(schluessel: string, katalog: readonly EreignisArt[]): ArtPruefung {
  if (schluessel.startsWith(`${KERN_KENNUNG}.`)) {
    return { ok: false, fehler: 'schluessel_kern' };
  }
  const art = katalog.find((kandidat) => kandidat.schluessel === schluessel && kandidat.modul !== KERN_KENNUNG);
  if (art === undefined) {
    return { ok: false, fehler: 'schluessel_unbekannt' };
  }
  return art.schwere === 'sicherheit' ? { ok: false, fehler: 'schwere_nicht_erlaubt' } : { ok: true, art };
}

/** Die Daten mit gekürztem Titel, wenn sie gültig sind (`datenGueltig` mit Titel); sonst `undefined`. */
export function modulEreignisDaten(daten: EreignisDaten | undefined): EreignisDaten | undefined {
  const titel = daten?.[TITEL_FELD];
  const aufbereitet = typeof titel === 'string' ? { ...daten, [TITEL_FELD]: titel.trim() } : (daten ?? {});
  return datenGueltig(aufbereitet, true) ? aufbereitet : undefined;
}

async function kontoBesteht(pool: InternAbhaengigkeiten['pool'], id: string): Promise<boolean> {
  if (!istKennung(id)) {
    return false;
  }
  const ergebnis = await pool.query('SELECT 1 FROM cockpit."user" WHERE id = $1 AND geloescht_am IS NULL', [id]);
  return ergebnis.rowCount === 1;
}

export function registriereEreignisRoute(router: InternerRouter, abhaengigkeiten: InternAbhaengigkeiten): void {
  const { pool } = abhaengigkeiten;

  router.route({
    methode: 'POST',
    url: '/ereignis',
    scope: 'modul_schreiben',
    modulBezug: modulAusSchluessel,
    bodyLimit: RUMPF_HOECHSTENS,
    handler: async (request, reply) => {
      const rumpf = RUMPF.safeParse(request.body);
      if (!rumpf.success) {
        return antworten(reply, 400, 'ungueltige_anfrage', {}, { felder: fehlerhafteFelder(rumpf.error) });
      }
      const { schluessel, betrifft } = rumpf.data;
      const katalog = ereignisArten(await registryLesen(pool));
      const pruefung = modulEreignisArt(schluessel, katalog);
      if (!pruefung.ok) {
        return antworten(reply, 422, pruefung.fehler);
      }
      const daten = modulEreignisDaten(rumpf.data.daten);
      if (daten === undefined) {
        return antworten(reply, 422, 'daten_ungueltig');
      }
      if (betrifft !== undefined && !(await kontoBesteht(pool, betrifft))) {
        return antworten(reply, 422, 'konto_unbekannt');
      }
      const id = await ereignisAusloesen(
        pool,
        { schluessel: pruefung.art.schluessel as `${string}.${string}`, daten, ...(betrifft === undefined ? {} : { betrifft }) },
        katalog,
        { mail: abhaengigkeiten.mail === true, betreiberInstanz: request.server.betreiberInstanz, log: request.log },
      );
      if (id === undefined) {
        return antworten(reply, 503, 'nicht_verfuegbar');
      }
      request.log.info({ schluessel: pruefung.art.schluessel }, 'Modul-Ereignis ausgelöst');
      return reply.code(201).send({ id: String(id) });
    },
  });
}
