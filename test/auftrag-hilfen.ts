/**
 * Gemeinsames Werkzeug der Tests zu Aufträgen zwischen Modulen (COPI-260): die Fach-View des beauftragenden Moduls `wissen`, sein
 * Manifest mit dem Auftrag `ticket` und das Zielmodul `tickets`, das die Fähigkeit `anlegen` anbietet. Kein Testfall.
 */
import type pg from 'pg';
import { stringify as yamlText } from 'yaml';
import { manifestPruefen } from '../src/module/manifest/schema.js';
import { modulEinspielen } from '../src/module/modul-speicher.js';

export const AUFTRAG_RECHT = 'tickets_beauftragen';

export const TICKET_AUFTRAG = {
  kennung: 'ticket',
  an: 'tickets.anlegen',
  label: 'Ticket erzeugen',
  hinweis: 'Der Agent legt das Ticket an.',
  wenn: { spalte: 'stand', werte: ['geplant'] },
  titel: 'titel',
  beschreibung: 'text',
  domains: ['tickets.example.org'],
};

type Manifest = Record<string, unknown>;

function manifest(kennung: string, view: string, ansicht: Manifest, felder: Manifest): Manifest {
  return {
    manifest: 1,
    kennung,
    name: kennung,
    version: '1.0.0',
    lizenz: 'Apache-2.0',
    herausgeber: 'Beispiel',
    kern: '>=1.0.0',
    gruppe: { kennung: 'module', name: 'Module' },
    menue: [{ kennung: 'start', text: kennung, pfad: `/module/${kennung}` }],
    widgets: [],
    einstellungen: [],
    rechte: [],
    agenten: [],
    ereignisse: [],
    ...felder,
    ansicht: {
      kennung,
      menuename: kennung,
      ansicht: 'liste-detail',
      view,
      spalten: [{ name: 'titel', label: 'Titel' }],
      rollen: ['betriebs_admin', 'betrieb_mitarbeiter'],
      eingriffe: [],
      ...ansicht,
    },
  };
}

/** Das beauftragende Modul `wissen`; `auftrag` ändert den Auftrag `ticket`, etwa um ein `recht`. */
export function wissenManifest(auftrag: Manifest = {}): Manifest {
  return manifest(
    'wissen',
    'v_modul_test_auftrag',
    {
      spalten: [
        { name: 'titel', label: 'Titel' },
        { name: 'stand', label: 'Stand' },
        { name: 'text', label: 'Text', format: 'langtext' },
      ],
      eingriffe: ['beauftragen'],
      auftraege: [{ ...TICKET_AUFTRAG, ...auftrag }],
    },
    { rechte: [{ kennung: AUFTRAG_RECHT, name: 'Tickets beauftragen', beschreibung: 'Darf Tickets erzeugen lassen' }] },
  );
}

/** Ein Zielmodul, das `faehigkeit` anbietet. */
export function zielManifest(faehigkeit = 'anlegen', kennung = 'tickets'): Manifest {
  return manifest(kennung, 'v_modul_test_auftrag', {}, { bietet: [{ kennung: faehigkeit, name: 'Ticket anlegen' }] });
}

/** Spielt ein Manifest ein; wirft mit dem Grund, wenn es scheitert. */
export async function einspielen(pool: pg.Pool, daten: Manifest): Promise<void> {
  const geprueft = manifestPruefen(daten);
  if (!geprueft.ok) {
    throw new Error(geprueft.grund);
  }
  const ergebnis = await modulEinspielen(pool, { rohtext: yamlText(daten), manifest: geprueft.manifest, akteur: 'konsole' });
  if (!ergebnis.ok) {
    throw new Error(ergebnis.grund);
  }
}

export async function deaktivieren(pool: pg.Pool, kennung: string): Promise<void> {
  await pool.query('UPDATE cockpit.modul SET aktiv = false, aktiv_seit = NULL WHERE kennung = $1', [kennung]);
}

const ABBAU = 'DROP VIEW IF EXISTS cockpit.v_modul_test_auftrag; DROP TABLE IF EXISTS cockpit.auftrag_test_quelle;';

export async function quelleAnlegen(pool: pg.Pool): Promise<void> {
  await pool.query(`
    ${ABBAU}
    CREATE TABLE cockpit.auftrag_test_quelle (
      id text PRIMARY KEY, titel text, status text NOT NULL DEFAULT 'gelb', aktualisiert_am timestamptz NOT NULL DEFAULT now(), stand text, text text);
    CREATE VIEW cockpit.v_modul_test_auftrag AS SELECT id, titel, status, aktualisiert_am, stand, text FROM cockpit.auftrag_test_quelle;
  `);
}

export async function quelleAbbauen(pool: pg.Pool): Promise<void> {
  await pool.query(ABBAU);
}

/** Wartet, bis eine Verbindung dieser Datenbank auf die Sperre einer anderen wartet — erst dann ist der Wettlauf echt. */
export async function wartetAufSperre(pool: pg.Pool): Promise<void> {
  for (let versuch = 0; versuch < 200; versuch += 1) {
    const wartend = await pool.query(`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query ILIKE '%cockpit.auftrag%'`);
    if ((wartend.rowCount ?? 0) > 0) {
      return;
    }
    await new Promise((weiter) => setTimeout(weiter, 20));
  }
  throw new Error('Keine Verbindung wartet auf eine Sperre');
}
