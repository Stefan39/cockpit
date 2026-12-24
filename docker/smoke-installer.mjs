/**
 * Helfer für `smoke-schema.sh` (COPI-261), läuft im Image und wird nur dort eingehängt; er gehört nicht dazu.
 *
 *   einrichten   führt die Ausgabe von `installer-sql` aus (Standardeingabe: SQL), mit den Passwörtern aus der Umgebung
 *   installieren prüft und installiert ein Beispielpaket mit dem Dienst aus `dist/installer`; GitHub ist hier nachgebaut,
 *                das Paket kommt nicht aus dem Netz
 *   aufraeumen   entfernt Schema und Rollen wieder (sie gelten für den ganzen Datenbankserver)
 */
import { text } from 'node:stream/consumers';
import { setTimeout as warten } from 'node:timers/promises';
import { gzipSync } from 'node:zlib';
import pg from 'pg';
import { Header } from 'tar/core';
import { installerDienst } from './dist/installer/dienst.js';
import { gemeldeteVersion } from './dist/status/instanz.js';

const { DATABASE_URL, COCKPIT_INSTALLER_URL, COCKPIT_LESER_URL, SMOKE_SCHEMA: schema } = process.env;
const rollen = [COCKPIT_INSTALLER_URL, COCKPIT_LESER_URL].map((adresse) => new URL(adresse).username);
const pool = new pg.Pool({ connectionString: DATABASE_URL, max: 2 });

async function einrichten() {
  const passwoerter = { installer_passwort: new URL(COCKPIT_INSTALLER_URL).password, leser_passwort: new URL(COCKPIT_LESER_URL).password };
  const sql = (await text(process.stdin)).replace(/:'([a-z_]+)'/g, (_ganz, name) => pg.escapeLiteral(passwoerter[name]));
  await pool.query(sql);
}

// Manifest, Dateien, `tarBlock` und das nachgebaute GitHub spiegeln `paketBauen` und `githubNachbauen` in
// `test/installer-hilfen.ts` und `test/tar-hilfen.ts`; im Image gibt es die Tests nicht.
const manifest = {
  manifest: 1,
  kennung: 'smokemodul',
  name: 'Smokemodul',
  version: '1.0.0',
  lizenz: 'Apache-2.0',
  herausgeber: 'Beispiel',
  quelle: 'https://github.com/beispiel/smoke',
  // Jede Version, auch Vorabversionen: die CI baut das Image als `0.0.0-ci`.
  kern: '>=0.0.0-0',
  gruppe: { kennung: 'module', name: 'Module' },
  menue: [],
  widgets: [],
  einstellungen: [],
  rechte: [],
  agenten: [],
  ereignisse: [],
  ansicht: {
    kennung: 'smokemodul',
    menuename: 'Smokemodul',
    ansicht: 'liste-detail',
    view: 'v_modul_smoke',
    spalten: [{ name: 'titel', label: 'Titel' }],
    rollen: ['betriebs_admin'],
    eingriffe: [],
    fach: { schema, mindestens: 1 },
  },
};

const DATEIEN = {
  // JSON ist gültiges YAML.
  'cockpit-modul.yaml': JSON.stringify(manifest),
  [`sql/${schema}/0001_zeile.sql`]: `BEGIN;
CREATE TABLE ${schema}._migration (version int PRIMARY KEY, herkunft text NOT NULL);
CREATE TABLE ${schema}.zeile (id text PRIMARY KEY, titel text NOT NULL);
INSERT INTO ${schema}.zeile VALUES ('z-1', 'Aus dem Paket');
INSERT INTO ${schema}._migration VALUES (1, 'smoke');
COMMIT;`,
  'sql/views/v_modul_smoke.sql': `CREATE VIEW ${schema}.v_modul_smoke AS SELECT id, titel, 'gruen'::text AS status, now() AS aktualisiert_am FROM ${schema}.zeile;`,
};

function tarBlock(path, inhalt, type = 'File') {
  const daten = Buffer.from(inhalt);
  const kopf = Buffer.alloc(512);
  new Header({ path, type, mode: 0o644, size: daten.length }).encode(kopf, 0);
  return Buffer.concat([kopf, daten, Buffer.alloc((512 - (daten.length % 512)) % 512)]);
}

