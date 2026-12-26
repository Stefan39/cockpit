/**
 * `npm run handbuch-bilder` (COPI-259): nimmt die Bilder des Handbuchs (`docs/handbuch/bilder/*.png`) gegen die
 * Demo-Instanz auf. Voraussetzung sind die Demodaten (`./dev demo`) in einer lokalen Datenbank (`DATABASE_URL`).
 *
 * Je Rolle startet das Skript `scripts/dev/vorschau.ts` als Kindprozess (Port `3100 + Index`), wartet auf `/gesund`,
 * nimmt die Aufnahmen mit Playwright (Chromium, headless) auf und beendet die Kindprozesse wieder. Ist die Chromium-Revision
 * zur Playwright-Version nicht installiert, nennt `HANDBUCH_BROWSER_PFAD` einen vorhandenen Browser (Punkt 85); `VORSCHAU_JETZT`
 * (ISO-Zeitpunkt) wird an die Vorschauen weitergereicht und macht die Uhrzeiten der Bilder wiederholbar (Punkt 86). Es läuft nur lokal:
 * `lokal-schutz` verlangt eine lokale Datenbank, und unter `CI` bricht es ab. Es gehört nicht in `npm test`.
 *
 * Für Seiten ohne Anmeldung (`rolle: 'abgemeldet'`) läuft statt der Vorschau das Cockpit selbst, gegen dieselbe Datenbank. Was eine
 * Aufnahme darüber hinaus braucht (`ausstattung`), bekommt sie in einem eigenen Prozess: der Chat ein erfundenes Gespräch und einen
 * Koordinator, bei dem niemand zuhört, „Mein Konto“, Kanäle und
 * Betriebs-Admins Anmeldung, Mailversand und Push ohne Versand. Kein Prozess erbt die
 * Betriebswerte der eigenen Umgebung (`prozessUmgebung`), damit nie etwas nach draußen geht.
 *
 * Auf den Bildern steht nur, was die Demodaten enthalten (Präfix `demo-`, Adressen unter `.invalid`).
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import type { Browser, BrowserContext, Page } from 'playwright';
import type { Rolle } from '../src/auth/berechtigung.js';
import { demoBenutzerEinspielen } from './dev/demo-benutzer.js';
import { demoChatEinspielen } from './dev/demo-chat.js';
import { demoKanalEinspielen } from './dev/demo-kanal.js';
import { DEMO_EIGENES_DASHBOARD, demoKontoEinspielen } from './dev/demo-konto.js';
import { DEMO_MODUL_QUELLE } from './dev/demo-module-pakete.js';
import { direktStarten } from './dev/direkt-starten.js';
import { festeZeit } from './dev/feste-zeit.js';
import { sicherstellenLokaleDatenbankUrl } from './dev/lokal-schutz.js';

export const GERAETE = {
  desktop: { width: 1440, height: 900 },
  /** Für lange Seiten, die im Ganzen auf ein Bild gehören. */
  'desktop-hoch': { width: 1440, height: 1424 },
  'desktop-lang': { width: 1440, height: 1800 },
  mobil: { width: 390, height: 844 },
} as const;

/** Wer die Seite sieht: eine Rolle, oder niemand (die Anmeldeseite). */
type Sicht = Rolle | 'abgemeldet';

/** Was der Prozess hinter einer Aufnahme zusätzlich hat: einen angebundenen Assistenten, oder Anmeldung, Mailversand und Push wie auf einer eingerichteten Instanz. */
type Ausstattung = 'assistent' | 'konto';

/** Je Rolle und Ausstattung läuft ein Prozess. */
interface ProzessArt {
  readonly rolle: Sicht;
  readonly ausstattung?: Ausstattung | undefined;
}

