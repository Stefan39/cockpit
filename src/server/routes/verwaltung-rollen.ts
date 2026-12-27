/**
 * Verwaltung › System › Rollen (COPI-259, E1–E3): eigene Rollen als Rechte-Bündel anlegen, ändern und löschen.
 *
 *   * `GET  /verwaltung/system/rollen` — die Rollen der Instanz mit Zahl der Rechte und Module.
 *   * `GET  /verwaltung/system/rollen/neu` und `/:id` — das Formular: Name, Kernrechte als Kontrollkästchen, je Modul „sehen"
 *     und seine Modulrechte.
 *   * `POST /verwaltung/system/rollen/neu` und `/:id` — legt an bzw. hängt einen neuen Stand an.
 *   * `GET  /verwaltung/system/rollen/:id/loeschen` — die Rückfrage mit der Zahl der betroffenen Personen.
 *   * `POST /verwaltung/system/rollen/:id/loeschen` — markiert die Rolle als gelöscht; ihre Vergaben zählen dann nicht mehr.
 *
 * **Wer:** Recht `rollen_verwalten`, sonst die neutrale 404; Herkunft Pflicht (`kontoMitHerkunft`). **Keine Ausweitung:** ein
 * Bündel enthält nur Kernrechte, die der Handelnde selbst hat, und Module samt Modulrechten, die er sehen darf
 * (`buendelPruefen`). Verletzt es das (auch mit einem manipulierten Formular, auch `rohbefunde_sehen`), zeigt die Seite
 * `422` und es entsteht keine Zeile. Eine Rolle mit Rechten, die der Handelnde nicht hat, kann er weder ändern noch löschen.
 * Erfolg ist `303` zur Liste. Wer es war, steht in der Zeile und im Protokoll.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { hatRecht, type Zugang, type ZugangLesen } from '../../auth/berechtigung.js';
import { htmlSenden } from '../../auth/antwort.js';
import {
  buendelPruefen,
  RECHTE_NAMEN,
  rechteKatalog,
  ROLLEN_NAME_HOECHSTENS,
  rollenNummer,
  sichtbareModulKennungen,
  type BuendelFehler,
  type EigeneRolle,
  type RechteKatalog,
  wirksameRolle,
} from '../../auth/eigene-rollen.js';
import { eigeneRolleAnlegen, eigeneRolleLoeschen, eigeneRolleSpeichern, eigeneRollenLesen, rollenTraegerZaehlen } from '../../auth/eigene-rollen-speicher.js';
import { vorschauGrundrollen } from '../../auth/vorschau.js';
import { registryLesen, type RegistryStand } from '../../module/manifest/registry.js';
import { navigationFuerZugang } from '../navigation.js';
import { kontoMitHerkunft } from './konto-pruefen.js';
import { nichtGefunden } from './neutral.js';
import { textListe } from './formular.js';
import { rueckfrageSenden } from './rueckfrage.js';

export const ROLLEN_PFAD = '/verwaltung/system/rollen';

export interface VerwaltungRollenAbhaengigkeiten {
  readonly pool: pg.Pool;
  readonly zugangLesen: ZugangLesen;
}

type Formular = Record<string, unknown> | undefined;

/** Mehr Kontrollkästchen gibt es nicht; ein größeres Formular ist manipuliert. */
const EINTRAEGE_HOECHSTENS = 500;

const MELDUNGEN: Readonly<Record<BuendelFehler | 'name' | 'viel' | 'nicht-aenderbar', string>> = {
  'recht-fehlt': 'Die Rolle enthält ein Recht, das Sie selbst nicht haben. Es wurde nichts gespeichert.',
  'nicht-buendelbar': 'Dieses Recht lässt sich nicht in eine Rolle bündeln. Es wurde nichts gespeichert.',
  unbekannt: 'Die Rolle nennt ein Recht oder ein Modul, das es nicht gibt oder das Sie nicht sehen dürfen. Es wurde nichts gespeichert.',
  name: `Bitte einen Namen mit 1 bis ${ROLLEN_NAME_HOECHSTENS} Zeichen angeben.`,
  viel: 'Das Formular enthält zu viele Einträge. Es wurde nichts gespeichert.',
  'nicht-aenderbar': 'Diese Rolle enthält Rechte oder Module, die Sie selbst nicht haben. Sie können sie weder ändern noch löschen.',
};

