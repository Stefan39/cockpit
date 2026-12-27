import type { FastifyInstance, FastifyReply } from 'fastify';
import type pg from 'pg';
import { hatRecht, istRolle, ROLLEN_NAMEN, type Zugang, type ZugangLesen } from '../../auth/berechtigung.js';
import { vertretungenAktivLesen } from '../../auth/admin-vertretung.js';
import { vertretungAnsicht } from '../../auth/admin-vertretung-ansicht.js';
import { personenZeilen, type Hinweis } from '../../auth/betreuer-personen-ansicht.js';
import { betreuerPersonenLesen } from '../../auth/betreuer-personen.js';
import { BETREUER_ZUGRIFF_STANDARD, BETREUER_ZUGRIFF_STUFEN, BETREUER_ZUGRIFF_TEXT, betreuerZugriffeLesen, type BetreuerZugriffStand } from '../../module/betreuer-zugriff.js';
import { istBetriebsmodul } from '../../module/block.js';
import { aktiveModule } from '../../module/modul-speicher.js';
import { FREIGABE_BEREICH_TEXT, FREIGABE_BEREICHE, FREIGABE_MODI, FREIGABE_TEXT, freigabeModiLesen, type FreigabeBereich } from '../../status/freigabe-modus.js';
import { WARTUNGSFENSTER_STANDARD, WARTUNGSFENSTER_TEXT, type Wartungsfenster } from '../../status/wartungsfenster.js';
import { betreuerVersionenLesen, kundenVersionenLesen } from '../../status/versionen-speicher.js';
import { betreuerVersionen, type BetreuerVersionen, kundenVersionen } from '../../status/versionen.js';
import { zeitText } from '../../chat/ansicht.js';
import { geraetName } from '../../chat/push.js';
import { aktiveAbos } from '../../chat/push-speicher.js';
import type { SymbolQuelle } from '../../pwa/symbol-speicher.js';
import { istModulKennung } from '../../module/block.js';
import type { CockpitAuth } from '../../auth/konfiguration.js';
import { faktorenLesen } from '../../auth/faktoren.js';
import { navigationFuerZugang } from '../navigation.js';
import { darstellungLesen } from '../darstellung-speicher.js';
import { wegeAbschnitt, WEGE_HINWEISE } from './konto-wege.js';
import { eigeneStartWahlTitel } from '../../dashboard/dashboard-speicher.js';
import { gueltigeZugaengeZaehlen } from '../../intern/token-speicher.js';
import { darfModuleInstallieren, MODULE_VERWALTUNG_PFAD } from './verwaltung-module.js';
import type { Installation } from '../../status/modul-installation-speicher.js';
import { installerMeldungLesen, installerZustand } from '../../installer/installer-speicher.js';
import { instanzLesen } from '../../status/instanz-speicher.js';
import { installerAnsicht } from '../../status/modul-updates.js';
import { modulUpdateOffen } from '../../status/update-hinweis.js';
import { updatesLeiste, UPDATES_PFAD } from './updates-leiste.js';

/** Das Präfix der schreibenden Pfade (E6: die POST-Pfade bleiben); die Seiten dazu liegen unter Verwaltung und Mein Konto. */
export const EINSTELLUNGEN_PFAD = '/einstellungen';
export const KONTO_PFAD = '/konto';
export { UPDATES_PFAD };
export const ERSCHEINUNGSBILD_PFAD = '/verwaltung/system/erscheinungsbild';
export const BETREUUNG_PFAD = '/verwaltung/betrieb/betreuung';

