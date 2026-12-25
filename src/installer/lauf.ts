/**
 * Ein Schritt des Installers (COPI-261): erst der Antrag (freigegeben, oder nach einem Abbruch noch in Arbeit), sonst die älteste
 * offene Prüfung, sonst für höchstens ein fälliges Modul die Suche nach neuen Versionen; je Schritt nur eines. Wer den Schritt aufruft, hält die Sperre (`dienst.ts`): es arbeitet nur ein Installer.
 *
 * Was eine Störung ist (Datenbank weg, GitHub antwortet gerade nicht), bleibt liegen und kommt nach `PAUSE_MS` wieder dran. Nach
 * `HOECHSTENS` ist Schluss, für einen Antrag in Arbeit wie für eine offene Prüfung, damit ein Paket, das den Prozess beendet, ihn
 * nicht ewig beschäftigt. Das Alter misst die Datenbank, die auch die Zeitpunkte setzt.
 */
import pg from 'pg';
import { standLesen } from '../module/code/verzeichnis.js';
import { manifestAusText } from '../module/manifest/schema.js';
import type { PruefungSchritte } from '../module/installation-ansicht.js';
import { eingriffLesen, eingriffWeiterschalten, type Eingriff } from '../status/eingriff-speicher.js';
import { FEHLER_GRUND_HOECHSTENS, INSTALLATION_ART } from '../status/eingriff.js';
import { codeAbgleichen, type CodeUmgebung, type PausenZweck } from './code-ablage.js';
import { installationPruefen, modulInstallieren, type Grenzen, type Vorhaben, type Zugaenge } from './einspielen.js';
import type { PrivaterZugang } from './forgejo.js';
import { installerMelden } from './installer-speicher.js';
import { lizenzVerlangen } from './lizenz.js';
import { kurzText } from './kurztext.js';
import { PaketFehler, paketHolen, tagsHolen, type Paket, type PaketFehlerArt } from './paket.js';
import { pruefungAbschliessen, type PruefungErgebnis } from './pruefung-speicher.js';
import { erfolgVermerken, faelligesModulLesen, fehlerVermerken, versuchVermerken } from './quelle-stand-speicher.js';
import { herkunftLesen, quelleLesen, quelleOhneSchluesselLesen } from './quelle.js';
import { agentRolleZu, modulRollenSperren } from './rollen.js';
import { neuesteVersion } from './versionen.js';

/** So lange ruht etwas, das an einer Störung scheiterte; GitHub erlaubt ohne Anmeldung nur 60 Anfragen je Stunde. */
const PAUSE_MS = 2 * 60_000;

/** So oft wird das Modulverzeichnis mit der Registry verglichen, dazu zu Beginn einer Amtszeit und nach jedem gescheiterten Antrag. */
const ABGLEICH_MS = 5 * 60_000;
const ABGLEICH = 'code-abgleich';

/**
 * So lange holt der Abgleich den fehlenden Code eines Moduls nicht noch einmal, wenn es nicht ging. Was GitHub oder das Verzeichnis gerade
 * nicht kann, geht vielleicht bald; ein anderer Inhalt oder eine fehlende Erlaubnis bleibt. Ein neuer Antrag für das Modul hebt die Pause auf.
 */
const NACHFUELLEN_MS: Readonly<Record<PaketFehlerArt, number>> = { spaeter: 15 * 60_000, abgelehnt: 6 * 60 * 60_000 };
const nachfuellen = (kennung: string, zweck: PausenZweck = 'code'): string => `${zweck}:${kennung}`;

/** So lange nach dem Start wird ein Antrag in Arbeit noch fortgesetzt, und so lange nach der Anfrage eine Prüfung versucht. */
const HOECHSTENS = '30 minutes';

const ABGEBROCHEN = 'abgebrochen, bitte neu beantragen';
const VERFALLEN = 'Die Prüfung blieb länger als 30 Minuten offen, bitte erneut prüfen.';
const GEAENDERT = 'Das Paket hat sich seit der Prüfung geändert. Bitte erneut prüfen lassen und neu beantragen.';

/** Der Akteur im Protokoll. */
const AKTEUR = 'system';

