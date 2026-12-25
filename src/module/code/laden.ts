/**
 * Lädt den Code der Module aus dem Modulverzeichnis (COPI-261), beim Start und bevor die Anwendung entsteht. Der Kern verlässt sich nur
 * auf das, was er im Ordner selbst geprüft hat: Prüfsumme, Manifest, Kern-Version, Signatur oder Erlaubnis des Servers und den Zugang
 * der eigenen Rolle. Erst danach läuft die erste Zeile des Moduls.
 *
 * Ein Modul, das nicht lädt, bleibt mit einem Grund weg; die übrigen starten. Der Grund trägt nie den Text einer Ausnahme aus dem
 * Modul und nie ein Passwort. Eine Endlosschleife beim Laden hält den Prozess an: die beendet der Aufseher (`server/aufseher.ts`).
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { MANIFEST_DATEI } from '../../installer/paket.js';
import { kurzText } from '../../installer/kurztext.js';
import { quelleLesen } from '../../installer/quelle.js';
import { adresseAlsRolle, codeRolleZu, InstallationsFehler } from '../../installer/rollen.js';
import { kernFehler, manifestAusText, type ModulManifest } from '../manifest/schema.js';
import { ModulCodeFehler } from './ansichten.js';
import { codePoolBauen, rollePruefen } from './kern-api.js';
import { AUFSEHER_GRUND } from './meldung-speicher.js';
import { fehlerFuerLog, mitZeitlimit, routenLesen, type CodeModul } from './routen.js';
import { codeErlaubt, signaturPruefenModul } from './signatur.js';
import { ordnerLesen, zugaengeLesen, type CodeEintrag, type CodeStand, type CodeZugang } from './verzeichnis.js';

const LADEN_HOECHSTENS_MS = 10_000;
const ANMELDEN_HOECHSTENS_MS = 3_000;

export interface LadeUmgebung {
  /** Die Adresse des Kerns; Rolle und Passwort kommen aus `zugaenge.json`. */
  readonly databaseUrl: string;
  readonly fremderCode: readonly string[];
  /** Der Host aus `COCKPIT_PRIVATE_QUELLE`; ohne Angabe nur GitHub. */
  readonly privateQuelle?: string | undefined;
  /** Die Version dieses Cockpits. */
  readonly kern: string;
  /** Ohne Angabe `HERAUSGEBER_SCHLUESSEL`; nur für Tests. */
  readonly schluessel?: readonly string[];
  /** Je Modul; nur für Tests anders als 10 Sekunden. */
  readonly hoechstensMs?: number;
  /** Läuft vor jedem Modul zu Ende, bevor etwas davon geladen wird. */
  readonly vorModul?: () => Promise<void>;
  /** Meldet sich einmal mit dieser Adresse an und wieder ab; nur für Tests anders. */
  readonly anmelden?: ((adresse: string) => Promise<void>) | undefined;
}

interface Zugaenge {
  readonly liste: ReadonlyMap<string, CodeZugang>;
  /** Warum die Datei nicht lesbar ist. */
  readonly fehler?: string;
}

export interface CodeErgebnis {
  readonly geladen: CodeModul[];
  readonly gescheitert: GescheitertesModul[];
  /** Gesetzt, wenn gar kein Code geladen werden sollte: von Hand auf dem Server oder vom Aufseher nach drei Abstürzen. */
  readonly abgeschaltet?: CodeAbschalter;
}

export type CodeAbschalter = 'server' | 'aufseher';

export interface GescheitertesModul {
  readonly kennung: string;
  readonly grund: string;
  /** Die Datenbank lehnt die Rolle oder ihr Passwort ab; der Installer kann das mit einem neuen beheben. */
  readonly anmeldungAbgelehnt?: true;
}

class AnmeldungAbgelehnt extends ModulCodeFehler {}

function manifestLesen(dateien: ReadonlyMap<string, Uint8Array>, eintrag: CodeEintrag): ModulManifest {
  const ergebnis = manifestAusText(Buffer.from(dateien.get(MANIFEST_DATEI) ?? '').toString('utf8'));
  if (!ergebnis.ok) {
    throw new ModulCodeFehler(`${MANIFEST_DATEI}: ${ergebnis.grund}`);
  }
  const { manifest } = ergebnis;
  if (manifest.kennung !== eintrag.kennung || manifest.version !== eintrag.version) {
    throw new ModulCodeFehler('Das Manifest im Ordner passt nicht zum Eintrag in stand.json.');
  }
  return manifest;
}

