/**
 * Demodaten zu Verwaltung → Module (COPI-261): ein verbundener Installer und ein geprüftes Paket, noch ohne Antrag — damit
 * die Seiten lokal und auf den Handbuch-Bildern zu sehen sind, ohne Installer und Netz.
 */
import type pg from 'pg';
import { pruefungAbschliessen } from '../../src/installer/pruefung-speicher.js';

export const DEMO_MODUL_QUELLE = 'https://github.com/demo-anbieter/demo-lagerliste';

/** Läuft in der Transaktion des Abräumens (Löschschutz dort aus). */
export async function demoModulPaketeAbraeumen(client: pg.PoolClient): Promise<void> {
  await client.query('DELETE FROM cockpit.eingriff WHERE pruefung_id IN (SELECT id FROM cockpit.modul_pruefung WHERE quelle = $1)', [DEMO_MODUL_QUELLE]);
  await client.query('DELETE FROM cockpit.modul_pruefung WHERE quelle = $1', [DEMO_MODUL_QUELLE]);
  await client.query(`DELETE FROM cockpit.installer WHERE version = 'demo'`);
}

const MANIFEST = {
  manifest: 1,
  kennung: 'demo-lager',
  name: 'Lagerliste',
  version: '1.0.0',
  lizenz: 'Apache-2.0',
  herausgeber: 'Demo-Anbieter',
  quelle: DEMO_MODUL_QUELLE,
  kern: '>=2.0.0',
  art: 'fach',
  gruppe: { kennung: 'module', name: 'Module' },
  menue: [],
  widgets: [],
  einstellungen: [{ kennung: 'lagerort', label: 'Lagerort', typ: 'text', pflicht: true }],
  rechte: [{ kennung: 'buchen', name: 'Buchen', beschreibung: 'Darf Bestände buchen.' }],
  agenten: [{ kennung: 'lager', name: 'Lagerhelfer', zweck: 'Trägt Bestände ein.', datenbank: true }],
  ereignisse: [],
  ansicht: {
    kennung: 'demo-lager',
    menuename: 'Lagerliste',
    ansicht: 'liste-detail',
    view: 'v_modul_lager',
    spalten: [{ name: 'titel', label: 'Titel' }],
    rollen: ['betriebs_admin', 'betrieb_mitarbeiter'],
    eingriffe: [],
    fach: { schema: 'demo_lager', mindestens: 1 },
  },
};

export async function demoModulPaketeEinspielen(pool: pg.Pool): Promise<string> {
  // In der Zukunft gemeldet: auch mit fester Uhr (`VORSCHAU_JETZT`) „verbunden". Ein echter Installer bleibt stehen.
  await pool.query(`INSERT INTO cockpit.installer (id, version, gemeldet_am) VALUES (true, 'demo', now() + interval '1 day') ON CONFLICT (id) DO NOTHING`);
  const pruefung = await pool.query<{ id: number }>(
    `INSERT INTO cockpit.modul_pruefung (quelle, version, angefragt_von) VALUES ($1, '1.0.0', 'demo') RETURNING id::int AS id`,
    [DEMO_MODUL_QUELLE],
  );
  await pruefungAbschliessen(pool, pruefung.rows[0]?.id ?? 0, {
    status: 'geprueft',
    commit: '8d41e07'.padEnd(40, '0'),
    inhaltSumme: 'a'.repeat(64),
    manifest: MANIFEST,
    schritte: { version_vorher: null, migrationen: ['sql/demo_lager/0001_anfang.sql'], views: ['v_modul_lager'], agentenrolle: 'demo_lager_agent' },
    fremd: true,
  });
  return 'Demo-Modulpaket „Lagerliste“ geprüft, Installer als verbunden eingetragen.';
}