export interface EinstellungenAbhaengigkeiten {
  /** Ohne Datenbank zeigt die Seite, was ohne Daten gilt (Tests und Entwicklung ohne Datenbank). */
  readonly pool?: pg.Pool;
  /** Ohne Zugangsleser (keine Anmeldung eingerichtet) gilt die Kundensicht. */
  readonly zugangLesen?: ZugangLesen;
  readonly jetzt: () => Date;
  /** Der öffentliche VAPID-Schlüssel (COPI-59); ohne ihn ist Push auf der Instanz nicht eingerichtet. */
  readonly pushOeffentlich?: string;
  /** Das App-Symbol (COPI-101); ohne Quelle kein Abschnitt „Erscheinungsbild". */
  readonly symbole?: SymbolQuelle;
  /** Für den Abschnitt „Anmeldung & Sicherheit" (COPI-94); ohne (keine Anmeldung eingerichtet) kein Abschnitt. */
  readonly auth?: CockpitAuth;
  /** Das Wartungsfenster der automatischen Image-Updates (COPI-235); ohne Angabe der Standard. */
  readonly wartungsfenster?: Wartungsfenster;
  /** Es gibt Mailversand (COPI-259): nur dann wirkt „Mail an mich" unter „Meldungen an Sie". */
  readonly mailMoeglich?: boolean;
  /** Einladungen gehen per Mail hinaus (COPI-280): Versand und Basis-URL, nur dann gibt es `/einladung`. */
  readonly einladungsMail?: boolean;
}

/**
 * Der Abschnitt „Anmeldung & Sicherheit" (COPI-94): eine Zusammenfassung der eigenen zweiten Faktoren und der Weg zur
 * Seite `/sicherheit`. Für jede Rolle (es ist das eigene Konto); nur mit Datenbank, Anmeldung und Sitzung.
 */
async function sicherheitAbschnitt(zugang: Zugang | undefined, abhaengigkeiten: Pick<EinstellungenAbhaengigkeiten, 'pool' | 'auth'>) {
  const { pool, auth } = abhaengigkeiten;
  const benutzerId = zugang?.angemeldet === true ? zugang.benutzerId : undefined;
  if (pool === undefined || auth === undefined || benutzerId === undefined) {
    return undefined;
  }
  const faktoren = await faktorenLesen(pool, auth, benutzerId);
  const anzahl = faktoren.passkeys.length;
  return {
    plakette: anzahl === 1 ? '1 Passkey' : `${String(anzahl)} Passkeys`,
    passkeys: anzahl === 0 ? 'keine' : faktoren.passkeys.map((passkey) => passkey.name).join(', '),
    totp: faktoren.totp ? 'eingerichtet' : 'nicht eingerichtet',
    ersatzcodes: faktoren.ersatzcodes,
  };
}

/** Was die Seite nach einem Update-Antrag (COPI-40) zusätzlich zeigt. Nur in der Betreuersicht. */
export interface AntragsRueckmeldung {
  /** Die Bestätigung nach einem Antrag oder Rückzug. */
  readonly hinweis?: string;
  /** Warum ein Antrag nicht gestellt wurde. */
  readonly fehler?: string;
  /** Die Eingabe, die zum Fehler führte: sie steht wieder im Feld (maskiert). */
  readonly eingabe?: string;
  /** Betrifft die Rückmeldung ein Modul (COPI-106), steht sie bei dessen Karte; sonst beim Cockpit. */
  readonly modul?: string;
  /** Eine Rückmeldung zu Modulen, die keine Karte nennt: sie gehört in den Reiter „Module" (COPI-261). */
  readonly bereich?: 'module';
}

/**
 * Der Abschnitt Benachrichtigungen (COPI-58, COPI-59): ob Push auf der Instanz eingerichtet ist, der öffentliche
 * Schlüssel für das Skript, und die eigenen Geräte. Ohne Recht `chat_nutzen` oder ohne Datenbank keine Geräte.
 */
/** Die Rückmeldungen zu Push in der Adresse: nur feste Texte (COPI-59, COPI-116). */
const PUSH_HINWEISE: Readonly<Record<string, string>> = {
  entfernt: 'Das Gerät bekommt keine Benachrichtigungen mehr.',
  test: 'Test-Push verschickt. Kommt er auf einem Gerät nicht an, dort Benachrichtigungen aus- und wieder einschalten.',
};

const PUSH_TEST_FEHLER =
  'Kein Gerät hat den Test-Push angenommen (oder es kam gerade erst einer). Benachrichtigungen auf dem Gerät aus- und wieder einschalten.';

