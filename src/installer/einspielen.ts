/**
 * Ein Modul-Paket einspielen (COPI-261): prüfen → Rollen und Schema → offene Migrationen einzeln → `sql/rechte.sql` → Views, Leserechte und
 * Katalogprüfung in einer Transaktion → Modulrolle sperren → Registry und Antrag in einer Transaktion.
 *
 * Bis zum Eintrag gilt das bisherige Modul. Bricht der Lauf ab, setzt derselbe Aufruf dort wieder an: eine Migration, die sich gebucht hat,
 * läuft nicht noch einmal, alles andere ist wiederholbar. Gesperrt wird vor dem Eintrag, damit kein Modul aktiv wird, dessen Rolle offen blieb.
 *
 * Alles im Schema des Moduls liest und ändert nur dessen Rolle, auch `_migration`: die kann eine View mit einer Funktion sein.
 */
import pg from 'pg';
import { compare as versionenVergleichen } from 'semver';
import { protokollSchreiben, type Abfrager } from '../auth/protokoll.js';
import { inTransaktion } from '../datenbank/transaktion.js';
import { versionText } from '../module/fach-migration.js';
import { modulEintragen, modulPruefen, modulSperren, type GeprueftesModul } from '../module/modul-speicher.js';
import { katalogPruefen } from '../module/registry.js';
import { eingriffLesen } from '../status/eingriff-speicher.js';
import { FEHLER_GRUND_HOECHSTENS, INSTALLATION_ART } from '../status/eingriff.js';
import { kernVersion } from '../status/instanz.js';
import { modulFehler, ModulVerbindung, STANDARD_GRENZEN, type Grenzen } from './modul-verbindung.js';
import { genannteViews, MANIFEST_DATEI, paketPruefen, RECHTE_DATEI, VIEW_ORDNER, type Migration, type Paket, type PaketInhalt } from './paket.js';
import { istQuelle } from './quelle.js';
import { InstallationsFehler, LESER_ROLLE, ModulRollen } from './rollen.js';

export { STANDARD_GRENZEN, type Grenzen } from './modul-verbindung.js';

const { escapeIdentifier } = pg;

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
  readonly schema: string;
  /** Die Views der aktiven Version in diesem Schema. */
  readonly bisherigeViews: readonly string[];
  /** Genau dieser Inhalt ist schon aktiv. */
  readonly unveraendert: boolean;
}

/**
 * Spielt ein Paket zu einem laufenden Antrag ein. Gründe des Pakets und der Einrichtung kommen als `grund` zurück, so wie sie in den Antrag
 * passen; geworfen wird nur bei einer Störung (Datenbank nicht erreichbar), dann bleibt der Antrag in Arbeit.
 */
export async function modulInstallieren(zugaenge: Zugaenge, paket: Paket, eingriffId: number, grenzen: Grenzen = STANDARD_GRENZEN): Promise<InstallationErgebnis> {
  try {
    const vorhaben = await vorhabenPruefen(zugaenge.kern, paket);
    await antragPruefen(zugaenge.kern, paket, vorhaben, eingriffId);
    if (!vorhaben.unveraendert) {
      await datenbankEinspielen(zugaenge, paket, vorhaben, grenzen);
    }
    await eintragen(zugaenge.kern, paket, vorhaben, eingriffId);
    return { ok: true };
  } catch (fehler) {
    return { ok: false, grund: grundAus(fehler) };
  }
}

/** Alles, was sich ohne Änderung sagen lässt: das Paket selbst und ob es zu dem passt, was schon da ist. */
export async function installationPruefen(kern: pg.Pool, paket: Paket): Promise<({ readonly ok: true } & Vorhaben) | { readonly ok: false; readonly grund: string }> {
  try {
    return { ok: true, ...(await vorhabenPruefen(kern, paket)) };
  } catch (fehler) {
    return { ok: false, grund: grundAus(fehler) };
  }
}

/** Verbindungsadressen und Passwortangaben, wie sie in einer Meldung der Datenbank oder des Pakets stehen können. */
const ZUGANG = /postgres(?:ql)?:\/\/\S+|\bpassword\s*=\s*\S+/gi;

/** Der Grund für den Antrag. Eine Störung ist keiner und wird weitergeworfen. */
function grundAus(fehler: unknown): string {
  const ausDatenbank = fehler instanceof pg.DatabaseError && !/^(?:08|53|57P)/.test(fehler.code ?? '');
  if (!(fehler instanceof InstallationsFehler) && !ausDatenbank) {
    throw fehler;
  }
  const text = [...(fehler as Error).message.replace(ZUGANG, '…').replace(/[\s\p{Cc}]+/gu, ' ').trim()];
  return text.length > FEHLER_GRUND_HOECHSTENS ? `${text.slice(0, FEHLER_GRUND_HOECHSTENS - 1).join('')}…` : text.join('') || 'unbekannter Fehler';
}

