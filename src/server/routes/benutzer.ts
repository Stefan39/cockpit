import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { einladbareRollen, hatRecht, type Zugang, type ZugangLesen } from '../../auth/berechtigung.js';
import { einladenStand, ohneEinladungsMailSatz } from '../../auth/betriebs-admin-einladung.js';
import { erlaubteAktionen } from '../../auth/benutzer-bearbeiten.js';
import { benutzerListe } from '../../auth/benutzer-liste.js';
import { benutzerDatenLesen } from '../../auth/benutzer-liste-speicher.js';
import { navigationFuerZugang } from '../navigation.js';
import { registriereEinladungZurueckziehen, zurueckziehenHinweis } from './einladung-zurueckziehen.js';
import type { EinladungsRolle } from '../../auth/einladung-speicher.js';
import { nichtGefunden } from './neutral.js';

export const BENUTZER_PFAD = '/benutzer';

export interface BenutzerSeiteAbhaengigkeiten {
  /** Ohne Datenbank zeigt die Seite leere Listen (Tests und Entwicklung ohne Datenbank). */
  readonly pool?: pg.Pool;
  /** Ohne Zugangsleser (keine Anmeldung eingerichtet) hat niemand das Recht: die Seite bleibt zu. */
  readonly zugangLesen?: ZugangLesen;
  readonly jetzt: () => Date;
  /** Es gibt `/einladung` (Mailversand und Basis-URL). */
  readonly einladungsMail?: boolean;
}

/**
 * Welche Einladungen dieser Zugang von hier aus zurückzieht (COPI-279, K4): die Rollen, die er auch einladen darf.
 * Einladungen in die Betreuung gehören nicht dazu. `undefined`: die Seite gibt es für ihn nicht.
 */
function zurueckziehbareRollen(zugang: Zugang): readonly EinladungsRolle[] | undefined {
  return hatRecht(zugang, 'benutzer_sehen') ? einladbareRollen(zugang) : undefined;
}

/**
 * Die Seite **Benutzer** (COPI-45, ADR Abschnitt 5): alle Konten mit Rolle und Stand des zweiten Faktors, dazu die
 * offenen Einladungen. Geschrieben wird hier nur das Zurückziehen einer Einladung.
 *
 * **Nur mit dem Recht `benutzer_sehen`** (Betreuer, Betriebs-Admin). Wer es nicht hat — der Mitarbeiter, ein Konto
 * mit unbekannter Rolle —, bekommt die neutrale 404 wie bei „Einladen": die Seite verrät nicht, dass es sie gibt. Vorher
 * steht das Tor: ohne Sitzung zur Anmeldung, ohne zweiten Faktor zu dessen Einrichtung.
 *
 * Die Rolle kommt aus der Datenbank (`zugangLesen`), nicht aus der Sitzung: eine Herabstufung wirkt sofort. Die Seite
 * zeigt Adressen und ist deshalb `no-store`.
 */
export function registerBenutzerRoute(app: FastifyInstance, abhaengigkeiten: BenutzerSeiteAbhaengigkeiten): void {
  const { pool, zugangLesen, jetzt } = abhaengigkeiten;

  if (pool && zugangLesen) {
    registriereEinladungZurueckziehen(app, { pool, zugangLesen }, { seite: BENUTZER_PFAD, bereich: 'Benutzer', rollen: zurueckziehbareRollen });
  }

  app.get<{ Querystring: { entfernt?: string; zurueckziehen?: unknown } }>(BENUTZER_PFAD, async (request, reply) => {
    const zugang = zugangLesen ? await zugangLesen(request) : undefined;
    if (zugang === undefined || !hatRecht(zugang, 'benutzer_sehen')) {
      // Ohne Kennung im Log, wie bei der Einladung.
      request.log.warn('Benutzer: Zugriff ohne Berechtigung abgewiesen');
      return nichtGefunden(app, reply);
    }

    const zeitpunkt = jetzt();
    const daten = pool ? await benutzerDatenLesen(pool, zeitpunkt) : { konten: [], einladungen: [] };
    const html = await app.render('benutzer.eta', {
      titel: 'Benutzer',
      nav: navigationFuerZugang('verwaltung', zugang, request.url),
      liste: benutzerListe(
        {
          ...daten,
          selbstId: zugang.benutzerId,
          bearbeitbar: (konto) => erlaubteAktionen(zugang, konto).length > 0,
          zurueckziehbar: { seite: BENUTZER_PFAD, rollen: zurueckziehbareRollen(zugang) ?? [] },
        },
        zeitpunkt,
      ),
      einladen: await einladenStand(pool, zugang, abhaengigkeiten.einladungsMail === true),
      ohneMailSatz: ohneEinladungsMailSatz(zugang),
      einladungsHinweis: zurueckziehenHinweis(request.query.zurueckziehen),
      // Nach dem Entfernen eines Kontos (COPI-46) kommt man hierher zurück.
      erledigt: request.query.entfernt === '1' ? 'Das Konto ist entfernt.' : undefined,
    });
    return reply.type('text/html; charset=utf-8').header('cache-control', 'no-store').send(html);
  });
}
