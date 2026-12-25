/**
 * Erfassen (COPI-260, E3): `GET|POST /module/:kennung/erfassen` — ein gewöhnliches Formular ohne Skript, danach `303` auf
 * die Modulseite — und `POST /module/:kennung/erfassungen/:id/verwerfen` (nur Betriebs-Admin).
 *
 * Dieselben Prüfungen wie bei den Eingriffen an einem Vorgang (`modul-entscheidung.ts`): Zugriff auf das Modul (sonst die
 * neutrale 404), Eingriff `erfassen` im Block (sonst 404), Herkunft (403), Recht zu handeln und `erfassen.recht`, wenn der
 * Block eines verlangt (403, `eingriffPruefen`), dazu eine signierte Bestätigung (`auth/bestaetigung.ts`, eigener Zweck),
 * gebunden an Konto und Modul. Die Felder prüft der Server beim Absenden erneut (`erfassungPruefen`): abgelehnt heißt
 * `422`, dieselbe Seite mit Hinweisen und erhaltener Eingabe, nichts gespeichert.
 *
 * Die Adresse `/module/<k>/erfassen` ist statisch und gewinnt in Fastify immer gegen `/module/:kennung/:id`: eine Zeile der
 * View mit der `id` `erfassen` hat keine erreichbare Detailseite (die ID ist reserviert, `docs/modul-vertrag.md`).
 *
 * `erfassungKasten` baut den Kasten „Erfasst, wird übernommen" der Modulseite (`views/partials/erfassung-kasten.eta`):
 * den Knopf zum Formular und die eigenen offenen Erfassungen; einem Betriebs-Admin dazu die offenen der anderen, jede mit
 * „Verwerfen".
 */
import { randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { kontoRolle, ROLLE_ADMIN, ROLLE_BETREUER, type Zugang } from '../../auth/berechtigung.js';
import { bestaetigungAusstellen, bestaetigungPruefen } from '../../auth/bestaetigung.js';
import { zeitText } from '../../chat/ansicht.js';
import { erfassenErlaubt, type ModulErfassen } from '../../module/block.js';
import {
  ERFASSUNG_FELD_PRAEFIX,
  ERFASSUNG_HOECHSTENS,
  ERFASSUNG_NUMMER,
  erfassungAnlegen,
  erfassungPruefen,
  erfassungVerwerfen,
  offeneErfassungen,
  type Erfassung,
  type ErfassungFehler,
} from '../../module/erfassung.js';
import type { ModulMitAnsicht } from '../../module/modul-speicher.js';
import { modulEingriffErlaubt, modulHandelnErlaubt, modulRuht } from '../../module/sichtbarkeit.js';
import { navigationFuerZugang } from '../navigation.js';
import { eingriffPruefen, herkunftPruefen, modulHinweisSenden, seiteSenden, type ModulZiel, type ModulZielFinder } from './modul-ziel.js';
import { nichtGefunden } from './neutral.js';

/** Der Zweck der signierten Bestätigung: getrennt von Sperre, Freigabe, Entscheidung und Download. */
const ERFASSUNG_ZWECK = 'erfassung';

const HINWEISE = {
  abgelaufen: 'Die Seite war zu lange geöffnet. Es wurde nichts gespeichert; bitte noch einmal absenden.',
  abgelehnt: 'Es wurde nichts gespeichert. Bitte prüfen Sie die markierten Felder.',
  unbekannt: 'Das Formular enthielt Felder, die dieses Modul nicht kennt. Es wurde nichts gespeichert; bitte laden Sie das Formular neu.',
  nurAdmin: 'Eine Erfassung kann nur ein Betriebs-Admin verwerfen. Es wurde nichts geändert.',
  verwerfenAbgelaufen: 'Die Seite war zu lange geöffnet. Es wurde nichts verworfen; bitte noch einmal wählen.',
} as const;

/** Die Hinweise der Modulseite zum Kasten (`?hinweis=`), nur diese festen Werte. */
const KASTEN_HINWEISE: Readonly<Record<string, string>> = { abgelaufen: HINWEISE.verwerfenAbgelaufen };

/** Der Satz zu einem abgelehnten Feld. */
function feldFehlerText(label: string, fehler: ErfassungFehler, hoechstens: number | undefined): string {
  if (fehler === 'fehlt') {
    return `Bitte füllen Sie „${label}“ aus.`;
  }
  return fehler === 'zu_lang' ? `„${label}“ ist zu lang (höchstens ${(hoechstens ?? 0).toLocaleString('de-DE')} Zeichen).` : `„${label}“ enthält einen ungültigen Wert.`;
}

/**
 * Darf dieser Zugang eine Erfassung verwerfen? Nur wer als Betriebs-Admin handelt: der Betriebs-Admin, der vertretende
 * Betreuer (`kontoRolle`, COPI-259) und auf der Betreiber-Instanz der Betreuer, der dort zugleich Betriebs-Admin des Kunden
 * ist (wie `einladbareRollen`).
 */
export function darfVerwerfen(zugang: Zugang): boolean {
  return kontoRolle(zugang) === ROLLE_ADMIN || (zugang.rolle === ROLLE_BETREUER && zugang.betreiberInstanz === true);
}

export function erfassenPfad(kennung: string): string {
  return `/module/${encodeURIComponent(kennung)}/erfassen`;
}

function modulPfad(kennung: string): string {
  return `/module/${encodeURIComponent(kennung)}`;
}

/** Was der Mensch eingegeben hat und warum es abgelehnt wurde — für die `422`. */
interface Abgelehnt {
  readonly eingabe: Readonly<Record<string, string>>;
  readonly fehler: Readonly<Record<string, ErfassungFehler>>;
  readonly unbekannt: boolean;
  /** Ein Hinweis statt des aus `fehler`/`unbekannt` abgeleiteten (abgelaufene Bestätigung). */
  readonly hinweis?: string;
}

export interface ErfassungEintrag {
  readonly text: string;
  readonly am: string;
  readonly von: string | undefined;
  readonly verwerfen: { readonly href: string; readonly bis: string; readonly token: string } | undefined;
}

export interface ErfassungKasten {
  /** Ein Hinweis nach einer abgewiesenen Aktion (`?hinweis=abgelaufen`), sonst `undefined`. */
  readonly hinweis: string | undefined;
  readonly knopf: { readonly href: string; readonly text: string } | undefined;
  readonly eigene: readonly ErfassungEintrag[];
  readonly andere: readonly ErfassungEintrag[];
}

export interface ErfassungRouten {
  /** Der Kasten der Modulseite; `undefined` ohne Eingriff `erfassen` oder ohne Konto. `hinweis` ist `?hinweis=` der Seite. */
  kasten(zugang: Zugang | undefined, modul: ModulMitAnsicht, db: pg.Pool, hinweis?: unknown): Promise<ErfassungKasten | undefined>;
}

/** Die Zeile, die eine Erfassung im Kasten vertritt: das erste Feld, das keine Langtext ist (sonst das erste). */
function eintragText(erfassen: ModulErfassen, werte: Readonly<Record<string, string>>): string {
  const feld = erfassen.felder.find((kandidat) => kandidat.typ !== 'langtext' && werte[kandidat.name] !== undefined) ?? erfassen.felder.find((kandidat) => werte[kandidat.name] !== undefined);
  const text = feld === undefined ? '' : (werte[feld.name] ?? '');
  return [...text].length > 120 ? `${[...text].slice(0, 119).join('')}…` : text;
}

export function registerModulErfassungRoutes(app: FastifyInstance, jetzt: () => Date, modulZiel: ModulZielFinder): ErfassungRouten {
  // Nur im Speicher dieses Prozesses: nach einem Neustart gilt keine alte Bestätigung mehr.
  const schluessel = randomBytes(32);

  function bestaetigung(konto: string, kennung: string, inhalt: readonly string[]) {
    return bestaetigungAusstellen(schluessel, ERFASSUNG_ZWECK, [konto, kennung, ...inhalt], jetzt());
  }

  /** Das Formular, mit `abgelehnt` als `422` mit Hinweisen und erhaltener Eingabe. */
  async function formularSenden(request: FastifyRequest, reply: FastifyReply, ziel: ModulZiel, konto: string, abgelehnt?: Abgelehnt): Promise<FastifyReply> {
    const { zugang, modul } = ziel;
    const erfassen = modul.block.erfassen as ModulErfassen;
    const html = await app.render('modul-erfassen.eta', {
      titel: erfassen.titel,
      nav: navigationFuerZugang('modul', zugang, request.url),
      krume: [
        { text: 'Module', href: '/module' },
        { text: modul.block.menuename, href: modulPfad(modul.kennung) },
      ],
      zurueck: { href: modulPfad(modul.kennung), ziel: modul.block.menuename },
      href: erfassenPfad(modul.kennung),
      knopf: erfassen.knopf,
      abbrechen: modulPfad(modul.kennung),
      ...bestaetigung(konto, modul.kennung, ['erfassen']),
      hinweis: abgelehnt === undefined ? undefined : (abgelehnt.hinweis ?? (abgelehnt.unbekannt ? HINWEISE.unbekannt : HINWEISE.abgelehnt)),
      felder: erfassen.felder.map((feld) => {
        const hoechstens = feld.typ === 'auswahl' ? undefined : ERFASSUNG_HOECHSTENS[feld.typ];
        const fehler = abgelehnt?.fehler[feld.name];
        return {
          id: `erfassen-${feld.name}`,
          name: `${ERFASSUNG_FELD_PRAEFIX}${feld.name}`,
          label: feld.label,
          typ: feld.typ,
          pflicht: feld.pflicht !== false,
          werte: feld.werte ?? [],
          hoechstens,
          wert: abgelehnt?.eingabe[feld.name] ?? '',
          fehler: fehler === undefined ? undefined : feldFehlerText(feld.label, fehler, hoechstens),
        };
      }),
    });
    return seiteSenden(abgelehnt === undefined ? reply : reply.code(422), html);
  }

  /** Modul mit Eingriff und Konto, sonst die neutrale 404 (`undefined`: die Antwort ist gesendet). */
  async function zielMitErfassen(request: FastifyRequest<{ Params: { kennung: string } }>, reply: FastifyReply): Promise<{ readonly ziel: ModulZiel; readonly konto: string } | undefined> {
    const ziel = await modulZiel(request, reply);
    if (ziel === undefined) {
      return undefined;
    }
    const konto = ziel.zugang?.benutzerId;
    if (konto === undefined || !erfassenErlaubt(ziel.modul.block)) {
      request.log.warn('Erfassung: abgewiesen (Konto oder Eingriff)');
      await nichtGefunden(app, reply);
      return undefined;
    }
    return { ziel, konto };
  }

  /**
   * Wie `zielMitErfassen`, dazu für eine Änderung Herkunft (403), Recht zu handeln und `recht` (403, `eingriffPruefen`).
   * `zurueck` ist die Adresse, auf die ein Hinweis zurückführt.
   */
  async function schreibendesZiel(
    request: FastifyRequest<{ Params: { kennung: string } }>,
    reply: FastifyReply,
    bezeichnung: string,
    recht: (modul: ModulMitAnsicht) => string | undefined,
    zurueck: (kennung: string) => string,
  ): Promise<{ readonly ziel: ModulZiel; readonly konto: string } | undefined> {
    const gefunden = await zielMitErfassen(request, reply);
    if (gefunden === undefined) {
      return undefined;
    }
    const { ziel } = gefunden;
    const adresse = zurueck(ziel.modul.kennung);
    const erlaubt = (await herkunftPruefen(app, request, reply, ziel.zugang, bezeichnung, adresse)) && (await eingriffPruefen(app, request, reply, ziel, recht(ziel.modul), bezeichnung, adresse));
    return erlaubt ? gefunden : undefined;
  }

  app.get<{ Params: { kennung: string } }>('/module/:kennung/erfassen', async (request, reply) => {
    const gefunden = await zielMitErfassen(request, reply);
    if (gefunden === undefined) {
      return reply;
    }
    const { ziel, konto } = gefunden;
    if (!(await eingriffPruefen(app, request, reply, ziel, ziel.modul.block.erfassen?.recht, 'Erfassung', modulPfad(ziel.modul.kennung)))) {
      return reply;
    }
    return formularSenden(request, reply, ziel, konto);
  });

  app.post<{ Params: { kennung: string }; Body: Record<string, unknown> | undefined }>('/module/:kennung/erfassen', async (request, reply) => {
    const gefunden = await schreibendesZiel(request, reply, 'Erfassung', (modul) => modul.block.erfassen?.recht, erfassenPfad);
    if (gefunden === undefined) {
      return reply;
    }
    const { ziel, konto } = gefunden;
    const { modul } = ziel;
    const rumpf = request.body ?? {};
    const geprueft = erfassungPruefen(modul.block.erfassen as ModulErfassen, rumpf);
    if (!bestaetigungPruefen(schluessel, rumpf, ERFASSUNG_ZWECK, [konto, modul.kennung, 'erfassen'], jetzt())) {
      // Herkunft und Rechte sind geprüft: die Eingabe bleibt erhalten (bis zu 10.000 Zeichen), mit frischer Bestätigung.
      request.log.warn('Erfassung: Bestätigung ungültig oder abgelaufen');
      return formularSenden(request, reply, ziel, konto, { eingabe: geprueft.eingabe, fehler: {}, unbekannt: false, hinweis: HINWEISE.abgelaufen });
    }
    if (!geprueft.ok) {
      // Nur die Namen der Felder ins Log, nie ihre Werte.
      request.log.warn({ felder: Object.keys(geprueft.fehler), unbekannt: geprueft.unbekannt }, 'Erfassung: abgelehnt');
      return formularSenden(request, reply, ziel, konto, geprueft);
    }
    const id = await erfassungAnlegen(ziel.pool, modul.kennung, geprueft.werte, konto);
    request.log.info({ erfassung: id }, 'Erfassung angelegt');
    return reply.redirect(modulPfad(modul.kennung), 303);
  });

  app.post<{ Params: { kennung: string; id: string }; Body: Record<string, unknown> | undefined }>('/module/:kennung/erfassungen/:id/verwerfen', async (request, reply) => {
    // Verwerfen verlangt kein Modulrecht, sondern die Rolle (`darfVerwerfen`, unten).
    const gefunden = await schreibendesZiel(request, reply, 'Erfassung verwerfen', () => undefined, modulPfad);
    if (gefunden === undefined) {
      return reply;
    }
    const { ziel, konto } = gefunden;
    const { modul, zugang } = ziel;
    const { id } = request.params;
    const zurueck = modulPfad(modul.kennung);
    if (!ERFASSUNG_NUMMER.test(id)) {
      await nichtGefunden(app, reply);
      return reply;
    }
    if (zugang === undefined || !darfVerwerfen(zugang)) {
      request.log.warn('Erfassung verwerfen: nur Betriebs-Admin');
      return modulHinweisSenden(app, reply, zugang, 403, HINWEISE.nurAdmin, zurueck);
    }
    if (!bestaetigungPruefen(schluessel, request.body ?? {}, ERFASSUNG_ZWECK, [konto, modul.kennung, 'verwerfen', id], jetzt())) {
      request.log.warn('Erfassung verwerfen: Bestätigung ungültig oder abgelaufen');
      return reply.redirect(`${zurueck}?hinweis=abgelaufen`, 303);
    }
    const verworfen = await erfassungVerwerfen(ziel.pool, modul.kennung, id, konto);
    request.log.info({ erfassung: id, verworfen }, 'Erfassung verworfen');
    return reply.redirect(zurueck, 303);
  });

  async function kasten(zugang: Zugang | undefined, modul: ModulMitAnsicht, db: pg.Pool, hinweis?: unknown): Promise<ErfassungKasten | undefined> {
    const erfassen = modul.block.erfassen;
    const konto = zugang?.benutzerId;
    if (erfassen === undefined || !erfassenErlaubt(modul.block) || konto === undefined) {
      return undefined;
    }
    // Verwerfen nur, wer im Modul handeln darf und als Betriebs-Admin handelt; er sieht dafür auch die offenen der anderen.
    // Ein ruhendes Modul (COPI-261) zeigt die offenen Erfassungen, aber weder Knopf noch „Verwerfen“.
    const ruht = modulRuht(modul, jetzt());
    const admin = !ruht && zugang !== undefined && modulHandelnErlaubt(zugang, modul) && darfVerwerfen(zugang);
    const offen = await offeneErfassungen(db, modul.kennung, admin ? undefined : konto);
    const eintrag = (erfassung: Erfassung, mitVon: boolean): ErfassungEintrag => ({
      text: eintragText(erfassen, erfassung.werte),
      am: zeitText(erfassung.am, jetzt()),
      von: mitVon ? erfassung.von : undefined,
      verwerfen: admin
        ? { href: `/module/${encodeURIComponent(modul.kennung)}/erfassungen/${erfassung.id}/verwerfen`, ...bestaetigung(konto, modul.kennung, ['verwerfen', erfassung.id]) }
        : undefined,
    });
    return {
      hinweis: typeof hinweis === 'string' ? KASTEN_HINWEISE[hinweis] : undefined,
      knopf: !ruht && modulEingriffErlaubt(zugang, modul, erfassen.recht) ? { href: erfassenPfad(modul.kennung), text: erfassen.knopf } : undefined,
      eigene: offen.filter((erfassung) => erfassung.vonId === konto).map((erfassung) => eintrag(erfassung, false)),
      andere: offen.filter((erfassung) => erfassung.vonId !== konto).map((erfassung) => eintrag(erfassung, true)),
    };
  }

  return { kasten };
}