export interface Aufnahme extends ProzessArt {
  /** Eine Route aus `ROUTEN`, ggf. mit Abfrage; `:id` löst das Skript über `dashboardTitel` auf, `:kennung` über `modul`, `:zeile` über `zeile` oder `zeileTitel`. */
  readonly pfad: string;
  /** `<bereich>-<seite>-<zustand>.png` */
  readonly datei: string;
  readonly geraet: keyof typeof GERAETE;
  readonly vorher?: 'schublade-offen' | 'glocke-offen' | 'dashboard' | 'dunkel' | 'vorschau-mitarbeiter';
  /** Der Titel des Demo-Dashboards, dessen ID für `:id` im Pfad eingesetzt wird. */
  readonly dashboardTitel?: string;
  /** Die Kennung des Demo-Moduls, die für `:kennung` im Pfad eingesetzt wird. */
  readonly modul?: string;
  /** Die ID der Demo-Zeile des Moduls, die für `:zeile` im Pfad eingesetzt wird. */
  readonly zeile?: string;
  /** Statt `zeile`, wenn die Datenbank die ID vergibt: der Titel der Demo-Zeile (`ZEILE_NACH_TITEL`). */
  readonly zeileTitel?: string;
  /** Die Quelle der Demo-Modulprüfung, deren Nummer für `:id` im Pfad eingesetzt wird (COPI-261). */
  readonly pruefungQuelle?: string;
  /** Die `id` der Überschrift, zu der das Skript vor der Aufnahme blättert. */
  readonly abschnitt?: string;
}

const START = '/';
const GETEILT_DASHBOARD = 'Gemeinsame Übersicht';

const STARTSEITEN: readonly { readonly rolle: Rolle; readonly name: string }[] = [
  { rolle: 'betreuer', name: 'betreuer' },
  { rolle: 'betriebs_admin', name: 'admin' },
  { rolle: 'betrieb_mitarbeiter', name: 'mitarbeiter' },
];

