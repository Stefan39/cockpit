/**
 * Eigene Rollen an einem Konto (COPI-259): aus der Seite `/benutzer/:id` vergeben und entziehen.
 *
 *   * `POST /benutzer/:id/rollen/vergeben` — Formular mit `rolle` (Nummer). Nur eine Rolle, deren Rechte und Module der
 *     Handelnde selbst hat (`vergebenErlaubt`), sonst `422` ohne Änderung.
 *   * `POST /benutzer/:id/rollen/entziehen` — Formular mit `rolle`. Entziehen macht nie mächtiger und braucht keine Prüfung
 *     der Rechte der Rolle.
 *
 * **Wer an wem:** wie bei `/benutzer/:id/…` das Recht `benutzer_bearbeiten` an einem Konto mit niedrigerer Rolle
 * (`erlaubteAktionen`) und die Herkunft, dazu die frische Anmeldung; ist sie älter, geht die Bestätigung mit einem zweiten
 * Faktor direkt in der Aktion (`../frische.ts`). Ein Betreuer ist nie ein Ziel (die Datenbank sperrt es ebenfalls). Ohne das
 * Recht und ohne passendes Ziel antwortet jede Route mit der neutralen 404. Erfolg ist `303` zurück zur Seite des Kontos.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { hatRecht, ROLLE_BETREUER, type Zugang, type ZugangLesen } from '../../auth/berechtigung.js';
import { erlaubteAktionen, frischAngemeldet } from '../../auth/benutzer-bearbeiten.js';
import { kontenLesen } from '../../auth/benutzer-liste-speicher.js';
import type { KontoDaten } from '../../auth/benutzer-liste.js';
import { rollenNummer, sichtbareModulKennungen, vergebenErlaubt, wirksameRolle } from '../../auth/eigene-rollen.js';
import { eigeneRollenLesen, kontoRolleEntziehen, kontoRolleVergeben } from '../../auth/eigene-rollen-speicher.js';
import { herkunftBelegt } from '../../auth/herkunft.js';
import { registryLesen } from '../../module/manifest/registry.js';
import type { Frische } from '../frische.js';
import { navigationFuerZugang } from '../navigation.js';
import { BENUTZER_PFAD } from './benutzer.js';
import { FEHLER, KONTO_ID } from './benutzer-bearbeiten.js';
import { nichtGefunden } from './neutral.js';

export interface BenutzerRollenAbhaengigkeiten {
  readonly pool: pg.Pool;
  readonly zugangLesen: ZugangLesen;
  readonly jetzt: () => Date;
  readonly frische: Frische;
}

const UNGEEIGNET = 'Diese Rolle dürfen Sie nicht vergeben: sie enthält Rechte oder Module, die Sie selbst nicht haben, oder es gibt sie nicht (mehr). Es wurde nichts geändert.';

export function registriereBenutzerRollenRouten(app: FastifyInstance, abh: BenutzerRollenAbhaengigkeiten): void {
  const { pool, zugangLesen, jetzt, frische } = abh;

  async function hinweis(reply: FastifyReply, zugang: Zugang, status: 403 | 422, text: string, pfad: string): Promise<FastifyReply> {
    const seite = await app.render('benutzer-hinweis.eta', { titel: 'Nicht geändert', nav: navigationFuerZugang('verwaltung', zugang, BENUTZER_PFAD), text, zurueck: pfad });
    return reply.code(status).type('text/html; charset=utf-8').header('cache-control', 'no-store').send(seite);
  }

  /** Recht, Ziel und Herkunft. `undefined`: die Antwort ist gesendet. */
  async function beginnen(request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply): Promise<{ zugang: Zugang; konto: KontoDaten; pfad: string } | undefined> {
    const zugang = await zugangLesen(request);
    const { id } = request.params;
    const konto = hatRecht(zugang, 'benutzer_bearbeiten') && KONTO_ID.test(id) ? (await kontenLesen(pool, id))[0] : undefined;
    if (konto === undefined || konto.rolle === ROLLE_BETREUER || erlaubteAktionen(zugang, konto).length === 0) {
      request.log.warn('Eigene Rollen am Konto: Zugriff ohne Berechtigung abgewiesen');
      await nichtGefunden(app, reply);
      return undefined;
    }
    const pfad = `${BENUTZER_PFAD}/${konto.id}`;
    const { origin, referer, host } = request.headers;
    if (!herkunftBelegt(origin, referer, host)) {
      request.log.warn('Eigene Rollen am Konto: fremde Herkunft abgewiesen');
      await hinweis(reply, zugang, 403, FEHLER.herkunft, pfad);
      return undefined;
    }
    return { zugang, konto, pfad };
  }

  const rolleNummer = (body: { rolle?: unknown } | undefined): number | undefined => rollenNummer(body?.rolle);

  type Beginn = NonNullable<Awaited<ReturnType<typeof beginnen>>>;

  /** Vor der Bestätigung: ohne Recht, Ziel und Herkunft gibt es keine Bestätigungsseite (`../frische.ts`). */
  const kette = frische.kette(async (request, reply) => ((await beginnen(request as FastifyRequest<{ Params: { id: string } }>, reply)) === undefined ? reply : undefined));

  type Schreiben = () => Promise<unknown>;

  /** `pruefen` liefert, was zu schreiben ist, oder `undefined`, wenn es selbst schon abgewiesen hat. */
  async function ausfuehren(
    request: FastifyRequest<{ Params: { id: string }; Body: { rolle?: unknown } | undefined }>,
    reply: FastifyReply,
    pruefen: (beginn: Beginn, rolleId: number, akteur: string) => Promise<Schreiben | undefined>,
    erledigt: string,
  ): Promise<FastifyReply> {
    const beginn = await beginnen(request, reply);
    if (beginn === undefined) {
      return reply;
    }
    const rolleId = rolleNummer(request.body);
    const akteur = beginn.zugang.benutzerId;
    if (rolleId === undefined || akteur === undefined) {
      return hinweis(reply, beginn.zugang, 422, UNGEEIGNET, beginn.pfad);
    }
    const schreiben = await pruefen(beginn, rolleId, akteur);
    if (schreiben === undefined) {
      return reply;
    }
    if (!frischAngemeldet(beginn.zugang, jetzt())) {
      return frische.verlangen(request, reply, beginn.zugang, { anlass: 'Sie möchten die Rollen eines Kontos ändern.', zurueck: beginn.pfad });
    }
    await schreiben();
    return reply.code(303).header('location', `${beginn.pfad}?erledigt=${erledigt}`).header('cache-control', 'no-store').send();
  }

  app.post<{ Params: { id: string }; Body: { rolle?: unknown } | undefined }>(`${BENUTZER_PFAD}/:id/rollen/vergeben`, { preHandler: kette }, (request, reply) =>
    ausfuehren(
      request,
      reply,
      async ({ zugang, konto, pfad }, rolleId, akteur) => {
        const rolle = (await eigeneRollenLesen(pool)).find((kandidat) => kandidat.id === rolleId);
        const stand = await registryLesen(pool);
        if (rolle === undefined || !vergebenErlaubt(wirksameRolle(rolle, stand), zugang, sichtbareModulKennungen(stand, zugang))) {
          await hinweis(reply, zugang, 422, UNGEEIGNET, pfad);
          return undefined;
        }
        return () => kontoRolleVergeben(pool, konto.id, rolleId, akteur);
      },
      'rolle-vergeben',
    ),
  );

  app.post<{ Params: { id: string }; Body: { rolle?: unknown } | undefined }>(`${BENUTZER_PFAD}/:id/rollen/entziehen`, { preHandler: kette }, (request, reply) =>
    ausfuehren(
      request,
      reply,
      ({ konto }, rolleId, akteur) => Promise.resolve(() => kontoRolleEntziehen(pool, konto.id, rolleId, akteur)),
      'rolle-entzogen',
    ),
  );
}
