/**
 * Gemeinsames der Smoke-Helfer (COPI-261): Beispielpakete, ein nachgebautes GitHub und das Warten auf eine Zeile. Läuft im Image und wird nur
 * eingehängt.
 *
 * Manifest, `tarBlock` und das nachgebaute GitHub spiegeln `paketBauen` und `githubNachbauen` in `test/installer-hilfen.ts` und
 * `test/tar-hilfen.ts`; im Image gibt es die Tests nicht.
 */
import { createHash } from 'node:crypto';
import { setTimeout as warten } from 'node:timers/promises';
import { gzipSync } from 'node:zlib';
import { Header } from 'tar/core';
import { installerDienst } from './dist/installer/dienst.js';
import { gemeldeteVersion } from './dist/status/instanz.js';

/** Ein Paket mit einer Listen-Ansicht über `<schema>.zeile`; `zusatz` ergänzt das Manifest, `dateien` das Paket. */
export function paket({ kennung, name, schema, version = '1.0.0', zusatz = {}, dateien = {} }) {
  const manifest = {
    manifest: 1,
    kennung,
    name,
    version,
    lizenz: 'Apache-2.0',
    herausgeber: 'Beispiel',
    quelle: `https://github.com/beispiel/${kennung}`,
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
      kennung,
      menuename: name,
      ansicht: 'liste-detail',
      view: `v_modul_${kennung}`,
      spalten: [{ name: 'titel', label: 'Titel' }],
      rollen: ['betriebs_admin'],
      eingriffe: [],
      fach: { schema, mindestens: 1 },
    },
    ...zusatz,
  };
  return {
    manifest,
    dateien: {
      // JSON ist gültiges YAML.
      'cockpit-modul.yaml': JSON.stringify(manifest),
      [`sql/${schema}/0001_zeile.sql`]: `BEGIN;
CREATE TABLE ${schema}._migration (version int PRIMARY KEY, herkunft text NOT NULL);
CREATE TABLE ${schema}.zeile (id text PRIMARY KEY, titel text NOT NULL);
INSERT INTO ${schema}.zeile VALUES ('z-1', 'Aus dem Paket');
INSERT INTO ${schema}._migration VALUES (1, 'smoke');
COMMIT;`,
      [`sql/views/v_modul_${kennung}.sql`]: `CREATE VIEW ${schema}.v_modul_${kennung} AS SELECT id, titel, 'gruen'::text AS status, now() AS aktualisiert_am FROM ${schema}.zeile;`,
      ...dateien,
    },
  };
}

function tarBlock(path, inhalt, type = 'File') {
  const daten = Buffer.from(inhalt);
  const kopf = Buffer.alloc(512);
  new Header({ path, type, mode: 0o644, size: daten.length }).encode(kopf, 0);
  return Buffer.concat([kopf, daten, Buffer.alloc((512 - (daten.length % 512)) % 512)]);
}

/** `fetch` für den Installer: kennt nur diese Pakete, alles andere ist 404. Kein Paket kommt aus dem Netz. */
function github(pakete) {
  const antworten = new Map();
  for (const { manifest, dateien } of pakete) {
    const repo = manifest.quelle.replace('https://github.com/', '');
    const commit = createHash('sha1').update(`${repo}@${manifest.version}`).digest('hex');
    const bloecke = Object.entries(dateien).map(([pfad, inhalt]) => tarBlock(`smoke/${pfad}`, inhalt));
    const archiv = gzipSync(Buffer.concat([tarBlock('smoke/', '', 'Directory'), ...bloecke, Buffer.alloc(1024)]));
    antworten.set(`https://api.github.com/repos/${repo}/git/ref/tags/v${manifest.version}`, () => Response.json({ object: { type: 'commit', sha: commit } }));
    antworten.set(`https://codeload.github.com/${repo}/tar.gz/${commit}`, () => new Response(new Uint8Array(archiv)));
  }
  return async (adresse) => antworten.get(String(adresse))?.() ?? Response.json({}, { status: 404 });
}

/** Lässt den Dienst aus `dist/installer` laufen, bis `arbeit` fertig ist; nur GitHub ist nachgebaut. */
export async function mitInstaller(pakete, optionen, arbeit) {
  const ende = new AbortController();
  const zeile = (felder, msg) => console.log(msg, JSON.stringify(felder));
  const dienst = installerDienst({
    installerUrl: process.env.COCKPIT_INSTALLER_URL,
    kernUrl: process.env.DATABASE_URL,
    leserRolle: new URL(process.env.COCKPIT_LESER_URL).username,
    holen: github(pakete),
    log: { info: zeile, warn: zeile, error: zeile },
    // Wie `index.ts`: bei einer anderen Version als der des Cockpits hielte der Installer an.
    version: gemeldeteVersion(),
    signal: ende.signal,
    taktMs: 100,
    ...optionen,
  });
  try {
    await arbeit();
  } finally {
    ende.abort();
    await dienst;
  }
}

/** Wartet auf `status` = `was`; endet die Zeile anders, wirft es mit ihrem Grund. */
export async function bis(pool, sql, werte, was, sekunden = 30) {
  for (let versuch = 0; versuch < sekunden * 10; versuch += 1) {
    const zeile = (await pool.query(sql, werte)).rows[0];
    if (zeile?.status === was) {
      return zeile;
    }
    if (['abgelehnt', 'fehlgeschlagen', 'erledigt'].includes(zeile?.status)) {
      throw new Error(`${zeile.status}: ${zeile.grund}`);
    }
    await warten(100);
  }
  throw new Error(`„${was}“ nicht erreicht`);
}