async function pushAbschnitt(
  zugang: Zugang | undefined,
  abhaengigkeiten: Pick<EinstellungenAbhaengigkeiten, 'pool' | 'jetzt' | 'pushOeffentlich'>,
  hinweis: string | undefined,
  fehler: string | undefined,
) {
  const { pool, jetzt, pushOeffentlich } = abhaengigkeiten;
  const konto = zugang !== undefined && hatRecht(zugang, 'chat_nutzen') ? zugang.benutzerId : undefined;
  if (pushOeffentlich === undefined || konto === undefined || pool === undefined) {
    return { eingerichtet: pushOeffentlich !== undefined, oeffentlich: undefined, geraete: [], hinweis, fehler };
  }
  const zeitpunkt = jetzt();
  const geraete = (await aktiveAbos(pool, konto)).map((abo) => ({
    id: abo.id,
    name: geraetName(abo.endpoint),
    seit: zeitText(abo.angelegtAm, zeitpunkt),
    erreicht: abo.zuletztErfolgreichAm === undefined ? 'noch nie erreicht' : `zuletzt erreicht ${zeitText(abo.zuletztErfolgreichAm, zeitpunkt)}`,
  }));
  return { eingerichtet: true, oeffentlich: pushOeffentlich, geraete, hinweis, fehler };
}

/**
 * Der Abschnitt Erscheinungsbild (COPI-101): nur mit dem Recht `erscheinungsbild_aendern` und einer Symbol-Quelle.
 * Ob ein eigenes Symbol gilt, seit wann und von wem; das Bild selbst zeigt die Seite über die Adresse mit Hash.
 */
async function erscheinungsbildAbschnitt(
  zugang: Zugang | undefined,
  abhaengigkeiten: Pick<EinstellungenAbhaengigkeiten, 'pool' | 'symbole' | 'jetzt'>,
  hinweis: string | undefined,
) {
  const { pool, symbole, jetzt } = abhaengigkeiten;
  if (symbole === undefined || zugang === undefined || !hatRecht(zugang, 'erscheinungsbild_aendern')) {
    return undefined;
  }
  const { satz, eigenes } = await symbole.aktuell();
  // Ohne Datenbank gibt es keinen Standard zu ändern: dann zeigt die Seite nur das Symbol.
  const standard = pool === undefined ? undefined : ((await darstellungLesen(pool, undefined)).instanz ?? 'system');
  return {
    hash: satz.hash,
    standard,
    eigenes: eigenes === undefined ? undefined : { seit: zeitText(eigenes.seit, jetzt()), von: eigenes.von },
    hinweis,
  };
}

/** Wer zuletzt gesetzt hat, als Satz: „von Anna Beispiel, heute 18:10", „per Server-Kommando", „beim Update". */
function zugriffHerkunft(stand: BetreuerZugriffStand, jetzt: Date): string {
  const wer = stand.weg === 'oberflaeche' ? `von ${stand.von ?? 'einem entfernten Konto'}` : stand.weg === 'konsole' ? 'per Server-Kommando' : 'beim Update übernommen';
  return `${wer}, ${zeitText(stand.am, jetzt)}`;
}

/**
 * Wer die Seite Betreuung sieht: wer `betreuer_zugriff_freigeben` hat — der Betriebs-Admin des Kunden und der Betreuer der
 * Betreiber-Instanz (COPI-259, F1/F2). Der Betreuer eines Kunden sieht „Betrieb und Daten" nicht. Link und Seite fragen dasselbe.
 */
export function darfBetreuung(zugang: Zugang | undefined): zugang is Zugang {
  return zugang !== undefined && hatRecht(zugang, 'betreuer_zugriff_freigeben');
}

/**
 * Der Abschnitt Betreuer-Zugriff (COPI-134): je aktives Fachmodul die Stufe, die der Kunde dem Betreuer freigegeben hat.
 * Der Betriebs-Admin (Recht `betreuer_zugriff_freigeben`) ändert sie; der Betreuer eines Kunden hat die Seite nicht, der der Betreiber-Instanz sieht und setzt sie — was er sehen
 * darf, entscheidet der Kunde. Für den Mitarbeiter und ohne Datenbank kein Abschnitt. Technische Module (`art: betrieb`)
 * stehen nicht darin: die sieht der Betreuer immer.
 */
