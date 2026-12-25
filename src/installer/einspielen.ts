/**
 * Ein Modul-Paket einspielen (COPI-261): Modulrollen sperren (ein Absturz kann eine offen gelassen haben) → prüfen → Rollen und Schema →
 * offene Migrationen einzeln → `sql/rechte.sql` → Prüfung der Code-Rolle → bei Modulen mit Code: ablegen, Zugang, umschalten und auf die
 * Meldung des Cockpits warten (`code-ablage.ts`) → Views, Leserechte und Katalogprüfung in einer Transaktion → dieselben Prüfungen nach
 * dem COMMIT → Modulrolle sperren → Registry, aufgehobenes Paket und Antrag in einer Transaktion.
 *
 * Bis zum Eintrag gilt das bisherige Modul. Bricht der Lauf ab, setzt derselbe Aufruf dort wieder an: eine Migration, die sich gebucht hat,
 * läuft nicht noch einmal, alles andere ist wiederholbar. Scheitert er nach dem Umschalten, gilt wieder der vorige Code. Gesperrt wird
 * vor dem Eintrag, damit kein Modul aktiv wird, dessen Rolle offen blieb.
 *
 * Alles im Schema des Moduls liest und ändert nur dessen Rolle, auch `_migration`: die kann eine View mit einer Funktion sein.
 */
import pg from 'pg';
import { compare as versionenVergleichen } from 'semver';
import { protokollSchreiben, type Abfrager } from '../auth/protokoll.js';
import { hatAnsicht } from '../module/block.js';
import { inTransaktion } from '../datenbank/transaktion.js';
import type { CodeEintrag } from '../module/code/verzeichnis.js';
import { versionText } from '../module/fach-migration.js';
import { modulEintragen, modulPruefen, modulSperren, type GeprueftesModul } from '../module/modul-speicher.js';
import { vorlagenAblegen } from '../module/modul-vorlagen.js';
import { katalogPruefen } from '../module/registry.js';
import { eingriffLesen } from '../status/eingriff-speicher.js';
import { FEHLER_GRUND_HOECHSTENS, INSTALLATION_ART } from '../status/eingriff.js';
import { kernVersion } from '../status/instanz.js';
import { CodeWechsel, verzeichnisBeschreibbar, type CodeUmgebung } from './code-ablage.js';
import { kurzText } from './kurztext.js';
import { modulFehler, ModulVerbindung, STANDARD_GRENZEN, type Grenzen } from './modul-verbindung.js';
import { paketEintrag, paketMerken } from './paket-speicher.js';
import { MANIFEST_DATEI, paketPruefen, RECHTE_DATEI, VIEW_ORDNER, type Migration, type Paket, type PaketInhalt } from './paket.js';
import { herkunftText, istQuelle } from './quelle.js';
import { codeRolleZu, InstallationsFehler, istStoerung, LESER_ROLLE, ModulRollen, modulRollenSperren, VerbindungsStoerung } from './rollen.js';
import { mitVermerk } from './view-vermerk.js';

export { STANDARD_GRENZEN, type Grenzen } from './modul-verbindung.js';

const { escapeIdentifier, escapeLiteral } = pg;

export interface Zugaenge {
  /** Die Rolle des Installers. */
  readonly installer: pg.Pool;
  /** Die Rolle des Cockpits: Registry, Antrag, Protokoll. */
  readonly kern: pg.Pool;
  /** Eine angemeldete Verbindung als diese Rolle (`verbindenAlsErstellen`). */
  readonly verbindenAls: (rolle: string, passwort: string) => Promise<pg.Client>;
  /** Die Rolle aus `COCKPIT_LESER_URL`; ohne Angabe `cockpit_leser`. */
  readonly leserRolle?: string | undefined;
}

export type InstallationErgebnis = { readonly ok: true } | { readonly ok: false; readonly grund: string };

/** Was eine Installation tun würde. */
export interface Vorhaben {
  readonly inhalt: PaketInhalt;
  readonly modul: GeprueftesModul;
  /** Ohne `ansicht` (COPI-261, H5) keines: dann gibt es weder Rollen noch Migrationen noch Views. */
  readonly schema: string | undefined;
  /** Die aktive Version, die das Paket ersetzt; bei einem von Hand eingespielten Modul die seines Manifests. */
  readonly versionVorher: string | undefined;
  /** Genau dieser Inhalt ist schon aktiv. */
  readonly unveraendert: boolean;
  /** Der Code, der laut Registry gerade gilt. */
  readonly codeVorher: CodeEintrag | undefined;
}

/** Ein Paket mit `ansicht`: nur dafür laufen die Schritte in der Datenbank. */
type VorhabenMitSchema = Vorhaben & { readonly schema: string };

