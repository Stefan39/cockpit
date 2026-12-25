import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { buildApp } from './app.js';
import { aufseherStarten, bereitMelden, istKind, ladenMelden, lebenszeichenStarten, standMelden, vomAufseherAbgeschaltet } from './aufseher.js';
import type { Erweiterung } from './erweiterungen.js';
import { basisUrl, loadEnv, type CockpitEnv } from './env.js';
import { jsonLog } from './json-log.js';
import { lizenzschluesselEntfernen } from './lizenzschluessel.js';
import { erzeugeAuth, geheimnisBesorgen } from '../auth/konfiguration.js';
import {
  benutzerVorhanden,
  neuesErststartTokenAnlegen,
} from '../auth/erststart-speicher.js';
import {
  erststartBlockAusgeben,
  erststartBlockBauen,
} from '../auth/erststart-ausgabe.js';
import { verfalleneKontenMarkieren } from '../auth/konto-verfall.js';
import { startpruefung } from '../datenbank/migrationen.js';
import { repowacheAusUmgebung } from '../freigaben/repowache.js';
import { koordinatorAusUmgebung } from '../chat/koordinator.js';
import { pushAusUmgebung, WEB_PUSH } from '../chat/push.js';
import { ZEITLIMIT_MS } from '../ereignisse/kanaele.js';
import { ZUSTELL_TAKT_MS, zustellungLaufen } from '../ereignisse/zustellung.js';
import { tresorAusUmgebung, type Tresor } from '../geheimnisse/tresor.js';
import { pipelineAusUmgebung } from '../pipeline/signatur.js';
import { ZWEITKANAL_FRIST_MINUTEN_STANDARD, ZWEITKANAL_TAKT_MS, zweitkanalLaufen } from '../chat/zweitkanal.js';
import { codeAbgeschaltet, codeModuleLaden, type CodeErgebnis } from '../module/code/laden.js';
import { lauschenMelden, moduleMelden, type CodeStart } from '../module/code/meldung-speicher.js';
import { fehlerFuerLog, stapelFuerLog } from '../module/code/routen.js';
import { standLesen } from '../module/code/verzeichnis.js';
import { LESER_ZU_VIELE_RECHTE, leserPoolErstellen, leserPruefen } from '../module/view-zugang.js';
import { mailversandAusEnv } from '../mail/versand.js';
import { instanzAngaben, kernVersion, paketVersionLesen } from '../status/instanz.js';
import { instanzMelden, updateBelegen, type InstanzMeldung } from '../status/instanz-speicher.js';
import { modulCodeStoerungenMelden } from '../status/modul-code-melden.js';
import { updateFehlschlaegeMelden } from '../status/update-fehlschlag-melden.js';
import { modulMieteMelden } from '../module/lizenz-melden.js';
import { modulUpdatesMelden } from '../status/modul-update-melden.js';
import { PLANER_TAKT_MS, updatePlanerLaufen } from '../status/update-planer.js';

/**
 * Exit-Code, wenn das Schema nicht auf dem Stand des Images ist (COPI-31): vom Betreiber
 * unterscheidbar von einem Absturz (1). Der Container endet, die Meldung steht auf stderr.
 */
const EXIT_SCHEMA_NICHT_AUF_STAND = 3;

/** So lange dürfen offene Anfragen beim Beenden noch laufen; der Aufseher wartet 10 Sekunden. Der Chat-Strom endete von selbst nie. */
const OFFENE_ANFRAGEN_MS = 3_000;

/**
 * Als **Erstes**, vor jeder anderen Abfrage: ohne Schema oder mit ausstehender Migration startet das
 * Cockpit nicht — und sagt, was fehlt und was zu tun ist, statt mit einem SQL-Fehler
 * (`relation "cockpit.user" does not exist`) mitten im Start zu enden. Es migriert nicht selbst:
 * ein Image-Update soll die Datenbank nicht ohne Freigabe verändern (ADR 13.1); der Schritt ist der
 * Befehl `migrieren` (siehe Handbuch, „Schema und Migrationen"). Gibt eine Warnung zurück, wenn die Datenbank neuer ist.
 */