async function betreuerZugriffAbschnitt(zugang: Zugang | undefined, pool: pg.Pool | undefined, jetzt: Date, hinweis: ZugriffHinweis | undefined) {
  if (pool === undefined || !darfBetreuung(zugang)) {
    return undefined;
  }
  const aendern = hatRecht(zugang, 'betreuer_zugriff_freigeben');
  const [module, staende, zugaenge] = await Promise.all([aktiveModule(pool), betreuerZugriffeLesen(pool), gueltigeZugaengeZaehlen(pool)]);
  return {
    aendern,
    hinweis,
    stufen: BETREUER_ZUGRIFF_STUFEN.map((stufe) => ({ wert: stufe, text: BETREUER_ZUGRIFF_TEXT[stufe] })),
    module: module
      .filter((modul) => !istBetriebsmodul(modul.block))
      .map((modul) => {
        const stand = staende.get(modul.kennung);
        const stufe = stand?.stufe ?? BETREUER_ZUGRIFF_STANDARD;
        // Der Modulname wie überall; heißt der Menüpunkt anders, steht er dabei. Ohne Manifest gibt es nur den Menünamen.
        const menue = modul.block.menuename;
        const name = modul.manifest?.name ?? menue;
        return {
          kennung: modul.kennung,
          name: name === menue ? name : `${name} (im Menü: ${menue})`,
          stufe,
          text: BETREUER_ZUGRIFF_TEXT[stufe],
          herkunft: stand === undefined ? undefined : zugriffHerkunft(stand, jetzt),
          // Eine niedrigere Stufe widerruft keine Token (COPI-261): laufende Agenten blieben sonst stehen.
          agentenZugaenge: zugaenge.get(modul.kennung) ?? 0,
          einrichten: modul.manifest !== undefined && darfModuleInstallieren(zugang) ? `${MODULE_VERWALTUNG_PFAD}/${modul.kennung}/einrichten` : undefined,
        };
      }),
  };
}

interface ZugriffHinweis {
  readonly art: 'ok' | 'fehler';
  readonly text: string;
}

const ZUGRIFF_HINWEISE: Readonly<Record<string, ZugriffHinweis>> = {
  gesetzt: { art: 'ok', text: 'Gespeichert. Der Betreuer sieht das Modul ab sofort so.' },
  unveraendert: { art: 'ok', text: 'Diese Stufe galt schon; es wurde nichts geändert.' },
  abgewiesen: { art: 'fehler', text: 'Das hat nicht geklappt: das Modul ist nicht (mehr) aktiv. Es wurde nichts geändert.' },
};

const FREIGABE_HINWEISE: Readonly<Record<string, ZugriffHinweis>> = {
  gesetzt: { art: 'ok', text: 'Gespeichert. Der neue Freigabemodus gilt für jeden neuen Antrag; laufende behalten ihren.' },
  unveraendert: { art: 'ok', text: 'Dieser Freigabemodus galt schon; es wurde nichts geändert.' },
  abgewiesen: { art: 'fehler', text: 'Das hat nicht geklappt: unbekannter Bereich oder Modus. Es wurde nichts geändert.' },
};

/**
 * Freigabe von Updates (COPI-141): je Bereich der geltende Modus und wer ihn wann gesetzt hat. Nur für den Betreuer, der
 * beantragen darf, und nur mit Datenbank.
 */
export async function freigabeAbschnitt(
  pool: pg.Pool | undefined,
  moeglich: boolean,
  jetzt: Date,
  hinweis: ZugriffHinweis | undefined,
  fenster: Wartungsfenster,
  nur: FreigabeBereich,
) {
  if (pool === undefined || !moeglich) {
    return undefined;
  }
  const staende = await freigabeModiLesen(pool);
  return {
    hinweis,
    modi: FREIGABE_MODI.map((modus) => ({ wert: modus, text: FREIGABE_TEXT[modus] })),
    bereiche: FREIGABE_BEREICHE.filter((bereich) => bereich === nur).map((bereich) => {
      const stand = staende[bereich];
      return {
        bereich,
        name: FREIGABE_BEREICH_TEXT[bereich],
        modus: stand.modus,
        text: FREIGABE_TEXT[stand.modus],
        fenster: bereich === 'cockpit' && stand.modus === 'automatisch' ? WARTUNGSFENSTER_TEXT[fenster] : undefined,
        herkunft: stand.am === undefined ? undefined : `von ${stand.von ?? 'einem entfernten Konto'}, ${zeitText(stand.am, jetzt)}`,
        // Pakete installiert die Automatik nie (G1): das sagt die Zeile, in der jemand „automatisch" gewählt hat.
        pakete: bereich === 'module' && stand.modus === 'automatisch' ? PAKETE_NICHT_AUTOMATISCH : undefined,
      };
    }),
  };
}

