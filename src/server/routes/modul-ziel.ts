/**
 * Was alle Routen unter `/module/:kennung` gemeinsam haben (COPI-78, ausgelagert mit COPI-110): das Modul aus der Adresse
 * nur für einen Zugang, der es sehen darf — sonst die neutrale 404 —, die Adresse einer Detailseite und die Hinweisseite
 * nach einer abgewiesenen Aktion. Genutzt von `module.ts` (Seiten, Übernahme, Freigabe) und `modul-anhaenge.ts`.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { herkunftBelegt } from '../../auth/herkunft.js';
import type pg from 'pg';
import type { Zugang, ZugangLesen } from '../../auth/berechtigung.js';
import { ANSICHT_KENNZAHLEN, istModulKennung } from '../../module/block.js';
import { aktiveModule, mitAnsicht, type AktivesModul, type ModulMitAnsicht } from '../../module/modul-speicher.js';
import { modulEingriffErlaubt, modulHandelnErlaubt, modulRuhtText, modulZugriffErlaubt } from '../../module/sichtbarkeit.js';
import { viewZugangErstellen, type ViewZugang } from '../../module/view-zugang.js';
import { VORGANG_ID_HOECHSTENS } from '../../module/vorgang-sperre.js';
import { navigationFuerZugang } from '../navigation.js';
import { nichtGefunden } from './neutral.js';

export interface ModulZiel<M extends AktivesModul = ModulMitAnsicht> {
  readonly zugang: Zugang | undefined;
  readonly modul: M;
  readonly pool: pg.Pool;
  readonly views: ViewZugang;
  /** Die Uhr der Anwendung; ohne Angabe die des Rechners. */
  readonly jetzt?: () => Date;
}

export type ModulZielFinder = (request: FastifyRequest<{ Params: { kennung: string } }>, reply: FastifyReply, ohneAnsicht?: 'seiten') => Promise<ModulZiel | undefined>;

/**
 * Das Modul mit dieser Kennung, wenn dieser Zugang es sehen darf — sonst `undefined`, und die neutrale 404 ist schon
 * gesendet. Eine ungültige Kennung, eine unbekannte oder inaktive und eine ohne Zugriff enden gleich.
 */
export function modulZielNachKennung(app: FastifyInstance, pool: pg.Pool | undefined, views: ViewZugang | undefined, zugangLesen: ZugangLesen | undefined, jetzt?: () => Date) {
  return async (request: FastifyRequest, reply: FastifyReply, kennung: string): Promise<ModulZiel<AktivesModul> | undefined> => {
    const zugang = zugangLesen ? await zugangLesen(request) : undefined;
    const ungueltig = (module: readonly string[]): void => request.log.warn({ module }, 'Ungültiges Modul-Manifest');
    const modul = pool && istModulKennung(kennung) ? (await aktiveModule(pool, ungueltig)).find((eintrag) => eintrag.kennung === kennung) : undefined;
    if (pool === undefined || views === undefined || modul === undefined || !modulZugriffErlaubt(zugang, modul)) {
      request.log.warn('Module: Zugriff ohne Berechtigung abgewiesen');
      await nichtGefunden(app, reply);
      return undefined;
    }
    return { zugang, modul, pool, views, ...(jetzt === undefined ? {} : { jetzt }) };
  };
}

/**
 * Wie `modulZielNachKennung` mit der Kennung aus der Adresse, für die Seiten der `ansicht`: ein Modul ohne sie hat keine und endet in
 * derselben neutralen 404. Nur `/module/:kennung` selbst leitet auf seine eigenen Seiten weiter (`ohneAnsicht`).
 */
export function modulZielFinder(app: FastifyInstance, pool: pg.Pool | undefined, views: ViewZugang | undefined, zugangLesen: ZugangLesen | undefined, jetzt?: () => Date): ModulZielFinder {
  const finden = modulZielNachKennung(app, pool, views, zugangLesen, jetzt);
  return async (request, reply, ohneAnsicht) => {
    const ziel = await finden(request, reply, request.params.kennung);
    if (ziel === undefined) {
      return undefined;
    }
    const { modul } = ziel;
    if (mitAnsicht(modul)) {
      return { ...ziel, modul };
    }
    await (ohneAnsicht === undefined ? nichtGefunden(app, reply) : reply.redirect(`/module/${encodeURIComponent(modul.kennung)}/seiten`, 302));
    return undefined;
  };
}

/** Wohin „zurück“ führt: ohne `ansicht` leitet `/module/:kennung` nur auf die eigenen Seiten, also zur Liste der Module. */
export function modulZurueck(modul: AktivesModul): string {
  return mitAnsicht(modul) ? `/module/${encodeURIComponent(modul.kennung)}` : '/module';
}