async function schemaPruefen(pool: pg.Pool): Promise<string | undefined> {
  const ergebnis = await startpruefung(pool);
  if (!ergebnis.ok) {
    process.stderr.write(`\nCOCKPIT STARTET NICHT\n${ergebnis.meldung}\n\n`);
    process.exit(EXIT_SCHEMA_NICHT_AUF_STAND);
  }
  return ergebnis.warnung;
}

/** Was vor dem Aufbau der App vom Modulcode geladen wurde (COPI-261). */
interface GeladenerCode {
  readonly start: CodeStart;
  readonly ergebnis: CodeErgebnis;
}

/** Der Modulcode und die Warnung der Schemaprüfung, die davor lief: danach entscheidet ihr Exit-Code nichts mehr. */
interface KindStart extends GeladenerCode {
  readonly schemaWarnung: string | undefined;
}

/**
 * Mit Modulcode im Prozess: Eine vergessene Ablehnung beendet das Cockpit nicht, eine Ausnahme schon, und der Aufseher startet neu. Im Log
 * stehen nur die Art des Fehlers und sein Aufrufstapel, denn sein Text kann aus einem Modul kommen.
 */
function fehlerAbfangen(): void {
  const beschreiben = (fehler: unknown) => ({ ...fehlerFuerLog(fehler), stapel: stapelFuerLog(fehler) });
  process.on('unhandledRejection', (fehler) => jsonLog.error(beschreiben(fehler), 'Modulcode: unbehandelte Ablehnung'));
  process.on('uncaughtException', (fehler) => {
    jsonLog.error(beschreiben(fehler), 'Modulcode: unbehandelte Ausnahme, das Cockpit endet');
    process.exit(1);
  });
}

async function codeLaden(env: CockpitEnv, databaseUrl: string, modulverzeichnis: string): Promise<GeladenerCode> {
  const verzeichnis = path.resolve(modulverzeichnis);
  const stand = await standLesen(verzeichnis, (grund) => jsonLog.error({ grund }, 'Modulcode: Stand der Module fehlerhaft'));
  await standMelden(stand.nummer);
  const start = { id: randomUUID(), stand };
  if (env.codeAus) {
    return { start, ergebnis: codeAbgeschaltet(stand, vomAufseherAbgeschaltet() ? 'aufseher' : 'server') };
  }
  if (stand.module.length > 0) {
    fehlerAbfangen();
  }
  const umgebung = { databaseUrl, fremderCode: env.fremderCode ?? [], privateQuelle: env.privateQuelle, kern: kernVersion(), vorModul: ladenMelden };
  return { start, ergebnis: await codeModuleLaden(verzeichnis, stand, umgebung) };
}

/**
 * Das Cockpit als Kind des Aufsehers: Modulcode wird geladen, bevor die App entsteht, aber erst, wenn das Schema passt.
 */
async function alsKindStarten(env: CockpitEnv, databaseUrl: string, modulverzeichnis: string, erweiterungen: readonly Erweiterung[]): Promise<void> {
  lebenszeichenStarten();
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const schemaWarnung = await schemaPruefen(pool);
  const code = await codeLaden(env, databaseUrl, modulverzeichnis);
  cockpitAufbauen(env, databaseUrl, pool, erweiterungen, { ...code, schemaWarnung });
}

/**
 * Der Start des Cockpits: Umgebung lesen, Pool, Auth, Mailversand, App und Listen. Das Kundenimage startet ihn über
 * diese Datei ohne Erweiterungen (COPI-195); ein Projekt, das den Kern erweitert, übergibt sie über seinen eigenen Einstieg. Der Kern
 * kennt keinen Schalter, er bekommt nur die fertige Liste (`AppAbhaengigkeiten.erweiterungen`, COPI-193).
 *
 * Mit `COCKPIT_MODULVERZEICHNIS` ist dieser Prozess nur der Aufseher (`aufseher.ts`); er startet denselben Einstieg noch einmal als Kind.
 */
