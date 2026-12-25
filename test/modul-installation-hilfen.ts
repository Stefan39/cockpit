/**
 * Geprüfte Modul-Pakete direkt in der Datenbank, ohne Installer und Netz (COPI-261): für die Tests der Oberfläche.
 */
import type pg from 'pg';
import { pruefungAbschliessen, pruefungAnfragen } from '../src/installer/pruefung-speicher.js';
import { manifestPruefen, type ModulManifest } from '../src/module/manifest/schema.js';

export const KENNUNG = 'oberflaeche';
export const SCHEMA = 'oberflaeche_daten';
export const QUELLE = 'https://github.com/beispiel/modul';
export const EIGENE_QUELLE = 'https://github.com/Stefan39/modul';
export const INHALT_SUMME = 'd'.repeat(64);

export function manifestBeispiel(zusatz: Record<string, unknown> = {}): ModulManifest {
  const ergebnis = manifestPruefen({
    manifest: 1,
    kennung: KENNUNG,
    name: 'Lagerliste',
    version: '1.0.0',
    lizenz: 'Apache-2.0',
    herausgeber: 'Beispiel GmbH',
    quelle: QUELLE,
    kern: '>=2.0.0',
    gruppe: { kennung: 'module', name: 'Module' },
    menue: [],
    widgets: [],
    einstellungen: [{ kennung: 'adresse', label: 'Adresse des Lagers', typ: 'url', pflicht: true }],
    rechte: [{ kennung: 'buchen', name: 'Buchen', beschreibung: 'Darf Bestände buchen.' }],
    agenten: [{ kennung: 'helfer', name: 'Lagerhelfer', zweck: 'Trägt Bestände ein.', datenbank: true }],
    ereignisse: [],
    ansicht: {
      kennung: KENNUNG,
      menuename: 'Lagerliste',
      ansicht: 'liste-detail',
      view: 'v_modul_lager',
      spalten: [{ name: 'titel', label: 'Titel' }],
      rollen: ['betriebs_admin'],
      eingriffe: [],
      fach: { schema: SCHEMA, mindestens: 1 },
    },
    ...zusatz,
  });
  if (!ergebnis.ok) {
    throw new Error(ergebnis.grund);
  }
  return ergebnis.manifest;
}

export interface PruefungWunsch {
  readonly quelle?: string;
  readonly fremd?: boolean;
  readonly manifest?: object;
  readonly versionVorher?: string | null;
  readonly inhaltSumme?: string;
  readonly unveraendert?: boolean;
  /** Nur bei einem Paket mit eigenem Code: was der Installer zur Signatur fand. */
  readonly signatur?: 'gueltig' | 'keine';
}

export async function pruefungOffen(pool: pg.Pool, quelle: string = QUELLE, version = '1.0.0'): Promise<number> {
  return pruefungAnfragen(pool, { quelle, version, konto: 'konto-1' });
}

export async function pruefungGeprueft(pool: pg.Pool, wunsch: PruefungWunsch = {}): Promise<number> {
  const fremd = wunsch.fremd ?? true;
  const id = await pruefungOffen(pool, wunsch.quelle ?? (fremd ? QUELLE : EIGENE_QUELLE));
  await pruefungAbschliessen(pool, id, {
    status: 'geprueft',
    commit: 'e'.repeat(40),
    inhaltSumme: wunsch.inhaltSumme ?? INHALT_SUMME,
    manifest: wunsch.manifest ?? manifestBeispiel(),
    schritte: {
      version_vorher: wunsch.versionVorher ?? null,
      unveraendert: wunsch.unveraendert ?? false,
      migrationen: [`sql/${SCHEMA}/0001_anfang.sql`],
      views: ['v_modul_lager'],
      agentenrolle: `${SCHEMA}_agent`,
      ...(wunsch.signatur === undefined ? {} : { code: { signatur: wunsch.signatur } }),
    },
    fremd,
  });
  return id;
}

/** Eine aktive, als Paket installierte Version des Moduls. */
export async function modulInstalliert(pool: pg.Pool, manifest: ModulManifest, version = '0.9.0', inhaltSumme = 'f'.repeat(64), herkunft: string | null = null): Promise<void> {
  await pool.query(
    `INSERT INTO cockpit.modul (kennung, version, block, manifest, block_roh, pruefsumme, eingespielt_von, aktiv, aktiv_seit, paket_version, inhalt_summe, view_schema, herkunft)
     VALUES ($1, 1, $2::jsonb, $3::jsonb, 'roh', $4, 'test', true, now(), $5, $7, $6, $8)`,
    [manifest.kennung, JSON.stringify(manifest.ansicht), JSON.stringify(manifest), 'f'.repeat(64), version, SCHEMA, inhaltSumme, herkunft],
  );
}

export async function installationenAbraeumen(pool: pg.Pool): Promise<void> {
  await pool.query('DELETE FROM cockpit.eingriff');
  await pool.query('DELETE FROM cockpit.modul_pruefung');
  await pool.query('DELETE FROM cockpit.modul WHERE kennung = $1', [KENNUNG]);
  await pool.query('DELETE FROM cockpit.installer');
}
