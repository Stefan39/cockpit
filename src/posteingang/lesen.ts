/**
 * Liest den Posteingang eines Kontos (COPI-112) und reichert den Zugangsleser damit an:
 * jede Seite bekommt Badge und Zahl in der Navigation, ohne dass ihre Route
 * davon weiß.
 *
 * **Dieselben Regeln wie die Seiten, keine zweiten.** Chat nur mit dem Recht `chat_nutzen` (wie `/chat`), ein Postfach
 * nur, wenn `modulZugriffErlaubt` das Modul zeigt (wie `/module/:kennung`), Meldungen in der Sicht der Seite Meldungen
 * (Rohbefunde nur mit `rohbefunde_sehen`, sonst nur kundensichtbare im Klartext).
 *
 * **Aufgaben (COPI-124).** Module mit `entscheidung.aufgabe` melden jede offene Zeile (rot oder gelb) unter „Freigaben",
 * neben den Antwortentwürfen (COPI-90): eine Aufgabe zählt, bis sie erledigt ist.
 *
 * **Eine Randnotiz, kein Grund zum Scheitern.** Scheitert eine Quelle, fehlt nur sie (Grund im Log); scheitert alles,
 * zeigt die Seite keinen Posteingang. Gelesen wird nur für angezeigte Seiten (`GET`, kein Ereignis-Strom, kein
 * Widget-Fragment): ein Formular, ein offener Strom oder ein Fragment ohne Rahmen braucht keinen.
 */
import type { FastifyRequest } from 'fastify';
import type pg from 'pg';
import { hatRecht, ohneSeitenrahmen, type Zugang, type ZugangLesen } from '../auth/berechtigung.js';
import { absenderText } from '../chat/ansicht.js';
import { GLOCKE_ZIEL, glockenTitel } from '../ereignisse/kern-ereignisse.js';
import { glockenEreignisseLesen } from '../ereignisse/speicher.js';
import { modulGlockeLesen, registryEinmal, type RegistryQuelle } from '../ereignisse/glocke.js';
import { ungeleseneGesamt, ungeleseneNachrichten } from '../chat/nachricht-speicher.js';
import { aktiveModule, type AktivesModul, mitAnsicht } from '../module/modul-speicher.js';
import { geltendeEntscheidungen } from '../module/entscheidung.js';
import { kurzWert } from '../module/ansicht.js';
import { modulListeLesen, type Meldung } from '../module/liste-detail.js';
import { modulEingriffErlaubt, modulHandelnErlaubt, modulRuht } from '../module/sichtbarkeit.js';
import { viewZugangErstellen, type ViewZugang } from '../module/view-zugang.js';
import { betreuerMeldungenLesen, kundenMeldungenLesen } from '../status/meldungen-speicher.js';
import { NAME_OHNE_ANZEIGENAME } from '../status/uebersicht.js';
import { benachrichtigungenLesen, benachrichtigungFilterAus, herkunftText } from './benachrichtigungen.js';
import {
  anrissKuerzen,
  modulQuelle,
  posteingangZielPfad,
  posteingangAnsicht,
  POSTEINGANG_HOECHSTENS,
  QUELLE_MELDUNGEN,
  zeitVor,
  type PosteingangAnsicht,
  type PosteingangEintragAnsicht,
  type PosteingangEintrag,
  type PosteingangQuelle,
  type PosteingangTeil,
} from './posteingang.js';
import { postfachUngelesenLesen, standSichern } from './posteingang-speicher.js';
import { registryJeAnfrage } from '../server/registry-je-anfrage.js';
import { sichtbarePostfaecher, type Postfach } from './postfaecher.js';

export { sichtbarePostfaecher, type Postfach } from './postfaecher.js';
import { entscheidungAlsAufgabe, freigabeErlaubt, inHauptnavigation } from '../module/block.js';
import { offeneFreigabenLesen } from '../module/freigabe.js';

/** So viele Wechsel liest der Posteingang höchstens aus den Meldungen — genug für Zahl und Liste. */
const MELDUNGEN_HOECHSTENS = 50;