export interface Log {
  info(felder: object, meldung: string): void;
  warn(felder: object, meldung: string): void;
  error(felder: object, meldung: string): void;
}

export interface LaufAbhaengigkeiten {
  readonly zugaenge: Zugaenge;
  readonly holen: typeof fetch;
  readonly log: Log;
  /** Die Version, mit der sich der Installer meldet. */
  readonly version: string;
  /** Was wegen einer Störung ruht, mit dem Zeitpunkt, ab dem es wieder drankommt. Beginnt leer. */
  readonly pausen: Map<string, number>;
  readonly grenzen?: Grenzen;
  /** `COCKPIT_FREMDER_CODE`. */
  readonly fremderCode?: readonly string[];
  /** `COCKPIT_PRIVATE_QUELLE` und `COCKPIT_LIZENZSCHLUESSEL`; ohne Angabe nur GitHub. */
  readonly zugang?: PrivaterZugang | undefined;
  /** Ohne Modulverzeichnis gibt es keine Module mit Code. */
  readonly code?: CodeUmgebung | undefined;
}

export type LaufErgebnis = 'nichts' | 'geprueft' | 'installiert' | 'fehlgeschlagen' | 'versionen';

export async function laufSchritt(abh: LaufAbhaengigkeiten, jetzt: Date): Promise<LaufErgebnis> {
  await installerMelden(abh.zugaenge.kern, abh.version);
  await verzeichnisAbgleichen(abh, jetzt);
  const ergebnis = (await antragBearbeiten(abh, jetzt)) ?? (await pruefungBearbeiten(abh, jetzt));
  return ergebnis === 'nichts' ? versionenBearbeiten(abh) : ergebnis;
}

function ruht(abh: LaufAbhaengigkeiten, schluessel: string, jetzt: Date): boolean {
  return (abh.pausen.get(schluessel) ?? 0) > jetzt.getTime();
}

/** Ist der Abgleich fällig, läuft er vor der Arbeit des Schritts. Scheitert er, geht die trotzdem weiter. */
async function verzeichnisAbgleichen(abh: LaufAbhaengigkeiten, jetzt: Date): Promise<void> {
  if (!ruht(abh, ABGLEICH, jetzt)) {
    await jetztAbgleichen(abh, jetzt);
  }
}

/** Ohne Stand wüsste eine Installation nichts von den anderen Modulen, und ihr neuer Stand entlüde sie. */
async function standSicherstellen(abh: LaufAbhaengigkeiten, jetzt: Date): Promise<void> {
  if (abh.code !== undefined && (await standLesen(abh.code.ordner)).nummer === '') {
    await jetztAbgleichen(abh, jetzt);
  }
}

async function jetztAbgleichen(abh: LaufAbhaengigkeiten, jetzt: Date): Promise<void> {
  const { code, zugaenge, holen, fremderCode = [], zugang, log } = abh;
  if (code === undefined) {
    return;
  }
  abh.pausen.set(ABGLEICH, jetzt.getTime() + ABGLEICH_MS);
  try {
    await codeAbgleichen(zugaenge, code, {
      holen,
      fremderCode,
      zugang,
      ruht: (kennung, zweck) => ruht(abh, nachfuellen(kennung, zweck), jetzt),
      ruhenLassen: (kennung, art, zweck) => void abh.pausen.set(nachfuellen(kennung, zweck), jetzt.getTime() + NACHFUELLEN_MS[art]),
      // Ohne Ende: gilt, solange `pausen` lebt, also bis der Installer neu beginnt.
      geprueft: (stand) => abh.pausen.has(`geprueft:${stand}`),
      geprueftMerken: (stand) => void abh.pausen.set(`geprueft:${stand}`, Number.POSITIVE_INFINITY),
    });
  } catch (fehler) {
    log.error({ grund: kurzText(fehler instanceof Error ? fehler.message : 'unbekannt', 300) }, 'Abgleich des Modulverzeichnisses gescheitert');
  }
}

/** Die Pause zählt ab dem Fehler: ein Schritt kann lange vor ihm begonnen haben. */
function ruhenLassen(abh: LaufAbhaengigkeiten, schluessel: string): void {
  abh.pausen.set(schluessel, Date.now() + PAUSE_MS);
}

