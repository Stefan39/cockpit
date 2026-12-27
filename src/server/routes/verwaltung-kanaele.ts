/**
 * Verwaltung › System › Kanäle (COPI-259, E7/E8): wohin das Cockpit Ereignisse meldet.
 *
 *   * `GET  /verwaltung/system/kanaele` — die Kanäle der Instanz (Mail, Slack, Telegram) ohne Geheimnis, das Formular für einen neuen
 *     und die Regeln als Tabelle Ereignisart × Kanal. Die Seite schreibt nichts.
 *   * `POST /verwaltung/system/kanaele` — legt einen Kanal an (`art`, `name`, `ziel`, `geheimnis`); ungültig: `422` mit der Seite, ohne das
 *     Geheimnis zurückzugeben. Erfolg `303`.
 *   * `POST …/testmail` — eine Testmail an die eigene Adresse; `POST …/:id/test` — eine feste Testnachricht an den Kanal. Beides
 *     `303` zurück mit `?test=<Ausgang>`: nur Art und Status des Fehlers (`slack-404`, `zeitlimit`), nie Text, Adresse oder Geheimnis.
 *   * `GET  …/:id/entfernen` — die Rückfrage davor (COPI-280).
 *   * `POST …/:id/entfernen` — markiert den Kanal als entfernt (`404` bei unbekanntem oder entferntem).
 *   * `POST …/regeln` — setzt die Regeln auf die Auswahl (`regel` = `<Schlüssel>|<Kanal>`, mehrfach); Unbekanntes verwirft alles (`422`).
 *
 * **Wer:** Recht `erscheinungsbild_aendern` (Betreuer, Betriebs-Admin), sonst die neutrale 404; Herkunft Pflicht (`kontoMitHerkunft`).
 * Ohne `COCKPIT_SCHLUESSEL` (kein Tresor) sind Slack und Telegram ausgegraut und nicht anlegbar.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { htmlSenden } from '../../auth/antwort.js';
import { hatRecht, type Zugang, type ZugangLesen } from '../../auth/berechtigung.js';
import { geltendeKanaele } from '../../ereignisse/regeln.js';
import { kanalEingabePruefen, kanalSenden, testinhaltBauen, testmailSenden, ZEITLIMIT_MS, ZustellFehler, type KanalArt, type Senden } from '../../ereignisse/kanaele.js';
import { kanalAnlegen, kanalEntfernen, kanalLaden, kanaeleLesen, kontoAdresseLesen, regelnLesen, regelnSetzen, type KanalAnsicht } from '../../ereignisse/kanal-speicher.js';
import type { Tresor } from '../../geheimnisse/tresor.js';
import type { Mailversand } from '../../mail/versand.js';
import { sichtbareModulKennungen } from '../../auth/eigene-rollen.js';
import { KERN_KENNUNG } from '../../module/manifest/kern.js';
import { ereignisAnzeigeName, ereignisArten, registryLesen } from '../../module/manifest/registry.js';
import { navigationFuerZugang } from '../navigation.js';
import { kontoMitHerkunft } from './konto-pruefen.js';
import { nichtGefunden } from './neutral.js';
import { textListe } from './formular.js';
import { rueckfrageSenden } from './rueckfrage.js';

export const KANAELE_PFAD = '/verwaltung/system/kanaele';

export interface VerwaltungKanaeleAbhaengigkeiten {
  readonly pool: pg.Pool;
  readonly zugangLesen: ZugangLesen;
  readonly basisUrl: string;
  readonly versand?: Mailversand | undefined;
  readonly senden: Senden;
  readonly tresor?: Tresor | undefined;
}

type Formular = Record<string, unknown> | undefined;
type Meldung = { readonly art: 'ok' | 'fehler' | 'info'; readonly text: string };

const KANAL_ID = /^[1-9][0-9]{0,15}$/;
const EINTRAEGE_HOECHSTENS = 2000;
const ART_NAMEN: Readonly<Record<KanalArt, string>> = { mail: 'Mail', slack: 'Slack', telegram: 'Telegram' };
const ZIEL_NAMEN: Readonly<Record<KanalArt, string>> = { mail: 'Adresse', slack: 'Ziel', telegram: 'Chat-ID' };
const HINWEISE: Readonly<Record<string, string>> = { angelegt: 'Der Kanal ist angelegt.', entfernt: 'Der Kanal ist entfernt.', regeln: 'Die Regeln sind gespeichert.' };
/** Ein Ausgang aus der Adresse: nur ein kurzer Code (`slack-404`), nie ein Text. */
const TEST_CODE = /^[a-z]{3,12}(-[a-z0-9]{2,12})?$/;

const feld = (formular: Formular, name: string): string => (typeof formular?.[name] === 'string' ? formular[name] : '');

