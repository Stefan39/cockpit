/**
 * Das Demo-Modul „Anfragen" für `./dev demo` (COPI-85): vier Gästeanfragen wie im freigegebenen Entwurf „Übernahme",
 * damit sich die Übernahme-Sperre lokal durchspielen lässt (`./dev vorschau`, Detailseite → „Übernehmen").
 *
 * **Nur lokal, nie im Image, nie in einer Migration.** Die Fachtabelle liegt in einem eigenen Schema `demo`, das nur
 * dieses Skript anlegt; `scripts/` steht in `.dockerignore`, `db/migrations` kennt weder das Schema noch die View. Eine
 * Kundeninstanz bekommt ihre Fach-Views vom Einrichter.
 *
 * **Wie ein echtes Fachmodul:** eine Tabelle, darüber die View `cockpit.v_modul_demo_anfragen` direkt auf der Tabelle
 * (die Katalogprüfung verlangt das für Kundenrollen, `registry.ts`), eingespielt über dieselbe Funktion wie das
 * Server-Kommando (`modulEinspielen`), mit `eingriffe: [uebernehmen, beauftragen]` und allen drei Rollen.
 *
 * **Mit Manifest (COPI-260)**, damit die Demo die Funktionen ab Cockpit 2.6 zeigt: den Filter über der Liste (`objekt`),
 * das persönliche Widget „Meine Anfragen" (die Anfragen des Vorschau-Kontos „Mitarbeiter") und den Auftrag „Reinigung
 * beauftragen" an erledigten Anfragen. Das Zielmodul „Aufgaben" (`demo-aufgaben`) bietet die Fähigkeit nur an und steht
 * in keinem Menü. Eine Anfrage trägt schon einen erledigten Auftrag (`anfragenAuftragEinspielen`).
 *
 * **Wiederholbar:** Tabelle und View werden angelegt, falls sie fehlen, die vier Zeilen per `ON CONFLICT` auf den Stand
 * gebracht (Zeiten relativ zu „jetzt"). Die Sperren des Moduls räumt `demo-daten.ts` mit den übrigen Demodaten ab
 * (Präfix `demo-`).
 */
import type pg from 'pg';
import { manifestAusText } from '../../src/module/manifest/schema.js';
import { modulEinspielen } from '../../src/module/modul-speicher.js';
import type { BefundStatus } from '../../src/status/zustand.js';
import { DEMO_KONTO } from './demo-oberflaeche.js';

/** Die Kennung des Demo-Moduls — mit dem Präfix `demo-`, an dem `demo-daten.ts` seine eigenen Zeilen erkennt. */
export const DEMO_ANFRAGEN_KENNUNG = 'demo-anfragen';
const DEMO_AUFGABEN_KENNUNG = 'demo-aufgaben';
/** Das Konto, das `./dev vorschau --rolle betrieb_mitarbeiter` anlegt: ihm gehören die persönlichen Anfragen. */
const DEMO_BEARBEITER = 'vorschau-betrieb_mitarbeiter@vorschau.invalid';

export interface DemoAnfrage {
  readonly id: string;
  readonly titel: string;
  readonly status: BefundStatus;
  readonly gast: string;
  readonly zeitraum: string;
  readonly objekt: string;
  readonly letzteNachricht: string;
  /** Minuten vor „jetzt": Eingang der Anfrage. */
  readonly eingangVorMinuten: number;
  /** E-Mail-Adresse des Kontos, dem die Anfrage zugeordnet ist. */
  readonly bearbeiter?: string;
}

/** Die vier Anfragen des Entwurfs, in dessen Reihenfolge. */
export const DEMO_ANFRAGEN: readonly DemoAnfrage[] = [
  {
    id: 'demo-okafor',
    titel: 'Herr Okafor – Stornierung',
    status: 'rot',
    gast: 'Herr Okafor',
    zeitraum: '03.10. – 06.10.2026',
    objekt: 'Ferienwohnung B',
    letzteNachricht: 'Gast möchte kurzfristig stornieren und fragt nach der Erstattung.',
    eingangVorMinuten: 110,
    bearbeiter: DEMO_BEARBEITER,
  },
  {
    id: 'demo-brandt',
    titel: 'Familie Brandt – Buchungsanfrage',
    status: 'gelb',
    gast: 'Familie Brandt (2 Erwachsene, 1 Kind)',
    zeitraum: '12.10. – 19.10.2026',
    objekt: 'Ferienhaus A',
    letzteNachricht: 'Gast fragt nach einem Hochstuhl für das Kinderzimmer.',
    eingangVorMinuten: 12,
    bearbeiter: DEMO_BEARBEITER,
  },
  {
    id: 'demo-vogt',
    titel: 'Lena Vogt – Frage zu Haustieren',
    status: 'gruen',
    gast: 'Lena Vogt',
    zeitraum: '24.10. – 27.10.2026',
    objekt: 'Ferienwohnung B',
    letzteNachricht: 'Hund ist erlaubt, Antwort ist raus.',
    eingangVorMinuten: 270,
  },
  {
    id: 'demo-nguyen',
    titel: 'Paar Nguyen – Anreisezeit',
    status: 'gruen',
    gast: 'Paar Nguyen',
    zeitraum: '30.09. – 02.10.2026',
    objekt: 'Ferienhaus A',
    letzteNachricht: 'Anreise gegen 20 Uhr bestätigt.',
    eingangVorMinuten: 1200,
  },
];