async function chatTeil(pool: pg.Pool, benutzerId: string): Promise<PosteingangTeil> {
  const [anzahl, ungelesen] = await Promise.all([ungeleseneGesamt(pool, benutzerId), ungeleseneNachrichten(pool, benutzerId, POSTEINGANG_HOECHSTENS)]);
  return {
    anzahl,
    eintraege: ungelesen.map(({ nachricht, kanalArt }) => ({
      quelle: 'chat',
      herkunft: kanalArt === 'assistent' ? 'Chat · Assistent' : 'Chat · Team',
      titel: absenderText(nachricht, false),
      anriss: nachricht.inhalt ?? '',
      zeit: nachricht.erstelltAm,
      href: kanalArt === 'assistent' ? '/chat' : '/chat/team',
    })),
  };
}

async function postfachTeil(pool: pg.Pool, views: ViewZugang, benutzerId: string, postfaecher: readonly Postfach[], jetzt: Date, log: Meldung | undefined): Promise<PosteingangTeil> {
  const teile = await Promise.all(
    postfaecher.map(async ({ modul, posteingang }) => {
      const bis = await standSichern(pool, benutzerId, modulQuelle(modul.kennung), jetzt);
      const gelesen = await postfachUngelesenLesen(pool, views, modul, posteingang, { benutzerId, gelesenBis: bis, jetzt }, log);
      if (!gelesen.ok) {
        return { kennung: modul.kennung, anzahl: 0, eintraege: [] };
      }
      return {
        kennung: modul.kennung,
        anzahl: gelesen.wert.anzahl,
        eintraege: gelesen.wert.zeilen.map((zeile) => ({
          quelle: 'postfach' as const,
          herkunft: modul.block.menuename,
          titel: zeile.titel,
          anriss: zeile.anriss,
          zeit: zeile.zeit ?? jetzt,
          href: posteingangZielPfad(modul.kennung, zeile.id, inHauptnavigation(modul.block)),
          kennung: modul.kennung,
        })),
      };
    }),
  );
  return {
    anzahl: teile.reduce((summe, teil) => summe + teil.anzahl, 0),
    eintraege: teile.flatMap((teil) => teil.eintraege),
    je: Object.fromEntries(teile.map((teil) => [teil.kennung, teil.anzahl])),
  };
}

/** „Jana Peters <j.peters@example.org>" → „Jana Peters"; ohne Namen die Adresse. */
export function empfaengerName(empfaenger: string): string {
  const name = empfaenger.replace(/\s*<[^>]*>\s*$/, '').trim();
  return name.length > 0 ? name : empfaenger.replace(/[<>]/g, '').trim();
}

/**
 * Offene Freigaben (COPI-90) in Modulen mit `antwort_freigeben`, in denen der Zugang handeln darf — Aufgaben, kein
 * Lesestand. Ein Betreuer mit nur lesendem Zugriff (COPI-134) bekommt keine Aufgabe, die er nicht erledigen kann.
 */
async function freigabeTeil(pool: pg.Pool, views: ViewZugang, module: readonly AktivesModul[], zugang: Zugang, jetzt: Date, log: Meldung | undefined): Promise<PosteingangTeil> {
  const teile = await Promise.all(
    module
      .filter(mitAnsicht)
      .filter((modul) => freigabeErlaubt(modul.block) && modulHandelnErlaubt(zugang, modul) && !modulRuht(modul, jetzt))
      .map(async (modul) => {
        const gelesen = await offeneFreigabenLesen(pool, views, modul, POSTEINGANG_HOECHSTENS, log);
        if (!gelesen.ok) {
          return [];
        }
        return gelesen.wert.zeilen.map((zeile) => ({
          quelle: 'freigabe' as const,
          herkunft: `Freigabe nötig · ${modul.block.menuename}`,
          titel: zeile.empfaenger === undefined ? zeile.titel : `Antwort an ${empfaengerName(zeile.empfaenger)}: ${zeile.titel}`,
          anriss: `Ein Antwortentwurf (Fassung ${String(zeile.fassung)}) wartet auf Ihre Freigabe.`,
          zeit: zeile.seit ?? jetzt,
          href: posteingangZielPfad(modul.kennung, zeile.id, modul.block.posteingang === undefined || inHauptnavigation(modul.block)),
          kennung: modul.kennung,
        }));
      }),
  );
  const eintraege = [...teile.flat(), ...(await aufgabenLesen(pool, views, module, zugang, jetzt, log))];
  return { anzahl: eintraege.length, eintraege };
}