/**
 * Spielt ein Paket zu einem laufenden Antrag ein. Gründe des Pakets und der Einrichtung kommen als `grund` zurück, so wie sie in den Antrag
 * passen; geworfen wird nur bei einer Störung (Datenbank nicht erreichbar), dann bleibt der Antrag in Arbeit.
 *
 * Ohne `code` gibt es kein Modulverzeichnis: ein Paket mit Code wird dann abgelehnt.
 */
export async function modulInstallieren(
  zugaenge: Zugaenge,
  paket: Paket,
  eingriffId: number,
  grenzen: Grenzen = STANDARD_GRENZEN,
  fremderCode: readonly string[] = [],
  code?: CodeUmgebung,
): Promise<InstallationErgebnis> {
  let wechsel: CodeWechsel | undefined;
  try {
    await modulRollenSperren(zugaenge.installer);
    const vorhaben = await vorhabenPruefen(zugaenge.kern, paket, fremderCode, code?.ordner);
    await antragPruefen(zugaenge.kern, paket, vorhaben, eingriffId);
    wechsel = codeWechselZu(zugaenge, paket, vorhaben, code);
    await datenbankEinspielen(zugaenge, paket, vorhaben, grenzen, wechsel);
    await eintragen(zugaenge.kern, paket, vorhaben, eingriffId);
  } catch (fehler) {
    const grund = grundAus(fehler);
    const zusatz = await wechsel?.zuruecknehmen();
    return { ok: false, grund: zusatz === undefined ? grund : `${kurzText(grund, FEHLER_GRUND_HOECHSTENS - zusatz.length - 1)} ${zusatz}` };
  }
  await wechsel?.abschliessen();
  return { ok: true };
}

/** `undefined`, wenn am Code nichts zu tun ist: Dann bleibt der Stand, und das Cockpit startet nicht neu. */
function codeWechselZu(zugaenge: Zugaenge, paket: Paket, { inhalt, schema, codeVorher }: Vorhaben, code: CodeUmgebung | undefined): CodeWechsel | undefined {
  const mitCode = inhalt.code !== undefined;
  if (code === undefined || (!mitCode && codeVorher === undefined)) {
    return undefined;
  }
  return new CodeWechsel(zugaenge, code, { kennung: inhalt.manifest.kennung, schema, paket, vorher: codeVorher, mitCode });
}

/** Alles, was sich ohne Änderung sagen lässt: das Paket selbst und ob es zu dem passt, was schon da ist. */
export async function installationPruefen(
  kern: pg.Pool,
  paket: Paket,
  fremderCode: readonly string[] = [],
  modulverzeichnis?: string,
): Promise<({ readonly ok: true } & Vorhaben) | { readonly ok: false; readonly grund: string }> {
  try {
    return { ok: true, ...(await vorhabenPruefen(kern, paket, fremderCode, modulverzeichnis)) };
  } catch (fehler) {
    return { ok: false, grund: grundAus(fehler) };
  }
}

/** Der Grund für den Antrag. Eine Störung ist keiner und wird weitergeworfen. */
function grundAus(fehler: unknown): string {
  if (!istGrund(fehler)) {
    throw fehler;
  }
  return kurzText(meldungVon(fehler), FEHLER_GRUND_HOECHSTENS);
}

/** Ein Grund beendet den Antrag, eine Störung nicht. */
function istGrund(fehler: unknown): boolean {
  return fehler instanceof InstallationsFehler || !istStoerung(fehler);
}

function meldungVon(fehler: unknown): string {
  return fehler instanceof Error ? fehler.message : 'unbekannter Fehler';
}

function abbruch(grund: string): never {
  throw new InstallationsFehler(grund);
}

/** Scheitert die Anmeldung als Modulrolle an Netz oder Datenbank, bleibt der Antrag in Arbeit; alles andere weist die Rolle ab. */
function keineVerbindung(rolle: string, passwort: string, fehler: unknown): never {
  const grund = `Keine Verbindung als „${rolle}“: ${meldungVon(fehler).replaceAll(passwort, '…')}`;
  if (istStoerung(fehler)) {
    throw new VerbindungsStoerung(grund);
  }
  return abbruch(grund);
}

/** Stellt dem Grund die Datei voran, in der er entstand. */
async function mitDatei<T>(datei: string, arbeit: () => Promise<T>): Promise<T> {
  try {
    return await arbeit();
  } catch (fehler) {
    if (fehler instanceof VerbindungsStoerung) {
      throw fehler;
    }
    const grund = modulFehler(fehler);
    throw new InstallationsFehler(`${datei}: ${grund.message}`, { cause: grund });
  }
}

function herkunftZu({ quelle, version, commit }: Paket): string {
  return herkunftText(quelle, version, commit);
}

/**
 * Schema → Kennung: die Schemata der aktiven Module und jedes, das je ein Paket bekam. Teilen sich mehrere Module eins, stehen alle da;
 * so gehört es keinem allein, und kein Paket kann es übernehmen.
 */
