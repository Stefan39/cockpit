/**
 * Werkzeug für die Tests des Installers (COPI-261): eine Einrichtung mit den echten, beschränkten Rollen statt eines Superusers.
 *
 * Rollen gelten für den ganzen Server und die Worker laufen gleichzeitig: jeder Lauf hat eigene Namen, `abbauen` entfernt alles wieder.
 */
import { createHash, randomBytes } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import pg from 'pg';
import { stringify } from 'yaml';
import { einrichtenSql } from '../src/installer/einrichten-sql.js';
import type { Zugaenge } from '../src/installer/einspielen.js';
import type { Paket } from '../src/installer/paket.js';
import { verbindenAlsErstellen } from '../src/installer/rollen.js';
import { tarBlock } from './tar-hilfen.js';

const { escapeIdentifier, escapeLiteral } = pg;

export const COMMIT = 'c'.repeat(40);
export const KENNUNG = 'installermodul';

export interface Einrichtung {
  readonly schema: string;
  readonly modulRolle: string;
  readonly agentRolle: string;
  readonly codeRolle: string;
  readonly installerRolle: string;
  readonly leserRolle: string;
  readonly installerUrl: string;
  readonly leserUrl: string;
  /** Superuser, zugleich der Pool des Kerns. */
  readonly pool: pg.Pool;
  readonly leser: pg.Pool;
  readonly zugaenge: Zugaenge;
  /** Jedes Passwort, das der Installer für die Modulrolle vergeben hat. */
  readonly passwoerter: string[];
  /** Führt die Ausgabe von `installer-sql` aus wie `psql`. */
  einrichten(schemata?: readonly string[]): Promise<void>;
  /** Setzt Schema und Modulrollen auf „nicht vorhanden“ zurück. */
  schemaEntfernen(): Promise<void>;
  abbauen(): Promise<void>;
}

/** Eine Verbindungsadresse mit anderer Rolle. */
export function adresseAls(url: string, rolle: string, passwort: string): string {
  const adresse = new URL(url);
  adresse.username = rolle;
  adresse.password = passwort;
  return adresse.toString();
}

/** Setzt die psql-Variablen ein: `:'name'` wird zum Literal. */
export function psqlEinsetzen(sql: string, werte: Readonly<Record<string, string>>): string {
  return sql.replace(/:'([a-z_]+)'/g, (_ganz, name: string) => escapeLiteral(werte[name] ?? ''));
}

async function rolleEntfernen(pool: pg.Pool, ...rollen: string[]): Promise<void> {
  const da = (await pool.query<{ rolname: string }>('SELECT rolname FROM pg_roles WHERE rolname = ANY($1)', [rollen])).rows.map((zeile) => escapeIdentifier(zeile.rolname)).join(', ');
  if (da !== '') {
    await pool.query(`DROP OWNED BY ${da} CASCADE; DROP ROLE ${da};`);
  }
}

export async function einrichtungAnlegen(url: string): Promise<Einrichtung> {
  const lauf = randomBytes(5).toString('hex');
  const schema = `inst_${lauf}`;
  const namen = { installer: `${schema}_installer`, leser: `${schema}_leser` };
  const werte = { installer_passwort: randomBytes(12).toString('hex'), leser_passwort: randomBytes(12).toString('hex') };
  const pool = new pg.Pool({ connectionString: url, max: 4 });
  const installerUrl = adresseAls(url, namen.installer, werte.installer_passwort);
  const leserUrl = adresseAls(url, namen.leser, werte.leser_passwort);
  const installer = new pg.Pool({ connectionString: installerUrl, max: 3 });
  const leser = new pg.Pool({ connectionString: leserUrl, max: 2 });
  // Tests beenden Verbindungen der Installer-Rolle; die ruhenden hier melden das sonst ohne Empfänger.
  installer.on('error', () => undefined);
  const verbinden = verbindenAlsErstellen(installerUrl);
  const passwoerter: string[] = [];
  const modulRollen = [`${schema}_modul`, `${schema}_agent`, `${schema}_code`];

  const schemaEntfernen = async (): Promise<void> => {
    await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await rolleEntfernen(pool, ...modulRollen);
  };
  return {
    schema,
    modulRolle: `${schema}_modul`,
    agentRolle: `${schema}_agent`,
    codeRolle: `${schema}_code`,
    installerRolle: namen.installer,
    leserRolle: namen.leser,
    installerUrl,
    leserUrl,
    pool,
    leser,
    passwoerter,
    zugaenge: {
      installer,
      kern: pool,
      leserRolle: namen.leser,
      verbindenAls: (rolle, passwort) => {
        passwoerter.push(passwort);
        return verbinden(rolle, passwort);
      },
    },
    einrichten: async (schemata = []) => {
      const client = await pool.connect();
      try {
        await client.query(psqlEinsetzen(einrichtenSql({ ...namen, schemata }), werte));
      } catch (fehler) {
        await client.query('ROLLBACK');
        throw fehler;
      } finally {
        client.release();
      }
    },
    schemaEntfernen,
    abbauen: async () => {
      await installer.end();
      await leser.end();
      await schemaEntfernen();
      await rolleEntfernen(pool, namen.installer, namen.leser);
      const uebrig = await pool.query('SELECT rolname FROM pg_roles WHERE rolname LIKE $1', [`${schema.replaceAll('_', '\\_')}%`]);
      await pool.end();
      if (uebrig.rows.length > 0) {
        throw new Error(`Rollen übrig: ${JSON.stringify(uebrig.rows)}`);
      }
    },
  };
}