export const PAKETE_NICHT_AUTOMATISCH = 'Gilt nicht für Module aus Paketen: Deren Updates bestätigen Sie selbst.';

const SYMBOL_HINWEISE: Readonly<Record<string, string>> = {
  gespeichert: 'Das neue Symbol ist gespeichert.',
  zurueckgesetzt: 'Das Standard-Symbol gilt wieder.',
  darstellung: 'Der Standard für Hell und Dunkel ist gespeichert.',
};

/** Die Antworten auf „Jetzt prüfen" und „Update prüfen" (COPI-261). */
const SUCHE_HINWEISE: Readonly<Record<string, string>> = {
  angefordert: 'Die Suche ist vorgemerkt. Der Installer fragt die Quellen ab; laden Sie die Seite gleich neu.',
  nichts: 'Es wurde nichts neu angefordert: jedes Modul wurde gerade erst geprüft, ist schon vorgemerkt oder ist ohnehin gleich an der Reihe.',
  'ohne-installer': 'Es wurde nichts angefordert: der Installer meldet sich nicht.',
  'nicht-moeglich': 'Es wurde nichts geprüft: für dieses Modul gibt es gerade kein Update zu prüfen.',
};

export interface UpdatesAbfrage {
  readonly antrag?: unknown;
  readonly modul?: unknown;
  readonly freigabe?: unknown;
  readonly suche?: unknown;
  readonly pruefen?: unknown;
}

export type UpdatesRueckmeldung = AntragsRueckmeldung & { readonly freigabeHinweis?: ZugriffHinweis; readonly sucheHinweis?: string };

/** Die Rückmeldungen, die nach einem Antrag in der Adresse stehen dürfen: nur feste Texte, nie ein Wert aus ihr. */
const HINWEISE: Readonly<Record<string, string>> = {
  gestellt: 'Antrag gestellt. Die Freigabe erfolgt außerhalb des Cockpits.',
  // COPI-141: im Freigabemodus „direkt" ist der Antrag mit dem Bestätigen freigegeben.
  freigegeben: 'Update freigegeben. Der Update-Dienst des Servers spielt es ohne Rückfrage ein; bis er beginnt, lässt es sich zurückziehen.',
  zurueckgezogen: 'Antrag zurückgezogen.',
};

/** Die Rolle der Ansicht für die Kopfzeile („Ansicht: Betreuer"); ohne Sitzung oder bei unbekannter Rolle keine. */
export function ansichtVon(zugang: Zugang | undefined): string | undefined {
  return zugang?.angemeldet === true && istRolle(zugang.rolle) ? ROLLEN_NAMEN[zugang.rolle] : undefined;
}

export async function seiteSenden(app: FastifyInstance, reply: FastifyReply, vorlage: string, daten: Record<string, unknown>, status: number): Promise<void> {
  const html = await app.render(vorlage, daten);
  await reply.code(status).type('text/html; charset=utf-8').header('cache-control', 'no-store').send(html);
}

/** Wer die Seite Verwaltung → System → Updates sieht: wer im Bereich System etwas darf (die Rechte von heute, E5). */
export function darfUpdatesSehen(zugang: Zugang | undefined): boolean {
  return zugang !== undefined && (hatRecht(zugang, 'erscheinungsbild_aendern') || hatRecht(zugang, 'update_beantragen'));
}