/**
 * Offene Zeilen der Module mit `entscheidung.aufgabe` (COPI-124, etwa Maras Posts): jede Zeile mit Status rot oder gelb
 * ist eine Aufgabe unter „Freigaben" — so lange, bis sie nicht mehr offen ist, nicht bis sie gelesen ist. Anriss ist der
 * Kurztext der Übersicht, wenn der Block einen nennt. Verlangt die Entscheidung ein Modulrecht (COPI-260), nur für Konten mit
 * diesem Recht (`modulEingriffErlaubt`): eine Aufgabe, die man nicht erledigen darf, ist keine.
 *
 * Ein von Hand eingespieltes Modul schließt eine entschiedene Zeile in seiner View. Die View eines installierten Moduls sieht
 * `cockpit.entscheidung` nicht (COPI-261); für sie lässt der Kern die Zeile weg, bis der Agent sie nach der Entscheidung ändert.
 */
async function aufgabenLesen(pool: pg.Pool, views: ViewZugang, module: readonly AktivesModul[], zugang: Zugang, jetzt: Date, log: Meldung | undefined): Promise<PosteingangEintrag[]> {
  const teile = await Promise.all(
    module
      .filter(mitAnsicht)
      .filter((modul) => entscheidungAlsAufgabe(modul.block) && !modulRuht(modul, jetzt) && modulEingriffErlaubt(zugang, modul, modul.block.entscheidung?.recht))
      .map(async (modul) => {
        const gelesen = await modulListeLesen(views, modul, log);
        if (!gelesen.ok) {
          return [];
        }
        const kurztext = modul.block.uebersicht?.kurztext;
        const offen = gelesen.wert.filter((zeile) => zeile.werte.status === 'rot' || zeile.werte.status === 'gelb');
        const ids = modul.installiert ? offen.map((zeile) => wertText(zeile.werte.id)) : [];
        const entschieden = await geltendeEntscheidungen(pool, modul.kennung, ids);
        return offen
          .filter(({ werte }) => {
            const am = entschieden.get(wertText(werte.id))?.am;
            return am === undefined || !(werte.aktualisiert_am instanceof Date) || am < werte.aktualisiert_am;
          })
          .map((zeile): PosteingangEintrag => ({
            quelle: 'freigabe',
            herkunft: `Entscheidung · ${modul.block.menuename}`,
            titel: wertText(zeile.werte.titel),
            anriss: kurztext === undefined ? '' : kurzWert(zeile.werte[kurztext], jetzt),
            zeit: zeile.werte.aktualisiert_am instanceof Date ? zeile.werte.aktualisiert_am : jetzt,
            href: `/module/${encodeURIComponent(modul.kennung)}/${encodeURIComponent(wertText(zeile.werte.id))}`,
            kennung: modul.kennung,
          }));
      }),
  );
  return teile.flat();
}

function wertText(wert: unknown): string {
  return wert === null || wert === undefined ? '' : typeof wert === 'string' ? wert : String(wert);
}

async function meldungTeil(pool: pg.Pool, zugang: Zugang, benutzerId: string, jetzt: Date, registry: RegistryQuelle): Promise<PosteingangTeil> {
  const bis = await standSichern(pool, benutzerId, QUELLE_MELDUNGEN, jetzt);
  const lesen = hatRecht(zugang, 'rohbefunde_sehen') ? betreuerMeldungenLesen : kundenMeldungenLesen;
  const zeilen = (await lesen(pool, { art: undefined, suche: undefined, anzahl: MELDUNGEN_HOECHSTENS })).filter(
    (zeile) => zeile.status !== 'gruen' && zeile.gemeldetAm.getTime() > bis.getTime(),
  );
  // Die Sicherheitsereignisse des eigenen Kontos (E9): mit demselben Lesestand wie die Meldungen.
  const sicherheit = (await glockenEreignisseLesen(pool, benutzerId, MELDUNGEN_HOECHSTENS)).filter((ereignis) => ereignis.ausgeloestAm.getTime() > bis.getTime());
  const sicherheitEintraege = sicherheit.map(
    (ereignis): PosteingangEintrag => ({ quelle: 'meldung', herkunft: 'Sicherheit', titel: glockenTitel(ereignis.schluessel, ereignis.daten), anriss: '', zeit: ereignis.ausgeloestAm, href: GLOCKE_ZIEL }),
  );
  // Die Modul-Ereignisse (COPI-260, E6): dieselbe Sicht wie die Übersicht, derselbe Lesestand wie die Meldungen.
  const modulEintraege = (await modulGlockeLesen(pool, zugang, jetzt, MELDUNGEN_HOECHSTENS, registry))
    .filter(({ ereignis }) => ereignis.ausgeloestAm.getTime() > bis.getTime())
    .map((eintrag): PosteingangEintrag => ({ quelle: 'meldung', herkunft: eintrag.herkunft, titel: eintrag.titel, anriss: '', zeit: eintrag.ereignis.ausgeloestAm, href: eintrag.href, rot: eintrag.rot }));
  return {
    anzahl: zeilen.length + sicherheit.length + modulEintraege.length,
    eintraege: [
      ...sicherheitEintraege,
      ...modulEintraege,
      ...zeilen.map((zeile): PosteingangEintrag => ({
        quelle: 'meldung',
        herkunft: zeile.status === 'rot' ? 'Meldung · Rot' : 'Meldung · Gelb',
        titel: zeile.name ?? NAME_OHNE_ANZEIGENAME,
        anriss: zeile.text,
        zeit: zeile.gemeldetAm,
        href: '/meldungen',
        rot: zeile.status === 'rot',
      })),
    ],
  };
}