function abbruch(grund: string): never {
  throw new InstallationsFehler(grund);
}

/** Stellt dem Grund die Datei voran, in der er entstand. */
async function mitDatei<T>(datei: string, arbeit: () => Promise<T>): Promise<T> {
  try {
    return await arbeit();
  } catch (fehler) {
    const grund = modulFehler(fehler);
    throw new InstallationsFehler(`${datei}: ${grund.message}`, { cause: grund });
  }
}

function herkunftZu({ quelle, commit }: Paket): string {
  return `github.com/${quelle.besitzer}/${quelle.repo}@${commit}`;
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

interface BisherigesModul {
  readonly aktiv: boolean;
  readonly paket_version: string | null;
  readonly inhalt_summe: string | null;
  readonly manifest: PaketInhalt['manifest'] | null;
  /** Das Schema des Moduls, bei einem eingespielten das seiner Fachmigrationen. */
  readonly fachschema: string | null;
  readonly installiert: boolean;
}

/** Die aktive Version der Kennung, sonst ihre jüngste. */
async function bisherigesLesen(db: Abfrager, kennung: string): Promise<BisherigesModul | undefined> {
  const ergebnis = await db.query<BisherigesModul>(
    `SELECT aktiv, paket_version, inhalt_summe, manifest, coalesce(view_schema, block->'fach'->>'schema') AS fachschema, view_schema IS NOT NULL AS installiert
       FROM cockpit.modul WHERE kennung = $1 ORDER BY aktiv DESC, version DESC LIMIT 1`,
    [kennung],
  );
  return ergebnis.rows[0];
}

/** Ein Paket ersetzt nur ein Modul aus derselben Quelle: sonst übernähme ein fremdes Schema, Daten und Rolle. */
function ersetzbarPruefen(bisher: BisherigesModul, paket: Paket, kennung: string, schema: string): void {
  const quelle = bisher.manifest?.quelle;
  if (quelle === undefined) {
    abbruch(`Das vorhandene Modul ${kennung} nennt keine quelle; ein Paket kann es so nicht ersetzen.`);
  }
  if (!istQuelle(quelle, paket.quelle)) {
    abbruch(`Das vorhandene Modul ${kennung} stammt aus einer anderen Quelle (${quelle.replace(/^(?:git\+)?https:\/\//, '')}).`);
  }
  if (bisher.fachschema !== null && bisher.fachschema !== schema) {
    abbruch(`Das vorhandene Modul ${kennung} liegt im Schema „${bisher.fachschema}“, das Paket nennt „${schema}“.`);
  }
  if (bisher.paket_version === null || bisher.inhalt_summe === paket.inhaltSumme) {
    return;
  }
  const vergleich = versionenVergleichen(paket.version, bisher.paket_version);
  if (vergleich < 0) {
    abbruch(`Version ${paket.version} ist älter als die installierte ${bisher.paket_version}.`);
  }
  if (vergleich === 0) {
    abbruch(`Version ${paket.version} ist schon mit anderem Inhalt installiert.`);
  }
}

async function vorhabenPruefen(kern: pg.Pool, paket: Paket): Promise<Vorhaben> {
  const inhalt = paketPruefen(paket, { kernVersion: kernVersion(), belegteSchemata: await belegteSchemataLesen(kern) });
  if (!inhalt.ok) {
    return abbruch(inhalt.grund);
  }
  const { manifest } = inhalt;
  const modul = modulPruefen({ rohtext: paket.dateien.get(MANIFEST_DATEI) ?? '', manifest });
  if (!modul.ok) {
    return abbruch(modul.grund);
  }
  const schema = modul.modul.block.fach?.schema ?? abbruch('Ein installierbares Modul braucht ein eigenes Schema (ansicht.fach).');
  const bisher = await bisherigesLesen(kern, manifest.kennung);
  if (bisher !== undefined) {
    ersetzbarPruefen(bisher, paket, manifest.kennung, schema);
  }
  return {
    inhalt,
    modul: modul.modul,
    schema,
    bisherigeViews: bisher?.installiert === true && bisher.manifest !== null ? genannteViews(bisher.manifest) : [],
    unveraendert: bisher?.aktiv === true && bisher.inhalt_summe === paket.inhaltSumme,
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

async function datenbankEinspielen(zugaenge: Zugaenge, paket: Paket, vorhaben: Vorhaben, grenzen: Grenzen): Promise<void> {
  const leserRolle = zugaenge.leserRolle ?? LESER_ROLLE;
  const mitAgent = vorhaben.inhalt.manifest.agenten.some((agent) => agent.datenbank === true);
  const rollen = new ModulRollen(zugaenge.installer, vorhaben.schema, leserRolle, mitAgent);
  await rollen.anlegen();
  const lauf = new ModulLauf(rollen, zugaenge.verbindenAls, vorhaben, herkunftZu(paket), grenzen);
  try {
    // Ein abgebrochener Lauf kann noch eine Sitzung offen haben, in der seine Migration weiterläuft.
    await rollen.sperren();
    await lauf.migrieren();
    await lauf.rechteVergeben();
    await lauf.viewsErsetzen(leserRolle);
  } finally {
    await rollen.sperren();
  }
}

/** Die Schritte mit dem SQL des Pakets, jeder auf einer frischen Verbindung: nichts aus einer Datei wirkt auf die nächste. */
class ModulLauf {
  constructor(
    private readonly rollen: ModulRollen,
    private readonly verbindenAls: Zugaenge['verbindenAls'],
    private readonly vorhaben: Vorhaben,
    private readonly herkunft: string,
    private readonly grenzen: Grenzen,
  ) {}

  private async verbunden<T>(arbeit: (verbindung: ModulVerbindung) => Promise<T>): Promise<T> {
    const passwort = await this.rollen.oeffnen();
    const client = await this.verbindenAls(this.rollen.modulRolle, passwort).catch((fehler: unknown) => abbruch(`Keine Verbindung als „${this.rollen.modulRolle}“: ${modulFehler(fehler).message.replaceAll(passwort, '…')}`));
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

  async rechteVergeben(): Promise<void> {
    const { rechte } = this.vorhaben.inhalt;
    if (rechte !== undefined) {
      await mitDatei(RECHTE_DATEI, () => this.verbunden((verbindung) => verbindung.datei(rechte)));
    }
  }

  /** Alte Views weg, neue da, geprüft und lesbar: alles oder nichts. */
  async viewsErsetzen(leserRolle: string): Promise<void> {
    const { inhalt, bisherigeViews, modul, schema } = this.vorhaben;
    const namen = inhalt.views.map((eintrag) => eintrag.name);
    const liste = (auswahl: readonly string[]): string => auswahl.map((name) => `${escapeIdentifier(schema)}.${escapeIdentifier(name)}`).join(', ');
    await this.verbunden(async (verbindung) => {
      const { db } = verbindung;
      await db.query('BEGIN');
      const transaktion = await verbindung.transaktion();
      // In einer Anweisung, damit Views, die aufeinander aufbauen, sich nicht im Weg stehen.
      await db.query(`DROP VIEW IF EXISTS ${liste([...new Set([...bisherigeViews, ...namen])])}`);
      for (const { name, sql } of inhalt.views) {
        await mitDatei(`${VIEW_ORDNER}${name}.sql`, () => verbindung.dateiInTransaktion(sql, transaktion));
      }
      // Aufgeschobene Trigger laufen jetzt und nicht erst nach der Prüfung; Namen des Moduls überdecken in der Prüfung keine des Systems.
      await db.query('SET CONSTRAINTS ALL IMMEDIATE');
      await db.query('SET LOCAL search_path = pg_catalog, pg_temp');
      await this.angelegtPruefen(db, namen);
      const katalog = await katalogPruefen(db, modul.block, schema);
      if (!katalog.ok) {
        abbruch(katalog.grund);
      }
      const rolle = escapeIdentifier(leserRolle);
      const modulSchema = escapeIdentifier(schema);
      await db.query(`REVOKE ALL ON SCHEMA ${modulSchema} FROM ${rolle}`);
      await db.query(`REVOKE ALL ON ALL TABLES IN SCHEMA ${modulSchema} FROM ${rolle}`);
      await db.query(`REVOKE ALL ON ALL TABLES IN SCHEMA ${modulSchema} FROM PUBLIC`);
      await db.query(`GRANT USAGE ON SCHEMA ${modulSchema} TO ${rolle}`);
      await db.query(`GRANT SELECT ON ${liste(namen)} TO ${rolle}`);
      await db.query('COMMIT');
    });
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

/** Registry, Antrag und Protokoll gelten zusammen oder gar nicht. */
async function eintragen(kern: pg.Pool, paket: Paket, { modul, schema }: Vorhaben, eingriffId: number): Promise<void> {
  await inTransaktion(kern, async (client) => {
    const { kennung } = modul.block;
    await modulSperren(client, kennung);
    const bisher = await bisherigesLesen(client, kennung);
    if (bisher?.aktiv !== true || bisher.inhalt_summe !== paket.inhaltSumme) {
      await modulEintragen(client, modul, {
        herkunft: herkunftZu(paket),
        akteur: 'installer',
        paket: { version: paket.version, inhaltSumme: paket.inhaltSumme, viewSchema: schema },
      });
    }
    const erledigt = await client.query(`UPDATE cockpit.eingriff SET status = 'erledigt' WHERE id = $1 AND art = $2 AND status = 'laeuft'`, [eingriffId, INSTALLATION_ART]);
    if (erledigt.rowCount !== 1) {
      abbruch('Der Antrag ist keine laufende Installation.');
    }
    await protokollSchreiben(client, { art: 'modul_installiert', akteur: 'system', einzelheiten: { eingriff_id: eingriffId } });
    return true;
  });
}