/** Solange die Installation eines Moduls offen ist, bietet seine Karte kein Update an: es gibt je Modul nur einen Antrag. */
export function ohneUpdateWaehrendInstallation(versionen: BetreuerVersionen, installationen: readonly Installation[]): BetreuerVersionen {
  const offen = new Set(installationen.map((eine) => eine.kennung));
  const antrag = { art: 'unterwegs', satz: 'Für dieses Modul ist eine Installation offen. Ihr Stand steht unter „Modul-Installationen“.' } as const;
  return { ...versionen, module: versionen.module.map((modul) => (offen.has(modul.kennung) ? { ...modul, antrag, update: undefined } : modul)) };
}

/**
 * Verwaltung → System → Updates, Reiter „System" (COPI-39, COPI-40, COPI-141, COPI-261): das Cockpit mit der Freigabe seiner
 * Updates und der Installer. Module und Agenten haben eigene Reiter (`updates-reiter.ts`).
 *
 * **Zwei Sichten** (ADR 13.1): wer das Recht `technik_sehen` hat (der Betreuer), sieht Version, laufenden Digest,
 * Soll-Digest, verfügbare Version und den Stand der Versions-Wache; alle anderen einen Klartextsatz je Bereich,
 * keine Digests, keine Versionsnummern. Die Trennung liegt schon in der Abfrage (`versionen-speicher.ts`): die
 * Kundensicht lädt nur den Status des jüngsten Antrags. Ein Konto mit unbekannter Rolle bekommt die Kundensicht.
 *
 * Wer das Recht `update_beantragen` hat (der Betreuer), stellt hier den Update-Antrag oder zieht ihn zurück
 * (COPI-40, `update-antrag.ts`). Wer es nicht hat, sieht dafür weder Knopf noch Formular. Die Seite ist
 * rollenabhängig und deshalb `no-store`; auch die Fehlerseiten der Update-Routen zeigen sie (mit `status`).
 */
export async function updatesSenden(
  app: FastifyInstance,
  reply: FastifyReply,
  zugang: Zugang | undefined,
  abhaengigkeiten: Pick<EinstellungenAbhaengigkeiten, 'pool' | 'jetzt' | 'wartungsfenster'>,
  rueckmeldung: UpdatesRueckmeldung = {},
  status = 200,
): Promise<void> {
  const { pool, jetzt } = abhaengigkeiten;
  const fenster = abhaengigkeiten.wartungsfenster ?? WARTUNGSFENSTER_STANDARD;
  const betreuer = zugang !== undefined && hatRecht(zugang, 'technik_sehen');
  const versionen = betreuer
    ? { sicht: 'betreuer', ...betreuerVersionen(pool ? await betreuerVersionenLesen(pool, jetzt(), fenster) : { instanz: undefined, antrag: undefined, wache: undefined }, jetzt()), module: [] }
    : { sicht: 'kunde', ...kundenVersionen(pool ? await kundenVersionenLesen(pool) : { antragStatus: undefined }) };
  const beantragen = zugang !== undefined && hatRecht(zugang, 'update_beantragen');
  const freigabe = await freigabeAbschnitt(pool, betreuer && beantragen, jetzt(), rueckmeldung.freigabeHinweis, fenster, 'cockpit');
  const installer = pool && installerAnsicht(await installerMeldungLesen(pool), (await instanzLesen(pool))?.version, { betreuer, stand: await installerZustand(pool, jetzt()) }, jetzt());
  const modulUpdate = pool !== undefined && zugang !== undefined && (await modulUpdateOffen(pool, zugang, jetzt()));
  await seiteSenden(
    app,
    reply,
    'verwaltung-system-updates.eta',
    {
      titel: 'Updates',
      nav: navigationFuerZugang('verwaltung', zugang, UPDATES_PFAD),
      ansicht: ansichtVon(zugang),
      versionen,
      reiter: updatesLeiste(zugang, 'system', modulUpdate),
      installer,
      // Ohne das Recht gibt es keinen Antrag — und damit auch keine Rückmeldung dazu.
      antrag: betreuer && beantragen ? { ...rueckmeldung, moeglich: true } : { moeglich: false },
      freigabe,
    },
    status,
  );
}