async function belegteSchemataLesen(db: Abfrager): Promise<ReadonlyMap<string, string>> {
  const ergebnis = await db.query<{ name: string; kennungen: string }>(
    `SELECT s.name, string_agg(DISTINCT s.kennung, ', ' ORDER BY s.kennung) AS kennungen
       FROM (SELECT coalesce(view_schema, block->'fach'->>'schema') AS name, kennung FROM cockpit.modul WHERE aktiv OR view_schema IS NOT NULL) s
      WHERE s.name IS NOT NULL GROUP BY s.name`,
  );
  return new Map(ergebnis.rows.map((zeile) => [zeile.name, zeile.kennungen]));
}

async function rollenLesen(db: Abfrager): Promise<ReadonlySet<string>> {
  const ergebnis = await db.query<{ name: string }>('SELECT rolname AS name FROM pg_catalog.pg_roles');
  return new Set(ergebnis.rows.map((zeile) => zeile.name));
}

/** Die aktiven Module mit eigenem Code. */
async function mitCodeLesen(db: Abfrager): Promise<ReadonlySet<string>> {
  const ergebnis = await db.query<{ kennung: string }>(`SELECT kennung FROM cockpit.modul WHERE aktiv AND manifest ? 'code'`);
  return new Set(ergebnis.rows.map((zeile) => zeile.kennung));
}

interface BisherigesModul {
  readonly aktiv: boolean;
  readonly paket_version: string | null;
  readonly inhalt_summe: string | null;
  readonly manifest: PaketInhalt['manifest'] | null;
  /** Die Zeile hat keinen Block: ein Modul ohne `ansicht` (Migration 0091). */
  readonly ohne_ansicht: boolean;
  /** Das Schema des Moduls, bei einem eingespielten das seiner Fachmigrationen. */
  readonly fachschema: string | null;
}

/** Die aktive Version der Kennung, sonst ihre jüngste. */
async function bisherigesLesen(db: Abfrager, kennung: string): Promise<BisherigesModul | undefined> {
  const ergebnis = await db.query<BisherigesModul>(
    `SELECT aktiv, paket_version, inhalt_summe, manifest, block IS NULL AS ohne_ansicht, coalesce(view_schema, block->'fach'->>'schema') AS fachschema
       FROM cockpit.modul WHERE kennung = $1 ORDER BY aktiv DESC, version DESC LIMIT 1`,
    [kennung],
  );
  return ergebnis.rows[0];
}

function versionVon(bisher: BisherigesModul): string | undefined {
  return bisher.paket_version ?? bisher.manifest?.version;
}

/** Ein Paket ersetzt nur ein Modul aus derselben Quelle: sonst übernähme ein fremdes Schema, Daten und Rolle. */
function ersetzbarPruefen(bisher: BisherigesModul, paket: Paket, kennung: string, schema: string | undefined): void {
  const quelle = bisher.manifest?.quelle;
  if (quelle === undefined) {
    abbruch(`Das vorhandene Modul ${kennung} nennt keine quelle; ein Paket kann es so nicht ersetzen.`);
  }
  if (!istQuelle(quelle, paket.quelle)) {
    abbruch(`Das vorhandene Modul ${kennung} stammt aus einer anderen Quelle (${quelle.replace(/^(?:git\+)?https:\/\//, '')}).`);
  }
  // Kein Weg dazwischen: ohne ansicht blieben Schema, Daten und Rollen verwaist, und eine Rücknahme müsste sie wieder verbinden.
  if (bisher.ohne_ansicht !== (schema === undefined)) {
    const [hat, will] = bisher.ohne_ansicht ? ['keine', 'eine'] : ['eine', 'keine'];
    abbruch(`Das vorhandene Modul ${kennung} hat ${hat} ansicht, das Paket ${will}. Ein Update kann eine ansicht weder hinzufügen noch entfernen; dafür braucht das Modul eine neue Kennung.`);
  }
  if (bisher.fachschema !== null && bisher.fachschema !== schema) {
    abbruch(`Das vorhandene Modul ${kennung} liegt im Schema „${bisher.fachschema}“, das Paket nennt „${schema}“.`);
  }
  const bisherige = versionVon(bisher);
  if (bisherige === undefined || bisher.inhalt_summe === paket.inhaltSumme) {
    return;
  }
  const vergleich = versionenVergleichen(paket.version, bisherige);
  if (vergleich < 0) {
    abbruch(`Version ${paket.version} ist älter als die installierte ${bisherige}.`);
  }
  // Ein von Hand eingespieltes Modul (ohne `paket_version`) übernimmt das Paket auch in derselben Version.
  if (vergleich === 0 && bisher.paket_version !== null) {
    abbruch(`Version ${paket.version} ist schon mit anderem Inhalt installiert.`);
  }
}