/** Gemeinsamer Kopf der beiden Demo-Manifeste. */
function manifestKopf(kennung: string, name: string): string {
  return `manifest: 1
kennung: ${kennung}
name: ${name}
version: 1.0.0
lizenz: Apache-2.0
herausgeber: Demo
kern: ">=2.6.0"
gruppe: { kennung: module, name: Module }
einstellungen: []
rechte: []
agenten: []
ereignisse: []
`;
}

/** Das Manifest des Demo-Moduls „Anfragen". */
export const DEMO_ANFRAGEN_MANIFEST = `${manifestKopf(DEMO_ANFRAGEN_KENNUNG, 'Anfragen')}menue:
  - { kennung: start, text: Anfragen, pfad: /module/${DEMO_ANFRAGEN_KENNUNG} }
widgets:
  - kennung: meine
    titel: Meine Anfragen
    groessen: { min: 1x1, standard: 2x1 }
    quelle: { view: v_modul_demo_anfragen_meine, konto: bearbeiter_mail, verweis: anfrage_id }
ansicht:
  kennung: ${DEMO_ANFRAGEN_KENNUNG}
  menuename: "Anfragen"
  ansicht: liste-detail
  view: v_modul_demo_anfragen
  spalten:
    - { name: gast, label: "Gast" }
    - { name: zeitraum, label: "Zeitraum" }
    - { name: objekt, label: "Objekt" }
    - { name: letzte_nachricht, label: "Letzte Nachricht" }
    - { name: eingang, label: "Eingang", format: zeitpunkt }
  filter: [objekt]
  rollen: [betreuer, betriebs_admin, betrieb_mitarbeiter]
  eingriffe: [uebernehmen, beauftragen]
  auftraege:
    - kennung: reinigung
      an: ${DEMO_AUFGABEN_KENNUNG}.anlegen
      label: "Reinigung beauftragen"
      hinweis: "Der Agent legt die Aufgabe an und trägt den Link hier ein."
      wenn: { spalte: status, werte: [gruen] }
      titel: titel
      beschreibung: letzte_nachricht
      domains: [aufgaben.demo.invalid]
`;

/** Das Zielmodul der Aufträge: ohne Menü und Widgets, seine Seite listet die Aufträge an es. */
const DEMO_AUFGABEN_MANIFEST = `${manifestKopf(DEMO_AUFGABEN_KENNUNG, 'Aufgaben')}menue: []
widgets: []
bietet:
  - { kennung: anlegen, name: Aufgabe anlegen }
ansicht:
  kennung: ${DEMO_AUFGABEN_KENNUNG}
  menuename: "Aufgaben"
  ansicht: liste-detail
  view: v_modul_demo_aufgaben
  spalten:
    - { name: titel, label: "Aufgabe" }
  rollen: [betriebs_admin]
  eingriffe: []
`;

const SCHEMA_SQL = `
  CREATE SCHEMA IF NOT EXISTS demo;
  CREATE TABLE IF NOT EXISTS demo.anfrage (
    id               text        PRIMARY KEY,
    titel            text        NOT NULL,
    status           text        NOT NULL,
    gast             text        NOT NULL,
    zeitraum         text        NOT NULL,
    objekt           text        NOT NULL,
    letzte_nachricht text        NOT NULL,
    eingang          timestamptz NOT NULL
  );
  ALTER TABLE demo.anfrage ADD COLUMN IF NOT EXISTS bearbeiter text;
  CREATE OR REPLACE VIEW cockpit.v_modul_demo_anfragen AS
    SELECT id, titel, status, eingang AS aktualisiert_am, gast, zeitraum, objekt, letzte_nachricht, eingang
      FROM demo.anfrage;
  CREATE OR REPLACE VIEW cockpit.v_modul_demo_anfragen_meine AS
    SELECT titel, split_part(zeitraum, ' ', 1) AS wert, ''::text AS einheit, objekt AS hinweis, NULL::text AS stand,
           bearbeiter AS bearbeiter_mail, id AS anfrage_id
      FROM demo.anfrage
     ORDER BY eingang DESC;
  CREATE OR REPLACE VIEW cockpit.v_modul_demo_aufgaben AS
    SELECT id::text AS id, inhalt ->> 'titel' AS titel, 'gelb'::text AS status, beauftragt_am AS aktualisiert_am
      FROM cockpit.auftrag
     WHERE an_modul = 'demo-aufgaben' AND geloescht_am IS NULL;
`;

