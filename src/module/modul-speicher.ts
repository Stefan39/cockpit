/**
 * Das Einspielen eines Moduls in die Registry `cockpit.modul` (COPI-77, Migration 0028) und das Lesen
 * der aktiven Module.
 *
 * `modulEinspielen` ist der ganze Ablauf aus dem Ticket, **in einer Transaktion**: parsen → Schema
 * prüfen (`block.ts`) → Katalog prüfen (`registry.ts`) → nächste Version ermitteln → neue Zeile einfügen
 * → bisher aktive Zeile derselben Kennung deaktivieren → neue Zeile aktivieren. Scheitert irgendetwas,
 * bleibt die bisher aktive Version aktiv (Rollback) — das Cockpit prüft und aktualisiert nichts selbst,
 * aber ein Einspielen, das auf halbem Weg abbricht, darf ein Modul erst recht nicht unbrauchbar
 * hinterlassen.
 *
 * Parsen und Schema-Prüfung brauchen keine Datenbank und laufen deshalb, bevor überhaupt eine Verbindung
 * aufgemacht wird; das Ergebnis ist dasselbe, als stünden sie in der Transaktion, nur ohne unnötig lange
 * eine Verbindung zu halten.
 *
 * **Prüfsumme und `block_roh`.** Beide stammen vom getrimmten Rohtext (führende/nachfolgende
 * Leerzeichen und ein Zeilenumbruch von der Standardeingabe sollen keine neue Version erzeugen, wenn
 * sich am Inhalt nichts geändert hat). Ist die Prüfsumme identisch mit der aktiven Version derselben
 * Kennung, entsteht keine neue Zeile — Meldung „unverändert“, auch ohne Katalogprüfung: ein unverändert
 * gemeldeter Block ändert nichts an dem, was schon geprüft und aktiv ist.
 *
 * `eingespielt_von`: die Kennung des Aufrufers, wie bei jedem anderen Server-Kommando (`akteur`,
 * `src/cli/befehle.ts`) — `konsole`, solange es nur das Server-Kommando gibt.
 */
import { createHash } from 'node:crypto';
import type pg from 'pg';
import { protokollSchreiben, type Abfrager } from '../auth/protokoll.js';
import { AKTIVE_MODULE_MIT_ZUGRIFF_SQL, betreuerZugriffOderStandard, type BetreuerZugriff } from './betreuer-zugriff.js';
import {
  blockOhneAnsicht,
  blockOhneManifestPruefen,
  domainsEinsetzen,
  domainVerweise,
  hatAnsicht,
  kundenrolleFehlt,
  modulBlockAusText,
  modulBlockPruefen,
  type AufgeloesterBlock,
  type BlockOhneAnsicht,
  type ModulBlock,
} from './block.js';
import { einstellungenJeModul } from './einstellungen-speicher.js';
import { lizenzFeld, type LizenzZeile } from './lizenz-speicher.js';
import type { ModulLizenz } from './lizenz.js';
import { modulEinstellungenAnsicht } from './einstellungen.js';
import { fachVersionPruefen } from './fach-migration.js';
import { KERN_KENNUNG } from './manifest/kern.js';
import { KERN_KENNUNG_MELDUNG, manifestPruefen, type ModulManifest } from './manifest/schema.js';
import { katalogPruefen } from './registry.js';
import { modulOrt } from './view-zugang.js';

export const MANIFEST_OHNE_ANSICHT = 'Ein Manifest braucht eine ansicht; ohne sie kommt nur ein Modul mit code, und das nimmt nur der Installer an.';

export function pruefsummeBerechnen(rohtext: string): string {
  return createHash('sha256').update(rohtext, 'utf8').digest('hex');
}

export interface ModulEinspielenEingabe {
  /** Der rohe YAML-Text, direkt oder unter `cockpit:` (siehe `block.ts`). */
  readonly rohtext: string;
  readonly herkunft?: string | undefined;
  readonly akteur: string;
  /**
   * Ein geprüftes Manifest (COPI-258): dann ist `rohtext` das ganze Manifest-Dokument (Prüfsumme und `block_roh`),
   * und der Block der Registry ist `manifest.ansicht`.
   */
  readonly manifest?: ModulManifest | undefined;
}