export interface PaketWunsch {
  readonly version?: string;
  readonly migrationen?: readonly string[];
  readonly views?: Readonly<Record<string, string>>;
  readonly rechte?: string;
  /** Weitere Dateien im Paket, etwa Vorlagen. */
  readonly vorlagen?: Readonly<Record<string, Buffer>>;
  readonly manifest?: Readonly<Record<string, unknown>>;
  readonly ansicht?: Readonly<Record<string, unknown>>;
}

/** Eine Migration, wie die Module sie schreiben: eigene Transaktion, eigene Buchung. */
export function migration(schema: string, nummer: number, sql: string): string {
  const buchfuehrung =
    nummer === 1 ? `CREATE TABLE ${schema}._migration (version int PRIMARY KEY, herkunft text NOT NULL, angewendet_am timestamptz NOT NULL DEFAULT now());` : '';
  return `BEGIN;\n${buchfuehrung}\n${sql}\nINSERT INTO ${schema}._migration (version, herkunft) VALUES (${String(nummer)}, coalesce(nullif(current_setting('fach.herkunft', true), ''), 'unbekannt'));\nCOMMIT;\n`;
}

export function grundMigration(schema: string): string {
  return migration(schema, 1, `CREATE TABLE ${schema}.zeile (id text PRIMARY KEY, titel text NOT NULL, am timestamptz NOT NULL DEFAULT now()); INSERT INTO ${schema}.zeile (id, titel) VALUES ('z-1', 'Erste');`);
}

export function listenView(schema: string, titel = 'titel'): string {
  return `CREATE VIEW ${schema}.v_modul_liste AS SELECT id, ${titel} AS titel, 'gruen'::text AS status, am AS aktualisiert_am FROM ${schema}.zeile;`;
}

export function widgetView(schema: string): string {
  return `CREATE VIEW ${schema}.v_modul_anzahl AS SELECT 'Zeilen'::text AS titel, count(*)::int AS wert, NULL::text AS einheit, NULL::text AS hinweis, NULL::text AS stand FROM ${schema}.zeile;`;
}

export function paketBauen(schema: string, wunsch: PaketWunsch = {}): Paket {
  const version = wunsch.version ?? '1.0.0';
  const manifest = {
    manifest: 1,
    kennung: KENNUNG,
    name: 'Installermodul',
    version,
    lizenz: 'Apache-2.0',
    herausgeber: 'Beispiel',
    quelle: 'https://github.com/beispiel/modul',
    kern: '>=2.0.0',
    gruppe: { kennung: 'module', name: 'Module' },
    menue: [],
    widgets: [{ kennung: 'anzahl', titel: 'Anzahl', groessen: { min: '1x1', standard: '1x1' }, quelle: { view: 'v_modul_anzahl' } }],
    einstellungen: [],
    rechte: [],
    agenten: [{ kennung: 'helfer', name: 'Helfer', zweck: 'Schreibt Zeilen.', datenbank: true }],
    ereignisse: [],
    ansicht: {
      kennung: KENNUNG,
      menuename: 'Installermodul',
      ansicht: 'liste-detail',
      view: 'v_modul_liste',
      spalten: [{ name: 'titel', label: 'Titel' }],
      rollen: ['betriebs_admin'],
      eingriffe: [],
      fach: { schema, mindestens: 1 },
      ...wunsch.ansicht,
    },
    ...wunsch.manifest,
  };
  const dateien = new Map<string, string>([['cockpit-modul.yaml', stringify(manifest)]]);
  (wunsch.migrationen ?? [grundMigration(schema)]).forEach((sql, stelle) => {
    dateien.set(`sql/${schema}/${String(stelle + 1).padStart(4, '0')}_schritt.sql`, sql);
  });
  for (const [name, sql] of Object.entries({ v_modul_liste: listenView(schema), v_modul_anzahl: widgetView(schema), ...wunsch.views })) {
    dateien.set(`sql/views/${name}.sql`, sql);
  }
  if (wunsch.rechte !== undefined) {
    dateien.set('sql/rechte.sql', wunsch.rechte);
  }
  const roh = new Map([...[...dateien].map(([pfad, text]) => [pfad, Buffer.from(text)] as const), ...Object.entries(wunsch.vorlagen ?? {})]);
  const inhaltSumme = createHash('sha256').update(JSON.stringify([...roh])).digest('hex');
  return { quelle: { art: 'github', host: 'github.com', besitzer: 'beispiel', repo: 'modul', fremd: true }, version, commit: COMMIT, inhaltSumme, dateien, roh, pfade: [...roh.keys()] };
}