export function detailPfad(kennung: string, id: string): string {
  return `/module/${encodeURIComponent(kennung)}/${encodeURIComponent(id)}`;
}

export function seiteSenden(reply: FastifyReply, html: string): FastifyReply {
  return reply.type('text/html; charset=utf-8').header('cache-control', 'no-store').send(html);
}

const HINWEIS_TITEL = { 403: 'Nicht erlaubt', 500: 'Fehler', 503: 'Nicht verfügbar' } as const;

/** Eine Hinweisseite mit Status (`403` nicht erlaubt, `500` Fehler, `503` nicht verfügbar) und dem Weg zurück. */
export async function modulHinweisSenden(app: FastifyInstance, reply: FastifyReply, zugang: Zugang | undefined, status: 403 | 500 | 503, text: string, zurueck: string): Promise<FastifyReply> {
  const html = await app.render('benutzer-hinweis.eta', {
    titel: HINWEIS_TITEL[status],
    nav: navigationFuerZugang('modul', zugang),
    text,
    zurueck,
  });
  return reply.code(status).type('text/html; charset=utf-8').header('cache-control', 'no-store').send(html);
}

const CODE_FEHLT = 'Dieses Modul ist gerade nicht verfügbar: Sein Code ist nicht geladen. Den Grund nennt Verwaltung → Module.';

/** Ein Modul ohne `ansicht`, das dieses Konto sieht, dessen Code aber nicht läuft: es hat sonst keine Seite. */
export function codeFehltSenden(app: FastifyInstance, reply: FastifyReply, zugang: Zugang | undefined): Promise<FastifyReply> {
  return modulHinweisSenden(app, reply, zugang, 503, CODE_FEHLT, '/module');
}

/**
 * Ruht das Modul (COPI-261), ist die Hinweisseite gesendet (`403`) und das Ergebnis `true`. Erst nach Sitzung und Sichtbarkeit,
 * vor dem Recht der Route: wer das Modul nicht sehen darf, erfährt nichts von der Miete.
 */
export async function ruhtBeantwortet(app: FastifyInstance, request: FastifyRequest, reply: FastifyReply, { zugang, modul, jetzt }: Pick<ModulZiel<AktivesModul>, 'zugang' | 'modul' | 'jetzt'>): Promise<boolean> {
  const text = modulRuhtText(modul, jetzt?.());
  if (text === undefined) {
    return false;
  }
  request.log.info({ modul: modul.kennung }, 'Modul ruht: nichts ausgeführt');
  const html = await app.render('benutzer-hinweis.eta', { titel: 'Modul ruht', nav: navigationFuerZugang('modul', zugang), text, zurueck: modulZurueck(modul) });
  await reply.code(403).type('text/html; charset=utf-8').header('cache-control', 'no-store').send(html);
  return true;
}

/** Was eine Aktion an einem Vorgang nach den gemeinsamen Prüfungen in der Hand hat. */
export interface VorgangAktion {
  readonly zugang: Zugang | undefined;
  readonly modul: ModulMitAnsicht;
  readonly db: pg.Pool;
  /** Der Weg zur View des Moduls (COPI-261); über `aktionViews` lesen. Optional (Paket-API wie 2.0). */
  readonly views?: ViewZugang;
  readonly konto: string;
  readonly id: string;
  readonly detail: string;
}

/** Der `ViewZugang` einer Aktion; ohne Angabe einer ohne Leserolle: Bestandsmodule wie bisher, installierte nicht lesbar. */
export function aktionViews(aktion: Pick<VorgangAktion, 'db' | 'views'>): ViewZugang {
  return aktion.views ?? viewZugangErstellen({ kern: aktion.db });
}

export type VorgangAktionPruefen = (
  request: FastifyRequest<{ Params: { kennung: string; id: string } }>,
  reply: FastifyReply,
  erlaubt: (modul: ModulMitAnsicht) => boolean,
  bezeichnung: string,
  /** Das Modulrecht, das der Eingriff verlangt (COPI-260, etwa `entscheidung.recht`); ohne Angabe keines. */
  recht?: (modul: ModulMitAnsicht) => string | undefined,
) => Promise<VorgangAktion | undefined>;