/** Der aktive Code eines Moduls laut Registry. */
function codeVon(bisher: BisherigesModul | undefined, kennung: string): CodeEintrag | undefined {
  if (bisher?.aktiv !== true || bisher.manifest?.code === undefined || bisher.paket_version === null || bisher.inhalt_summe === null) {
    return undefined;
  }
  return { kennung, version: bisher.paket_version, inhaltSumme: bisher.inhalt_summe };
}

async function vorhabenPruefen(kern: pg.Pool, paket: Paket, fremderCode: readonly string[], modulverzeichnis: string | undefined): Promise<Vorhaben> {
  const inhalt = paketPruefen(paket, { kernVersion: kernVersion(), belegteSchemata: await belegteSchemataLesen(kern), rollen: await rollenLesen(kern), fremderCode, mitCodeInstalliert: await mitCodeLesen(kern) });
  if (!inhalt.ok) {
    return abbruch(inhalt.grund);
  }
  const { manifest } = inhalt;
  const modul = modulPruefen({ rohtext: paket.dateien.get(MANIFEST_DATEI) ?? '', manifest });
  if (!modul.ok) {
    return abbruch(modul.grund);
  }
  const { block } = modul.modul;
  const schema = hatAnsicht(block) ? (block.fach?.schema ?? abbruch('Ein installierbares Modul braucht ein eigenes Schema (ansicht.fach).')) : undefined;
  const bisher = await bisherigesLesen(kern, manifest.kennung);
  if (bisher !== undefined) {
    ersetzbarPruefen(bisher, paket, manifest.kennung, schema);
  }
  // Nach allen Prüfungen: Einrichten lohnt sich nur für ein Paket, das sonst passt.
  if (inhalt.code !== undefined && (modulverzeichnis === undefined || !(await verzeichnisBeschreibbar(modulverzeichnis)))) {
    abbruch('Diese Instanz ist für Module mit Code nicht eingerichtet. Siehe Betreuer-Handbuch, Ersteinrichtung, „Volume für Module mit Code“.');
  }
  return {
    inhalt,
    modul: modul.modul,
    schema,
    versionVorher: bisher?.aktiv === true ? versionVon(bisher) : undefined,
    unveraendert: bisher?.aktiv === true && bisher.inhalt_summe === paket.inhaltSumme,
    codeVorher: codeVon(bisher, manifest.kennung),
  };
}

/** Bestätigt wurde ein Inhalt, kein Name: der Antrag muss in Arbeit sein und auf genau dieses Paket lauten. */
async function antragPruefen(kern: pg.Pool, paket: Paket, vorhaben: Vorhaben, id: number): Promise<void> {
  const antrag = await eingriffLesen(kern, id, new Date());
  if (antrag?.art !== INSTALLATION_ART || antrag.status !== 'laeuft') {
    abbruch('Der Antrag ist keine laufende Installation.');
  }
  if (antrag.pruefung?.inhaltSumme !== paket.inhaltSumme || antrag.pruefung.commit !== paket.commit || antrag.modulKennung !== vorhaben.inhalt.manifest.kennung) {
    abbruch('Das Paket ist nicht das geprüfte und bestätigte.');
  }
}

/** Alles vor dem Eintrag; `wechsel` schaltet den Code um, bevor die Views wechseln. Exportiert für die Tests der Code-Rolle. */
export async function datenbankEinspielen(zugaenge: Zugaenge, paket: Paket, vorhaben: Vorhaben, grenzen: Grenzen, wechsel?: CodeWechsel): Promise<void> {
  const { schema } = vorhaben;
  if (schema === undefined) {
    await wechsel?.vollziehen();
    return;
  }
  const leserRolle = zugaenge.leserRolle ?? LESER_ROLLE;
  const mitAgent = vorhaben.inhalt.manifest.agenten.some((agent) => agent.datenbank === true);
  const rollen = new ModulRollen(zugaenge.installer, schema, leserRolle, mitAgent, vorhaben.inhalt.code !== undefined);
  await rollen.anlegen();
  const lauf = new ModulLauf(rollen, zugaenge.verbindenAls, { ...vorhaben, schema }, herkunftZu(paket), grenzen);
  try {
    // Ein abgebrochener Lauf kann noch eine Sitzung offen haben, in der seine Migration weiterläuft.
    await rollen.sperren();
    await lauf.codeRechteZuruecknehmen();
    // Derselbe Inhalt noch einmal stellt Rechte und Views wieder her, etwa nach einem gescheiterten Update; Migrationen gibt es keine neuen.
    if (!vorhaben.unveraendert) {
      await lauf.migrieren();
    }
    await lauf.rechteVergeben();
    if (wechsel !== undefined) {
      // Das Warten auf das Cockpit dauert; so lange bleibt die Modulrolle zu.
      await rollen.sperren();
      await wechsel.vollziehen();
    }
    await lauf.viewsErsetzen(leserRolle, paket.inhaltSumme);
    await lauf.nachpruefen(leserRolle);
  } catch (fehler) {
    await rollen.sperren().catch((sperrFehler: unknown) => {
      // Eine Störung lässt den Antrag in Arbeit, dann sperrt der nächste Lauf. Sonst nennt der Antrag beides,
      // je gekürzt: die Meldung eines Pakets darf nicht verdrängen, dass die Rolle offen blieb.
      throw istGrund(sperrFehler) ? new InstallationsFehler(`${kurzText(meldungVon(fehler), 150)} Modulrolle nicht gesperrt: ${kurzText(meldungVon(sperrFehler), 120)}`, { cause: fehler }) : sperrFehler;
    });
    throw fehler;
  }
  await rollen.sperren();
}

