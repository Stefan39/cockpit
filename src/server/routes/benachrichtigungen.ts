/**
 * Die Übersicht „Benachrichtigungen" (COPI-259): `GET /benachrichtigungen` — alles, was die Glocke kennt, gelesen wie
 * ungelesen, mit Filtern als GET-Formular (Art, Quelle, Modul, Status, Zeitraum). Ohne Skript voll bedienbar.
 *
 * Die Seite zeigt nur und setzt **keinen** Lesestand; gelesen markiert „Alle als gelesen" in der Glocke
 * (`POST /posteingang/gelesen`). Die Rechte stehen in `benachrichtigungen.ts` der Quelle. Rollenabhängig, also `no-store`.
 */
import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { type ZugangLesen } from '../../auth/berechtigung.js';
import { standText } from '../../chat/ansicht.js';
import { aktiveModule } from '../../module/modul-speicher.js';
import { angemeldetMitFaktor } from '../../module/sichtbarkeit.js';
import type { ViewZugang } from '../../module/view-zugang.js';
import {
  benachrichtigungenAnsicht,
  benachrichtigungenLesen,
  benachrichtigungFilterAus,
  type Benachrichtigung,
  type BenachrichtigungFilter,
} from '../../posteingang/benachrichtigungen.js';
import { sichtbarePostfaecher } from '../../posteingang/postfaecher.js';
import { navigationFuerZugang } from '../navigation.js';
import { registryJeAnfrage } from '../registry-je-anfrage.js';
import { nichtGefunden } from './neutral.js';

export interface BenachrichtigungenAbhaengigkeiten {
  readonly pool: pg.Pool;
  readonly views: ViewZugang;
  readonly zugangLesen: ZugangLesen;
  readonly jetzt: () => Date;
}

const ARTEN: Readonly<Record<Benachrichtigung['art'], string>> = { nachricht: 'Nachrichten', meldung: 'Meldungen' };
const QUELLEN: Readonly<Record<Benachrichtigung['quelle'], string>> = { agent: 'Chat', kern: 'Meldungen', modul: 'Postfächer der Module' };
const STATUS: Readonly<Record<NonNullable<BenachrichtigungFilter['status']>, string>> = { gelesen: 'Gelesen', ungelesen: 'Ungelesen' };

/** Nur Texte aus dem Querystring: andere Formen (Listen, Objekte) zählen als nicht angegeben. */
function texteAus(abfrage: Readonly<Record<string, unknown>>): Record<string, string | undefined> {
  return Object.fromEntries(Object.entries(abfrage).map(([schluessel, wert]) => [schluessel, typeof wert === 'string' ? wert : undefined]));
}

const optionen = <T extends string>(texte: Readonly<Record<T, string>>): { wert: T; text: string }[] => (Object.entries(texte) as [T, string][]).map(([wert, text]) => ({ wert, text }));

export function registriereBenachrichtigungenRoute(app: FastifyInstance, abhaengigkeiten: BenachrichtigungenAbhaengigkeiten): void {
  const { pool, views, zugangLesen, jetzt } = abhaengigkeiten;

  app.get<{ Querystring: Record<string, unknown> }>('/benachrichtigungen', async (request, reply) => {
    const zugang = await zugangLesen(request);
    if (!angemeldetMitFaktor(zugang)) {
      return nichtGefunden(app, reply);
    }
    const jetztZeit = jetzt();
    const filter = benachrichtigungFilterAus(texteAus(request.query), jetztZeit);
    const module = await aktiveModule(pool);
    const liste = await benachrichtigungenLesen(pool, views, zugang, filter, jetztZeit, { module, log: request.log, registry: () => registryJeAnfrage(request, pool) });
    const html = await app.render('benachrichtigungen.eta', {
      titel: 'Benachrichtigungen',
      nav: navigationFuerZugang('benachrichtigungen', zugang, request.url),
      filter: {
        art: filter.art ?? '',
        quelle: filter.quelle ?? '',
        modul: filter.modul ?? '',
        status: filter.status ?? '',
        von: filter.von?.toISOString().slice(0, 10) ?? '',
        bis: filter.bis?.toISOString().slice(0, 10) ?? '',
      },
      arten: optionen(ARTEN),
      quellen: optionen(QUELLEN),
      status: optionen(STATUS),
      module: sichtbarePostfaecher(module, zugang).map(({ modul }) => ({ wert: modul.kennung, text: modul.block.menuename })),
      gefiltert: Object.values(filter).some((wert) => wert !== undefined),
      eintraege: benachrichtigungenAnsicht(liste, module, jetztZeit),
      stand: standText(jetztZeit),
    });
    return reply.type('text/html; charset=utf-8').header('cache-control', 'no-store').send(html);
  });
}
