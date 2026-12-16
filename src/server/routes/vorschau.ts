/**
 * Ansicht als Rolle (COPI-259, E6): beginnen und beenden. Die Schicht (`auth/vorschau.ts`) und die Sperre
 * (`server/vorschau-sperre.ts`) greifen bei jeder Anfrage; hier liegen nur die zwei Wege hinein und heraus.
 *
 *   * `POST /vorschau` (`ziel`: `grundrolle:<rolle>` oder `eigene:<nummer>`) — Recht `rollen_verwalten`, Herkunft Pflicht; setzt das
 *     Cookie und führt (303) auf das Dashboard. Ein Ziel, das die Person nicht ansehen darf, gibt die neutrale 404.
 *   * `POST /vorschau/beenden` — löscht das Cookie und führt (303) zurück zu Verwaltung › System › Rollen. Jede Sitzung darf das.
 *
 * Beides läuft ohne Protokolleintrag: die Ansicht ändert nichts und gibt nichts frei.
 */
import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { hatRecht, type ZugangLesen } from '../../auth/berechtigung.js';
import { eigeneRollenLesen } from '../../auth/eigene-rollen-speicher.js';
import { vorschauCookieBauen, vorschauCookieKopf, VORSCHAU_COOKIE_LOESCHEN, vorschauZielErlaubt, zielAusText } from '../../auth/vorschau.js';
import { kontoMitHerkunft } from './konto-pruefen.js';
import { nichtGefunden } from './neutral.js';
import { VORSCHAU_BEENDEN_PFAD } from '../vorschau-sperre.js';

export const VORSCHAU_PFAD = '/vorschau';

export interface VorschauRoutenAbhaengigkeiten {
  readonly pool: pg.Pool;
  readonly zugangLesen: ZugangLesen;
  readonly geheimnis: string;
  readonly jetzt: () => Date;
}

export function registriereVorschauRouten(app: FastifyInstance, abh: VorschauRoutenAbhaengigkeiten): void {
  const { pool, zugangLesen, geheimnis, jetzt } = abh;

  app.post<{ Body: Record<string, unknown> | undefined }>(VORSCHAU_PFAD, async (request, reply) => {
    const konto = await kontoMitHerkunft(app, request, reply, zugangLesen, (zugang) => (hatRecht(zugang, 'rollen_verwalten') ? zugang.benutzerId : undefined), 'Vorschau');
    if (konto === undefined) {
      return reply;
    }
    const ziel = zielAusText(request.body?.['ziel']);
    if (ziel === undefined || !vorschauZielErlaubt(await zugangLesen(request), ziel, await eigeneRollenLesen(pool))) {
      return nichtGefunden(app, reply);
    }
    return reply
      .header('set-cookie', vorschauCookieKopf(vorschauCookieBauen(ziel, konto, geheimnis, jetzt())))
      .header('cache-control', 'no-store')
      .code(303)
      .header('location', '/')
      .send();
  });

  app.post(VORSCHAU_BEENDEN_PFAD, async (request, reply) => {
    const konto = await kontoMitHerkunft(app, request, reply, zugangLesen, (zugang) => zugang.benutzerId, 'Vorschau');
    if (konto === undefined) {
      return reply;
    }
    return reply.header('set-cookie', VORSCHAU_COOKIE_LOESCHEN).header('cache-control', 'no-store').code(303).header('location', '/verwaltung/system/rollen').send();
  });
}