export type ModulEinspielenErgebnis =
  | {
      readonly ok: true;
      readonly status: 'neu' | 'unveraendert';
      readonly kennung: string;
      readonly version: number;
      readonly pruefsumme: string;
      /** Der Modul-Antrag (COPI-106), den diese Version als erledigt belegt; sonst keiner. */
      readonly erledigt?: number | undefined;
    }
  | { readonly ok: false; readonly grund: string };

/** Ein Modul, dessen Block und Manifest geprüft sind; was die Datenbank dazu sagt, steht noch aus. */
export interface GeprueftesModul {
  readonly block: ModulBlock | BlockOhneAnsicht;
  readonly manifest?: ModulManifest | undefined;
  /** Getrimmt, wie er in `block_roh` steht. */
  readonly rohtext: string;
  readonly pruefsumme: string;
}

/** Die Prüfungen ohne Datenbank, für das Server-Kommando und den Installer (COPI-261) dieselben. */
export function modulPruefen(eingabe: Pick<ModulEinspielenEingabe, 'rohtext' | 'manifest'>): { readonly ok: true; readonly modul: GeprueftesModul } | { readonly ok: false; readonly grund: string } {
  const rohtext = eingabe.rohtext.trim();
  if (rohtext === '') {
    return { ok: false, grund: 'Der Modul-Block ist leer.' };
  }
  let block: ModulBlock | BlockOhneAnsicht;
  let manifest: ModulManifest | undefined;
  if (eingabe.manifest !== undefined) {
    // Die Invariante „nur geprüfte Manifeste in der Registry“ gilt für jeden Aufrufer, nicht nur für das Server-Kommando.
    const geprueft = manifestPruefen(eingabe.manifest);
    if (!geprueft.ok) {
      return { ok: false, grund: geprueft.grund };
    }
    manifest = geprueft.manifest;
  }
  if (manifest === undefined) {
    const geparst = modulBlockAusText(rohtext);
    if (!geparst.ok) {
      return { ok: false, grund: geparst.grund };
    }
    // Ein Recht an einem Eingriff braucht das Manifest, das es deklariert (COPI-260, E4).
    const ohneManifest = blockOhneManifestPruefen(geparst.block);
    if (ohneManifest !== undefined) {
      return { ok: false, grund: ohneManifest };
    }
    block = geparst.block;
  } else {
    const aus = blockAusManifest(manifest);
    if (aus === undefined) {
      return { ok: false, grund: MANIFEST_OHNE_ANSICHT };
    }
    block = aus;
  }
  if (block.kennung === KERN_KENNUNG) {
    return { ok: false, grund: KERN_KENNUNG_MELDUNG };
  }
  const ohneKunde = kundenrolleFehlt(block);
  if (ohneKunde !== undefined) {
    return { ok: false, grund: ohneKunde };
  }
  return { ok: true, modul: { block, manifest, rohtext, pruefsumme: pruefsummeBerechnen(rohtext) } };
}

/** Die `ansicht`, sonst bei einem Modul mit Code der Block aus `code.rollen`; das Schema verlangt dort die Angabe. */
export function blockAusManifest(manifest: ModulManifest): ModulBlock | BlockOhneAnsicht | undefined {
  const rollen = manifest.code?.rollen;
  return manifest.ansicht ?? (rollen === undefined ? undefined : blockOhneAnsicht(manifest.kennung, manifest.name, manifest.art, rollen));
}

/**
 * Serialisiert gleichzeitige Läufe für dieselbe Kennung; die Sperre gilt nur für diese Transaktion
 * (Muster wie beim Migrations-Lock, `src/datenbank/migrationen.ts`, nur transaktionslokal statt
 * sitzungslokal, da hier kein eigener Client über die Funktion hinaus lebt).
 */
export async function modulSperren(client: pg.PoolClient, kennung: string): Promise<void> {
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`cockpit.modul:${kennung}`]);
}