function github() {
  const commit = '1'.repeat(40);
  const archiv = gzipSync(
    Buffer.concat([tarBlock('smoke/', '', 'Directory'), ...Object.entries(DATEIEN).map(([pfad, inhalt]) => tarBlock(`smoke/${pfad}`, inhalt)), Buffer.alloc(1024)]),
  );
  const antworten = {
    'https://api.github.com/repos/beispiel/smoke/git/ref/tags/v1.0.0': () => Response.json({ object: { type: 'commit', sha: commit } }),
    [`https://codeload.github.com/beispiel/smoke/tar.gz/${commit}`]: () => new Response(new Uint8Array(archiv)),
  };
  return async (adresse) => antworten[String(adresse)]?.() ?? Response.json({}, { status: 404 });
}

async function bis(sql, werte, was) {
  for (let versuch = 0; versuch < 300; versuch += 1) {
    const zeile = (await pool.query(sql, werte)).rows[0];
    if (zeile.status === was) {
      return;
    }
    if (zeile.status === 'abgelehnt' || zeile.status === 'fehlgeschlagen') {
      throw new Error(`${zeile.status}: ${zeile.grund}`);
    }
    await warten(100);
  }
  throw new Error(`„${was}“ nicht erreicht`);
}

async function installieren() {
  const ende = new AbortController();
  const zeile = (felder, msg) => console.log(msg, JSON.stringify(felder));
  const dienst = installerDienst({
    installerUrl: COCKPIT_INSTALLER_URL,
    kernUrl: DATABASE_URL,
    leserRolle: rollen[1],
    holen: github(),
    log: { info: zeile, warn: zeile, error: zeile },
    // Wie `index.ts`: bei einer anderen Version als der des Cockpits hielte der Installer an.
    version: gemeldeteVersion(),
    signal: ende.signal,
    taktMs: 100,
  });
  try {
    const pruefung = (await pool.query(`INSERT INTO cockpit.modul_pruefung (quelle, version, angefragt_von) VALUES ($1, '1.0.0', 'smoke') RETURNING id`, [manifest.quelle])).rows[0].id;
    await bis('SELECT status, grund FROM cockpit.modul_pruefung WHERE id = $1', [pruefung], 'geprueft');
    const antrag = (await pool.query(`INSERT INTO cockpit.eingriff (art, modul_kennung, pruefung_id, beantragt_von) VALUES ('modul-installieren', 'smokemodul', $1, 'smoke') RETURNING id`, [pruefung]))
      .rows[0].id;
    await pool.query(`UPDATE cockpit.eingriff SET status = 'freigegeben' WHERE id = $1`, [antrag]);
    await bis('SELECT status, fehler_grund AS grund FROM cockpit.eingriff WHERE id = $1', [antrag], 'erledigt');
  } finally {
    ende.abort();
    await dienst;
  }
  const leser = new pg.Client({ connectionString: COCKPIT_LESER_URL });
  await leser.connect();
  const gelesen = await leser.query(`SELECT titel FROM ${pg.escapeIdentifier(schema)}.v_modul_smoke`);
  await leser.end();
  console.log('gelesen:', gelesen.rows[0]?.titel);
}

async function aufraeumen() {
  await pool.query(`DROP SCHEMA IF EXISTS ${pg.escapeIdentifier(schema)} CASCADE`);
  const da = await pool.query('SELECT rolname FROM pg_roles WHERE rolname = ANY($1)', [[`${schema}_modul`, `${schema}_agent`, ...rollen]]);
  // Erst die Modulrollen: die Rolle des Installers hat an ihnen Rechte vergeben.
  const namen = da.rows.map((z) => z.rolname).sort((a, b) => Number(rollen.includes(a)) - Number(rollen.includes(b)));
  for (const name of namen) {
    await pool.query(`DROP OWNED BY ${pg.escapeIdentifier(name)} CASCADE; DROP ROLE ${pg.escapeIdentifier(name)}`);
  }
}

await { einrichten, installieren, aufraeumen }[process.argv[2]]();
await pool.end();