/** Ein Feld mit einem oder mehreren Werten als Liste (`textListe`, höchstens `EINTRAEGE_HOECHSTENS`). */
const liste = (formular: Formular, name: string): string[] | undefined => textListe(formular, name, EINTRAEGE_HOECHSTENS);

function testMeldung(code: unknown): Meldung | undefined {
  if (code === 'ok' || code === 'mail-ok') {
    return { art: 'ok', text: 'Die Testnachricht ist abgeschickt.' };
  }
  if (code === 'mail-aus') {
    return { art: 'fehler', text: 'Mailversand ist auf dieser Instanz nicht eingerichtet.' };
  }
  return typeof code === 'string' && TEST_CODE.test(code) ? { art: 'fehler', text: `Der Test ist fehlgeschlagen (${code}).` } : undefined;
}

export function registriereVerwaltungKanaeleRouten(app: FastifyInstance, abh: VerwaltungKanaeleAbhaengigkeiten): void {
  const { pool, zugangLesen, tresor } = abh;
  const mailDa = abh.versand !== undefined;

  const kontoMitRecht = (zugang: Zugang): string | undefined => (hatRecht(zugang, 'erscheinungsbild_aendern') ? zugang.benutzerId : undefined);
  const pruefen = (request: FastifyRequest, reply: FastifyReply): Promise<string | undefined> => kontoMitHerkunft(app, request, reply, zugangLesen, kontoMitRecht, 'Kanäle');
  const zurSeite = (reply: FastifyReply, abfrage: string): FastifyReply => reply.code(303).header('location', `${KANAELE_PFAD}${abfrage}`).header('cache-control', 'no-store').send();

  /**
   * Die Ereignisarten, die dieses Konto sehen darf: die des Kerns immer, die eines Moduls nur, wenn es das Modul sehen darf
   * (der Betreuer ein Fachmodul nur mit Freigabe, COPI-134). Regeln für andere Module fasst es weder an noch sieht es sie.
   */
  async function katalogFuer(zugang: Zugang) {
    const stand = await registryLesen(pool);
    const sichtbar = sichtbareModulKennungen(stand, zugang);
    const arten = ereignisArten(stand).filter((art) => art.modul === KERN_KENNUNG || sichtbar.has(art.modul));
    return arten.map((art) => ({ ...art, name: ereignisAnzeigeName(stand, art) }));
  }

  async function regelnAnsicht(kanaele: readonly KanalAnsicht[], zugang: Zugang) {
    const katalog = await katalogFuer(zugang);
    const zeilen = await regelnLesen(pool);
    return {
      kanaele: kanaele.map((kanal) => ({ id: kanal.id, name: kanal.name })),
      zeilen: katalog.map((art) => {
        const gilt = geltendeKanaele(zeilen, art.schluessel);
        return { schluessel: art.schluessel, name: art.name, zellen: kanaele.map((kanal) => ({ kanalId: kanal.id, kanalName: kanal.name, an: gilt.includes(kanal.id) })) };
      }),
    };
  }

  async function seiteSenden(reply: FastifyReply, zugang: Zugang, meldung: Meldung | undefined, status = 200, eingabe?: { art: string; name: string; ziel: string }): Promise<FastifyReply> {
    const kanaele = await kanaeleLesen(pool);
    const html = await app.render('verwaltung-system-kanaele.eta', {
      titel: 'Kanäle',
      nav: navigationFuerZugang('verwaltung', zugang, KANAELE_PFAD),
      pfad: KANAELE_PFAD,
      mail: { eingerichtet: mailDa },
      tresorDa: tresor !== undefined,
      arten: (Object.keys(ART_NAMEN) as KanalArt[]).map((wert) => ({ wert, name: ART_NAMEN[wert], gesperrt: wert !== 'mail' && tresor === undefined })),
      kanaele: kanaele.map((kanal) => ({ ...kanal, artName: ART_NAMEN[kanal.art], zielName: ZIEL_NAMEN[kanal.art] })),
      regeln: await regelnAnsicht(kanaele, zugang),
      meldung,
      eingabe,
    });
    await htmlSenden(reply.header('cache-control', 'no-store'), html, status);
    return reply;
  }

  app.get<{ Querystring: { hinweis?: unknown; test?: unknown } }>(KANAELE_PFAD, async (request, reply) => {
    const zugang = await zugangLesen(request);
    if (kontoMitRecht(zugang) === undefined) {
      return nichtGefunden(app, reply);
    }
    const { hinweis, test } = request.query;
    const text = typeof hinweis === 'string' && Object.hasOwn(HINWEISE, hinweis) ? HINWEISE[hinweis] : undefined;
    return seiteSenden(reply, zugang, text === undefined ? testMeldung(test) : { art: 'ok', text });
  });

  app.post<{ Body: Formular }>(KANAELE_PFAD, async (request, reply) => {
    const konto = await pruefen(request, reply);
    if (konto === undefined) {
      return reply;
    }
    const eingabe = { art: feld(request.body, 'art'), name: feld(request.body, 'name'), ziel: feld(request.body, 'ziel'), geheimnis: feld(request.body, 'geheimnis') };
    const geprueft = kanalEingabePruefen(eingabe, { mail: mailDa, tresor: tresor !== undefined });
    if (typeof geprueft === 'string') {
      return seiteSenden(reply, await zugangLesen(request), { art: 'fehler', text: `${geprueft} Es wurde nichts gespeichert.` }, 422, { art: eingabe.art, name: eingabe.name, ziel: eingabe.ziel });
    }
    await kanalAnlegen(pool, tresor, { ...geprueft, von: konto });
    return zurSeite(reply, '?hinweis=angelegt');
  });

  app.post(`${KANAELE_PFAD}/testmail`, async (request, reply) => {
    const konto = await pruefen(request, reply);
    if (konto === undefined) {
      return reply;
    }
    const ausgang = await testmailSenden(abh.versand, await kontoAdresseLesen(pool, konto), abh.basisUrl);
    return zurSeite(reply, `?test=${ausgang}#kanaele-titel`);
  });

  app.post<{ Params: { id: string } }>(`${KANAELE_PFAD}/:id/test`, async (request, reply) => {
    const konto = await pruefen(request, reply);
    if (konto === undefined) {
      return reply;
    }
    const geladen = KANAL_ID.test(request.params.id) ? await kanalLaden(pool, tresor, Number(request.params.id)) : undefined;
    if (geladen === undefined || (!geladen.ok && geladen.grund === 'kanal-geloescht')) {
      return nichtGefunden(app, reply);
    }
    if (!geladen.ok) {
      return zurSeite(reply, `?test=${geladen.grund}#kanaele-titel`);
    }
    try {
      await kanalSenden(geladen.kanal, testinhaltBauen(abh.basisUrl), { ...(abh.versand ? { versand: abh.versand } : {}), senden: abh.senden, zeitlimitMs: ZEITLIMIT_MS });
      return zurSeite(reply, '?test=ok#kanaele-titel');
    } catch (fehler) {
      return zurSeite(reply, `?test=${fehler instanceof ZustellFehler ? fehler.code : 'fehler'}#kanaele-titel`);
    }
  });

  app.get<{ Params: { id: string } }>(`${KANAELE_PFAD}/:id/entfernen`, async (request, reply) => {
    const zugang = await zugangLesen(request);
    const kanal = kontoMitRecht(zugang) === undefined ? undefined : (await kanaeleLesen(pool)).find((eintrag) => String(eintrag.id) === request.params.id);
    if (kanal === undefined) {
      return nichtGefunden(app, reply);
    }
    return rueckfrageSenden(app, reply, {
      titel: 'Kanal entfernen',
      nav: navigationFuerZugang('verwaltung', zugang, KANAELE_PFAD),
      zurueck: { href: KANAELE_PFAD, ziel: 'Kanäle' },
      frage: `Kanal „${kanal.name}“ entfernen?`,
      // Entfernen markiert nur: Das Geheimnis bleibt verschlüsselt in der Zeile, wird aber nicht mehr gelesen (`kanalLaden`).
      saetze: [
        'Er bekommt keine Meldungen mehr, auch seine Regeln entfallen.',
        ...(kanal.geheimnisHinterlegt ? ['Ein hinterlegtes Geheimnis lässt sich danach nicht mehr verwenden; für einen neuen Kanal geben Sie es neu ein.'] : []),
      ],
      aktion: `${KANAELE_PFAD}/${String(kanal.id)}/entfernen`,
      knopf: 'Kanal entfernen',
    });
  });

  app.post<{ Params: { id: string } }>(`${KANAELE_PFAD}/:id/entfernen`, async (request, reply) => {
    const konto = await pruefen(request, reply);
    if (konto === undefined) {
      return reply;
    }
    if (!KANAL_ID.test(request.params.id) || !(await kanalEntfernen(pool, Number(request.params.id), konto))) {
      return nichtGefunden(app, reply);
    }
    return zurSeite(reply, '?hinweis=entfernt');
  });

  app.post<{ Body: Formular }>(`${KANAELE_PFAD}/regeln`, async (request, reply) => {
    const konto = await pruefen(request, reply);
    if (konto === undefined) {
      return reply;
    }
    const wahl = liste(request.body, 'regel');
    const katalog = await katalogFuer(await zugangLesen(request));
    if (wahl === undefined || (await regelnSetzen(pool, konto, new Set(wahl), katalog)) === undefined) {
      return seiteSenden(reply, await zugangLesen(request), { art: 'fehler', text: 'Die Auswahl enthält eine Ereignisart oder einen Kanal, den es nicht gibt. Es wurde nichts gespeichert.' }, 422);
    }
    return zurSeite(reply, '?hinweis=regeln');
  });
}