export function cockpitStarten(erweiterungen: readonly Erweiterung[] = []): void {
  // Vor allem anderen: gilt für den Aufseher vor dem Start des Kindes wie für den Server vor dem Laden von Modulcode.
  lizenzschluesselEntfernen();
  const env = loadEnv();
  const { databaseUrl, modulverzeichnis } = env;

  if (!databaseUrl) {
    throw new Error('DATABASE_URL ist nicht gesetzt');
  }

  if (modulverzeichnis === undefined) {
    cockpitAufbauen(env, databaseUrl, new pg.Pool({ connectionString: databaseUrl }), erweiterungen);
    return;
  }
  if (istKind()) {
    alsKindStarten(env, databaseUrl, modulverzeichnis, erweiterungen).catch((fehler: unknown) => {
      process.stderr.write(`\nCOCKPIT STARTET NICHT\n${fehler instanceof Error ? (fehler.stack ?? fehler.message) : 'unbekannt'}\n\n`);
      process.exit(1);
    });
    return;
  }
  const einstieg = process.argv[1];
  if (einstieg === undefined) {
    throw new Error('Der Aufseher braucht die Datei, mit der das Cockpit gestartet wurde.');
  }
  aufseherStarten(einstieg, { ordner: path.resolve(modulverzeichnis) });
}

/** Im Kind: Auf das Signal des Aufsehers schließt sich die Anwendung, dann endet der Prozess. Hängt das, beendet ihn der Aufseher. */
function beiSignalSchliessen(app: ReturnType<typeof buildApp>): void {
  let endet = false;
  async function schliessen(): Promise<void> {
    setTimeout(() => app.server.closeAllConnections(), OFFENE_ANFRAGEN_MS);
    try {
      await app.close();
      app.log.info('Cockpit beendet');
    } catch (fehler) {
      app.log.error(fehlerFuerLog(fehler), 'Cockpit nicht sauber beendet');
    }
    process.exit(0);
  }
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.on(signal, () => {
      if (!endet) {
        endet = true;
        void schliessen();
      }
    });
  }
}