export interface ModulEintrag {
  readonly herkunft?: string | undefined;
  readonly akteur: string;
  /** Nur bei einem installierten Paket (COPI-261). */
  readonly paket?: { readonly version: string; readonly inhaltSumme: string; readonly viewSchema: string | null };
}

/**
 * Trägt ein Modul als neue, aktive Version ein und löst die bisherige ab. Läuft in der Transaktion des Aufrufers, der die Kennung gesperrt
 * (`modulSperren`) und die Views geprüft hat. Liefert die neue Version.
 */
export async function modulEintragen(client: pg.PoolClient, modul: GeprueftesModul, eintrag: ModulEintrag): Promise<number> {
  const { block, manifest, rohtext, pruefsumme } = modul;
  const naechsteVersion = await client.query<{ naechste: number }>(
    `SELECT coalesce(max(version), 0)::int + 1 AS naechste FROM cockpit.modul WHERE kennung = $1`,
    [block.kennung],
  );
  const version = naechsteVersion.rows[0]?.naechste ?? 1;

  const eingefuegt = await client.query<{ id: number }>(
    `INSERT INTO cockpit.modul (kennung, version, block, block_roh, pruefsumme, herkunft, eingespielt_von, manifest, paket_version, inhalt_summe, view_schema)
     VALUES ($1, $2, $3::jsonb, $4, $5, $6, $7, $8::jsonb, $9, $10, $11)
     RETURNING id::int AS id`,
    [
      block.kennung,
      version,
      // Ohne ansicht gibt es keinen Block zu speichern (Migration 0091).
      hatAnsicht(block) ? JSON.stringify(block) : null,
      rohtext,
      pruefsumme,
      eintrag.herkunft ?? null,
      eintrag.akteur,
      manifest === undefined ? null : JSON.stringify(manifest),
      eintrag.paket?.version ?? null,
      eintrag.paket?.inhaltSumme ?? null,
      eintrag.paket?.viewSchema ?? null,
    ],
  );
  const id = eingefuegt.rows[0]?.id;
  if (id === undefined) {
    throw new Error('Modul konnte nicht angelegt werden');
  }

  await client.query(`UPDATE cockpit.modul SET aktiv = false, aktiv_seit = NULL WHERE kennung = $1 AND aktiv = true`, [block.kennung]);
  await client.query(`UPDATE cockpit.modul SET aktiv = true, aktiv_seit = now() WHERE id = $1`, [id]);
  return version;
}

export async function modulEinspielen(pool: pg.Pool, eingabe: ModulEinspielenEingabe): Promise<ModulEinspielenErgebnis> {
  const geprueft = modulPruefen(eingabe);
  if (!geprueft.ok) {
    return geprueft;
  }
  const { block, pruefsumme } = geprueft.modul;
  if (!hatAnsicht(block)) {
    return { ok: false, grund: MANIFEST_OHNE_ANSICHT };
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await modulSperren(client, block.kennung);

    const bisherAktiv = await client.query<{ version: number; pruefsumme: string; herkunft: string | null; paket_version: string | null }>(
      `SELECT version::int AS version, pruefsumme, herkunft, paket_version FROM cockpit.modul WHERE kennung = $1 AND aktiv = true`,
      [block.kennung],
    );
    const aktiv = bisherAktiv.rows[0];
    const installiert = await installiertesModulBetroffen(client, block, (aktiv?.paket_version ?? null) !== null);
    if (installiert !== undefined) {
      await client.query('ROLLBACK');
      return { ok: false, grund: installiert };
    }
    // Gleicher Block aus einem neuen Commit ist eine neue Version (COPI-106): die View kann sich geändert haben, also
    // läuft die Katalogprüfung erneut, und die Registry nennt die neue Herkunft, an der ein Modul-Update erledigt ist.
    const herkunftNeu = eingabe.herkunft !== undefined && eingabe.herkunft !== aktiv?.herkunft;
    if (aktiv?.pruefsumme === pruefsumme && !herkunftNeu) {
      await client.query('COMMIT');
      return { ok: true, status: 'unveraendert', kennung: block.kennung, version: aktiv.version, pruefsumme };
    }

    // Erst die Fachtabelle, dann die View (COPI-107): eine View über Spalten, die es noch nicht gibt, fiele sonst erst
    // in der Katalogprüfung auf — mit einer Meldung, die nicht sagt, welche Fachmigration fehlt.
    if (block.fach !== undefined) {
      const fach = await fachVersionPruefen(client, block.fach);
      if (!fach.ok) {
        await client.query('ROLLBACK');
        return { ok: false, grund: fach.grund };
      }
    }

    const katalog = await katalogPruefen(client, block);
    if (!katalog.ok) {
      await client.query('ROLLBACK');
      return { ok: false, grund: katalog.grund };
    }

    const version = await modulEintragen(client, geprueft.modul, { herkunft: eingabe.herkunft, akteur: eingabe.akteur });
    const erledigt = await modulUpdateBelegen(client, block.kennung);

    await client.query('COMMIT');
    return { ok: true, status: 'neu', kennung: block.kennung, version, pruefsumme, erledigt };
  } catch (fehler) {
    await client.query('ROLLBACK');
    return { ok: false, grund: fehler instanceof Error ? fehler.message : 'unbekannt' };
  } finally {
    client.release();
  }
}