/** Was die Rückfrage zum Löschen über die Folge sagt. */
function loeschFolge(personen: number): string {
  if (personen === 0) {
    return 'Die Rolle ist niemandem zugewiesen.';
  }
  return personen === 1
    ? '1 Person verliert damit die Rechte aus dieser Rolle. Ihr Zugang bleibt.'
    : `${String(personen)} Personen verlieren damit die Rechte aus dieser Rolle. Ihre Zugänge bleiben.`;
}

const kontoMitRecht = (zugang: Zugang): string | undefined => (hatRecht(zugang, 'rollen_verwalten') ? zugang.benutzerId : undefined);

const listeLesen = (formular: Formular, feld: string): string[] | undefined => textListe(formular, feld);

interface Eingabe {
  readonly name: string;
  readonly rechte: string[];
  readonly module: string[];
}

function eingabeLesen(formular: Formular): Eingabe | 'name' | 'viel' {
  const name = typeof formular?.['name'] === 'string' ? formular['name'].trim() : '';
  const rechte = listeLesen(formular, 'recht');
  const module = listeLesen(formular, 'modul');
  if (name === '' || [...name].length > ROLLEN_NAME_HOECHSTENS) {
    return 'name';
  }
  if (rechte === undefined || module === undefined || rechte.length + module.length > EINTRAEGE_HOECHSTENS) {
    return 'viel';
  }
  return { name, rechte, module };
}

/** Die Kontrollkästchen: nur, was der Handelnde bündeln darf; `gewaehlt` aus der Rolle bzw. dem abgewiesenen Formular. */
function formularAnsicht(katalog: RechteKatalog, zugang: Zugang, gewaehlt: ReadonlySet<string>, gewaehlteModule: ReadonlySet<string>) {
  return {
    kern: katalog.kern.filter((recht) => hatRecht(zugang, recht)).map((recht) => ({ wert: recht, name: RECHTE_NAMEN[recht], gewaehlt: gewaehlt.has(recht) })),
    module: katalog.module.map((modul) => ({
      kennung: modul.kennung,
      name: modul.name,
      gewaehlt: gewaehlteModule.has(modul.kennung),
      rechte: modul.rechte.map((recht) => ({ wert: recht.schluessel, name: recht.name, gewaehlt: gewaehlt.has(recht.schluessel) })),
    })),
  };
}

/** Der Katalog dieses Zugangs: nur Module, die er sehen darf. */
function katalogFuer(stand: RegistryStand, zugang: Zugang): RechteKatalog {
  const sichtbar = sichtbareModulKennungen(stand, zugang);
  return rechteKatalog({ ...stand, module: stand.module.filter((modul) => sichtbar.has(modul.kennung)) });
}

