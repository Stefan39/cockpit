/**
 * Verwaltung → Navigation (COPI-259, E4): die Gruppen der Seitennavigation benennen, ordnen und befüllen.
 *
 *   * `GET /verwaltung/system/navigation` — alle Gruppen mit Name, Standard offen/zu, Hoch/Runter und ihren Modulen, je
 *     Modul eine Gruppenauswahl. Die Seite zeigt **alle** Module, auch Fachmodule, die der Betreuer nicht sieht: sie nennt
 *     nur Namen und Kennungen, keine Daten.
 *   * `POST /verwaltung/system/navigation/gruppe` — Formular mit `kennung` und je nach Knopf `name` (leer: Name aus dem
 *     Manifest), `standard_offen` (`ja`/`nein`), `reihenfolge` (neue Position, 1 = oben) oder `richtung` (`hoch`/`runter`:
 *     tauscht mit dem Nachbarn).
 *   * `POST /verwaltung/system/navigation/modul` — Formular mit `modul` und `gruppe` (oder `neue_gruppe`: eine Kennung,
 *     die es noch nicht gibt, legt die Gruppe an; sie heißt dann wie ihre Kennung, bis sie umbenannt wird).
 *
 * **Wer:** Recht `erscheinungsbild_aendern` (E4), sonst die neutrale 404. **CSRF:** Herkunft Pflicht (`kontoMitHerkunft`).
 * Fehler in der Eingabe zeigen die Seite erneut mit `422` und einer Meldung; Erfolg ist `303` zurück zur Seite. Geschrieben
 * wird nur angehängt (`navGruppeSetzen`, `navModulGruppeSetzen`); wer es war, steht in der Zeile (`gesetzt_von`).
 */
import type { FastifyInstance, FastifyReply } from 'fastify';
import type pg from 'pg';
import { hatRecht, type Zugang, type ZugangLesen } from '../../auth/berechtigung.js';
import { htmlSenden } from '../../auth/antwort.js';
import { inTransaktion } from '../../datenbank/transaktion.js';
import {
  gruppenZeilenPlanen,
  kennungLesen,
  nameLesen,
  verwaltungGruppen,
  type GruppeWunsch,
  type Pruefung,
  type VerwaltungGruppe,
} from '../../module/manifest/navigation-verwaltung.js';
import { navEinstellungenLesen, navGruppeSetzen, navModulGruppeSetzen } from '../../module/manifest/navigation-speicher.js';
import { registryLesen } from '../../module/manifest/registry.js';
import { navigationFuerZugang } from '../navigation.js';
import { kontoMitHerkunft } from './konto-pruefen.js';
import { nichtGefunden } from './neutral.js';

export const NAVIGATION_VERWALTUNG_PFAD = '/verwaltung/system/navigation';

export interface VerwaltungNavigationAbhaengigkeiten {
  readonly pool: pg.Pool;
  readonly zugangLesen: ZugangLesen;
}

type Formular = Record<string, unknown> | undefined;

const kontoMitRecht = (zugang: Zugang): string | undefined => (hatRecht(zugang, 'erscheinungsbild_aendern') ? zugang.benutzerId : undefined);

function textLesen(formular: Formular, feld: string): string | undefined {
  const wert = formular?.[feld];
  return typeof wert === 'string' ? wert : undefined;
}

function positionLesen(formular: Formular, aktuell: number, anzahl: number): Pruefung<number | undefined> {
  const richtung = textLesen(formular, 'richtung');
  if (richtung !== undefined) {
    if (richtung !== 'hoch' && richtung !== 'runter') {
      return { ok: false, meldung: 'Die Richtung ist ungültig.' };
    }
    return { ok: true, wert: aktuell + (richtung === 'hoch' ? -1 : 1) };
  }
  const roh = textLesen(formular, 'reihenfolge');
  if (roh === undefined || roh.trim() === '') {
    return { ok: true, wert: undefined };
  }
  const zahl = Number(roh);
  return Number.isInteger(zahl) && zahl >= 1 && zahl <= anzahl ? { ok: true, wert: zahl } : { ok: false, meldung: `Die Position muss eine Zahl von 1 bis ${anzahl} sein.` };
}

function offenLesen(formular: Formular): Pruefung<boolean | undefined> {
  const wert = textLesen(formular, 'standard_offen');
  if (wert === undefined) {
    return { ok: true, wert: undefined };
  }
  return wert === 'ja' || wert === 'nein' ? { ok: true, wert: wert === 'ja' } : { ok: false, meldung: 'Der Standard muss „offen“ oder „zu“ sein.' };
}