export const AUFNAHMEN: readonly Aufnahme[] = [
  ...STARTSEITEN.flatMap(({ rolle, name }) => [
    { rolle, pfad: START, datei: `dashboard-${name}-desktop.png`, geraet: 'desktop', vorher: 'dashboard' } as const,
    { rolle, pfad: START, datei: `dashboard-${name}-mobil.png`, geraet: 'mobil', vorher: 'dashboard' } as const,
  ]),
  { rolle: 'betriebs_admin', pfad: START, datei: 'navigation-schublade-offen.png', geraet: 'mobil', vorher: 'schublade-offen' },
  { rolle: 'betriebs_admin', pfad: START, datei: 'navigation-seitenleiste-desktop.png', geraet: 'desktop' },
  { rolle: 'betriebs_admin', pfad: START, datei: 'navigation-glocke-offen.png', geraet: 'desktop', vorher: 'glocke-offen' },
  { rolle: 'betriebs_admin', pfad: '/benachrichtigungen', datei: 'benachrichtigungen-uebersicht-desktop.png', geraet: 'desktop' },
  { rolle: 'betrieb_mitarbeiter', pfad: '/dashboard/:id', datei: 'dashboard-geteilt-desktop.png', geraet: 'desktop', dashboardTitel: GETEILT_DASHBOARD },
  { rolle: 'betrieb_mitarbeiter', pfad: '/dashboard/:id/bearbeiten', datei: 'dashboard-bearbeiten-desktop.png', geraet: 'desktop', dashboardTitel: DEMO_EIGENES_DASHBOARD },
  { rolle: 'betriebs_admin', pfad: '/verwaltung/system/dashboards', datei: 'verwaltung-dashboards-desktop.png', geraet: 'desktop' },
  { rolle: 'betriebs_admin', pfad: '/verwaltung', datei: 'verwaltung-start-desktop.png', geraet: 'desktop' },
  { rolle: 'betriebs_admin', pfad: '/verwaltung/system/navigation', datei: 'verwaltung-navigation-desktop.png', geraet: 'desktop' },
  // Etappe 2b (COPI-259): Betriebs-Admins und Betreuer-Personen der Betreuung, Rollen, Vertretung, Ansicht als Rolle.
  { rolle: 'betreuer', ausstattung: 'konto', pfad: '/verwaltung/system/betriebs-admins', datei: 'verwaltung-betriebs-admins-desktop.png', geraet: 'desktop' },
  { rolle: 'betreuer', pfad: '/verwaltung/system/betreuung', datei: 'verwaltung-betreuer-personen-desktop.png', geraet: 'desktop' },
  { rolle: 'betriebs_admin', pfad: '/verwaltung/system/rollen', datei: 'verwaltung-rollen-desktop.png', geraet: 'desktop' },
  { rolle: 'betriebs_admin', pfad: '/verwaltung/betrieb/betreuung', datei: 'verwaltung-vertretung-desktop.png', geraet: 'desktop' },
  { rolle: 'betriebs_admin', pfad: START, datei: 'admin-vorschau-desktop.png', geraet: 'desktop', vorher: 'vorschau-mitarbeiter' },
  { rolle: 'betreuer', pfad: '/einrichtung', datei: 'betreuer-einrichtung-desktop.png', geraet: 'desktop' },
  { rolle: 'betreuer', pfad: '/einrichtung', datei: 'betreuer-einrichtung-mobil.png', geraet: 'mobil' },
  { rolle: 'betriebs_admin', ausstattung: 'konto', pfad: '/verwaltung/system/kanaele', datei: 'admin-kanaele-desktop.png', geraet: 'desktop-lang' },
  { rolle: 'betrieb_mitarbeiter', ausstattung: 'konto', pfad: '/konto', datei: 'benutzer-konto-wege-desktop.png', geraet: 'desktop-hoch' },
  { rolle: 'betrieb_mitarbeiter', ausstattung: 'konto', pfad: '/konto', datei: 'konto-darstellung-hell.png', geraet: 'desktop', abschnitt: 'darstellung-titel' },
  { rolle: 'betrieb_mitarbeiter', ausstattung: 'konto', pfad: '/konto', datei: 'konto-darstellung-dunkel.png', geraet: 'desktop', vorher: 'dunkel', abschnitt: 'darstellung-titel' },
  { rolle: 'betriebs_admin', pfad: '/module/:kennung', datei: 'modul-kennzahlen-desktop.png', geraet: 'desktop-hoch', modul: 'kundengewinnung' },
  // COPI-260: Filter über der Liste und die Auftragskarte, mit Knopf und erledigt.
  { rolle: 'betriebs_admin', pfad: '/module/:kennung?f_objekt=Ferienhaus+A', datei: 'modul-filter-desktop.png', geraet: 'desktop', modul: 'demo-anfragen' },
  { rolle: 'betriebs_admin', pfad: '/module/:kennung/:zeile', datei: 'modul-auftrag-desktop.png', geraet: 'desktop', modul: 'demo-anfragen', zeile: 'demo-vogt' },
  { rolle: 'betriebs_admin', pfad: '/module/:kennung/:zeile', datei: 'modul-auftrag-erledigt-mobil.png', geraet: 'mobil', modul: 'demo-anfragen', zeile: 'demo-nguyen' },
  // COPI-262: Anmeldung, Chat, Antwortentwurf und Auswahl fürs Benutzerhandbuch.
  { rolle: 'abgemeldet', pfad: '/anmelden', datei: 'anmelden-start-desktop.png', geraet: 'desktop' },
  { rolle: 'betrieb_mitarbeiter', ausstattung: 'assistent', pfad: '/chat', datei: 'chat-assistent-desktop.png', geraet: 'desktop' },
  { rolle: 'betriebs_admin', pfad: '/module/:kennung/:zeile', datei: 'freigaben-antwortentwurf-desktop.png', geraet: 'desktop', modul: 'eingang', zeileTitel: 'Frage zum Umzug unserer Filiale' },
  { rolle: 'betriebs_admin', pfad: '/module/:kennung/:zeile', datei: 'freigaben-auswahl-desktop.png', geraet: 'desktop', modul: 'auswahl', zeileTitel: 'Backend-Entwicklung mit technischer Suchmaschinen-Erfahrung' },
  // COPI-261: Module in der Verwaltung und die Prüfseite eines Pakets.
  { rolle: 'betriebs_admin', pfad: '/verwaltung/system/module', datei: 'admin-module-desktop.png', geraet: 'desktop' },
  { rolle: 'betriebs_admin', pfad: '/verwaltung/system/updates/module', datei: 'admin-updates-module-desktop.png', geraet: 'desktop' },
  { rolle: 'betriebs_admin', pfad: '/verwaltung/system/module/pruefung/:id', datei: 'admin-modul-pruefung-desktop.png', geraet: 'desktop-lang', pruefungQuelle: DEMO_MODUL_QUELLE },
  // COPI-262: Benutzer, Betreuer-Zugriff und Erscheinungsbild fürs Adminhandbuch.
  { rolle: 'betriebs_admin', pfad: '/benutzer', datei: 'admin-benutzer-desktop.png', geraet: 'desktop-hoch' },
  { rolle: 'betriebs_admin', pfad: '/verwaltung/betrieb/betreuung', datei: 'admin-betreuer-zugriff-desktop.png', geraet: 'desktop', abschnitt: 'betreuer-zugriff-titel' },
  { rolle: 'betriebs_admin', pfad: '/verwaltung/system/erscheinungsbild', datei: 'admin-erscheinungsbild-desktop.png', geraet: 'desktop' },
];