/** Eine Quelle, deren Fehler nur sie selbst kostet (siehe Kopf). */
async function quelleLesen(name: PosteingangQuelle, lesen: () => Promise<PosteingangTeil>, log: Meldung | undefined): Promise<PosteingangTeil | undefined> {
  try {
    return await lesen();
  } catch (fehler) {
    log?.warn({ grund: fehler instanceof Error ? fehler.message : 'unbekannt' }, `Posteingang: Quelle ${name} nicht gelesen`);
    return undefined;
  }
}

/**
 * Der Posteingang dieses Zugangs, oder `undefined` ohne Sitzung samt zweitem Faktor. `module` sind die aktiven Module,
 * wenn der Aufrufer sie schon hat; `registry` die Registry der Anfrage (`registryJeAnfrage`) für die Modul-Ereignisse.
 */
export async function posteingangLesen(
  pool: pg.Pool,
  views: ViewZugang,
  zugang: Zugang,
  jetzt: Date,
  log?: Meldung,
  module?: readonly AktivesModul[],
  registry?: RegistryQuelle,
): Promise<PosteingangAnsicht | undefined> {
  const teile = await posteingangTeileLesen(pool, views, zugang, jetzt, log, module, registry);
  if (teile === undefined) {
    return undefined;
  }
  return posteingangAnsicht(teile, jetzt);
}

/**
 * Der Posteingang samt den jüngsten gelesenen Einträgen (COPI-259, Punkt 30): nur für das Panel, das die Glocke beim
 * Öffnen nachlädt (`GET /posteingang?gelesene=1`). Die Seiten und der Takt lesen sie nicht.
 */
export async function posteingangMitGelesenenLesen(pool: pg.Pool, views: ViewZugang, zugang: Zugang, jetzt: Date, log?: Meldung, registry: RegistryQuelle = registryEinmal(pool)): Promise<PosteingangAnsicht | undefined> {
  const ansicht = await posteingangLesen(pool, views, zugang, jetzt, log, undefined, registry);
  if (ansicht === undefined) {
    return undefined;
  }
  return { ...ansicht, gelesene: await gelesenAuffuellen(pool, views, zugang, jetzt, POSTEINGANG_HOECHSTENS - ansicht.eintraege.length, log, registry) };
}

const GELESEN_QUELLE = { agent: 'chat', modul: 'postfach', kern: 'meldung' } as const;

/**
 * Die jüngsten gelesenen Einträge für den Rest der Liste der Glocke (COPI-259): unter dem Ungelesenen, ohne Ungelesenes
 * die letzten Einträge. Eine Randnotiz wie die Quellen: scheitert das Lesen, bleibt die Liste ohne sie (Grund im Log).
 */
async function gelesenAuffuellen(pool: pg.Pool, views: ViewZugang, zugang: Zugang, jetzt: Date, platz: number, log: Meldung | undefined, registry: RegistryQuelle): Promise<PosteingangEintragAnsicht[]> {
  if (platz <= 0) {
    return [];
  }
  try {
    const alle = await aktiveModule(pool);
    const filter = benachrichtigungFilterAus({ status: 'gelesen' }, jetzt);
    const liste = await benachrichtigungenLesen(pool, views, zugang, filter, jetzt, { hoechstens: platz, module: alle, registry, ...(log ? { log } : {}) });
    return liste.map((eintrag) => ({
      quelle: GELESEN_QUELLE[eintrag.quelle],
      herkunft: herkunftText(eintrag, alle),
      titel: anrissKuerzen(eintrag.titel, 80),
      anriss: '',
      zeit: zeitVor(eintrag.zeit, jetzt),
      href: eintrag.href,
      rot: false,
      ...(eintrag.modul === undefined ? {} : { kennung: eintrag.modul }),
    }));
  } catch (fehler) {
    log?.warn({ grund: fehler instanceof Error ? fehler.message : 'unbekannt' }, 'Posteingang: gelesene Einträge nicht gelesen');
    return [];
  }
}