/** Die Schritte mit dem SQL des Pakets, jeder auf einer frischen Verbindung: nichts aus einer Datei wirkt auf die nächste. */
class ModulLauf {
  constructor(
    private readonly rollen: ModulRollen,
    private readonly verbindenAls: Zugaenge['verbindenAls'],
    private readonly vorhaben: VorhabenMitSchema,
    private readonly herkunft: string,
    private readonly grenzen: Grenzen,
  ) {}

  private async verbunden<T>(arbeit: (verbindung: ModulVerbindung) => Promise<T>): Promise<T> {
    const passwort = await this.rollen.oeffnen();
    const client = await this.verbindenAls(this.rollen.modulRolle, passwort).catch((fehler: unknown) => keineVerbindung(this.rollen.modulRolle, passwort, fehler));
    const verbindung = new ModulVerbindung(client, this.grenzen);
    try {
      await verbindung.einrichten(this.rollen.modulRolle, this.herkunft);
      return await arbeit(verbindung);
    } finally {
      await verbindung.schliessen();
    }
  }

  async migrieren(): Promise<void> {
    const { migrationen } = this.vorhaben.inhalt;
    const gebucht = await this.gebuchteLesen();
    if (gebucht.length > migrationen.length || !lueckenlos(gebucht)) {
      abbruch(`${this.vorhaben.schema}._migration nennt Versionen, die nicht zum Paket passen (${gebucht.slice(0, 20).map(versionText).join(', ')}).`);
    }
    for (const migration of migrationen.slice(gebucht.length)) {
      await mitDatei(migration.datei, () => this.migrationAusfuehren(migration));
    }
  }

  /** Gelaufen ist eine Migration, wenn sie sich gebucht hat, und nur sich. */
  private async migrationAusfuehren(migration: Migration): Promise<void> {
    await this.verbunden((verbindung) => verbindung.datei(migration.sql));
    const gebucht = await this.gebuchteLesen();
    const name = `${this.vorhaben.schema}._migration`;
    if (!gebucht.includes(migration.nummer)) {
      abbruch(`Die Datei hat sich nicht als ${versionText(migration.nummer)} in ${name} gebucht.`);
    }
    if (gebucht.length !== migration.nummer || !lueckenlos(gebucht)) {
      abbruch(`Die Datei hat mehr als ${versionText(migration.nummer)} in ${name} gebucht.`);
    }
  }

  private gebuchteLesen(): Promise<number[]> {
    return this.verbunden(async ({ db }) => {
      const buchfuehrung = `${escapeIdentifier(this.vorhaben.schema)}._migration`;
      const da = await db.query<{ da: boolean }>('SELECT pg_catalog.to_regclass($1) IS NOT NULL AS da', [buchfuehrung]);
      if (da.rows[0]?.da !== true) {
        return [];
      }
      // Was hier steht, bestimmt das Paket; die Grenze liegt über der höchsten Nummer.
      const ergebnis = await db.query<{ version: number }>(`SELECT DISTINCT version::int AS version FROM ${buchfuehrung} ORDER BY 1 LIMIT 10000`);
      return ergebnis.rows.map((zeile) => zeile.version);
    });
  }

  /**
   * Was ein gescheitertes Update der Code-Rolle zu viel gab, hielte sonst auch die bisherige Version auf. Nur das: der laufende Code
   * arbeitet weiter, und was `sql/rechte.sql` oder eine neue Migration danach wieder vergibt, findet die Prüfung.
   */
  async codeRechteZuruecknehmen(): Promise<void> {
    const { inhalt, schema } = this.vorhaben;
    if (inhalt.code === undefined) {
      return;
    }
    const [modulSchema, rolle] = [escapeIdentifier(schema), escapeIdentifier(codeRolleZu(schema))];
    await this.verbunden(async ({ db }) => {
      await db.query(`REVOKE CREATE ON SCHEMA ${modulSchema} FROM ${rolle}`);
      // Nur die eigenen: An der Tabelle einer Erweiterung hat die Modulrolle vielleicht kein Recht, und `ON ALL TABLES` scheiterte daran.
      const eigene = await db.query<{ name: string }>(
        `SELECT c.relname AS name FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = $1 AND c.relkind IN ('r', 'p', 'v', 'm', 'f') AND pg_catalog.pg_get_userbyid(c.relowner) = $2`,
        [schema, this.rollen.modulRolle],
      );
      if (eigene.rows.length > 0) {
        await db.query(`REVOKE TRIGGER ON ${eigene.rows.map(({ name }) => `${modulSchema}.${escapeIdentifier(name)}`).join(', ')} FROM ${rolle}`);
      }
    });
  }