/**
 * Warum dieser Weg ein installiertes Modul nicht anfassen darf (COPI-261): er liest `_migration` und die Views mit der Rolle des Cockpits,
 * Objekte eines installierten Moduls liest aber nur die Leserolle (`view-zugang.ts`).
 */
async function installiertesModulBetroffen(client: pg.PoolClient, block: ModulBlock, installiert: boolean): Promise<string | undefined> {
  if (installiert) {
    return `Das Modul ${block.kennung} ist als Paket installiert und lässt sich nur als Paket ändern.`;
  }
  if (block.fach === undefined) {
    return undefined;
  }
  const belegt = await client.query('SELECT 1 FROM cockpit.modul WHERE view_schema = $1 LIMIT 1', [block.fach.schema]);
  return (belegt.rowCount ?? 0) > 0 ? `Das Schema „${block.fach.schema}" gehört zu einem installierten Modul.` : undefined;
}

/**
 * Setzt den laufenden Modul-Antrag auf `erledigt`, wenn die eben aktivierte Version aus seinem Ziel-Commit stammt
 * (COPI-106) — mit `update_erledigt`, Akteur `system`, wie beim Image (`instanz-speicher.ts`). Dieselbe Regel prüft der
 * Trigger `eingriff_modul` (0040): ein Agent kann sich nicht selbst Erfolg bescheinigen.
 */
async function modulUpdateBelegen(client: pg.PoolClient, kennung: string): Promise<number | undefined> {
  const ergebnis = await client.query<{ id: number }>(
    `UPDATE cockpit.eingriff e SET status = 'erledigt'
       FROM cockpit.modul m
      WHERE e.art = 'modul' AND e.status = 'laeuft' AND e.modul_kennung = $1
        AND m.kennung = $1 AND m.aktiv
        AND cockpit.commit_passt(cockpit.herkunft_commit(m.herkunft), e.ziel_commit)
      RETURNING e.id::int AS id`,
    [kennung],
  );
  const [belegt] = ergebnis.rows;
  if (belegt === undefined) {
    return undefined;
  }
  await protokollSchreiben(client, { art: 'update_erledigt', akteur: 'system', einzelheiten: { eingriff_id: belegt.id } });
  return belegt.id;
}