/** Die Teile des Posteingangs je Quelle, roh (mit Zeitpunkten) — für die Ansicht und für den Push (COPI-116). */
export async function posteingangTeileLesen(
  pool: pg.Pool,
  views: ViewZugang,
  zugang: Zugang,
  jetzt: Date,
  log?: Meldung,
  module?: readonly AktivesModul[],
  registry: RegistryQuelle = registryEinmal(pool),
): Promise<Partial<Record<PosteingangQuelle, PosteingangTeil>> | undefined> {
  const benutzerId = zugang.benutzerId;
  if (zugang.angemeldet !== true || zugang.zweiterFaktorAktiv !== true || benutzerId === undefined) {
    return undefined;
  }
  const alle = async (): Promise<readonly AktivesModul[]> => module ?? (await aktiveModule(pool));
  const [freigabe, chat, postfach, meldung] = await Promise.all([
    quelleLesen('freigabe', async () => freigabeTeil(pool, views, await alle(), zugang, jetzt, log), log),
    hatRecht(zugang, 'chat_nutzen') ? quelleLesen('chat', () => chatTeil(pool, benutzerId), log) : undefined,
    quelleLesen('postfach', async () => postfachTeil(pool, views, benutzerId, sichtbarePostfaecher(await alle(), zugang), jetzt, log), log),
    quelleLesen('meldung', () => meldungTeil(pool, zugang, benutzerId, jetzt, registry), log),
  ]);
  return { ...(freigabe ? { freigabe } : {}), ...(chat ? { chat } : {}), ...(postfach ? { postfach } : {}), ...(meldung ? { meldung } : {}) };
}

/**
 * Der Zugang mit neu gelesenem Posteingang — für Seiten, die selbst etwas als gelesen markieren (Chat, Detailseite eines
 * Postfachs, Meldungen): der beim Lesen des Zugangs ermittelte Stand zählte sonst mit, was die Seite gerade zeigt. Ein
 * Zugang ohne Posteingang (etwa in Tests mit eigenem Zugangsleser) bleibt, wie er ist.
 */
export async function mitFrischemPosteingang(pool: pg.Pool, views: ViewZugang, zugang: Zugang, jetzt: Date, log?: Meldung, registry?: RegistryQuelle): Promise<Zugang> {
  if (zugang.posteingang === undefined) {
    return zugang;
  }
  const posteingang = await posteingangLesen(pool, views, zugang, jetzt, log, undefined, registry);
  return posteingang === undefined ? zugang : { ...zugang, posteingang };
}

/** Nur angezeigte Seiten lesen den Posteingang (siehe Kopf): kein Ereignisstrom, kein Widget-Fragment (`ohneSeitenrahmen`). */
export function seitenAnfrage(request: FastifyRequest): boolean {
  return request.method === 'GET' && !ohneSeitenrahmen(request);
}

/** Der SSE-Strom `…/ereignisse`: eine Dauerverbindung, die weder Posteingang noch Navigation braucht. */
export function ereignisstrom(request: FastifyRequest): boolean {
  return request.url.split('?')[0]?.endsWith('/ereignisse') === true;
}

/** Wie `zugangLesen`, aber mit `posteingang` ergänzt (siehe Kopf). Ohne `views` fehlen darin nur installierte Module. */
export function zugangLesenMitPosteingang(basis: ZugangLesen, pool: pg.Pool, jetzt: () => Date, views: ViewZugang = viewZugangErstellen({ kern: pool })): ZugangLesen {
  return async (request: FastifyRequest): Promise<Zugang> => {
    const zugang = await basis(request);
    if (!seitenAnfrage(request)) {
      return zugang;
    }
    // Die Registry der Anfrage (`registryJeAnfrage`): Navigation und Glocke derselben Seite lesen sie nur einmal.
    const posteingang = await posteingangLesen(pool, views, zugang, jetzt(), request.log, undefined, () => registryJeAnfrage(request, pool));
    return posteingang === undefined ? zugang : { ...zugang, posteingang };
  };
}