/** Führt `arbeit` aus; scheitert sie an einer Störung, ruht `schluessel`, und der Fehler geht an den Aufrufer. */
async function mitPause<T>(abh: LaufAbhaengigkeiten, schluessel: string, arbeit: () => Promise<T>): Promise<T> {
  try {
    return await arbeit();
  } catch (fehler) {
    ruhenLassen(abh, schluessel);
    throw fehler;
  }
}

interface NaechsterAntrag {
  readonly id: number;
  /** In Arbeit seit mehr als `HOECHSTENS`. */
  readonly abgelaufen: boolean;
}

/** Der Antrag in Arbeit geht vor; solange einer läuft, beginnt kein zweiter. */
async function naechsterAntrag(abh: LaufAbhaengigkeiten): Promise<NaechsterAntrag | undefined> {
  const ergebnis = await abh.zugaenge.kern.query<NaechsterAntrag>(
    `SELECT id::int AS id, coalesce(laeuft_seit < now() - $2::interval, false) AS abgelaufen FROM cockpit.eingriff
      WHERE art = $1 AND status IN ('freigegeben', 'laeuft') ORDER BY status = 'laeuft' DESC, id LIMIT 1`,
    [INSTALLATION_ART, HOECHSTENS],
  );
  return ergebnis.rows[0];
}

/** `undefined`: kein Antrag ist dran, der Schritt ist frei für eine Prüfung. */
async function antragBearbeiten(abh: LaufAbhaengigkeiten, jetzt: Date): Promise<LaufErgebnis | undefined> {
  const naechster = await naechsterAntrag(abh);
  if (naechster === undefined) {
    return undefined;
  }
  if (naechster.abgelaufen) {
    // Erst sperren: ein abgebrochener Lauf kann die Modulrolle offen gelassen haben.
    await modulRollenSperren(abh.zugaenge.installer);
    return scheitern(abh, naechster.id, ABGEBROCHEN, jetzt);
  }
  const schluessel = `antrag:${String(naechster.id)}`;
  if (ruht(abh, schluessel, jetzt)) {
    return undefined;
  }
  const antrag = await eingriffLesen(abh.zugaenge.kern, naechster.id, jetzt);
  if (antrag === undefined || (antrag.status === 'freigegeben' && !(await eingriffWeiterschalten(abh.zugaenge.kern, antrag.id, { nach: 'laeuft' }, AKTEUR, jetzt)).ok)) {
    return 'nichts';
  }
  if (antrag.status === 'freigegeben' && antrag.modulKennung !== undefined) {
    abh.pausen.delete(nachfuellen(antrag.modulKennung));
    abh.pausen.delete(nachfuellen(antrag.modulKennung, 'paket'));
  }
  return mitPause(abh, schluessel, () => installieren(abh, antrag, schluessel, jetzt));
}

async function scheitern(abh: LaufAbhaengigkeiten, id: number, grund: string, jetzt: Date): Promise<LaufErgebnis> {
  await eingriffWeiterschalten(abh.zugaenge.kern, id, { nach: 'fehlgeschlagen', grund: kurzText(grund, FEHLER_GRUND_HOECHSTENS) }, AKTEUR, jetzt);
  // Ein früherer Versuch dieses Antrags kann den Code schon umgeschaltet haben; der nächste Schritt stellt ihn richtig.
  abh.pausen.delete(ABGLEICH);
  abh.log.warn({ eingriff: id }, 'Installation gescheitert');
  return 'fehlgeschlagen';
}

/** Ein Paket aus der privaten Quelle braucht den Eintrag in der Lizenzdatei; wirft `PaketFehler`. Ein kaputtes Manifest lehnt das Einspielen ab. */
async function lizenzZu(abh: LaufAbhaengigkeiten, paket: Paket, jetzt: Date): Promise<void> {
  if (paket.quelle.art !== 'privat') {
    return;
  }
  const gelesen = manifestAusText(paket.dateien.get('cockpit-modul.yaml') ?? '');
  if (gelesen.ok) {
    await lizenzVerlangen(abh, gelesen.manifest, jetzt);
  }
}

