/**
 * „Zurückziehen“ an einer offenen Einladung (COPI-279, K4), dieselbe Route für die Seiten Benutzer, Betriebs-Admins und
 * Betreuer-Personen. Ohne Bestätigung und ohne Rückfrage: es nimmt nur Zugang weg.
 *
 *   * Ohne Recht für die Seite die neutrale 404, aus fremder Herkunft 403 (`kontoMitHerkunft`).
 *   * Eine Einladung, die dieser Zugang von hier aus nicht zurückziehen darf, antwortet wie eine unbekannte oder
 *     unbrauchbare Nummer: „nicht mehr offen“. Es wird nicht verraten, dass es sie gibt.
 *   * Danach 303 auf die Seite; der Hinweis reist als fester Schlüssel, nie mit Adresse oder freiem Text.
 */
import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import type { Zugang, ZugangLesen } from '../../auth/berechtigung.js';
import { festerHinweis, type Hinweis } from '../../auth/betreuer-personen-ansicht.js';
import { zurueckziehenPfad } from '../../auth/benutzer-liste.js';
import { einladungZurueckziehen, type EinladungsRolle } from '../../auth/einladung-speicher.js';
import { kontoMitHerkunft } from './konto-pruefen.js';

const NUMMER = /^[1-9]\d{0,14}$/;

const HINWEISE: Readonly<Record<string, Hinweis>> = {
  zurueckgezogen: { art: 'ok', text: 'Die Einladung ist zurückgezogen.' },
  'nicht-offen': { art: 'fehler', text: 'Diese Einladung ist nicht mehr offen.' },
};

/** Der Hinweis zum Abfragewert `zurueckziehen` der Seite. */
export const zurueckziehenHinweis = (wert: unknown): Hinweis | undefined => festerHinweis(HINWEISE, wert);

export interface ZurueckziehenSeite {
  readonly seite: string;
  /** Steht im Log, wenn die Herkunft fehlt. */
  readonly bereich: string;
  /** Die Rollen, deren Einladungen dieser Zugang von hier aus zurückzieht; `undefined`: die Seite gibt es für ihn nicht. */
  readonly rollen: (zugang: Zugang) => readonly EinladungsRolle[] | undefined;
}

export function registriereEinladungZurueckziehen(
  app: FastifyInstance,
  { pool, zugangLesen }: { readonly pool: pg.Pool; readonly zugangLesen: ZugangLesen },
  { seite, bereich, rollen }: ZurueckziehenSeite,
): void {
  app.post<{ Params: { nummer: string } }>(zurueckziehenPfad(seite, ':nummer'), async (request, reply) => {
    let erlaubt: readonly EinladungsRolle[] = [];
    const akteur = await kontoMitHerkunft(
      app,
      request,
      reply,
      zugangLesen,
      (zugang) => {
        const gefunden = rollen(zugang);
        erlaubt = gefunden ?? [];
        return gefunden === undefined ? undefined : zugang.benutzerId;
      },
      bereich,
    );
    if (akteur === undefined) {
      return reply;
    }
    const { nummer } = request.params;
    const ergebnis = NUMMER.test(nummer) ? await einladungZurueckziehen(pool, Number(nummer), akteur, erlaubt) : 'nicht-offen';
    request.log.info({ ergebnis }, `${bereich}: Einladung zurückziehen`);
    return reply.code(303).header('location', `${seite}?zurueckziehen=${ergebnis}#einladungen-titel`).header('cache-control', 'no-store').send();
  });
}
