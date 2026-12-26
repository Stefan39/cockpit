/**
 * Verwaltung → System → Module (COPI-261): Modul-Pakete hinzufügen.
 *
 *   * `GET  /verwaltung/system/module` — installierte Module mit Version und Herkunft, offene und gescheiterte Anträge, Zustand
 *     des Installers.
 *   * `GET|POST /verwaltung/system/module/hinzufuegen` — Adresse und Version; der POST legt die Prüfung an (`303` auf ihre Seite).
 *   * `GET  /verwaltung/system/module/pruefung/:id` — was der Installer gefunden hat, danach der Stand des Antrags.
 *   * `POST …/pruefung/:id/installieren` und `…/zurueckziehen`.
 *   * `POST /verwaltung/system/updates/module/:kennung/pruefen` — „Update prüfen": die vom Installer gefundene Version prüfen lassen.
 *   * `POST /verwaltung/system/updates/module/suchen` — „Jetzt prüfen": nach neuen Versionen suchen lassen.
 *   * `POST /verwaltung/system/module/lizenz` — „Jetzt prüfen": die Lizenzdatei neu lesen lassen (COPI-261).
 *
 * **Das Cockpit holt und installiert nichts.** Es fragt eine Prüfung an und stellt einen Antrag (`cockpit.eingriff`); beides
 * führt der Installer aus.
 *
 * **Wer:** auf jeder Route das Recht `module_installieren`, sonst `403`; POSTs dazu mit belegter Herkunft. Beim Installieren
 * zusätzlich die signierte Bestätigung über genau Commit und Inhaltssumme der Prüfung, bei fremder Quelle: nur ein Betriebs-Admin,
 * mit gesetztem Häkchen, und eine frische Anmeldung; ist sie älter, geht die Bestätigung mit einem zweiten Faktor direkt in der
 * Aktion (`../frische.ts`). Alles wird beim Installieren neu geprüft, nicht nur beim Anzeigen.
 */
import { randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { hatRecht, ROLLE_ADMIN, ROLLE_BETREUER, type Zugang, type ZugangLesen } from '../../auth/berechtigung.js';
import { frischAngemeldet } from '../../auth/benutzer-bearbeiten.js';
import { bestaetigungAusstellen, bestaetigungPruefen } from '../../auth/bestaetigung.js';
import { herkunftBelegt } from '../../auth/herkunft.js';
import { installerZustand, type InstallerZustand } from '../../installer/installer-speicher.js';
import { zeitText } from '../../chat/ansicht.js';
import { lizenzAnfordern, lizenzPruefungLesen, type LizenzPruefung } from '../../module/lizenz-speicher.js';
import { lizenzStand, lizenzText } from '../../module/lizenz.js';
import { modulRuht } from '../../module/sichtbarkeit.js';
import { pruefungAnfragen, pruefungAnfragenEinmal, pruefungLesen, type PruefungDaten } from '../../installer/pruefung-speicher.js';
import { paketStaendeLesen, suchenAnfordern } from '../../installer/quelle-stand-speicher.js';
import { quelleLesen } from '../../installer/quelle.js';
import { codeZustand, verzeichnisZustand, type CodeLauf } from '../../module/code/zustand.js';
import { einstellungenLesen } from '../../module/einstellungen-speicher.js';
import { modulEinstellungenAnsicht } from '../../module/einstellungen.js';
import { INSTALLATION_STATUS_TEXT, paketAnsicht, type PruefungSchritte } from '../../module/installation-ansicht.js';
import { istSemver, type ModulManifest } from '../../module/manifest/schema.js';
import { aktiveModuleNachsichtig, type AktivesModul } from '../../module/modul-speicher.js';
import { modulZugriffErlaubt } from '../../module/sichtbarkeit.js';
import { paketAngebot } from '../../status/modul-updates.js';
import { antragModus, freigabeModusLesen, istAntragModus, type AntragModus } from '../../status/freigabe-modus.js';
import { aktiveInhaltSumme, herkunftJeModul, installationenLesen, installationZurPruefung, istOffen, neuerePruefung, type Installation } from '../../status/modul-installation-speicher.js';
import { modulInstallationBeantragen, offenerAntragVorhanden, updateZurueckziehen } from '../../status/update-antrag-speicher.js';
import type { Frische } from '../frische.js';
import { navigationFuerZugang } from '../navigation.js';
import { text } from './formular.js';
import { fehlendeNamen } from './modul-einrichten-ansicht.js';
import { nichtGefunden } from './neutral.js';
import { UPDATES_MODULE_PFAD } from './updates-leiste.js';
import { moduleLesen } from './updates-reiter.js';

export const MODULE_VERWALTUNG_PFAD = '/verwaltung/system/module';
const HINZUFUEGEN_PFAD = `${MODULE_VERWALTUNG_PFAD}/hinzufuegen`;
const PRUEFUNG_PFAD = `${MODULE_VERWALTUNG_PFAD}/pruefung`;
/** Nur Nummern: sonst fienge `pruefung/:id` die Einrichten-Seite eines Moduls mit der Kennung `pruefung` ab. */
const ID = ':id(^\\d+$)';

export interface VerwaltungModuleAbhaengigkeiten {
  readonly pool: pg.Pool;
  readonly zugangLesen: ZugangLesen;
  readonly jetzt: () => Date;
  readonly frische: Frische;
  /** Was dieser Start vom Code der Module geladen hat; ohne Modulverzeichnis `undefined`. */
  readonly codeLauf: CodeLauf | undefined;
  /** Der Host aus `COCKPIT_PRIVATE_QUELLE`; ohne Angabe nur GitHub. */
  readonly privateQuelle?: string | undefined;
}

const ZWECK = 'modul-installieren';

/** Höchstens so viel einer falschen Eingabe kommt zurück ins Feld. */
const EINGABE_HOECHSTENS = 200;

const NUMMER = /^[1-9][0-9]{0,14}$/;

/** Sekunden, nach denen sich eine wartende Seite ohne Skript neu lädt. */
const NEU_LADEN_PRUEFUNG = 3;
const NEU_LADEN_ANTRAG = 5;

const INSTALLER_TEXT: Readonly<Record<InstallerZustand, string>> = {
  verbunden: 'Der Installer ist verbunden.',
  fehlt: 'Der Installer meldet sich nicht. Er läuft nicht oder noch mit einer älteren Version. Bitte wenden Sie sich an Ihren Betreuer; die Einrichtung steht im Betreuer-Handbuch unter „Ersteinrichtung“, Abschnitt „Installer einrichten“.',
  nie: 'Auf dieser Instanz ist der Installer nicht eingerichtet, deshalb lassen sich hier keine Module hinzufügen; die Einrichtung steht im Betreuer-Handbuch unter „Ersteinrichtung“, Abschnitt „Installer einrichten“.',
};

/** Wer bei Rückfrage freigibt (COPI-261): ohne einen Agenten, der Installationen kennt, wartet ein Antrag ohne Ende. */
function rueckfrageText(darfUmstellen: boolean, beantragt: boolean): string {
  return [
    'Freigabe mit Rückfrage: Installiert wird erst, wenn ein Agent den Antrag freigibt, der Modul-Installationen abholt und bei Ihnen zurückfragt.',
    'Haben Sie keinen solchen Agenten, wartet der Antrag, bis ihn jemand zurückzieht. Dann muss der Freigabemodus für Module auf „Direkt installieren“ stehen: Verwaltung → Updates, Reiter „Module“, „Freigabe von Updates“.',
    ...(darfUmstellen ? [] : ['Umstellen kann das Ihr Betreuer.']),
    beantragt ? 'Nach dem Umstellen ziehen Sie diesen Antrag zurück und prüfen das Paket neu: für ihn gilt weiter die Rückfrage.' : 'Bis zur Freigabe lässt sich der Antrag zurückziehen.',
  ].join(' ');
}

/** Den Freigabemodus stellt um, wer den Abschnitt unter Verwaltung → Updates sieht (`routes/freigabe-modus.ts`). */
function darfModusUmstellen(zugang: Zugang): boolean {
  return hatRecht(zugang, 'update_beantragen') && hatRecht(zugang, 'technik_sehen');
}

const FEHLER = {
  recht: 'Diese Seite ist für dieses Konto nicht erlaubt.',
  fremd: 'Module aus fremden Quellen installiert nur ein Betriebs-Admin.',
  bestaetigung: 'Die Bestätigung ist abgelaufen oder ungültig. Bitte prüfen Sie die Seite und bestätigen Sie noch einmal.',
  haekchenCode: 'Bitte setzen Sie das Häkchen „Ich vertraue diesem Herausgeber.“: Ohne diese Zustimmung wird kein eigener Code aus einer fremden Quelle installiert.',
  haekchen: 'Bitte setzen Sie das Häkchen: das Modul stammt aus einer fremden Quelle.',
  nichtGeprueft: 'Diese Prüfung lässt sich nicht installieren. Bitte lassen Sie das Paket neu prüfen.',
  benutzt: 'Zu dieser Prüfung gibt es schon einen Antrag. Für einen neuen lassen Sie das Paket noch einmal prüfen.',
  neuer: 'Es gibt eine neuere Prüfung dieses Moduls. Bestätigen Sie dort.',
  offen: 'Für dieses Modul ist schon eine Installation oder ein Update offen.',
  modus: 'Der Freigabemodus wurde inzwischen umgestellt. Bitte prüfen Sie, wie dieser Antrag freigegeben wird, und bestätigen Sie noch einmal.',
  nichtZurueck: 'Dieser Antrag lässt sich nicht mehr zurückziehen: er ist schon freigegeben, gestartet oder abgeschlossen.',
  version: 'Bitte geben Sie die Version so an, wie das Modul sie nennt, zum Beispiel 1.2.0.',
  gescheitert: 'Das hat nicht geklappt, es wurde nichts geändert. Bitte versuchen Sie es später noch einmal.',
} as const;

/** Rückmeldung zu „Jetzt prüfen“ der Lizenzdatei. */
const LIZENZ_HINWEIS: Readonly<Record<string, string>> = {
  vorgemerkt: 'Die Prüfung der Lizenz ist vorgemerkt. Laden Sie die Seite gleich neu.',
  schon: 'Eine Prüfung ist schon vorgemerkt, oder die letzte ist keine Minute her.',
};

const NICHT_GENANNT = 'Die Lizenzdatei nennt dieses Modul nicht. Der letzte Stand bleibt.';

/** Die Zeilen zur Lizenz eines Moduls aus der privaten Quelle (COPI-261); für andere `undefined`. */
function lizenzAnsicht({ kennung, lizenz, manifest }: AktivesModul, pruefung: LizenzPruefung, jetzt: Date) {
  if (lizenz === undefined) {
    return undefined;
  }
  const { art } = lizenzStand(lizenz, jetzt);
  // Während des Vorrangs ist noch nichts gesperrt: dann auch kein Ruhen behaupten.
  if (art === 'ruht' && !modulRuht({ lizenz }, jetzt)) {
    return { text: 'Lizenz wird gerade geprüft.', stoert: false, hinweis: undefined };
  }
  return {
    text: lizenzText(lizenz, manifest?.herausgeber ?? 'den Herausgeber', jetzt),
    stoert: art === 'ruht' || art === 'keine-verbindung',
    hinweis: pruefung.gelesenAm === undefined || pruefung.genannt.includes(kennung) ? undefined : NICHT_GENANNT,
  };
}

/** Der Abschnitt zum Lesen der Datei: nur mit privater Quelle oder einem Modul von dort. */
function lizenzAbschnitt(sichtbar: boolean, { gelesenAm, fehler, offen }: LizenzPruefung, jetzt: Date) {
  if (!sichtbar) {
    return undefined;
  }
  return { gelesen: gelesenAm === undefined ? 'Noch nicht gelesen.' : `Zuletzt gelesen: ${zeitText(gelesenAm, jetzt)}.`, fehler, offen };
}

export function darfModuleInstallieren(zugang: Zugang | undefined): zugang is Zugang {
  return zugang !== undefined && hatRecht(zugang, 'module_installieren');
}

/** Eine fremde Quelle braucht einen Betriebs-Admin; auf der Betreiber-Instanz ist der Betreuer zugleich einer. */
function fremdeQuelleErlaubt(zugang: Zugang): boolean {
  return zugang.rolle === ROLLE_ADMIN || (zugang.betreiberInstanz === true && zugang.rolle === ROLLE_BETREUER);
}

/** Warum diese Prüfung jetzt nicht bestätigt werden kann. */
interface Sperre {
  readonly status: 403 | 409;
  readonly text: string;
  /** Die Nummer der neueren Prüfung. */
  readonly neuer?: number;
}

/** Alles, was die Prüfseite und das Installieren über eine Prüfung wissen. */
interface Lage {
  readonly pruefung: PruefungDaten;
  readonly installer: InstallerZustand;
  readonly antrag: Installation | undefined;
  readonly manifest: ModulManifest | undefined;
  /** Die aktive Version dieses Moduls; fehlt auch, wenn ihr Block ungültig ist. */
  readonly modul: AktivesModul | undefined;
  /** Die Kennungen aller aktiven Module mit kaputter Zeile. */
  readonly ungueltig: readonly string[];
}

interface Zusatz {
  readonly status?: number;
  readonly fehler?: string;
}

type Formular = Record<string, unknown> | undefined;
type MitNummer = { Params: { id: string }; Body: Formular };

/** Was alle Seiten unter Verwaltung → Module gemeinsam haben: Ausgabe, Hinweisseite und die Prüfung von Recht und Herkunft. */
export function moduleSeiten(app: FastifyInstance, zugangLesen: ZugangLesen) {
  async function senden(reply: FastifyReply, zugang: Zugang, vorlage: string, daten: Record<string, unknown>, status = 200): Promise<FastifyReply> {
    const html = await app.render(vorlage, { nav: navigationFuerZugang('verwaltung', zugang, MODULE_VERWALTUNG_PFAD), ...daten });
    return reply.code(status).type('text/html; charset=utf-8').header('cache-control', 'no-store').send(html);
  }

  function hinweisSeite(reply: FastifyReply, zugang: Zugang, status: 403 | 409 | 500, meldung: string): Promise<FastifyReply> {
    return senden(reply, zugang, 'benutzer-hinweis.eta', { titel: status === 403 ? 'Nicht erlaubt' : 'Nicht gespeichert', text: meldung, zurueck: MODULE_VERWALTUNG_PFAD }, status);
  }

  /** Recht auf jeder Route, beim Schreiben auch die Herkunft. */
  async function nurMitRecht(request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply | undefined> {
    const zugang = await zugangLesen(request);
    const { origin, referer, host } = request.headers;
    if (darfModuleInstallieren(zugang) && (request.method === 'GET' || herkunftBelegt(origin, referer, host))) {
      return undefined;
    }
    request.log.warn('Module: Anfrage abgewiesen (Recht oder Herkunft)');
    return hinweisSeite(reply, zugang, 403, FEHLER.recht);
  }

  return { senden, hinweisSeite, nurMitRecht };
}

export function registriereVerwaltungModuleRouten(app: FastifyInstance, abhaengigkeiten: VerwaltungModuleAbhaengigkeiten): void {
  const { pool, zugangLesen, jetzt, frische, codeLauf, privateQuelle } = abhaengigkeiten;
  // Nur im Speicher dieses Prozesses: nach einem Neustart gilt keine alte Bestätigung mehr.
  const schluessel = randomBytes(32);
  const { senden, hinweisSeite, nurMitRecht } = moduleSeiten(app, zugangLesen);

  /** Ein Fehler der Datenbank beim Schreiben: nach außen ein fester Satz, in den Log nur die Meldung. */
  function gescheitert(request: FastifyRequest, reply: FastifyReply, zugang: Zugang, fehler: unknown): Promise<FastifyReply> {
    request.log.error({ grund: fehler instanceof Error ? fehler.message : 'unbekannt' }, 'Modul-Installation: Schreiben fehlgeschlagen');
    return hinweisSeite(reply, zugang, 500, FEHLER.gescheitert);
  }

  async function lageLesen(id: string): Promise<Lage | undefined> {
    const pruefung = NUMMER.test(id) ? await pruefungLesen(pool, Number(id)) : undefined;
    if (pruefung === undefined) {
      return undefined;
    }
    const manifest = pruefung.manifest as ModulManifest | undefined;
    const [installer, antrag, { module, ungueltig }] = await Promise.all([installerZustand(pool, jetzt()), installationZurPruefung(pool, pruefung.id), aktiveModuleNachsichtig(pool)]);
    return { pruefung, installer, antrag, manifest, ungueltig, modul: module.find((modul) => modul.kennung === manifest?.kennung) };
  }

  /** `undefined`: bestätigen geht. Die Rechte zuerst, dann der Stand. */
  async function sperre(zugang: Zugang, { pruefung, installer, antrag, manifest }: Lage): Promise<Sperre | undefined> {
    if (pruefung.fremd !== false && !fremdeQuelleErlaubt(zugang)) {
      return { status: 403, text: FEHLER.fremd };
    }
    if (pruefung.status !== 'geprueft' || manifest === undefined) {
      return { status: 409, text: FEHLER.nichtGeprueft };
    }
    if (antrag !== undefined) {
      return { status: 409, text: FEHLER.benutzt };
    }
    const neuer = await neuerePruefung(pool, pruefung.id, manifest.kennung);
    if (neuer !== undefined) {
      return { status: 409, text: FEHLER.neuer, neuer };
    }
    if (await offenerAntragVorhanden(pool, manifest.kennung)) {
      return { status: 409, text: FEHLER.offen };
    }
    return installer === 'verbunden' ? undefined : { status: 409, text: INSTALLER_TEXT[installer] };
  }

  const inhalt = (zugang: Zugang, pruefung: PruefungDaten): string[] => [zugang.benutzerId ?? '', String(pruefung.id), pruefung.commit ?? '', pruefung.inhaltSumme ?? ''];

  function antragAnsicht(zugang: Zugang, { antrag, modul, installer }: Lage) {
    if (antrag === undefined) {
      return undefined;
    }
    return {
      status: antrag.status,
      text: INSTALLATION_STATUS_TEXT[antrag.status],
      grund: antrag.grund,
      zurueckziehbar: antrag.status === 'beantragt' || (antrag.status === 'freigegeben' && antrag.freigabeModus === 'direkt'),
      rueckfrage: antrag.status === 'beantragt' ? rueckfrageText(darfModusUmstellen(zugang), true) : undefined,
      neuPruefen: (antrag.status === 'fehlgeschlagen' || antrag.status === 'zurueckgezogen') && installer === 'verbunden',
      modul: antrag.status === 'erledigt' && modul !== undefined && modulZugriffErlaubt(zugang, modul) ? `/module/${modul.kennung}` : undefined,
    };
  }

  /** Die Seite lädt sich nur, solange der Installer etwas tut und sich meldet. */
  function neuLaden({ pruefung, installer, antrag }: Lage): string | undefined {
    const laeuft = antrag?.status === 'freigegeben' || antrag?.status === 'laeuft';
    if (installer !== 'verbunden' || (pruefung.status !== 'offen' && !laeuft)) {
      return undefined;
    }
    // Mit Adresse: nach einem POST lüde die Seite sonst dessen Adresse, und die gibt es nur für POST.
    return `${String(pruefung.status === 'offen' ? NEU_LADEN_PRUEFUNG : NEU_LADEN_ANTRAG)}; url=${PRUEFUNG_PFAD}/${String(pruefung.id)}`;
  }

  /** `automatisch` zählt als Rückfrage (ADR 0004). */
  async function angekuendigterModus(): Promise<AntragModus> {
    const eingestellt = await freigabeModusLesen(pool, 'module');
    return antragModus(eingestellt, eingestellt === 'direkt');
  }

  async function pruefSeite(reply: FastifyReply, zugang: Zugang, lage: Lage, zusatz: Zusatz = {}): Promise<FastifyReply> {
    const { pruefung, installer, antrag, manifest, modul, ungueltig } = lage;
    if (ungueltig.length > 0) {
      reply.log.warn({ module: ungueltig }, 'Ungültiges Modul-Manifest');
    }
    const gesperrt = antrag === undefined && pruefung.status === 'geprueft' ? await sperre(zugang, lage) : undefined;
    const bestaetigen = antrag === undefined && pruefung.status === 'geprueft' && gesperrt === undefined;
    // Nach der Installation ist die aktive Version die geprüfte: dann gibt es nichts zu vergleichen.
    const bisher = antrag?.status === 'erledigt' ? undefined : modul?.manifest;
    const schritte = (pruefung.schritte ?? {}) as PruefungSchritte;
    // Mit Antrag zählt der Stand bei der Prüfung: nach einer Installation trägt die aktive Version immer diese Summe.
    const unveraendert = antrag === undefined ? manifest !== undefined && (await aktiveInhaltSumme(pool, manifest.kennung)) === pruefung.inhaltSumme : schritte.unveraendert === true;
    return senden(
      reply,
      zugang,
      'verwaltung-modul-pruefung.eta',
      {
        titel: 'Modul prüfen',
        neuLaden: neuLaden(lage),
        pruefung,
        installer,
        installerText: INSTALLER_TEXT[installer],
        paket: manifest === undefined ? undefined : paketAnsicht(manifest, schritte, bisher),
        unveraendert,
        code: codeHinweis(manifest, pruefung, schritte) ?? (bisher?.code === undefined ? undefined : CODE_HINWEIS.entfaellt),
        mitCode: manifest?.code !== undefined,
        kaputt: ungueltig.find((kennung) => kennung === manifest?.kennung),
        umstellbar: darfModusUmstellen(zugang),
        antrag: antragAnsicht(zugang, lage),
        sperre: gesperrt,
        fehler: zusatz.fehler,
        bestaetigen: bestaetigen
          ? {
              modus: await angekuendigterModus(),
              rueckfrage: rueckfrageText(darfModusUmstellen(zugang), false),
              ...bestaetigungAusstellen(schluessel, ZWECK, inhalt(zugang, pruefung), jetzt()),
            }
          : undefined,
      },
      zusatz.status,
    );
  }

  /** Nach einem POST: die Seite zum Stand, der jetzt gilt, nicht zu dem vor dem Versuch. */
  async function nachVersuch(reply: FastifyReply, zugang: Zugang, lage: Lage, zusatz: Zusatz): Promise<FastifyReply> {
    return pruefSeite(reply, zugang, (await lageLesen(String(lage.pruefung.id))) ?? lage, zusatz);
  }

  async function hinzufuegenSeite(reply: FastifyReply, zugang: Zugang, status = 200, eingabe: { quelle?: string; version?: string; fehler?: string } = {}): Promise<FastifyReply> {
    const installer = await installerZustand(pool, jetzt());
    return senden(reply, zugang, 'verwaltung-modul-hinzufuegen.eta', { titel: 'Modul hinzufügen', installer, installerText: INSTALLER_TEXT[installer], privateQuelle, ...eingabe }, status);
  }

  /** Konto und Prüfung eines POSTs auf eine Prüfseite; sonst ist die neutrale 404 schon gesendet. */
  async function zurAktion(request: FastifyRequest<MitNummer>, reply: FastifyReply): Promise<{ zugang: Zugang; konto: string; lage: Lage } | undefined> {
    const zugang = await zugangLesen(request);
    const lage = await lageLesen(request.params.id);
    const konto = zugang.benutzerId;
    if (lage === undefined || konto === undefined) {
      await nichtGefunden(app, reply);
      return undefined;
    }
    return { zugang, konto, lage };
  }

  app.get<{ Querystring: { antrag?: unknown; lizenz?: unknown } }>(MODULE_VERWALTUNG_PFAD, { preHandler: nurMitRecht }, async (request, reply) => {
    const zugang = await zugangLesen(request);
    const [installer, { module, ungueltig }, herkunft, antraege, pruefung] = await Promise.all([
      installerZustand(pool, jetzt()),
      moduleLesen(reply, pool),
      herkunftJeModul(pool),
      installationenLesen(pool),
      lizenzPruefungLesen(pool),
    ]);
    // Ein kaputtes Modul steht einmal da, als solches.
    const heil = module.filter((modul) => !ungueltig.includes(modul.kennung));
    return senden(reply, zugang, 'verwaltung-system-module.eta', {
      titel: 'Module',
      installer,
      installerText: INSTALLER_TEXT[installer],
      hinweis: request.query.antrag === 'zurueckgezogen' ? 'Antrag zurückgezogen.' : LIZENZ_HINWEIS[text(request.query.lizenz)],
      lizenz: lizenzAbschnitt(privateQuelle !== undefined || heil.some((modul) => modul.lizenz !== undefined), pruefung, jetzt()),
      fehler: request.query.antrag === 'nicht-zurueckgezogen' ? FEHLER.nichtZurueck : undefined,
      ungueltig,
      // Wie der Zustand des Servers sonst auch: nur für die Technik.
      verzeichnis: hatRecht(zugang, 'technik_sehen') ? await verzeichnisZustand(pool, codeLauf) : undefined,
      module: await Promise.all(
        heil.map(async (modul) => ({
          ...installiertAnsicht(zugang, modul, herkunft.get(modul.kennung), privateQuelle),
          code: modul.manifest?.code === undefined ? undefined : codeZustand(codeLauf, modul.kennung, modul.inhaltSumme),
          lizenz: lizenzAnsicht(modul, pruefung, jetzt()),
          ...(await einrichtenAnsicht(pool, modul)),
        })),
      ),
      antraege: antraege
        .filter((antrag) => istOffen(antrag) || antrag.status === 'fehlgeschlagen')
        .map((antrag) => ({ ...antrag, stand: INSTALLATION_STATUS_TEXT[antrag.status] })),
    });
  });

  app.get(HINZUFUEGEN_PFAD, { preHandler: nurMitRecht }, async (request, reply) => hinzufuegenSeite(reply, await zugangLesen(request)));

  app.post<{ Body: Formular }>(HINZUFUEGEN_PFAD, { preHandler: nurMitRecht }, async (request, reply) => {
    const zugang = await zugangLesen(request);
    const konto = zugang.benutzerId;
    const quelle = text(request.body?.['quelle']).slice(0, EINGABE_HOECHSTENS);
    const version = text(request.body?.['version']).slice(0, EINGABE_HOECHSTENS).replace(/^v/, '');
    if (konto === undefined) {
      return hinweisSeite(reply, zugang, 403, FEHLER.recht);
    }
    if ((await installerZustand(pool, jetzt())) !== 'verbunden') {
      return hinzufuegenSeite(reply, zugang, 409);
    }
    const gelesen = quelleLesen(quelle, privateQuelle);
    const fehler = gelesen.ok ? (istSemver(version) ? undefined : FEHLER.version) : gelesen.grund;
    if (fehler !== undefined) {
      return hinzufuegenSeite(reply, zugang, 400, { quelle, version, fehler });
    }
    const id = await pruefungAnfragen(pool, { quelle, version, konto });
    request.log.info({ pruefung: id }, 'Modul-Prüfung angefragt');
    return reply.redirect(`${PRUEFUNG_PFAD}/${String(id)}`, 303);
  });

  app.get<{ Params: { id: string } }>(`${PRUEFUNG_PFAD}/${ID}`, { preHandler: nurMitRecht }, async (request, reply) => {
    const lage = await lageLesen(request.params.id);
    if (lage === undefined) {
      await nichtGefunden(app, reply);
      return reply;
    }
    return pruefSeite(reply, await zugangLesen(request), lage);
  });

  app.post<MitNummer>(`${PRUEFUNG_PFAD}/${ID}/installieren`, { preHandler: frische.kette(nurMitRecht) }, async (request, reply) => {
    const ziel = await zurAktion(request, reply);
    if (ziel === undefined) {
      return reply;
    }
    const { zugang, konto, lage } = ziel;
    const gesperrt = await sperre(zugang, lage);
    const { pruefung, manifest } = lage;
    if (gesperrt !== undefined || manifest === undefined) {
      return hinweisSeite(reply, zugang, gesperrt?.status ?? 409, gesperrt?.text ?? FEHLER.nichtGeprueft);
    }
    const formular = request.body ?? {};
    if (!bestaetigungPruefen(schluessel, { bis: formular['bis'], token: formular['token'] }, ZWECK, inhalt(zugang, pruefung), jetzt())) {
      request.log.warn('Modul-Installation: Bestätigung ungültig oder abgelaufen');
      return nachVersuch(reply, zugang, lage, { status: 403, fehler: FEHLER.bestaetigung });
    }
    if (pruefung.fremd !== false && formular['vertraut'] !== 'ja') {
      return nachVersuch(reply, zugang, lage, { status: 400, fehler: manifest.code === undefined ? FEHLER.haekchen : FEHLER.haekchenCode });
    }
    if (!frischAngemeldet(zugang, jetzt())) {
      return frische.verlangen(request, reply, zugang, { anlass: 'Sie möchten ein Modul installieren.', zurueck: `${PRUEFUNG_PFAD}/${String(pruefung.id)}` });
    }
    const erwartet: AntragModus = istAntragModus(formular['modus']) ? formular['modus'] : 'rueckfrage';
    let ergebnis;
    try {
      ergebnis = await modulInstallationBeantragen(pool, { modul: manifest.kennung, pruefung: pruefung.id, kontoId: konto, erwartet });
    } catch (fehler) {
      return gescheitert(request, reply, zugang, fehler);
    }
    if (!ergebnis.ok) {
      // `gesperrt`: seit dem Lesen neuer geprüft oder benutzt; die Seite nennt dann selbst den Grund.
      const fehler = { modus: FEHLER.modus, offen: FEHLER.offen, gesperrt: undefined }[ergebnis.grund];
      return nachVersuch(reply, zugang, lage, { status: 409, ...(fehler === undefined ? {} : { fehler }) });
    }
    request.log.info({ eingriff: ergebnis.id, modul: manifest.kennung, modus: ergebnis.modus }, 'Modul-Installation beantragt');
    return reply.redirect(`${PRUEFUNG_PFAD}/${String(pruefung.id)}`, 303);
  });

  app.post(`${MODULE_VERWALTUNG_PFAD}/lizenz`, { preHandler: nurMitRecht }, async (request, reply) => {
    const zugang = await zugangLesen(request);
    if (zugang.benutzerId === undefined) {
      return hinweisSeite(reply, zugang, 403, FEHLER.recht);
    }
    const vorgemerkt = await lizenzAnfordern(pool, zugang.benutzerId);
    return reply.redirect(`${MODULE_VERWALTUNG_PFAD}?lizenz=${vorgemerkt ? 'vorgemerkt' : 'schon'}`, 303);
  });

  app.post(`${UPDATES_MODULE_PFAD}/suchen`, { preHandler: nurMitRecht }, async (request, reply) => {
    if ((await installerZustand(pool, jetzt())) !== 'verbunden') {
      return reply.redirect(`${UPDATES_MODULE_PFAD}?suche=ohne-installer`, 303);
    }
    const zugang = await zugangLesen(request);
    if (zugang.benutzerId === undefined) {
      return hinweisSeite(reply, zugang, 403, FEHLER.recht);
    }
    const vorgemerkt = await suchenAnfordern(pool, zugang.benutzerId);
    request.log.info({ vorgemerkt }, 'Suche nach neuen Modul-Versionen angefordert');
    return reply.redirect(`${UPDATES_MODULE_PFAD}?suche=${vorgemerkt > 0 ? 'angefordert' : 'nichts'}`, 303);
  });

  // Quelle und Version kommen aus dem Stand der Suche, nie aus dem Formular.
  app.post<{ Params: { kennung: string } }>(`${UPDATES_MODULE_PFAD}/:kennung/pruefen`, { preHandler: nurMitRecht }, async (request, reply) => {
    const konto = (await zugangLesen(request)).benutzerId;
    const { kennung } = request.params;
    const installer = await installerZustand(pool, jetzt());
    const stand = (await paketStaendeLesen(pool)).find((eintrag) => eintrag.kennung === kennung);
    if (konto === undefined || stand === undefined || !paketAngebot(stand, installer)) {
      return reply.redirect(`${UPDATES_MODULE_PFAD}?pruefen=nicht-moeglich`, 303);
    }
    const id = await pruefungAnfragenEinmal(pool, { quelle: `https://${stand.quelle}`, version: stand.neueste, konto }, kennung);
    request.log.info({ pruefung: id, modul: kennung }, 'Modul-Prüfung für ein Update angefragt');
    return reply.redirect(`${PRUEFUNG_PFAD}/${String(id)}`, 303);
  });

  app.post<MitNummer>(`${PRUEFUNG_PFAD}/${ID}/zurueckziehen`, { preHandler: nurMitRecht }, async (request, reply) => {
    const ziel = await zurAktion(request, reply);
    if (ziel === undefined) {
      return reply;
    }
    const { zugang, konto, lage } = ziel;
    let zurueckgezogen: unknown;
    try {
      zurueckgezogen = lage.antrag === undefined ? undefined : await updateZurueckziehen(pool, lage.antrag.id, konto);
    } catch (fehler) {
      return gescheitert(request, reply, zugang, fehler);
    }
    if (lage.antrag === undefined || zurueckgezogen === undefined) {
      return nachVersuch(reply, zugang, lage, { status: 409, fehler: FEHLER.nichtZurueck });
    }
    request.log.info({ eingriff: lage.antrag.id }, 'Modul-Installation zurückgezogen');
    return reply.redirect(`${PRUEFUNG_PFAD}/${String(lage.pruefung.id)}`, 303);
  });
}

const CODE_HINWEIS = {
  eigen: 'Dieses Modul bringt eigenen Code mit. Die Signatur ist gültig. Nach der Installation startet das Cockpit kurz neu.',
  fremd: 'Dieses Modul bringt eigenen Code aus einer fremden Quelle mit. Er kann alles lesen, was das Cockpit lesen kann, auch Zugangsdaten. Installieren Sie es nur, wenn Sie dem Herausgeber vertrauen.',
  entfaellt: 'Die installierte Version bringt eigenen Code mit, diese nicht mehr. Nach der Installation startet das Cockpit kurz neu.',
} as const;

/** Was zum Code eines Pakets zu sagen ist. Ob es welchen hat, sagt das Manifest; ohne Befund einer gültigen Signatur gilt er als fremd. */
function codeHinweis(manifest: ModulManifest | undefined, { fremd }: PruefungDaten, { code }: PruefungSchritte): string | undefined {
  if (manifest?.code === undefined) {
    return undefined;
  }
  return fremd === false && code?.signatur === 'gueltig' ? CODE_HINWEIS.eigen : CODE_HINWEIS.fremd;
}

/** Ein aktives Modul in der Liste; verlinkt ist nur, was das Konto sehen darf. */
function installiertAnsicht(zugang: Zugang, modul: AktivesModul, herkunft: string | undefined, privateQuelle: string | undefined) {
  const quelle = modul.installiert ? modul.manifest?.quelle : undefined;
  const gelesen = quelle === undefined ? undefined : quelleLesen(quelle, privateQuelle);
  return {
    name: modul.manifest?.name ?? modul.block.menuename,
    version: modul.paketVersion ?? `Stand ${String(modul.version)}`,
    herkunft: quelle ?? herkunft ?? 'per Server-Konsole eingespielt',
    art: gelesen?.ok === true ? (gelesen.fremd ? 'fremde Quelle' : 'eigene Quelle') : undefined,
    href: modulZugriffErlaubt(zugang, modul) ? `/module/${modul.kennung}` : undefined,
  };
}

/** Der Weg zum Einrichten und die Namen der fehlenden Pflichtwerte; nur ein Modul mit Manifest hat Einstellungen. */
async function einrichtenAnsicht(pool: pg.Pool, modul: AktivesModul) {
  if (modul.manifest === undefined) {
    return {};
  }
  const ansicht = modulEinstellungenAnsicht(modul.manifest, await einstellungenLesen(pool, modul.kennung));
  return { einrichten: `${MODULE_VERWALTUNG_PFAD}/${modul.kennung}/einrichten`, fehlt: fehlendeNamen(ansicht) };
}