/** Verwaltung → System → Erscheinungsbild (COPI-101); `false`, wenn es keine Symbol-Quelle gibt oder das Recht fehlt. */
export async function erscheinungsbildSenden(
  app: FastifyInstance,
  reply: FastifyReply,
  zugang: Zugang | undefined,
  abhaengigkeiten: Pick<EinstellungenAbhaengigkeiten, 'pool' | 'symbole' | 'jetzt'>,
  hinweis: string | undefined,
): Promise<boolean> {
  const erscheinungsbild = await erscheinungsbildAbschnitt(zugang, abhaengigkeiten, hinweis);
  if (erscheinungsbild === undefined) {
    return false;
  }
  await seiteSenden(app, reply, 'verwaltung-system-erscheinungsbild.eta', { titel: 'Erscheinungsbild', nav: navigationFuerZugang('verwaltung', zugang, ERSCHEINUNGSBILD_PFAD), ansicht: ansichtVon(zugang), erscheinungsbild }, 200);
  return true;
}

/**
 * Die Personen der Betreuung (COPI-259, E4): der Hauptbetreuer und die weiteren Betreuer mit Stand; wer die Seite sieht, darf eine
 * weitere Person sperren. Nur mit Datenbank.
 */
async function betreuerPersonenAbschnitt(zugang: Zugang | undefined, pool: pg.Pool | undefined, jetzt: Date, hinweise: { readonly person?: Hinweis | undefined; readonly vertretung?: Hinweis | undefined }) {
  if (pool === undefined || !darfBetreuung(zugang)) {
    return undefined;
  }
  const personen = await betreuerPersonenLesen(pool);
  const vertretung = vertretungAnsicht(personen, await vertretungenAktivLesen(pool, jetzt), { jetzt, selbst: zugang.benutzerId, hinweis: hinweise.vertretung });
  return { hinweis: hinweise.person, personen: personenZeilen(personen, jetzt, zugang.benutzerId), vertretung };
}

/** Verwaltung → Betrieb und Daten → Betreuung (COPI-134); `false`, wenn die Seite für dieses Konto nichts zeigt. */
export async function betreuungSenden(
  app: FastifyInstance,
  reply: FastifyReply,
  zugang: Zugang | undefined,
  abhaengigkeiten: Pick<EinstellungenAbhaengigkeiten, 'pool' | 'jetzt'>,
  hinweise: { readonly zugriff: ZugriffHinweis | undefined; readonly person?: Hinweis | undefined; readonly vertretung?: Hinweis | undefined },
): Promise<boolean> {
  const betreuerZugriff = await betreuerZugriffAbschnitt(zugang, abhaengigkeiten.pool, abhaengigkeiten.jetzt(), hinweise.zugriff);
  if (betreuerZugriff === undefined) {
    return false;
  }
  const betreuerPersonen = await betreuerPersonenAbschnitt(zugang, abhaengigkeiten.pool, abhaengigkeiten.jetzt(), hinweise);
  await seiteSenden(app, reply, 'verwaltung-betrieb-betreuung.eta', { titel: 'Betreuung', nav: navigationFuerZugang('verwaltung', zugang, BETREUUNG_PFAD), ansicht: ansichtVon(zugang), betreuerZugriff, betreuerPersonen }, 200);
  return true;
}