/**
 * Die gemeinsamen ersten Prüfungen jeder Aktion an einem Vorgang (Sperre COPI-85, Freigabe COPI-90, Entscheidung
 * COPI-91): Zugriff auf das Modul, Konto, gültige `id`, Eingriff erlaubt (sonst die neutrale 404), die Herkunft und das
 * Recht zu handeln — ein Betreuer mit nur lesendem Zugriff, COPI-134 (sonst 403) — und das Modulrecht des Eingriffs, wenn er eines
 * verlangt (COPI-260, `modulEingriffErlaubt`, sonst 403). `undefined`: die Antwort ist schon gesendet.
 */
export function vorgangAktionPruefer(app: FastifyInstance, modulZiel: ModulZielFinder): VorgangAktionPruefen {
  return async (request, reply, erlaubt, bezeichnung, recht) => {
    const ziel = await modulZiel(request, reply);
    if (ziel === undefined) {
      return undefined;
    }
    const { zugang, modul, pool: db, views } = ziel;
    const { id } = request.params;
    const konto = zugang?.benutzerId;
    if (konto === undefined || modul.block.ansicht === ANSICHT_KENNZAHLEN || id.length === 0 || id.length > VORGANG_ID_HOECHSTENS || !erlaubt(modul)) {
      request.log.warn(`${bezeichnung}: abgewiesen (Konto, Vorgang oder Eingriff)`);
      await nichtGefunden(app, reply);
      return undefined;
    }
    const detail = detailPfad(modul.kennung, id);
    if (!(await herkunftPruefen(app, request, reply, zugang, bezeichnung, detail)) || !(await eingriffPruefen(app, request, reply, ziel, recht?.(modul), bezeichnung, detail))) {
      return undefined;
    }
    return { zugang, modul, db, views, konto, id, detail };
  };
}

/** CSRF, erster Teil: die Herkunft ist Pflicht (`herkunftBelegt`); sonst `403` mit Hinweis und `false`. */
export async function herkunftPruefen(app: FastifyInstance, request: FastifyRequest, reply: FastifyReply, zugang: Zugang | undefined, bezeichnung: string, zurueck: string): Promise<boolean> {
  const { origin, referer, host } = request.headers;
  if (herkunftBelegt(origin, referer, host)) {
    return true;
  }
  request.log.warn(`${bezeichnung}: Herkunft fehlt oder ist fremd`);
  await modulHinweisSenden(app, reply, zugang, 403, HERKUNFT_FEHLER, zurueck);
  return false;
}

/**
 * Darf der Zugang in diesem Modul handeln (nicht nur lesender Betreuer, COPI-134) und hat er das Modulrecht des Eingriffs
 * (COPI-260, `modulEingriffErlaubt`)? Sonst `403` mit dem passenden Hinweis und `false`. Für Vorgänge und für `erfassen`.
 */
export async function eingriffPruefen(
  app: FastifyInstance,
  request: FastifyRequest,
  reply: FastifyReply,
  ziel: Pick<ModulZiel<AktivesModul>, 'zugang' | 'modul' | 'jetzt'>,
  recht: string | undefined,
  bezeichnung: string,
  zurueck: string,
): Promise<boolean> {
  const { zugang, modul } = ziel;
  if (await ruhtBeantwortet(app, request, reply, ziel)) {
    return false;
  }
  if (!modulHandelnErlaubt(zugang, modul)) {
    request.log.warn(`${bezeichnung}: nur lesender Betreuer-Zugriff`);
    await modulHinweisSenden(app, reply, zugang, 403, NUR_LESEN_FEHLER, zurueck);
    return false;
  }
  if (!modulEingriffErlaubt(zugang, modul, recht)) {
    request.log.warn(`${bezeichnung}: Modulrecht fehlt`);
    await modulHinweisSenden(app, reply, zugang, 403, RECHT_FEHLT_FEHLER, zurueck);
    return false;
  }
  return true;
}

/** Die Antwort auf eine Aktion des Betreuers, dem der Kunde nur Lesen freigegeben hat (COPI-134). */
export const NUR_LESEN_FEHLER =
  'Für dieses Modul hat der Betriebs-Admin Ihnen nur Lesen freigegeben. Es wurde nichts geändert; entscheiden können Sie erst, wenn er unter Einstellungen „Lesen und entscheiden“ wählt.';

/** Die Antwort auf einen Eingriff, dessen Modulrecht dem Konto fehlt (COPI-260). */
export const RECHT_FEHLT_FEHLER =
  'Für diesen Schritt fehlt Ihnen das Recht in diesem Modul. Es wurde nichts geändert; ein Betriebs-Admin kann es Ihnen über eine eigene Rolle geben.';

/** Die Antwort auf eine Aktion ohne belegte Herkunft. */
export const HERKUNFT_FEHLER = 'Die Anfrage kam nicht von dieser Seite. Es wurde nichts geändert.';