async function manifestEinspielen(pool: pg.Pool, rohtext: string, akteur: string): Promise<{ kennung: string; status: string; version: number }> {
  const gelesen = manifestAusText(rohtext);
  if (!gelesen.ok) {
    throw new Error(`Demo-Manifest ungültig: ${gelesen.grund}`);
  }
  const ergebnis = await modulEinspielen(pool, { rohtext, manifest: gelesen.manifest, akteur, herkunft: 'scripts/dev/demo-anfragen.ts' });
  if (!ergebnis.ok) {
    throw new Error(`Modul „${gelesen.manifest.name}" konnte nicht eingespielt werden: ${ergebnis.grund}`);
  }
  return ergebnis;
}

/**
 * Der erledigte Auftrag an der Anfrage der Nguyens, mit festen Zeiten relativ zu „jetzt". Nach `demoOberflaecheEinspielen`:
 * beauftragt hat ihn dessen Konto `demo-admin`. Annehmen und Erledigen sind eigene Schritte, sonst lehnt die Datenbank ab.
 */
export async function anfragenAuftragEinspielen(pool: pg.Pool, jetzt: Date): Promise<string> {
  const vorMinuten = (minuten: number): Date => new Date(jetzt.getTime() - minuten * 60_000);
  const angelegt = await pool.query<{ id: string }>(
    `INSERT INTO cockpit.auftrag (von_modul, vorgang_id, kennung, an_modul, faehigkeit, inhalt, domains, beauftragt_von, beauftragt_am)
     VALUES ($1, 'demo-nguyen', 'reinigung', $2, 'anlegen', $3::jsonb, '{aufgaben.demo.invalid}', $4, $5)
     RETURNING id::text AS id`,
    [DEMO_ANFRAGEN_KENNUNG, DEMO_AUFGABEN_KENNUNG, JSON.stringify({ titel: 'Paar Nguyen – Anreisezeit', beschreibung: null }), DEMO_KONTO, vorMinuten(180)],
  );
  const id = angelegt.rows[0]?.id;
  await pool.query('UPDATE cockpit.auftrag SET angenommen_am = $2 WHERE id = $1::bigint', [id, vorMinuten(175)]);
  await pool.query(
    `UPDATE cockpit.auftrag SET erledigt_am = $2, ergebnis_schluessel = 'REIN-14', ergebnis_url = 'https://aufgaben.demo.invalid/REIN-14' WHERE id = $1::bigint`,
    [id, vorMinuten(170)],
  );
  return 'Auftrag: 1 erledigte Reinigung.';
}

/** Legt Schema, Tabelle und Views an (falls nötig), bringt die vier Anfragen auf den Stand und spielt beide Module ein. */
export async function anfragenEinspielen(pool: pg.Pool, jetzt: Date, akteur: string): Promise<string> {
  await pool.query(SCHEMA_SQL);
  for (const anfrage of DEMO_ANFRAGEN) {
    await pool.query(
      `INSERT INTO demo.anfrage (id, titel, status, gast, zeitraum, objekt, letzte_nachricht, eingang, bearbeiter)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (id) DO UPDATE SET titel = EXCLUDED.titel, status = EXCLUDED.status, gast = EXCLUDED.gast,
         zeitraum = EXCLUDED.zeitraum, objekt = EXCLUDED.objekt, letzte_nachricht = EXCLUDED.letzte_nachricht, eingang = EXCLUDED.eingang,
         bearbeiter = EXCLUDED.bearbeiter`,
      [
        anfrage.id,
        anfrage.titel,
        anfrage.status,
        anfrage.gast,
        anfrage.zeitraum,
        anfrage.objekt,
        anfrage.letzteNachricht,
        new Date(jetzt.getTime() - anfrage.eingangVorMinuten * 60_000),
        anfrage.bearbeiter ?? null,
      ],
    );
  }
  await manifestEinspielen(pool, DEMO_AUFGABEN_MANIFEST, akteur);
  const ergebnis = await manifestEinspielen(pool, DEMO_ANFRAGEN_MANIFEST, akteur);
  return `Modul ${ergebnis.kennung}: ${ergebnis.status}, Version ${String(ergebnis.version)}, ${String(DEMO_ANFRAGEN.length)} Anfragen.`;
}

/** Gibt die Anfragen des Vorschau-Mitarbeiters einer anderen Adresse: `demo-benutzer.ts` ändert dessen E-Mail für die Bilder. */
export async function demoAnfragenZuweisen(pool: pg.Pool, email: string): Promise<void> {
  await pool.query('UPDATE demo.anfrage SET bearbeiter = $2 WHERE bearbeiter = $1', [DEMO_BEARBEITER, email]);
}