/** Mein Konto: Anmeldung & Sicherheit (COPI-94), Benachrichtigungen (COPI-58, COPI-59) und Darstellung (COPI-43); für jede Rolle. */
export async function kontoSenden(
  app: FastifyInstance,
  reply: FastifyReply,
  zugang: Zugang | undefined,
  abhaengigkeiten: Pick<EinstellungenAbhaengigkeiten, 'pool' | 'jetzt' | 'pushOeffentlich' | 'auth' | 'mailMoeglich'>,
  rueckmeldung: { readonly pushHinweis?: string; readonly pushFehler?: string; readonly wegeHinweis?: string; readonly wegeFehler?: string } = {},
  status = 200,
): Promise<void> {
  const push = await pushAbschnitt(zugang, abhaengigkeiten, rueckmeldung.pushHinweis, rueckmeldung.pushFehler);
  const sicherheit = await sicherheitAbschnitt(zugang, abhaengigkeiten);
  const wege =
    abhaengigkeiten.pool === undefined
      ? undefined
      : await wegeAbschnitt(abhaengigkeiten.pool, zugang, { mail: abhaengigkeiten.mailMoeglich === true, push: abhaengigkeiten.pushOeffentlich !== undefined }, { hinweis: rueckmeldung.wegeHinweis, fehler: rueckmeldung.wegeFehler });
  // Hat das Konto selbst ein Start-Dashboard gewählt, bietet „Mein Konto“ den Weg zurück zum Standard (Punkt 66).
  const startDashboard = abhaengigkeiten.pool === undefined || zugang === undefined ? undefined : await eigeneStartWahlTitel(abhaengigkeiten.pool, zugang);
  await seiteSenden(app, reply, 'konto.eta', { titel: 'Mein Konto', nav: navigationFuerZugang('konto', zugang, KONTO_PFAD), ansicht: ansichtVon(zugang), push, sicherheit, wege, startDashboard }, status);
}

const festerText = (tabelle: Readonly<Record<string, string>>, wert: unknown): string | undefined => (typeof wert === 'string' && Object.hasOwn(tabelle, wert) ? tabelle[wert] : undefined);

/** Die Rückmeldungen aus der Adresse von Verwaltung → System → Updates: nur feste Texte, nie ein Wert aus ihr. */
export function updatesHinweise(abfrage: UpdatesAbfrage): UpdatesRueckmeldung {
  const hinweis = festerText(HINWEISE, abfrage.antrag);
  // Nur eine gültige Kennung, und nur als Zuordnung zu einer Karte: der Text bleibt fest.
  const modul = hinweis !== undefined && typeof abfrage.modul === 'string' && istModulKennung(abfrage.modul) ? abfrage.modul : undefined;
  const freigabe = typeof abfrage.freigabe === 'string' && Object.hasOwn(FREIGABE_HINWEISE, abfrage.freigabe) ? FREIGABE_HINWEISE[abfrage.freigabe] : undefined;
  const suche = festerText(SUCHE_HINWEISE, abfrage.suche) ?? festerText(SUCHE_HINWEISE, abfrage.pruefen);
  return {
    ...(hinweis === undefined ? {} : { hinweis }),
    ...(modul === undefined ? {} : { modul }),
    ...(freigabe === undefined ? {} : { freigabeHinweis: freigabe }),
    ...(suche === undefined ? {} : { sucheHinweis: suche }),
  };
}

export const symbolHinweis = (wert: unknown): string | undefined => festerText(SYMBOL_HINWEISE, wert);

export function zugriffHinweis(wert: unknown): ZugriffHinweis | undefined {
  return typeof wert === 'string' && Object.hasOwn(ZUGRIFF_HINWEISE, wert) ? ZUGRIFF_HINWEISE[wert] : undefined;
}

export function registerEinstellungenRoute(app: FastifyInstance, abhaengigkeiten: EinstellungenAbhaengigkeiten): void {
  const { zugangLesen } = abhaengigkeiten;

  // E6: die Einstellungen sind auf Verwaltung und Mein Konto verteilt; die Adresse bleibt für alte Lesezeichen.
  app.get(EINSTELLUNGEN_PFAD, (_request, reply) => reply.redirect(KONTO_PFAD, 303));

  app.get<{ Querystring: { push?: unknown; wege?: unknown } }>(KONTO_PFAD, async (request, reply) => {
    const zugang = zugangLesen ? await zugangLesen(request) : undefined;
    const push = request.query.push;
    const pushHinweis = festerText(PUSH_HINWEISE, push);
    const pushFehler = push === 'test-fehler' ? PUSH_TEST_FEHLER : undefined;
    const wegeHinweis = festerText(WEGE_HINWEISE, request.query.wege);
    await kontoSenden(app, reply, zugang, abhaengigkeiten, {
      ...(pushHinweis === undefined ? {} : { pushHinweis }),
      ...(pushFehler === undefined ? {} : { pushFehler }),
      ...(wegeHinweis === undefined ? {} : { wegeHinweis }),
    });
  });
}