export interface AktivesModul {
  readonly kennung: string;
  readonly version: number;
  /** Mit eingesetzten Domains (`domains_aus`); im Manifest bleibt die Angabe. Ohne `ansicht` ein `BlockOhneAnsicht` (`hatAnsicht`). */
  readonly block: AufgeloesterBlock | BlockOhneAnsicht;
  readonly eingespieltAm: Date;
  /** Das Datenbankschema der Modul-View (COPI-261); Bestandsmodule liegen in `cockpit`. */
  readonly viewSchema: string;
  /** Als Paket installiert (`paket_version` gesetzt): die Views liest nur die Leserolle, gleich welches Schema dort steht. */
  readonly installiert: boolean;
  /** Nur bei installierten Paketen (COPI-261). */
  readonly paketVersion?: string;
  /** Die Inhaltssumme des installierten Pakets: geladener Modulcode gilt nur für genau sie. */
  readonly inhaltSumme?: string;
  /** Was der Kunde dem Betreuer an diesem Modul freigegeben hat (COPI-134); bei `art: betrieb` ohne Bedeutung. */
  readonly betreuerZugriff: BetreuerZugriff;
  /** Das eingespielte Manifest (COPI-258); bei einer Bestandszeile vor 1.9.0 nicht gesetzt (siehe `manifest/registry.ts`). */
  readonly manifest?: ModulManifest;
  /** Nur bei Modulen aus der privaten Quelle (COPI-261): der letzte Stand der Lizenz. */
  readonly lizenz?: ModulLizenz;
}

/** Ein Modul mit `ansicht`: alles, was eine View liest, nimmt nur dieses. */
export type ModulMitAnsicht = AktivesModul & { readonly block: AufgeloesterBlock };

export function mitAnsicht(modul: AktivesModul): modul is ModulMitAnsicht {
  return hatAnsicht(modul.block);
}

interface AktivZeile {
  readonly kennung: string;
  readonly version: number;
  readonly block: unknown;
  readonly manifest: unknown;
  readonly eingespielt_am: Date;
  readonly betreuer_zugriff: string | null;
  readonly paket_version: string | null;
  readonly inhalt_summe: string | null;
  readonly view_schema: string | null;
  readonly lizenz: LizenzZeile | null;
}

type ModulMitRohblock = Omit<AktivesModul, 'block'> & { readonly block: ModulBlock | BlockOhneAnsicht };

type GeleseneZeile = { readonly ok: true; readonly modul: ModulMitRohblock; readonly manifestUngueltig: boolean } | { readonly ok: false; readonly kennung: string; readonly grund: string; readonly ohneBlock: boolean };

/** Der Block einer Zeile: der gespeicherte, ohne `ansicht` der aus dem Manifest. */
export function gespeicherterBlock(kennung: string, block: unknown, manifest: unknown): { readonly ok: true; readonly block: ModulBlock | BlockOhneAnsicht } | { readonly ok: false; readonly grund: string } {
  if (block !== null) {
    return modulBlockPruefen(block);
  }
  const geprueft = manifestPruefen(manifest);
  if (!geprueft.ok) {
    return geprueft;
  }
  const aus = blockAusManifest(geprueft.manifest);
  return aus !== undefined && !hatAnsicht(aus) && aus.kennung === kennung ? { ok: true, block: aus } : { ok: false, grund: 'Die Zeile hat keinen Block, das Manifest passt aber nicht dazu.' };
}

// Beim Einspielen schon geprüft (`modulEinspielen`): eine hier scheiternde Prüfung hieße, dass die Zeile an der Registry vorbei
// geschrieben wurde.
function modulAusZeile(zeile: AktivZeile): GeleseneZeile {
  const geprueft = gespeicherterBlock(zeile.kennung, zeile.block, zeile.manifest);
  if (!geprueft.ok) {
    return { ok: false, kennung: zeile.kennung, grund: geprueft.grund, ohneBlock: zeile.block === null };
  }
  const modul: ModulMitRohblock = {
    kennung: zeile.kennung,
    version: zeile.version,
    block: geprueft.block,
    eingespieltAm: zeile.eingespielt_am,
    betreuerZugriff: betreuerZugriffOderStandard(zeile.betreuer_zugriff),
    ...modulOrt(zeile.view_schema, zeile.paket_version),
    ...(zeile.paket_version === null ? {} : { paketVersion: zeile.paket_version }),
    ...(zeile.inhalt_summe === null ? {} : { inhaltSumme: zeile.inhalt_summe }),
    ...lizenzFeld(zeile.lizenz),
  };
  // Ein kaputtes Manifest nimmt dem Bestandsaufrufer den Block nicht weg; die Registry meldet die Zeile als fehlerhaft.
  const manifest = zeile.manifest === null ? undefined : manifestPruefen(zeile.manifest);
  return { ok: true, modul: manifest?.ok ? { ...modul, manifest: manifest.manifest } : modul, manifestUngueltig: manifest?.ok === false };
}

