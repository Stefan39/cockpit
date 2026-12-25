/**
 * Helfer für `smoke-schema.sh` und `smoke-code.sh` (COPI-261), läuft im Image und wird nur dort eingehängt; er gehört nicht dazu.
 *
 *   einrichten   führt die Ausgabe von `installer-sql` aus (Standardeingabe: SQL), mit den Passwörtern aus der Umgebung
 *   installieren prüft und installiert ein Beispielpaket mit dem Dienst aus `dist/installer`; GitHub ist hier nachgebaut,
 *                das Paket kommt nicht aus dem Netz
 *   aufraeumen   entfernt Schema und Rollen wieder (sie gelten für den ganzen Datenbankserver)
 */
import { text } from 'node:stream/consumers';
import pg from 'pg';
import { bis, mitInstaller, paket } from './smoke-hilfen.mjs';

const { DATABASE_URL, COCKPIT_INSTALLER_URL, COCKPIT_LESER_URL, SMOKE_SCHEMA: schema } = process.env;
const rollen = [COCKPIT_INSTALLER_URL, COCKPIT_LESER_URL].map((adresse) => new URL(adresse).username);
const pool = new pg.Pool({ connectionString: DATABASE_URL, max: 2 });

async function einrichten() {
  const passwoerter = { installer_passwort: new URL(COCKPIT_INSTALLER_URL).password, leser_passwort: new URL(COCKPIT_LESER_URL).password };
  const sql = (await text(process.stdin)).replace(/:'([a-z_]+)'/g, (_ganz, name) => pg.escapeLiteral(passwoerter[name]));
  await pool.query(sql);
}

async function installieren() {
  const beispiel = paket({ kennung: 'smokemodul', name: 'Smokemodul', schema });
  await mitInstaller([beispiel], {}, async () => {
    const pruefung = (await pool.query(`INSERT INTO cockpit.modul_pruefung (quelle, version, angefragt_von) VALUES ($1, '1.0.0', 'smoke') RETURNING id`, [beispiel.manifest.quelle])).rows[0].id;
    await bis(pool, 'SELECT status, grund FROM cockpit.modul_pruefung WHERE id = $1', [pruefung], 'geprueft');
    const antrag = (await pool.query(`INSERT INTO cockpit.eingriff (art, modul_kennung, pruefung_id, beantragt_von) VALUES ('modul-installieren', 'smokemodul', $1, 'smoke') RETURNING id`, [pruefung]))
      .rows[0].id;
    await pool.query(`UPDATE cockpit.eingriff SET status = 'freigegeben' WHERE id = $1`, [antrag]);
    await bis(pool, 'SELECT status, fehler_grund AS grund FROM cockpit.eingriff WHERE id = $1', [antrag], 'erledigt');
  });
  const leser = new pg.Client({ connectionString: COCKPIT_LESER_URL });
  await leser.connect();
  const gelesen = await leser.query(`SELECT titel FROM ${pg.escapeIdentifier(schema)}.v_modul_smokemodul`);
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