  async rechteVergeben(): Promise<void> {
    const { rechte } = this.vorhaben.inhalt;
    if (rechte !== undefined) {
      await mitDatei(RECHTE_DATEI, () => this.verbunden((verbindung) => verbindung.datei(rechte)));
    }
    await this.rollen.codeRechtePruefen();
  }

  /**
   * Alte Views weg, neue da, geprüft und lesbar: alles oder nichts. Was sich auf das COMMIT verschieben lässt, liefe nach der Prüfung, auch
   * nach `SET CONSTRAINTS ALL IMMEDIATE` (ein Trigger kann sich selbst wieder aufschieben). Aufschiebbare Trigger sind deshalb nicht erlaubt;
   * andere Wege, etwa über den Ausdruck eines aufgeschobenen Ausschlusses, findet `nachpruefen`. Jede View trägt danach `inhaltSumme` im
   * Kommentar (`view-vermerk.ts`).
   */
  async viewsErsetzen(leserRolle: string, inhaltSumme: string): Promise<void> {
    const { inhalt, schema } = this.vorhaben;
    const namen = inhalt.views.map((eintrag) => eintrag.name);
    const liste = (auswahl: readonly string[]): string => auswahl.map((name) => `${escapeIdentifier(schema)}.${escapeIdentifier(name)}`).join(', ');
    await this.verbunden(async (verbindung) => {
      const { db } = verbindung;
      await db.query('BEGIN');
      const transaktion = await verbindung.transaktion();
      // In einer Anweisung, damit Views, die aufeinander aufbauen, sich nicht im Weg stehen.
      await db.query(`DROP VIEW IF EXISTS ${liste([...new Set([...(await this.vorhandeneViews(db)), ...namen])])}`);
      for (const { name, sql } of inhalt.views) {
        await mitDatei(`${VIEW_ORDNER}${name}.sql`, () => verbindung.dateiInTransaktion(sql, transaktion));
      }
      // Aufgeschobene Trigger laufen jetzt und nicht erst nach der Prüfung; Namen des Moduls überdecken in der Prüfung keine des Systems.
      await db.query('SET CONSTRAINTS ALL IMMEDIATE');
      await db.query('SET LOCAL search_path = pg_catalog, pg_temp');
      await this.aufschiebbarePruefen(db);
      await this.viewsPruefen(db);
      const rolle = escapeIdentifier(leserRolle);
      const modulSchema = escapeIdentifier(schema);
      await db.query(`REVOKE ALL ON SCHEMA ${modulSchema} FROM ${rolle}`);
      await db.query(`REVOKE CREATE ON SCHEMA ${modulSchema} FROM PUBLIC`);
      for (const art of ['TABLES', 'SEQUENCES']) {
        await db.query(`REVOKE ALL ON ALL ${art} IN SCHEMA ${modulSchema} FROM ${rolle}`);
        await db.query(`REVOKE ALL ON ALL ${art} IN SCHEMA ${modulSchema} FROM PUBLIC`);
      }
      // Nicht von PUBLIC: eine Funktion in einer View läuft mit dem Recht dessen, der die View liest.
      await db.query(`REVOKE ALL ON ALL ROUTINES IN SCHEMA ${modulSchema} FROM ${rolle}`);
      await db.query(`GRANT USAGE ON SCHEMA ${modulSchema} TO ${rolle}`);
      await db.query(`GRANT SELECT ON ${liste(namen)} TO ${rolle}`);
      await this.viewsVermerken(db, inhaltSumme);
      try {
        await db.query('COMMIT');
      } catch (fehler) {
        // Ob es galt, ist offen: der Code des Pakets kann die Verbindung während des COMMIT verlieren lassen, und die Datenbank schließt es ab.
        if (!(await this.sicherVerworfen(transaktion))) {
          await this.nachpruefen(leserRolle);
        }
        throw fehler;
      }
    });
  }

  private async viewsVermerken(db: Abfrager, inhaltSumme: string): Promise<void> {
    for (const { name } of this.vorhaben.inhalt.views) {
      const view = `${escapeIdentifier(this.vorhaben.schema)}.${escapeIdentifier(name)}`;
      const bisher = await db.query<{ text: string | null }>(`SELECT obj_description($1::regclass, 'pg_class') AS text`, [view]);
      await db.query(`COMMENT ON VIEW ${view} IS ${escapeLiteral(mitVermerk(bisher.rows[0]?.text ?? null, inhaltSumme))}`);
    }
  }