function erlaubnisPruefen(manifest: ModulManifest, roh: ReadonlyMap<string, Uint8Array>, { fremderCode, privateQuelle, kern, schluessel }: LadeUmgebung): void {
  const unpassend = kernFehler(manifest, kern);
  if (unpassend !== undefined) {
    throw new ModulCodeFehler(unpassend);
  }
  const quelle = quelleLesen(manifest.quelle ?? '', privateQuelle);
  if (!quelle.ok) {
    throw new ModulCodeFehler(quelle.grund);
  }
  const erlaubnis = codeErlaubt(quelle, signaturPruefenModul({ roh }, manifest, schluessel), fremderCode);
  if (!erlaubnis.ok) {
    throw new ModulCodeFehler(erlaubnis.grund);
  }
}

/** `DATABASE_URL` mit der Rolle des Moduls; eine andere Rolle nimmt der Kern nicht, auch wenn sie in der Datei steht. */
function adresseBauen(databaseUrl: string, manifest: ModulManifest, { liste, fehler }: Zugaenge): string {
  const zugang = liste.get(manifest.kennung);
  if (zugang === undefined) {
    throw new ModulCodeFehler(fehler ?? 'Der Datenbankzugang des Moduls fehlt in zugaenge.json.');
  }
  const schema = manifest.ansicht?.fach?.schema;
  if (schema === undefined) {
    throw new ModulCodeFehler('Das Manifest nennt kein eigenes Schema (ansicht.fach).');
  }
  const rolle = codeRolleZu(schema);
  if (zugang.rolle !== rolle) {
    throw new ModulCodeFehler(`Der Datenbankzugang in zugaenge.json gehört nicht zur Rolle ${rolle}.`);
  }
  try {
    return adresseAlsRolle(databaseUrl, rolle, zugang.passwort);
  } catch (fehler) {
    throw fehler instanceof InstallationsFehler ? new ModulCodeFehler(fehler.message) : fehler;
  }
}

/** Meldet sich an und prüft, als wer. */
async function einmalAnmelden(adresse: string): Promise<void> {
  const client = new pg.Client({ connectionString: adresse, connectionTimeoutMillis: ANMELDEN_HOECHSTENS_MS, query_timeout: ANMELDEN_HOECHSTENS_MS });
  client.on('error', () => undefined);
  try {
    await client.connect();
    await rollePruefen(client, adresse);
  } finally {
    // Nicht darauf warten: eine Datenbank, die nicht mehr antwortet, soll den Start nicht aufhalten.
    client.end().catch(() => undefined);
  }
}

/**
 * Nur eine Ablehnung (SQLSTATE-Klasse 28) oder eine andere Rolle hält das Modul auf. Ist die Datenbank nicht erreichbar oder voll oder bricht
 * die Verbindung ab, sagt das nichts über den Zugang; die Rolle prüft dann der Pool (`codePoolBauen`).
 */
async function anmeldungPruefen(adresse: string, anmelden = einmalAnmelden): Promise<void> {
  try {
    await anmelden(adresse);
  } catch (fehler) {
    if (fehler instanceof ModulCodeFehler) {
      throw fehler;
    }
    if (String((fehler as { code?: unknown } | null)?.code).startsWith('28')) {
      throw new AnmeldungAbgelehnt(`Die Datenbank lehnt die Anmeldung als Rolle ${new URL(adresse).username} ab.`);
    }
  }
}

/**
 * Führt den Einstieg aus und liest seine Routen. Ab hier kann jeder Zugriff werfen.
 *
 * Geprüft ist nur der Ordner des Pakets. Node löst einen Import wie `import 'x'` und die nächste `package.json` aber nach oben hin auf, also
 * auch außerhalb. Ein Modul muss deshalb vollständig gebündelt sein: nur `node:`-Module und eigene Dateien (`docs/modul-code.md`).
 */