const DATEINAME = /^[a-z]+-[a-z0-9-]+-[a-z0-9-]+\.png$/;

export function dateinameGueltig(datei: string): boolean {
  return DATEINAME.test(datei);
}

const ERSTER_PORT = 3100;
const BILDER_ORDNER = path.resolve('docs/handbuch/bilder');
const START_TIMEOUT_MS = 120_000;

/** Nur für die Prozesse dieses Skripts: signiert die Cookies des abgemeldeten Cockpits und die Anfragen an niemanden. */
const LOKALES_GEHEIMNIS = 'nur-fuer-die-handbuch-bilder-ohne-schutzwirkung';
/** Das Konto hinter den Bildern von Chat, „Mein Konto“ und eigenem Dashboard. */
const DEMO_BENUTZER = 'vorschau-betrieb_mitarbeiter';
/** Der Chat gilt damit als angebunden; auf Port 9 antwortet niemand, und die Aufnahmen senden nichts. */
const KOORDINATOR = { COCKPIT_KOORDINATOR_URL: 'http://127.0.0.1:9/', COCKPIT_KOORDINATOR_SECRET: LOKALES_GEHEIMNIS };

/** Betriebswerte einer Instanz: Mailversand, Push, Webhooks, Schlüssel, Domain. Kein Prozess dieses Skripts bekommt sie. */
const BETRIEBSWERT = /^(COCKPIT_|SMTP_|REPOWACHE_|BETTER_AUTH_|VORSCHAU_KONTO$)/;
/** So heißt der Betrieb auf allen Bildern. */
const INSTANZ_NAME = 'Musterbetrieb';
const ERLAUBT: ReadonlySet<string> = new Set(['COCKPIT_VERSION']);

/** Die Umgebung eines Prozesses: die eigene ohne Betriebswerte, dazu nur, was genau diese Aufnahmen brauchen. */
export function prozessUmgebung(eigene: NodeJS.ProcessEnv, art: ProzessArt, port: number): NodeJS.ProcessEnv {
  const geerbt = Object.fromEntries(Object.entries(eigene).filter(([name]) => ERLAUBT.has(name) || !BETRIEBSWERT.test(name)));
  const umgebung = { ...geerbt, COCKPIT_INSTANZ_NAME: INSTANZ_NAME };
  if (art.rolle === 'abgemeldet') {
    return { ...umgebung, HOST: '127.0.0.1', PORT: String(port), BETTER_AUTH_SECRET: LOKALES_GEHEIMNIS };
  }
  if (art.ausstattung === 'assistent') {
    return { ...umgebung, ...KOORDINATOR };
  }
  return art.ausstattung === 'konto' ? { ...umgebung, VORSCHAU_KONTO: 'ja' } : umgebung;
}

export function prozessSchluessel(art: ProzessArt): string {
  return `${art.rolle}/${art.ausstattung ?? ''}`;
}

interface Vorschau extends ProzessArt {
  readonly basis: string;
  readonly prozess: ChildProcess;
}

async function aufGesundWarten(basis: string, prozess: ChildProcess): Promise<void> {
  const ende = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < ende) {
    if (prozess.exitCode !== null) {
      throw new Error(`Die Vorschau für ${basis} ist beendet (Exit ${String(prozess.exitCode)}).`);
    }
    try {
      if ((await fetch(`${basis}/gesund`)).ok) {
        return;
      }
    } catch {
      // noch nicht erreichbar
    }
    await new Promise((fertig) => setTimeout(fertig, 500));
  }
  throw new Error(`Die Vorschau für ${basis} wurde nicht rechtzeitig bereit.`);
}