  /**
   * Alle `v_modul_*` der Modulrolle, nicht nur die der eingetragenen Version: ein Update, das vor dem Eintrag scheiterte, kann weitere
   * hinterlassen haben, und eine davon kann auf einer alten aufbauen.
   */
  private async vorhandeneViews(db: Abfrager): Promise<string[]> {
    const ergebnis = await db.query<{ name: string }>(
      `SELECT c.relname AS name FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND c.relkind = 'v' AND pg_catalog.starts_with(c.relname, 'v_modul_') AND pg_catalog.pg_get_userbyid(c.relowner) = $2`,
      [this.vorhaben.schema, this.rollen.modulRolle],
    );
    return ergebnis.rows.map((zeile) => zeile.name);
  }

  /** Nur `true`, wenn die Datenbank es bestätigt; lässt sie sich nicht fragen, gilt der Ausgang als offen. */
  private async sicherVerworfen(transaktion: string): Promise<boolean> {
    try {
      await this.rollen.sperren();
      return await this.verbunden(async ({ db }) => {
        const ergebnis = await db.query<{ stand: string | null }>('SELECT pg_catalog.pg_xact_status($1::pg_catalog.xid8) AS stand', [transaktion]);
        return ergebnis.rows[0]?.stand === 'aborted';
      });
    } catch {
      return false;
    }
  }

  /**
   * Was nach dem COMMIT wirklich gilt, auf einer frischen Verbindung und erst, wenn keine Sitzung des Pakets mehr etwas ändern kann. Stimmt
   * es nicht oder lässt es sich nicht prüfen, liest niemand mehr aus dem Schema.
   */
  async nachpruefen(leserRolle: string): Promise<void> {
    try {
      await this.rollen.sperren();
      await this.verbunden(async ({ db }) => {
        await db.query('SET search_path = pg_catalog, pg_temp');
        await this.viewsPruefen(db);
        await this.leserechtePruefen(db, leserRolle);
      });
      await this.rollen.codeRechtePruefen();
    } catch (fehler) {
      await this.schemaSchliessen(leserRolle, fehler);
      throw fehler;
    }
  }

  /** Je Versuch eine eigene Verbindung: die der Prüfung kann der Grund des Scheiterns sein. */
  private async schemaSchliessen(leserRolle: string, anlass: unknown): Promise<void> {
    const { schema } = this.vorhaben;
    const rolle = escapeIdentifier(leserRolle);
    let zuletzt: unknown;
    for (let versuch = 0; versuch < 3; versuch += 1) {
      try {
        await this.verbunden(({ db }) => db.query(`REVOKE ALL ON SCHEMA ${escapeIdentifier(schema)} FROM PUBLIC, ${rolle}`));
        return;
      } catch (fehler) {
        zuletzt = fehler;
      }
    }
    // Beide Gründe gekürzt, damit keiner den anderen aus dem Antrag drängt.
    const kurz = (fehler: unknown): string => kurzText(meldungVon(fehler), 90);
    const grund = `Die Leserolle behielt ihre Rechte am Schema „${schema}“. Prüfung: ${kurz(anlass)} – Entzug: ${kurz(zuletzt)}`;
    // Bei einer Störung bleibt der Antrag in Arbeit, und der nächste Lauf prüft oder entzieht noch einmal.
    throw istGrund(zuletzt) ? new InstallationsFehler(grund, { cause: anlass }) : new VerbindungsStoerung(grund, { cause: anlass });
  }

  private async viewsPruefen(db: Abfrager): Promise<void> {
    const { inhalt, modul, schema } = this.vorhaben;
    await this.angelegtPruefen(db, inhalt.views.map((eintrag) => eintrag.name));
    const katalog = await katalogPruefen(db, hatAnsicht(modul.block) ? modul.block : abbruch('Ohne ansicht gibt es keine Views zu prüfen.'), schema);
    if (!katalog.ok) {
      abbruch(katalog.grund);
    }
  }

  private async aufschiebbarePruefen(db: Abfrager): Promise<void> {
    const ergebnis = await db.query<{ name: string }>(
      `SELECT t.tgname || ' an ' || c.relname AS name FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE t.tgdeferrable AND NOT t.tgisinternal AND (n.nspname = $1 OR pg_get_userbyid(c.relowner) = $2) LIMIT 1`,
      [this.vorhaben.schema, this.rollen.modulRolle],
    );
    const trigger = ergebnis.rows[0]?.name;
    if (trigger !== undefined) {
      abbruch(`Aufschiebbare Trigger (DEFERRABLE) sind in einem Paket nicht erlaubt: ${trigger}.`);
    }
  }

