/**
 * Admin-Vertretung auf Zeit (COPI-259, E5), Abschnitt der Seite Verwaltung › Betrieb und Daten › Betreuung:
 *
 *   * `POST /verwaltung/betrieb/betreuung/vertretung/erteilen` — Person und letzter Tag (höchstens 30 Tage voraus).
 *   * `POST /verwaltung/betrieb/betreuung/vertretung/:id/beenden` — vorzeitiges Ende.
 *
 * Beides verlangt `betreuer_zugriff_freigeben`: den Betriebs-Admin, auf der Betreiber-Instanz den Hauptbetreuer (M5). Wer gerade vertritt,
 * hat dieses Recht nicht (`VERTRETUNG_RECHTE`) und erreicht die Routen nicht; die Prüfung auf `vertretungBis` ist die zweite Sicherung.
 * Erteilen verlangt dazu eine frische Anmeldung (COPI-277); ist sie älter, geht die Bestätigung mit einem zweiten Faktor direkt in
 * der Aktion (`../frische.ts`). Beenden nimmt nur Rechte weg und braucht sie nicht.
 * Erteilen und Beenden melden sich per Sicherheitsmail bei der Person und allen Betriebs-Admins. Antwort: 303 auf die Seite.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { vertretungBeenden, vertretungErteilen, vertretungenAktivLesen, vertretungHindernis } from '../../auth/admin-vertretung.js';
import { hatRecht, type ZugangLesen } from '../../auth/berechtigung.js';
import { frischAngemeldet } from '../../auth/benutzer-bearbeiten.js';
import { tagesendeLesen } from '../../auth/betreuer-personen-ansicht.js';
import type { Mailversand } from '../../mail/versand.js';
import { vertretungMelden } from '../../ereignisse/vertretung-melden.js';
import type { Frische } from '../frische.js';
import { BETREUUNG_PFAD } from './einstellungen.js';
import { text } from './formular.js';
import { kontoMitHerkunft } from './konto-pruefen.js';

export const VERTRETUNG_PFAD = `${BETREUUNG_PFAD}/vertretung`;

export interface AdminVertretungAbhaengigkeiten {
  readonly pool: pg.Pool;
  readonly zugangLesen: ZugangLesen;
  readonly jetzt: () => Date;
  readonly frische: Frische;
  /** Ohne Mailversand (kein SMTP) geschieht alles außer den Mails. */
  readonly versand?: Mailversand;
}

function zuruecksenden(reply: FastifyReply, ergebnis: string): FastifyReply {
  return reply.code(303).header('location', `${BETREUUNG_PFAD}?vertretung=${ergebnis}#vertretung-titel`).header('cache-control', 'no-store').send();
}

export function registriereAdminVertretungRouten(app: FastifyInstance, abh: AdminVertretungAbhaengigkeiten): void {
  const { pool, zugangLesen, jetzt, frische, versand } = abh;

  /** Wer eine Vertretung erteilen oder beenden darf: das Recht, und selbst nicht in einer Vertretung. */
  const handelnder = (request: FastifyRequest, reply: FastifyReply): Promise<string | undefined> =>
    kontoMitHerkunft(app, request, reply, zugangLesen, (zugang) => (hatRecht(zugang, 'betreuer_zugriff_freigeben') && zugang.vertretungBis === undefined ? zugang.benutzerId : undefined), 'Vertretung');

  /** Die Person und alle Betriebs-Admins erfahren es (Ereignis `kern.admin-vertretung`); ein Fehler macht die Handlung nicht rückgängig. */
  const melden = (request: FastifyRequest, aktion: 'erteilt' | 'beendet', vertretung: { readonly an: string; readonly bis: Date }): Promise<void> =>
    vertretungMelden({ pool, versand, jetzt: jetzt(), log: request.log, betreiberInstanz: request.server.betreiberInstanz }, aktion, vertretung);

  const erteilenKette = frische.kette(async (request, reply) => ((await handelnder(request, reply)) === undefined ? reply : undefined));

  app.post<{ Body: { an?: unknown; bis?: unknown } | undefined }>(`${VERTRETUNG_PFAD}/erteilen`, { preHandler: erteilenKette }, async (request, reply) => {
    const benutzerId = await handelnder(request, reply);
    if (benutzerId === undefined) {
      return reply;
    }
    const an = text(request.body?.an);
    const bis = tagesendeLesen(text(request.body?.bis));
    if (an === '' || bis === undefined) {
      return zuruecksenden(reply, 'eingabe');
    }
    const eingabe = { an, bis, von: benutzerId };
    const hindernis = await vertretungHindernis(pool, eingabe, jetzt());
    if (hindernis !== undefined) {
      return zuruecksenden(reply, hindernis);
    }
    const zugang = await zugangLesen(request);
    if (!frischAngemeldet(zugang, jetzt())) {
      return frische.verlangen(request, reply, zugang, { anlass: 'Sie möchten eine Vertretung einsetzen.', zurueck: BETREUUNG_PFAD });
    }
    const ergebnis = await vertretungErteilen(pool, eingabe, jetzt());
    if (ergebnis === 'erteilt') {
      await melden(request, 'erteilt', { an, bis });
    }
    return zuruecksenden(reply, ergebnis);
  });

  app.post<{ Params: { id: string } }>(`${VERTRETUNG_PFAD}/:id/beenden`, async (request, reply) => {
    const benutzerId = await handelnder(request, reply);
    if (benutzerId === undefined) {
      return reply;
    }
    const id = Number(request.params.id);
    const laufend = (await vertretungenAktivLesen(pool, jetzt())).find((vertretung) => vertretung.id === id);
    if (laufend === undefined || !(await vertretungBeenden(pool, { id, von: benutzerId }))) {
      return zuruecksenden(reply, 'unbekannt');
    }
    await melden(request, 'beendet', laufend);
    return zuruecksenden(reply, 'beendet');
  });
}