function prozessStarten(art: ProzessArt, port: number): ChildProcess {
  const befehl = art.rolle === 'abgemeldet' ? ['src/server/index.ts'] : ['scripts/dev/vorschau.ts', '--rolle', art.rolle, '--port', String(port)];
  return spawn('npx', ['tsx', ...befehl], { stdio: 'ignore', env: prozessUmgebung(process.env, art, port) });
}

/** Nacheinander, nicht parallel: jede Vorschau baut beim Start die Assets in dasselbe Verzeichnis. */
async function vorschauenStarten(arten: readonly ProzessArt[], gestartet: Vorschau[]): Promise<void> {
  for (const [index, { rolle, ausstattung }] of arten.entries()) {
    const port = ERSTER_PORT + index;
    const prozess = prozessStarten({ rolle, ausstattung }, port);
    const vorschau: Vorschau = { rolle, ausstattung, basis: `http://127.0.0.1:${String(port)}`, prozess };
    gestartet.push(vorschau);
    await aufGesundWarten(vorschau.basis, prozess);
  }
}

function vorschauenBeenden(gestartet: readonly Vorschau[]): void {
  for (const { prozess } of gestartet) {
    prozess.kill('SIGTERM');
  }
}

/** Der Browser, den `HANDBUCH_BROWSER_PFAD` nennt (Punkt 85); ohne die Variable gibt es keinen Ausweichpfad, auch nicht unter macOS. */
export function browserPfadAus(umgebung: Readonly<Record<string, string | undefined>>): string | undefined {
  const pfad = umgebung.HANDBUCH_BROWSER_PFAD;
  return pfad === undefined || pfad === '' ? undefined : pfad;
}

async function browserStarten(): Promise<Browser> {
  const { chromium } = await import('playwright');
  const pfad = browserPfadAus(process.env);
  return chromium.launch({ args: ['--lang=de-DE'], ...(pfad === undefined ? {} : { executablePath: pfad }) });
}

async function dashboardIdLesen(pool: pg.Pool, titel: string): Promise<string> {
  const ergebnis = await pool.query<{ id: string }>('SELECT id FROM cockpit.dashboard WHERE titel = $1 AND geloescht_am IS NULL ORDER BY id DESC LIMIT 1', [titel]);
  const id = ergebnis.rows[0]?.id;
  if (id === undefined) {
    throw new Error(`Kein Demo-Dashboard „${titel}“ gefunden — zuerst „./dev demo“ ausführen.`);
  }
  return id;
}

async function pruefungIdLesen(pool: pg.Pool, quelle: string): Promise<string> {
  const ergebnis = await pool.query<{ id: string }>('SELECT id FROM cockpit.modul_pruefung WHERE quelle = $1 ORDER BY id DESC LIMIT 1', [quelle]);
  const id = ergebnis.rows[0]?.id;
  if (id === undefined) {
    throw new Error(`Keine Demo-Prüfung für ${quelle} gefunden — zuerst „./dev demo“ ausführen.`);
  }
  return id;
}

/** Module, deren Zeilen die Datenbank nummeriert: feste Nummern stimmten nur in einer frisch angelegten Datenbank. */
const ZEILE_NACH_TITEL: Readonly<Record<string, string>> = {
  eingang: 'SELECT id::text FROM eingang.vorgang WHERE betreff = $1 ORDER BY id LIMIT 1',
  auswahl: 'SELECT id::text FROM auswahl.treffer WHERE titel = $1 ORDER BY id LIMIT 1',
};

export async function zeileIdLesen(pool: pg.Pool, modul: string, titel: string): Promise<string> {
  const sql = ZEILE_NACH_TITEL[modul];
  if (sql === undefined) {
    throw new Error(`Für das Modul ${modul} gibt es keine Suche nach dem Titel (ZEILE_NACH_TITEL).`);
  }
  const id = (await pool.query<{ id: string }>(sql, [titel])).rows[0]?.id;
  if (id === undefined) {
    throw new Error(`Keine Demo-Zeile „${titel}“ im Modul ${modul} gefunden — zuerst „./dev demo“ ausführen.`);
  }
  return id;
}