/** Holt das Paket zu Quelle und Version; wirft `PaketFehler`. */
async function holenZu(abh: LaufAbhaengigkeiten, adresse: string, version: string): Promise<Paket> {
  const quelle = abh.zugang === undefined ? quelleOhneSchluesselLesen(adresse) : quelleLesen(adresse, abh.zugang.host);
  if (!quelle.ok) {
    throw new PaketFehler('abgelehnt', quelle.grund);
  }
  return paketHolen(quelle, version, abh.holen, abh.zugang);
}

async function installieren(abh: LaufAbhaengigkeiten, antrag: Eingriff, schluessel: string, jetzt: Date): Promise<LaufErgebnis> {
  const { id, pruefung } = antrag;
  if (pruefung === undefined) {
    return scheitern(abh, id, 'Zu diesem Antrag gibt es keine Prüfung.', jetzt);
  }
  let paket: Paket;
  try {
    paket = await holenZu(abh, pruefung.quelle, pruefung.version);
    await lizenzZu(abh, paket, jetzt);
  } catch (fehler) {
    if (!(fehler instanceof PaketFehler)) {
      throw fehler;
    }
    if (fehler.art === 'abgelehnt') {
      return scheitern(abh, id, fehler.message, jetzt);
    }
    ruhenLassen(abh, schluessel);
    abh.log.warn({ eingriff: id }, 'Paket gerade nicht zu holen, neuer Versuch folgt');
    return 'nichts';
  }
  // Bestätigt wurde ein Inhalt, kein Name.
  if (paket.commit !== pruefung.commit || paket.inhaltSumme !== pruefung.inhaltSumme) {
    return scheitern(abh, id, GEAENDERT, jetzt);
  }
  await standSicherstellen(abh, jetzt);
  const ergebnis = await modulInstallieren(abh.zugaenge, paket, id, abh.grenzen, abh.fremderCode, abh.code);
  if (!ergebnis.ok) {
    return scheitern(abh, id, ergebnis.grund, jetzt);
  }
  abh.log.info({ eingriff: id }, 'Modul installiert');
  return 'installiert';
}

interface OffenePruefung {
  readonly id: number;
  readonly quelle: string;
  readonly version: string;
}

/** Schließt, was zu lange offen ist, bevor es wieder versucht wird; `true`, wenn es etwas zu schließen gab. */
async function verfalleneAblehnen({ zugaenge: { kern }, log }: LaufAbhaengigkeiten): Promise<boolean> {
  const ergebnis = await kern.query(`UPDATE cockpit.modul_pruefung SET status = 'abgelehnt', grund = $1 WHERE status = 'offen' AND angefragt_am < now() - $2::interval`, [
    VERFALLEN,
    HOECHSTENS,
  ]);
  const anzahl = ergebnis.rowCount ?? 0;
  if (anzahl > 0) {
    log.warn({ pruefungen: anzahl }, 'Prüfungen verfallen: länger als 30 Minuten offen');
  }
  return anzahl > 0;
}

async function pruefungBearbeiten(abh: LaufAbhaengigkeiten, jetzt: Date): Promise<LaufErgebnis> {
  const { kern } = abh.zugaenge;
  if (await verfalleneAblehnen(abh)) {
    return 'fehlgeschlagen';
  }
  const offen = await kern.query<OffenePruefung>(`SELECT id::int AS id, quelle, version FROM cockpit.modul_pruefung WHERE status = 'offen' ORDER BY id`);
  const pruefung = offen.rows.find((zeile) => !ruht(abh, `pruefung:${String(zeile.id)}`, jetzt));
  if (pruefung === undefined) {
    return 'nichts';
  }
  return mitPause(abh, `pruefung:${String(pruefung.id)}`, async () => {
    const ergebnis = await abschliessen(kern, pruefung.id, await pruefen(abh, pruefung, jetzt));
    abh.log.info({ pruefung: pruefung.id, status: ergebnis.status }, 'Prüfung abgeschlossen');
    return ergebnis.status === 'geprueft' ? 'geprueft' : 'fehlgeschlagen';
  });
}