function wunschLesen(formular: Formular, gruppen: readonly VerwaltungGruppe[]): Pruefung<GruppeWunsch> {
  const kennung = textLesen(formular, 'kennung') ?? '';
  const index = gruppen.findIndex((g) => g.kennung === kennung);
  if (index < 0) {
    return { ok: false, meldung: 'Diese Gruppe gibt es nicht.' };
  }
  const name = nameLesen(formular?.['name']);
  // Das Formular schickt den Namen immer mit: ein unveränderter Name legt nichts fest, damit ein Manifest-Name nicht
  // nebenbei als eigene Einstellung der Instanz festgeschrieben wird. Ein leerer Name nimmt eine eigene zurück.
  const bisher = gruppen[index]?.name;
  const nameWunsch = name.ok && name.wert === bisher ? { ok: true as const, wert: undefined } : name;
  const offen = offenLesen(formular);
  const position = positionLesen(formular, index + 1, gruppen.length);
  for (const teil of [nameWunsch, offen, position]) {
    if (!teil.ok) {
      return teil;
    }
  }
  return { ok: true, wert: { kennung, name: nameWunsch.ok ? nameWunsch.wert : undefined, standardOffen: offen.ok ? offen.wert : undefined, position: position.ok ? position.wert : undefined } };
}

export function registriereVerwaltungNavigationRouten(app: FastifyInstance, abhaengigkeiten: VerwaltungNavigationAbhaengigkeiten): void {
  const { pool, zugangLesen } = abhaengigkeiten;

  async function lesen(zugang: Zugang) {
    const [stand, einstellungen] = await Promise.all([registryLesen(pool), navEinstellungenLesen(pool)]);
    return { stand, einstellungen, gruppen: verwaltungGruppen(stand, zugang.erweiterungen ?? [], einstellungen) };
  }

  async function seiteSenden(reply: FastifyReply, zugang: Zugang, status: number, meldung?: string): Promise<FastifyReply> {
    const { gruppen } = await lesen(zugang);
    const html = await app.render('verwaltung-navigation.eta', {
      titel: 'Navigation',
      nav: navigationFuerZugang('verwaltung', zugang, NAVIGATION_VERWALTUNG_PFAD),
      gruppen,
      meldung,
    });
    await htmlSenden(reply.header('cache-control', 'no-store'), html, status);
    return reply;
  }

  const zurueck = (reply: FastifyReply): FastifyReply => reply.code(303).header('location', NAVIGATION_VERWALTUNG_PFAD).header('cache-control', 'no-store').send();

  app.get(NAVIGATION_VERWALTUNG_PFAD, async (request, reply) => {
    const zugang = await zugangLesen(request);
    if (kontoMitRecht(zugang) === undefined) {
      return nichtGefunden(app, reply);
    }
    return seiteSenden(reply, zugang, 200);
  });

  app.post<{ Body: Formular }>(`${NAVIGATION_VERWALTUNG_PFAD}/gruppe`, async (request, reply) => {
    const konto = await kontoMitHerkunft(app, request, reply, zugangLesen, kontoMitRecht, 'Navigation');
    if (konto === undefined) {
      return reply;
    }
    const zugang = await zugangLesen(request);
    const { einstellungen, gruppen } = await lesen(zugang);
    const wunsch = wunschLesen(request.body, gruppen);
    if (!wunsch.ok) {
      return seiteSenden(reply, zugang, 422, wunsch.meldung);
    }
    const zeilen = gruppenZeilenPlanen(gruppen, einstellungen, wunsch.wert);
    await inTransaktion(pool, async (client) => {
      for (const zeile of zeilen) {
        await navGruppeSetzen(client, { ...zeile, von: konto });
      }
      return true;
    });
    request.log.info({ gruppe: wunsch.wert.kennung, zeilen: zeilen.length }, 'Navigation: Gruppe geändert');
    return zurueck(reply);
  });

  app.post<{ Body: Formular }>(`${NAVIGATION_VERWALTUNG_PFAD}/modul`, async (request, reply) => {
    const konto = await kontoMitHerkunft(app, request, reply, zugangLesen, kontoMitRecht, 'Navigation');
    if (konto === undefined) {
      return reply;
    }
    const zugang = await zugangLesen(request);
    const { gruppen, einstellungen } = await lesen(zugang);
    const modul = textLesen(request.body, 'modul') ?? '';
    if (!gruppen.some((g) => g.module.some((m) => m.kennung === modul))) {
      return seiteSenden(reply, zugang, 422, 'Dieses Modul gibt es nicht.');
    }
    const neue = textLesen(request.body, 'neue_gruppe')?.trim();
    const gruppe = kennungLesen(neue !== undefined && neue !== '' ? neue : textLesen(request.body, 'gruppe'));
    if (!gruppe.ok) {
      return seiteSenden(reply, zugang, 422, gruppe.meldung);
    }
    // Eine neue Gruppe steht am Ende: alle gezeigten Positionen festschreiben, die neue bekommt n + 1.
    const neueGruppe: VerwaltungGruppe = { kennung: gruppe.wert, name: gruppe.wert, offen: true, module: [] };
    const zeilen = gruppen.some((g) => g.kennung === gruppe.wert) ? [] : gruppenZeilenPlanen([...gruppen, neueGruppe], einstellungen, { kennung: gruppe.wert });
    await inTransaktion(pool, async (client) => {
      for (const zeile of zeilen) {
        await navGruppeSetzen(client, { ...zeile, von: konto });
      }
      await navModulGruppeSetzen(client, { modul, gruppe: gruppe.wert, von: konto });
      return true;
    });
    request.log.info({ modul, gruppe: gruppe.wert }, 'Navigation: Modul verschoben');
    return zurueck(reply);
  });
}