export function registriereVerwaltungRollenRouten(app: FastifyInstance, abh: VerwaltungRollenAbhaengigkeiten): void {
  const { pool, zugangLesen } = abh;

  const nav = (zugang: Zugang) => navigationFuerZugang('verwaltung', zugang, ROLLEN_PFAD);

  const zurListe = (reply: FastifyReply): FastifyReply => reply.code(303).header('location', ROLLEN_PFAD).header('cache-control', 'no-store').send();

  async function listeSenden(reply: FastifyReply, zugang: Zugang): Promise<FastifyReply> {
    const rollen = await eigeneRollenLesen(pool);
    const html = await app.render('verwaltung-system-rollen.eta', {
      titel: 'Rollen',
      nav: nav(zugang),
      rollen: rollen.map((rolle) => ({ id: rolle.id, name: rolle.name, rechte: rolle.rechte.length, module: rolle.module.length })),
      grundrollen: vorschauGrundrollen(zugang),
    });
    await htmlSenden(reply.header('cache-control', 'no-store'), html, 200);
    return reply;
  }

  /** Das Formular: leer, mit einer Rolle oder mit den Werten eines abgewiesenen Formulars. `aenderbar`: der Handelnde darf es speichern. */
  async function formularSenden(
    reply: FastifyReply,
    zugang: Zugang,
    rolle: { readonly id: number | undefined; readonly name: string; readonly rechte: readonly string[]; readonly module: readonly string[] },
    status = 200,
    meldung?: string,
  ): Promise<FastifyReply> {
    const stand = await registryLesen(pool);
    const katalog = katalogFuer(stand, zugang);
    const aenderbar = buendelPruefen(wirksameRolle(rolle, stand), zugang, katalog).ok;
    const html = await app.render('verwaltung-system-rolle.eta', {
      titel: rolle.id === undefined ? 'Neue Rolle' : 'Rolle bearbeiten',
      nav: nav(zugang),
      pfad: rolle.id === undefined ? `${ROLLEN_PFAD}/neu` : `${ROLLEN_PFAD}/${rolle.id}`,
      rolle: { id: rolle.id, name: rolle.name },
      aenderbar,
      meldung: meldung ?? (aenderbar ? undefined : MELDUNGEN['nicht-aenderbar']),
      ...formularAnsicht(katalog, zugang, new Set(rolle.rechte), new Set(rolle.module)),
    });
    await htmlSenden(reply.header('cache-control', 'no-store'), html, status);
    return reply;
  }

  async function rolleLesen(id: string): Promise<EigeneRolle | undefined> {
    const nummer = rollenNummer(id);
    return nummer === undefined ? undefined : (await eigeneRollenLesen(pool)).find((rolle) => rolle.id === nummer);
  }

  app.get(ROLLEN_PFAD, async (request, reply) => {
    const zugang = await zugangLesen(request);
    return kontoMitRecht(zugang) === undefined ? nichtGefunden(app, reply) : listeSenden(reply, zugang);
  });

  app.get(`${ROLLEN_PFAD}/neu`, async (request, reply) => {
    const zugang = await zugangLesen(request);
    return kontoMitRecht(zugang) === undefined ? nichtGefunden(app, reply) : formularSenden(reply, zugang, { id: undefined, name: '', rechte: [], module: [] });
  });

  app.get<{ Params: { id: string } }>(`${ROLLEN_PFAD}/:id`, async (request, reply) => {
    const zugang = await zugangLesen(request);
    const rolle = kontoMitRecht(zugang) === undefined ? undefined : await rolleLesen(request.params.id);
    return rolle === undefined ? nichtGefunden(app, reply) : formularSenden(reply, zugang, rolle);
  });

  /** Anlegen (`id` fehlt) und Ändern teilen die Prüfung; die Datenbank wird erst nach `buendelPruefen` berührt. */
  async function speichern(request: FastifyRequest<{ Body: Formular }>, reply: FastifyReply, konto: string, vorhandene: EigeneRolle | undefined): Promise<FastifyReply> {
    const zugang = await zugangLesen(request);
    const eingabe = eingabeLesen(request.body);
    const vorlage = { id: vorhandene?.id, name: typeof request.body?.['name'] === 'string' ? request.body['name'] : '', rechte: listeLesen(request.body, 'recht') ?? [], module: listeLesen(request.body, 'modul') ?? [] };
    if (typeof eingabe === 'string') {
      return formularSenden(reply, zugang, vorlage, 422, MELDUNGEN[eingabe]);
    }
    const stand = await registryLesen(pool);
    const katalog = katalogFuer(stand, zugang);
    // Eine bestehende Rolle mit fremden Rechten darf der Handelnde auch dann nicht überschreiben, wenn sein Formular sauber ist.
    const bisher = vorhandene === undefined ? { ok: true as const } : buendelPruefen(wirksameRolle(vorhandene, stand), zugang, katalog);
    const pruefung = bisher.ok ? buendelPruefen(eingabe, zugang, katalog) : { ok: false as const, grund: 'nicht-aenderbar' as const };
    if (!pruefung.ok) {
      return formularSenden(reply, zugang, vorlage, 422, MELDUNGEN[pruefung.grund]);
    }
    const daten = { ...eingabe, von: konto };
    if (vorhandene === undefined) {
      await eigeneRolleAnlegen(pool, daten);
    } else if (!(await eigeneRolleSpeichern(pool, vorhandene.id, daten))) {
      await nichtGefunden(app, reply);
      return reply;
    }
    request.log.info(`Rollen: eigene Rolle ${vorhandene === undefined ? 'angelegt' : 'geändert'}`);
    return zurListe(reply);
  }

  app.post<{ Body: Formular }>(`${ROLLEN_PFAD}/neu`, async (request, reply) => {
    const konto = await kontoMitHerkunft(app, request, reply, zugangLesen, kontoMitRecht, 'Rollen');
    return konto === undefined ? reply : speichern(request, reply, konto, undefined);
  });

  app.post<{ Params: { id: string }; Body: Formular }>(`${ROLLEN_PFAD}/:id`, async (request, reply) => {
    const konto = await kontoMitHerkunft(app, request, reply, zugangLesen, kontoMitRecht, 'Rollen');
    if (konto === undefined) {
      return reply;
    }
    const rolle = await rolleLesen(request.params.id);
    return rolle === undefined ? nichtGefunden(app, reply) : speichern(request, reply, konto, rolle);
  });

  /** Darf der Handelnde diese Rolle löschen? Wer Rechte daraus nicht selbst hat, nicht. */
  async function loeschbar(rolle: EigeneRolle, zugang: Zugang): Promise<boolean> {
    const stand = await registryLesen(pool);
    return buendelPruefen(wirksameRolle(rolle, stand), zugang, katalogFuer(stand, zugang)).ok;
  }

  app.get<{ Params: { id: string } }>(`${ROLLEN_PFAD}/:id/loeschen`, async (request, reply) => {
    const zugang = await zugangLesen(request);
    const rolle = kontoMitRecht(zugang) === undefined ? undefined : await rolleLesen(request.params.id);
    if (rolle === undefined) {
      return nichtGefunden(app, reply);
    }
    if (!(await loeschbar(rolle, zugang))) {
      return formularSenden(reply, zugang, rolle, 422, MELDUNGEN['nicht-aenderbar']);
    }
    return rueckfrageSenden(app, reply, {
      titel: 'Rolle löschen',
      nav: nav(zugang),
      zurueck: { href: `${ROLLEN_PFAD}/${String(rolle.id)}`, ziel: 'Rolle bearbeiten' },
      frage: `Rolle „${rolle.name}“ löschen?`,
      saetze: [loeschFolge(await rollenTraegerZaehlen(pool, rolle.id))],
      aktion: `${ROLLEN_PFAD}/${String(rolle.id)}/loeschen`,
      knopf: 'Rolle löschen',
    });
  });

  app.post<{ Params: { id: string } }>(`${ROLLEN_PFAD}/:id/loeschen`, async (request, reply) => {
    const konto = await kontoMitHerkunft(app, request, reply, zugangLesen, kontoMitRecht, 'Rollen');
    if (konto === undefined) {
      return reply;
    }
    const zugang = await zugangLesen(request);
    const rolle = await rolleLesen(request.params.id);
    if (rolle === undefined) {
      return nichtGefunden(app, reply);
    }
    if (!(await loeschbar(rolle, zugang))) {
      return formularSenden(reply, zugang, rolle, 422, MELDUNGEN['nicht-aenderbar']);
    }
    await eigeneRolleLoeschen(pool, rolle.id, konto);
    request.log.info('Rollen: eigene Rolle gelöscht');
    return zurListe(reply);
  });
}