/** Setzt ein, was der Pfad einer Aufnahme an Platzhaltern trägt. */
async function pfadVon(pool: pg.Pool, aufnahme: Aufnahme): Promise<string> {
  const zeile = aufnahme.modul !== undefined && aufnahme.zeileTitel !== undefined ? await zeileIdLesen(pool, aufnahme.modul, aufnahme.zeileTitel) : aufnahme.zeile;
  const pfad = aufnahme.pfad.replace(':kennung', aufnahme.modul ?? ':kennung').replace(':zeile', zeile ?? ':zeile');
  if (aufnahme.dashboardTitel !== undefined) {
    return pfad.replace(':id', await dashboardIdLesen(pool, aufnahme.dashboardTitel));
  }
  return aufnahme.pruefungQuelle === undefined ? pfad : pfad.replace(':id', await pruefungIdLesen(pool, aufnahme.pruefungQuelle));
}

async function darstellungSetzen(kontext: BrowserContext, basis: string, modus: 'hell' | 'dunkel' | 'auto'): Promise<void> {
  const antwort = await kontext.request.post(`${basis}/darstellung`, { form: { darstellung: modus, zurueck: '/konto' }, headers: { origin: basis }, maxRedirects: 0 });
  if (antwort.status() >= 400) {
    throw new Error(`Die Darstellung „${modus}“ ließ sich nicht setzen (HTTP ${String(antwort.status())}).`);
  }
}

/** Beginnt die Ansicht als Mitarbeiter (COPI-259): das Cookie landet im Kontext des Browsers, wie nach dem Knopf „Ansehen als“. */
async function vorschauBeginnen(kontext: BrowserContext, basis: string): Promise<void> {
  const antwort = await kontext.request.post(`${basis}/vorschau`, { form: { ziel: 'grundrolle:betrieb_mitarbeiter' }, headers: { origin: basis }, maxRedirects: 0 });
  if (antwort.status() >= 400) {
    throw new Error(`Die Ansicht als Mitarbeiter ließ sich nicht beginnen (HTTP ${String(antwort.status())}).`);
  }
}

/**
 * Das Raster steht unter der Übersicht: bis knapp unter die Kopfzeile blättern. Mobil läuft sie mit (`sticky`) und
 * verdeckt sonst den Kopf des Dashboards; ab `lg` ist sie nicht fest, ihre Höhe zählt dort nicht mit (Punkt 102).
 */
export function dashboardBlaetternSkript(): string {
  return [
    'const kopf = document.querySelector(".kopfzeile");',
    'const fest = kopf !== null && getComputedStyle(kopf).position === "sticky";',
    'const hoehe = fest ? kopf.getBoundingClientRect().height : 0;',
    'document.querySelector(".dashboard-kopf").scrollIntoView();',
    'window.scrollBy(0, -(hoehe + 16));',
  ].join(' ');
}

async function vorherAusfuehren(seite: Page, vorher: Aufnahme['vorher']): Promise<void> {
  if (vorher === 'schublade-offen') {
    await seite.locator('[data-schublade-oeffnen]').click();
    await seite.locator('#schublade').waitFor({ state: 'visible' });
  } else if (vorher === 'dashboard') {
    await seite.evaluate(dashboardBlaetternSkript());
  } else if (vorher === 'glocke-offen') {
    await seite.locator('summary.posteingang-knopf').click();
    await seite.locator('.posteingang-panel').waitFor({ state: 'visible' });
  }
  await seite.waitForTimeout(600);
}

async function seiteLaden(seite: Page, adresse: string): Promise<void> {
  const antwort = await seite.goto(adresse, { waitUntil: 'networkidle' });
  if (antwort === null || !antwort.ok()) {
    throw new Error(`${adresse} antwortet mit HTTP ${String(antwort?.status())}.`);
  }
  await seite.waitForTimeout(400);
}