  /** Lesen darf die Leserolle genau die genannten Views und nichts anlegen, auf welchem Weg auch immer sie ein Recht bekam. */
  private async leserechtePruefen(db: Abfrager, leserRolle: string): Promise<void> {
    const schema = await db.query<{ anlegen: boolean }>(`SELECT has_schema_privilege($2, $1, 'CREATE') AS anlegen`, [this.vorhaben.schema, leserRolle]);
    if (schema.rows[0]?.anlegen !== false) {
      abbruch(`Die Leserolle darf im Schema „${this.vorhaben.schema}“ anlegen; das Recht kam nach der Prüfung dazu.`);
    }
    const ergebnis = await db.query<{ name: string }>(
      `SELECT o.name FROM (
         SELECT c.relname AS name, CASE c.relkind WHEN 'S' THEN has_sequence_privilege($2, c.oid, 'USAGE, SELECT, UPDATE')
                  ELSE has_table_privilege($2, c.oid, 'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') OR has_any_column_privilege($2, c.oid, 'INSERT, UPDATE, REFERENCES')
                    OR (c.relname = ANY($3)) <> (has_table_privilege($2, c.oid, 'SELECT') OR has_any_column_privilege($2, c.oid, 'SELECT')) END AS falsch
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
         UNION ALL
         SELECT p.proname, EXISTS (SELECT 1 FROM aclexplode(p.proacl) a JOIN pg_roles r ON r.oid = a.grantee WHERE r.rolname = $2)
           FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = $1
       ) o WHERE o.falsch ORDER BY 1 LIMIT 1`,
      [this.vorhaben.schema, leserRolle, this.vorhaben.inhalt.views.map((eintrag) => eintrag.name)],
    );
    const falsch = ergebnis.rows[0]?.name;
    if (falsch !== undefined) {
      abbruch(`Die Rechte der Leserolle an ${this.vorhaben.schema}.${falsch} haben sich nach der Prüfung geändert.`);
    }
  }

  private async angelegtPruefen(db: Abfrager, namen: readonly string[]): Promise<void> {
    const { schema } = this.vorhaben;
    const ergebnis = await db.query<{ name: string }>(
      `SELECT c.relname AS name FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND c.relname = ANY($2) AND c.relkind = 'v' AND pg_catalog.pg_get_userbyid(c.relowner) = $3`,
      [schema, namen, this.rollen.modulRolle],
    );
    const da = new Set(ergebnis.rows.map((zeile) => zeile.name));
    const fehlt = namen.find((name) => !da.has(name));
    if (fehlt !== undefined) {
      abbruch(`${VIEW_ORDNER}${fehlt}.sql legt die View ${schema}.${fehlt} nicht an.`);
    }
  }
}

/** 1, 2, 3 … ohne Lücke. */
function lueckenlos(versionen: readonly number[]): boolean {
  return versionen.every((version, stelle) => version === stelle + 1);
}

/** Registry, Vorlagen, aufgehobenes Paket, Antrag und Protokoll gelten zusammen oder gar nicht. */
async function eintragen(kern: pg.Pool, paket: Paket, { inhalt, modul, schema }: Vorhaben, eingriffId: number): Promise<void> {
  await inTransaktion(kern, async (client) => {
    const { kennung } = modul.block;
    await modulSperren(client, kennung);
    // Seit der Prüfung am Anfang können Minuten vergangen sein, in denen ein Server-Kommando ein Modul eingespielt hat.
    const besitzer = schema === undefined ? undefined : (await belegteSchemataLesen(client)).get(schema);
    if (besitzer !== undefined && besitzer !== kennung) {
      abbruch(`Das Schema „${schema}“ gehört inzwischen dem Modul „${besitzer}“.`);
    }
    const bisher = await bisherigesLesen(client, kennung);
    if (bisher !== undefined) {
      ersetzbarPruefen(bisher, paket, kennung, schema);
    }
    if (bisher?.aktiv !== true || bisher.inhalt_summe !== paket.inhaltSumme) {
      await modulEintragen(client, modul, {
        herkunft: herkunftZu(paket),
        akteur: 'installer',
        paket: { version: paket.version, inhaltSumme: paket.inhaltSumme, viewSchema: schema ?? null },
      });
    }
    // Auch bei unverändertem Inhalt: eine Installation von vor Cockpit 2.10 hat noch keine.
    await vorlagenAblegen(client, paket.inhaltSumme, inhalt.vorlagen);
    if (inhalt.code !== undefined) {
      await paketMerken(client, paketEintrag(kennung, paket));
    }
    const erledigt = await client.query(`UPDATE cockpit.eingriff SET status = 'erledigt' WHERE id = $1 AND art = $2 AND status = 'laeuft'`, [eingriffId, INSTALLATION_ART]);
    if (erledigt.rowCount !== 1) {
      abbruch('Der Antrag ist keine laufende Installation.');
    }
    await protokollSchreiben(client, { art: 'modul_installiert', akteur: 'system', einzelheiten: { eingriff_id: eingriffId } });
    return true;
  });
}