function cockpitAufbauen(env: CockpitEnv, databaseUrl: string, pool: pg.Pool, erweiterungen: readonly Erweiterung[], code?: KindStart): void {
  const codeModule = code?.ergebnis.geladen ?? [];
  // Der Logger entsteht erst mit der App: Hinweise zum Geheimnis (Datei angelegt, kein Speichern möglich)
  // werden gesammelt und gleich nach dem Aufbau der App geschrieben.
  const geheimnisHinweise: string[] = [];
  const auth = erzeugeAuth({
    databaseUrl,
    basisUrl: basisUrl(env),
    secret: geheimnisBesorgen(env, { hinweis: (text) => geheimnisHinweise.push(text) }),
    pool,
  });

  /**
   * Ohne SMTP-Konfiguration (`SMTP_HOST`/`SMTP_FROM`) gibt es keinen Versand und
   * damit keine Einladungsroute. Das Cockpit startet trotzdem — die Instanz
   * bleibt über den Erststart-Zugang bedienbar —, weist aber beim Start darauf
   * hin. E-Mail ist laut Architektur-Vorschlag Pflicht-Zweitkanal; eine Instanz
   * ohne SMTP ist ein unfertiger Aufbau, kein normaler Betriebszustand.
   */
  const versand = mailversandAusEnv(env);

  /** Der Koordinator-Agent (COPI-54). Eine halbe Konfiguration hält den Start an, statt still ohne Antworten zu laufen. */
  const koordinator = koordinatorAusUmgebung(env);
  /** Die Freigabe-Inbox (COPI-139): ohne Adresse und Token ist das Modul ausgeblendet. */
  const repowache = repowacheAusUmgebung(env);
  /** Web Push (COPI-59): ein halbes VAPID-Paar hält den Start an. */
  const push = pushAusUmgebung(env, basisUrl(env));
  /** Die Pipeline-API (COPI-145): ein zu kurzes Geheimnis hält den Start an, ohne Geheimnis nimmt sie nichts an. */
  const pipeline = pipelineAusUmgebung(env);

  /** Der Tresor für die Geheimnisse der Kanäle (COPI-259): in falscher Form startet das Cockpit nicht und sagt es klar. */
  let tresor: Tresor | undefined;
  try {
    tresor = tresorAusUmgebung(env.cockpitSchluessel);
  } catch (fehler) {
    process.stderr.write(`\nCOCKPIT STARTET NICHT\n${fehler instanceof Error ? fehler.message : 'COCKPIT_SCHLUESSEL ist ungültig.'}\n\n`);
    process.exit(1);
  }

  /** Die Leserolle für die Views installierter Module (COPI-261). `app` gibt es, bevor die erste Verbindung ruhen kann. */
  const leser = env.leserUrl
    ? leserPoolErstellen(env.leserUrl, (grund) => {
        app.log.warn({ grund }, 'Leserolle: ruhende Verbindung abgebrochen');
      })
    : undefined;

  const app = buildApp(env, {
    auth,
    pool,
    ...(leser ? { leser } : {}),
    ...(tresor ? { tresor } : {}),
    ...(koordinator ? { koordinator } : {}),
    ...(repowache ? { repowache } : {}),
    ...(push ? { push } : {}),
    ...(pipeline ? { pipeline } : {}),
    ...(env.chatTageslimit ? { chatTageslimit: env.chatTageslimit } : {}),
    basisUrl: basisUrl(env),
    ...(versand ? { versand } : {}),
    ...(env.instanzName ? { instanzName: env.instanzName } : {}),
    ...(erweiterungen.length > 0 ? { erweiterungen } : {}),
    ...(codeModule.length > 0 ? { codeModule } : {}),
    ...(code === undefined ? {} : { codeLauf: { stand: code.start.stand, ergebnis: code.ergebnis } }),
  });

  if (leser) {
    app.addHook('onClose', () => leser.end());
  }
  if (codeModule.length > 0) {
    app.addHook('onClose', async () => {
      await Promise.all(codeModule.map((modul) => modul.pool?.end()));
    });
  }

  if (code !== undefined) {
    beiSignalSchliessen(app);
  }

  for (const hinweis of geheimnisHinweise) {
    app.log.warn(hinweis);
  }

  if (!push) {
    app.log.warn('Web Push nicht konfiguriert (COCKPIT_VAPID_PUBLIC_KEY/_PRIVATE_KEY) — dringende Nachrichten nur per E-Mail.');
  }

  if (!koordinator) {
    app.log.warn('Koordinator nicht konfiguriert (COCKPIT_KOORDINATOR_URL/_SECRET) — der Assistent im Chat ist nicht angebunden.');
  }

  if (!versand) {
    app.log.warn(
      'SMTP nicht konfiguriert (SMTP_HOST/SMTP_FROM) — Einladungen und der E-Mail-Zweitkanal des Chats sind deaktiviert.',
    );
  }

  /**
   * Erststart-Bootstrap (Architektur-Vorschlag Abschnitt 13.2): Solange kein
   * Benutzer existiert, wird bei **jedem** Start ein neues Token erzeugt und auf
   * stdout ausgegeben. Existiert bereits ein Benutzer, passiert hier nichts.
   */
  async function erststartVorbereiten(): Promise<void> {
    if (await benutzerVorhanden(pool)) {
      return;
    }
    const token = await neuesErststartTokenAnlegen(pool);
    erststartBlockAusgeben(erststartBlockBauen(token, basisUrl(env)));
  }

  const AUFRAEUM_INTERVALL_MS = 15 * 60 * 1000;

  /**
   * Aufräumen verfallener Konten und ggf. ein neues Erststart-Token erzeugen.
   *
   * Das Erststart-Token wird **nur erzeugt, wenn dieser Lauf etwas gelöscht hat**.
   * Ohne diese Bedingung würde `erststartVorbereiten()` bei jedem Tick ein neues
   * Token erzeugen, solange der Erststart nicht abgeschlossen ist — und dabei
   * das schon ausgegebene 24h-Token laufend entwerten. Beim Serverstart selbst
   * gibt es einen separaten Aufruf (unverändert).
   */
  async function verfalleneKontenAufraeumen(): Promise<number> {
    const anzahl = await verfalleneKontenMarkieren(pool, new Date());
    if (anzahl > 0) {
      app.log.info({ anzahl }, 'Verfallene Konten als gelöscht markiert');
    }
    return anzahl;
  }

  /**
   * Ein Lauf im festen Takt. Ein Lauf, der noch nicht fertig ist (langsamer SMTP-Server, volle Datenbank), wird nicht von
   * einem zweiten überholt; ein Fehler landet im Log und hält den Takt nicht an.
   */
  function imTakt(name: string, lauf: () => Promise<void>, taktMs: number): void {
    let laeuft = false;
    setInterval(() => {
      if (laeuft) {
        return;
      }
      laeuft = true;
      lauf()
        .catch((fehler: unknown) => {
          app.log.error(fehler, `${name}: Lauf gescheitert`);
        })
        .finally(() => {
          laeuft = false;
        });
    }, taktMs);
  }

  /** Der E-Mail-Zweitkanal (COPI-60) im Takt einer Minute. */
  function zweitkanalStarten(): void {
    if (!versand) {
      return;
    }
    const lauf = {
      pool,
      versand,
      basisUrl: basisUrl(env),
      fristMinuten: env.chatMailNachMinuten ?? ZWEITKANAL_FRIST_MINUTEN_STANDARD,
      log: app.log,
    };
    imTakt(
      'Zweitkanal',
      async () => {
        const ergebnis = await zweitkanalLaufen(lauf, new Date());
        if (ergebnis.gesendet > 0) {
          app.log.info({ gesendet: ergebnis.gesendet }, 'Zweitkanal: dringende, ungelesene Nachrichten per E-Mail gemeldet');
        }
      },
      ZWEITKANAL_TAKT_MS,
    );
  }

  /**
   * Die Zustellung der Ereignisse (COPI-259) im Takt von 30 Sekunden: Kanäle der Regeln, persönliche Wege und was der sofortige
   * Versuch nicht geschafft hat, mit den Wiederholungen aus `zustellung.ts`.
   */
  function zustellungStarten(): void {
    const abh = {
      pool,
      ...(versand ? { versand } : {}),
      senden: (url: string, init: RequestInit) => fetch(url, init),
      ...(tresor ? { tresor } : {}),
      zeitlimitMs: ZEITLIMIT_MS,
      basisUrl: basisUrl(env),
      betreiberInstanz: env.betreiberInstanz,
      ...(push ? { push: { konfiguration: push, versender: WEB_PUSH } } : {}),
      log: app.log,
    };
    imTakt(
      'Zustellung',
      async () => {
        const ergebnis = await zustellungLaufen(abh, new Date());
        if (ergebnis.zugestellt + ergebnis.fehlgeschlagen > 0) {
          app.log.info({ zugestellt: ergebnis.zugestellt, fehlgeschlagen: ergebnis.fehlgeschlagen }, 'Zustellung: Ereignisse bearbeitet');
        }
      },
      ZUSTELL_TAKT_MS,
    );
  }

  /**
   * Der Update-Planer (COPI-142) im Takt einer Minute: im Freigabemodus `automatisch` stellt er Anträge selbst. Im Log
   * stehen gestellte Anträge und Fehler; ein Versuch, den der Schleifenschutz abweist, bleibt still (er käme jede Minute).
   */
  function updatePlanerStarten(): void {
    imTakt(
      'Update-Planer',
      async () => {
        for (const versuch of await updatePlanerLaufen(pool, new Date(), env.wartungsfenster)) {
          const { modul, ziel, ergebnis } = versuch;
          if (ergebnis.ok) {
            app.log.info({ eingriff: ergebnis.id, modul, ziel }, 'Update-Planer: Antrag automatisch gestellt und freigegeben');
          } else if (ergebnis.grund === 'fehler') {
            app.log.error({ modul, ziel, grund: ergebnis.meldung }, 'Update-Planer: Antrag gescheitert');
          }
        }
      },
      PLANER_TAKT_MS,
    );
  }

  /** Neue Versionen installierter Module (COPI-261), die der Installer gefunden hat, im Takt einer Minute als Ereignis. */
  function modulUpdatesStarten(): void {
    imTakt(
      'Modul-Updates',
      () => modulUpdatesMelden({ pool, versand, jetzt: new Date(), log: app.log, betreiberInstanz: env.betreiberInstanz }),
      PLANER_TAKT_MS,
    );
  }

  /** Module zur Miete (COPI-261): Ende, baldiges Ruhen und Ruhen als Ereignis. */
  function modulMieteStarten(): void {
    imTakt('Modulmiete', () => modulMieteMelden({ pool, versand, jetzt: new Date(), log: app.log, betreiberInstanz: env.betreiberInstanz }), PLANER_TAKT_MS);
  }

  /** Gescheiterte Update-Anträge (COPI-261), im Takt einer Minute als Ereignis. */
  function updateFehlschlaegeStarten(): void {
    imTakt(
      'Gescheiterte Updates',
      () => updateFehlschlaegeMelden({ pool, versand, jetzt: new Date(), log: app.log, betreiberInstanz: env.betreiberInstanz }),
      PLANER_TAKT_MS,
    );
  }

  /** Module, deren Code dieser Start nicht geladen hat (COPI-261), im Takt einer Minute als Ereignis. */
  function modulCodeStoerungenStarten({ start }: GeladenerCode): void {
    imTakt(
      'Modulcode',
      () => modulCodeStoerungenMelden({ pool, versand, jetzt: new Date(), log: app.log, betreiberInstanz: env.betreiberInstanz }, start),
      PLANER_TAKT_MS,
    );
  }

  async function schemaSicherstellen(): Promise<void> {
    const warnung = code === undefined ? await schemaPruefen(pool) : code.schemaWarnung;
    if (warnung !== undefined) {
      app.log.warn(warnung);
    }
  }

  /**
   * Die Leserolle (COPI-261) darf im Schema `cockpit` nichts lesen, sonst schützt sie nichts: dann startet das Cockpit nicht. Ist sie nur
   * nicht erreichbar, startet es; installierte Module sind dann nicht lesbar.
   */
  async function leserolleSicherstellen(): Promise<void> {
    if (!leser) {
      return;
    }
    const ergebnis = await leserPruefen(leser);
    if (ergebnis === 'zu_viele_rechte') {
      process.stderr.write(`\nCOCKPIT STARTET NICHT\n${LESER_ZU_VIELE_RECHTE}\n\n`);
      process.exit(1);
    }
    if (ergebnis !== 'ok') {
      app.log.warn({ grund: ergebnis.fehler }, 'Leserolle nicht erreichbar (COCKPIT_LESER_URL) — installierte Module sind nicht lesbar.');
    }
  }

  /**
   * Selbstmeldung (COPI-39, ADR 13.1): Version und Digest dieses Cockpits in `cockpit.instanz`, **vor** dem
   * Lauschen — wer auf `/gesund` antwortet, hat sich gemeldet. Scheitert das Schreiben, startet das Cockpit nicht
   * (Exit 1): ohne Meldung ließe sich ein Update nie bestätigen.
   */
  async function instanzMeldenBeimStart(angaben: ReturnType<typeof instanzAngaben>): Promise<void> {
    for (const hinweis of angaben.hinweise) {
      app.log.warn(hinweis);
    }
    await instanzMelden(pool, angaben, new Date());
    app.log.info({ version: angaben.version, digest: angaben.digest ?? null }, 'Cockpit gemeldet');
  }

  /**
   * Der Erfolgsbeleg eines Updates (COPI-41), **nach** dem Lauschen (COPI-261): erledigt ist es erst, wenn das neue Cockpit
   * Anfragen annimmt — davor kann ein Skript oder Agent noch zurückstellen. Scheitert er, endet der Prozess (Exit 1), und
   * Docker versucht es erneut.
   */
  async function updateBelegenBeimStart(meldung: InstanzMeldung): Promise<void> {
    const erledigt = await updateBelegen(pool, meldung);
    if (erledigt !== undefined) {
      app.log.info({ eingriff: erledigt }, 'Update belegt: dieses Cockpit ist das Ziel des laufenden Eingriffs, er ist erledigt');
    }
  }

  /** Eine Meldung zum Modulcode; scheitert sie, startet das Cockpit trotzdem. */
  async function codeMelden(meldung: (geladen: GeladenerCode) => Promise<void>): Promise<void> {
    if (code === undefined) {
      return;
    }
    try {
      await meldung(code);
    } catch (fehler) {
      app.log.error(fehlerFuerLog(fehler), 'Modulcode: Meldung nicht gespeichert');
    }
  }

  async function codeModuleMelden({ start, ergebnis }: GeladenerCode): Promise<void> {
    for (const { manifest } of ergebnis.geladen) {
      app.log.info({ modul: manifest.kennung, version: manifest.version }, 'Modulcode geladen');
    }
    for (const { kennung, grund } of ergebnis.gescheitert) {
      app.log.error({ modul: kennung, grund }, 'Modulcode nicht geladen');
    }
    await moduleMelden(pool, start, ergebnis);
  }

  // Was dieses Cockpit über sich meldet, und womit es nach dem Lauschen ein Update belegt.
  const meldung = instanzAngaben(
    { nodeEnv: env.nodeEnv, version: env.imageVersion, commit: env.imageCommit, digest: env.imageDigest },
    paketVersionLesen(),
  );
  schemaSicherstellen()
    .then(() => leserolleSicherstellen())
    .then(() => instanzMeldenBeimStart(meldung))
    .then(() => verfalleneKontenAufraeumen())
    .then(() => erststartVorbereiten())
    .then(() => codeMelden(codeModuleMelden))
    .then(() => app.listen({ port: env.port, host: env.host }))
    .then(() => {
      app.log.info(`Cockpit hört auf ${env.host}:${env.port}`);
      if (code !== undefined) {
        bereitMelden();
        void codeMelden(({ start }) => lauschenMelden(pool, start));
      }
    })
    .then(() => updateBelegenBeimStart(meldung))
    .then(() => {
      setInterval(() => {
        void verfalleneKontenAufraeumen().then((anzahl) => {
          if (anzahl > 0) {
            return erststartVorbereiten();
          }
        });
      }, AUFRAEUM_INTERVALL_MS);
      zweitkanalStarten();
      updatePlanerStarten();
      modulUpdatesStarten();
      modulMieteStarten();
      updateFehlschlaegeStarten();
      if (code !== undefined) {
        modulCodeStoerungenStarten(code);
      }
      zustellungStarten();
    })
    .catch((error: unknown) => {
      app.log.error(error);
      process.exit(1);
    });
}

/**
 * Ist diese Datei der Einstieg des Prozesses (`node dist/server/index.js`) und nicht nur importiert? Wer sie
 * importiert (etwa der Einstieg eines erweiternden Projekts), startet selbst. `metaUrl` ist `import.meta.url` des Einstiegs.
 */
export function istEinstieg(metaUrl: string): boolean {
  const aufgerufen = process.argv[1];
  if (aufgerufen === undefined) {
    return false;
  }
  try {
    return realpathSync(aufgerufen) === realpathSync(fileURLToPath(metaUrl));
  } catch {
    return false;
  }
}

if (istEinstieg(import.meta.url)) {
  cockpitStarten();
}