async function aufnehmen(browser: Browser, vorschau: Vorschau, aufnahme: Aufnahme, pfad: string): Promise<void> {
  const groesse = GERAETE[aufnahme.geraet];
  const kontext = await browser.newContext({
    viewport: groesse,
    deviceScaleFactor: aufnahme.geraet === 'mobil' ? 2 : 1,
    isMobile: aufnahme.geraet === 'mobil',
    hasTouch: aufnahme.geraet === 'mobil',
    locale: 'de-DE',
    timezoneId: 'Europe/Berlin',
    colorScheme: 'light',
    reducedMotion: 'reduce',
  });
  try {
    if (vorschau.ausstattung === 'konto') {
      // Die Headless-Shell lehnt Benachrichtigungen immer ab; ein gewöhnlicher Browser hat noch nicht gefragt.
      await kontext.addInitScript('Object.defineProperty(Notification, "permission", { get: () => "default" })');
    }
    // Ohne Anmeldung folgt die Seite dem Browser, und der steht auf Hell.
    if (vorschau.rolle !== 'abgemeldet') {
      await darstellungSetzen(kontext, vorschau.basis, aufnahme.vorher === 'dunkel' ? 'dunkel' : 'hell');
    }
    if (aufnahme.vorher === 'vorschau-mitarbeiter') {
      await vorschauBeginnen(kontext, vorschau.basis);
    }
    const seite = await kontext.newPage();
    await seiteLaden(seite, `${vorschau.basis}${pfad}`);
    if (aufnahme.abschnitt !== undefined) {
      await seite.locator(`#${aufnahme.abschnitt}`).evaluate((ueberschrift) => ueberschrift.scrollIntoView());
      await seite.evaluate('window.scrollBy(0, -24)');
    }
    await vorherAusfuehren(seite, aufnahme.vorher);
    await seite.screenshot({ path: path.join(BILDER_ORDNER, aufnahme.datei), animations: 'disabled' });
  } finally {
    await kontext.close();
  }
}

async function main(): Promise<void> {
  if (process.env.CI !== undefined && process.env.CI !== '') {
    throw new Error('handbuch-bilder läuft nur lokal, nie in der CI.');
  }
  const databaseUrl = sicherstellenLokaleDatenbankUrl({ nodeEnv: process.env.NODE_ENV, databaseUrl: process.env.DATABASE_URL });
  mkdirSync(BILDER_ORDNER, { recursive: true });
  const arten = [...new Map(AUFNAHMEN.map((aufnahme) => [prozessSchluessel(aufnahme), aufnahme])).values()];
  const gestartet: Vorschau[] = [];
  const pool = new pg.Pool({ connectionString: databaseUrl });
  let browser: Browser | undefined;
  const beenden = (): void => vorschauenBeenden(gestartet);
  process.once('SIGINT', beenden);
  process.once('SIGTERM', beenden);
  try {
    await vorschauenStarten(arten, gestartet);
    const jetzt = festeZeit(process.env.VORSCHAU_JETZT) ?? new Date();
    await demoBenutzerEinspielen(pool, jetzt);
    await demoChatEinspielen(pool, DEMO_BENUTZER);
    await demoKontoEinspielen(pool, DEMO_BENUTZER, jetzt);
    await demoKanalEinspielen(pool, 'vorschau-betriebs_admin');
    browser = await browserStarten();
    for (const aufnahme of AUFNAHMEN) {
      const vorschau = gestartet.find((eintrag) => prozessSchluessel(eintrag) === prozessSchluessel(aufnahme));
      if (vorschau === undefined) {
        throw new Error(`Keine Vorschau für ${prozessSchluessel(aufnahme)}.`);
      }
      await aufnehmen(browser, vorschau, aufnahme, await pfadVon(pool, aufnahme));
      // eslint-disable-next-line no-console
      console.log(`${aufnahme.datei} (${aufnahme.rolle}, ${aufnahme.geraet}) aufgenommen.`);
    }
    // Die Konten der Vorschau behalten keine feste Darstellung zurück.
    const aufraeumen = await browser.newContext();
    for (const vorschau of gestartet.filter((eintrag) => eintrag.rolle !== 'abgemeldet')) {
      await darstellungSetzen(aufraeumen, vorschau.basis, 'auto');
    }
    await aufraeumen.close();
  } finally {
    await browser?.close();
    beenden();
    await pool.end();
  }
}

direktStarten(import.meta.url, main);