async function aktiveZeilenLesen(db: Abfrager): Promise<GeleseneZeile[]> {
  const ergebnis = await db.query<AktivZeile>(AKTIVE_MODULE_MIT_ZUGRIFF_SQL);
  // Eine Zeile mit der Kennung des Kerns kann nur an `modulEinspielen` vorbei entstehen; sie ist kein Modul (die Registry meldet sie als fehlerhaft).
  return ergebnis.rows.filter((zeile) => zeile.kennung !== KERN_KENNUNG).map(modulAusZeile);
}

/**
 * Alle aktiven Module ohne die Kennung `kern`, sortiert nach Kennung, mit geprüftem Block. Wird pro Anfrage gelesen, nie
 * zwischengespeichert — die Registry lebt in der Datenbank, damit ein Modul-Update ohne Neustart wirkt
 * (ADR); ein Cache widerspräche genau dem. Ein ungültiger gespeicherter Block lässt das Lesen scheitern. Ein Modul ohne
 * `ansicht` hat keinen: Nimmt der Kern sein Manifest nicht an, fehlt nur dieses Modul, und `uebersprungen` nennt es.
 */
export async function aktiveModule(db: Abfrager, uebersprungen?: (kennungen: readonly string[]) => void): Promise<AktivesModul[]> {
  const fehlen: string[] = [];
  const module = (await aktiveZeilenLesen(db)).flatMap((zeile) => {
    if (zeile.ok) {
      return [zeile.modul];
    }
    if (!zeile.ohneBlock) {
      throw new Error(`Aktives Modul ${zeile.kennung} hat einen ungültigen Block: ${zeile.grund}`);
    }
    fehlen.push(zeile.kennung);
    return [];
  });
  if (fehlen.length > 0) {
    uebersprungen?.(fehlen);
  }
  return domainsAusEinstellungen(db, module);
}

/**
 * Wie `aktiveModule`, aber eine kaputte Zeile hält die übrigen nicht auf: `ungueltig` nennt die Kennungen mit ungültigem Block
 * oder Manifest. Nur für die Seiten, über die man ein kaputtes Modul ersetzt (Verwaltung → Updates, COPI-261).
 */
export async function aktiveModuleNachsichtig(db: Abfrager): Promise<{ readonly module: AktivesModul[]; readonly ungueltig: string[] }> {
  const zeilen = await aktiveZeilenLesen(db);
  return {
    module: await domainsAusEinstellungen(db, zeilen.flatMap((zeile) => (zeile.ok ? [zeile.modul] : []))),
    ungueltig: zeilen.flatMap((zeile) => (!zeile.ok ? [zeile.kennung] : zeile.manifestUngueltig ? [zeile.modul.kennung] : [])),
  };
}

/** Setzt die Domains aus den Einstellungen ein; liest nur, wenn ein Modul `domains_aus` nennt, und dann alle in einer Abfrage. */
async function domainsAusEinstellungen(db: Abfrager, module: ModulMitRohblock[]): Promise<AktivesModul[]> {
  const betroffen = new Set(module.filter((modul) => domainVerweise(modul.block).length > 0).map((modul) => modul.kennung));
  const gespeichert = betroffen.size === 0 ? new Map<string, never>() : await einstellungenJeModul(db, [...betroffen]);
  return module.map((modul) => {
    const ansicht = modul.manifest === undefined || !betroffen.has(modul.kennung) ? [] : modulEinstellungenAnsicht(modul.manifest, gespeichert.get(modul.kennung) ?? new Map());
    return { ...modul, block: hatAnsicht(modul.block) ? domainsEinsetzen(modul.block, ansicht) : modul.block };
  });
}