/** Ein Manifest kann Zeichen enthalten, die `jsonb` nicht speichert; sonst bliebe die Prüfung für immer offen. */
async function abschliessen(kern: pg.Pool, id: number, ergebnis: PruefungErgebnis): Promise<PruefungErgebnis> {
  try {
    await pruefungAbschliessen(kern, id, ergebnis);
    return ergebnis;
  } catch (fehler) {
    if (!(fehler instanceof pg.DatabaseError && fehler.code?.startsWith('22') === true)) {
      throw fehler;
    }
    const abgelehnt = ablehnen('Das Manifest enthält Zeichen, die die Datenbank nicht speichern kann.');
    await pruefungAbschliessen(kern, id, abgelehnt);
    return abgelehnt;
  }
}

function ablehnen(grund: string): PruefungErgebnis {
  return { status: 'abgelehnt', grund: kurzText(grund, 1000) };
}

/** Ändert nichts; wirft nur bei einer Störung, dann bleibt die Prüfung offen. */
async function pruefen(abh: LaufAbhaengigkeiten, { quelle, version }: OffenePruefung, jetzt: Date): Promise<PruefungErgebnis> {
  let paket: Paket;
  try {
    paket = await holenZu(abh, quelle, version);
  } catch (fehler) {
    if (fehler instanceof PaketFehler) {
      return ablehnen(fehler.message);
    }
    throw fehler;
  }
  const vorhaben = await installationPruefen(abh.zugaenge.kern, paket, abh.fremderCode, abh.code?.ordner);
  if (!vorhaben.ok) {
    return ablehnen(vorhaben.grund);
  }
  try {
    await lizenzZu(abh, paket, jetzt);
  } catch (fehler) {
    if (fehler instanceof PaketFehler) {
      return ablehnen(fehler.message);
    }
    throw fehler;
  }
  const { manifest } = vorhaben.inhalt;
  return {
    status: 'geprueft',
    commit: paket.commit,
    inhaltSumme: paket.inhaltSumme,
    manifest,
    schritte: schritteZu(vorhaben),
    fremd: paket.quelle.fremd,
  };
}

/**
 * Sucht für ein fälliges Modul nach neuen Versionen. Den Takt hält die Datenbank, nicht `pausen`: er gilt auch nach einem Neustart,
 * und der Versuch steht vor der Anfrage dort.
 */
async function versionenBearbeiten(abh: LaufAbhaengigkeiten): Promise<LaufErgebnis> {
  const { kern } = abh.zugaenge;
  const modul = await faelligesModulLesen(kern);
  if (modul === undefined) {
    return 'nichts';
  }
  await versuchVermerken(kern, modul);
  const { kennung } = modul;
  try {
    const quelle = herkunftLesen(modul.quelle, abh.zugang?.host);
    if (!quelle.ok) {
      throw new PaketFehler('abgelehnt', quelle.grund);
    }
    const neueste = neuesteVersion(await tagsHolen(quelle, abh.holen, undefined, abh.zugang), modul.version);
    await erfolgVermerken(kern, kennung, neueste);
    abh.log.info({ modul: kennung, neueste: neueste ?? null }, 'Nach neuen Versionen gesucht');
  } catch (fehler) {
    if (!(fehler instanceof PaketFehler)) {
      throw fehler;
    }
    const grund = kurzText(fehler.message, 300);
    await fehlerVermerken(kern, kennung, grund);
    abh.log.warn({ modul: kennung, grund }, 'Suche nach neuen Versionen gescheitert');
  }
  return 'versionen';
}

/**
 * Was eine Installation tun würde. Welche Migrationen schon gebucht sind, weiß nur die Modulrolle; genannt sind deshalb die des
 * Pakets, bei unverändertem Inhalt keine.
 */
function schritteZu({ inhalt, schema, unveraendert, versionVorher }: Vorhaben): PruefungSchritte {
  return {
    version_vorher: versionVorher ?? null,
    unveraendert,
    migrationen: unveraendert ? [] : inhalt.migrationen.map((migration) => migration.datei),
    views: inhalt.views.map((view) => view.name),
    agentenrolle: schema !== undefined && inhalt.manifest.agenten.some((agent) => agent.datenbank === true) ? agentRolleZu(schema) : null,
    ...(inhalt.code === undefined ? {} : { code: inhalt.code }),
  };
}