async function einstiegLaden(manifest: ModulManifest, datei: string, hoechstensMs: number): Promise<CodeModul['routen']> {
  let geladen: { readonly default?: unknown };
  try {
    geladen = await mitZeitlimit(() => import(pathToFileURL(datei).href) as Promise<{ default?: unknown }>, hoechstensMs);
  } catch (fehler) {
    throw new ModulCodeFehler(
      fehler instanceof ModulCodeFehler
        ? `Der Code war nach ${(hoechstensMs / 1000).toLocaleString('de-DE')} Sekunden noch nicht geladen.`
        : `Der Code ließ sich nicht laden (${fehlerFuerLog(fehler).grund}).`,
    );
  }
  let roh: unknown;
  try {
    roh = (geladen.default as { routen?: unknown } | null | undefined)?.routen;
  } catch {
    // Wie ohne Beschreibung.
  }
  if (roh === undefined) {
    throw new ModulCodeFehler('Der Einstieg exportiert kein modul({ routen }) als default.');
  }
  const routen = routenLesen(manifest, roh);
  if (!routen.ok) {
    throw new ModulCodeFehler(routen.grund);
  }
  return routen.routen;
}

async function modulLaden(verzeichnis: string, eintrag: CodeEintrag, zugaenge: Zugaenge, umgebung: LadeUmgebung): Promise<CodeModul> {
  if (eintrag.grund !== undefined) {
    throw new ModulCodeFehler(eintrag.grund);
  }
  const inhalt = await ordnerLesen(verzeichnis, eintrag);
  if (!inhalt.ok) {
    // Er kann einen Dateinamen aus dem Ordner nennen.
    throw new ModulCodeFehler(kurzText(inhalt.grund, 300));
  }
  const { ordner, dateien } = inhalt;
  const manifest = manifestLesen(dateien, eintrag);
  erlaubnisPruefen(manifest, dateien, umgebung);
  const einstieg = manifest.code?.einstieg;
  if (einstieg === undefined || !dateien.has(einstieg)) {
    throw new ModulCodeFehler('Das Paket enthält keinen Einstieg für Code (code.einstieg).');
  }
  // Ohne ansicht gibt es kein Schema, also weder Rolle noch Zugang noch Anmeldung (COPI-261, H5).
  const adresse = manifest.ansicht === undefined ? undefined : adresseBauen(umgebung.databaseUrl, manifest, zugaenge);
  if (adresse !== undefined) {
    await anmeldungPruefen(adresse, umgebung.anmelden);
  }
  const routen = await einstiegLaden(manifest, path.join(ordner, einstieg), umgebung.hoechstensMs ?? LADEN_HOECHSTENS_MS);
  return { manifest, ordner, routen, ...(adresse === undefined ? {} : { pool: codePoolBauen(adresse) }), summe: eintrag.inhaltSumme };
}

/** Lädt die Module des Stands nacheinander. Die Pools der geladenen schließt der Aufrufer. */
export async function codeModuleLaden(verzeichnis: string, stand: CodeStand, umgebung: LadeUmgebung): Promise<CodeErgebnis> {
  let unlesbar: string | undefined;
  const liste = await zugaengeLesen(verzeichnis, (text) => (unlesbar = text));
  const zugaenge: Zugaenge = { liste, ...(unlesbar === undefined ? {} : { fehler: unlesbar }) };
  const ergebnis: CodeErgebnis = { geladen: [], gescheitert: [] };
  for (const eintrag of stand.module) {
    const { kennung } = eintrag;
    await umgebung.vorModul?.();
    try {
      ergebnis.geladen.push(await modulLaden(verzeichnis, eintrag, zugaenge, umgebung));
    } catch (fehler) {
      const grund = fehler instanceof ModulCodeFehler ? fehler.message : `Das Modul ließ sich nicht laden (${fehlerFuerLog(fehler).grund}).`;
      ergebnis.gescheitert.push({ kennung, grund, ...(fehler instanceof AnmeldungAbgelehnt ? { anmeldungAbgelehnt: true } : {}) });
    }
  }
  return ergebnis;
}

const ABGESCHALTET_GRUND: Readonly<Record<CodeAbschalter, string>> = {
  aufseher: AUFSEHER_GRUND,
  server: 'Der Code ist auf dem Server abgeschaltet (COCKPIT_CODE_AUS).',
};

/** Kein Modul geladen, jedes mit demselben Grund. */
export function codeAbgeschaltet(stand: CodeStand, abgeschaltet: CodeAbschalter): CodeErgebnis {
  return { geladen: [], gescheitert: stand.module.map(({ kennung }) => ({ kennung, grund: ABGESCHALTET_GRUND[abgeschaltet] })), abgeschaltet };
}