/** Der Antrag zu einem Paket, bestätigt und in Arbeit, wie ihn der Dienst übergibt. */
export async function antragAnlegen(pool: pg.Pool, paket: Paket, bis: 'freigegeben' | 'laeuft' = 'laeuft'): Promise<number> {
  await pool.query(`UPDATE cockpit.eingriff SET status = 'fehlgeschlagen' WHERE art = 'modul-installieren' AND status = 'laeuft'`);
  const pruefung = await pool.query<{ id: number }>(
    `INSERT INTO cockpit.modul_pruefung (quelle, version, angefragt_von) VALUES ('github.com/beispiel/modul', $1, 'konto-1') RETURNING id::int AS id`,
    [paket.version],
  );
  const pruefungId = pruefung.rows[0]?.id;
  await pool.query(
    `UPDATE cockpit.modul_pruefung SET status = 'geprueft', "commit" = $2, inhalt_summe = $3, manifest = $4::jsonb, schritte = '{}', fremd = true WHERE id = $1`,
    [pruefungId, paket.commit, paket.inhaltSumme, JSON.stringify({ kennung: KENNUNG })],
  );
  const antrag = await pool.query<{ id: number }>(
    `INSERT INTO cockpit.eingriff (art, modul_kennung, pruefung_id, beantragt_von) VALUES ('modul-installieren', $1, $2, 'konto-1') RETURNING id::int AS id`,
    [KENNUNG, pruefungId],
  );
  const id = antrag.rows[0]?.id ?? 0;
  await pool.query(`UPDATE cockpit.eingriff SET status = 'freigegeben' WHERE id = $1`, [id]);
  if (bis === 'laeuft') {
    await pool.query(`UPDATE cockpit.eingriff SET status = 'laeuft' WHERE id = $1`, [id]);
  }
  return id;
}

export async function registryLeeren(pool: pg.Pool): Promise<void> {
  await pool.query('DELETE FROM cockpit.eingriff');
  await pool.query('DELETE FROM cockpit.modul_pruefung');
  await pool.query('DELETE FROM cockpit.modul WHERE kennung = $1', [KENNUNG]);
  await pool.query('DELETE FROM cockpit.modul_quelle_stand');
}

/** GitHub für genau diese Pakete: Tag `v<version>` → Commit → Archiv. Alles andere ist 404. */
export function githubNachbauen(pakete: readonly Paket[]): typeof fetch {
  const antworten = new Map<string, () => Response>();
  pakete.forEach((paket, stelle) => {
    const { besitzer, repo } = paket.quelle;
    const commit = String(stelle + 1).repeat(40);
    const ordner = `${repo}-${commit}`;
    const archiv = gzipSync(
      Buffer.concat([
        tarBlock({ path: `${ordner}/`, type: 'Directory' }),
        ...[...paket.roh].map(([pfad, inhalt]) => tarBlock({ path: `${ordner}/${pfad}`, inhalt })),
        Buffer.alloc(1024),
      ]),
    );
    antworten.set(`https://api.github.com/repos/${besitzer}/${repo}/git/ref/tags/v${paket.version}`, () => Response.json({ object: { type: 'commit', sha: commit } }));
    antworten.set(`https://codeload.github.com/${besitzer}/${repo}/tar.gz/${commit}`, () => new Response(new Uint8Array(archiv)));
  });
  return (eingabe) => Promise.resolve(antworten.get(String(eingabe))?.() ?? Response.json({}, { status: 404 }));
}
