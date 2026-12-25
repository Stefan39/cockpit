/**
 * Der Einstieg des Installers (`node dist/installer/index.js`, COPI-261): Umgebung und Voraussetzungen prüfen, dann der Dienst
 * (`dienst.ts`). Kein Port, keine fremden Programme; ins Netz geht er nur zu GitHub (`paket.ts`).
 *
 * Exit 0 nach einem Stoppsignal, 3 wenn das Schema `cockpit` nicht auf dem Stand des Images ist, sonst 1.
 */
import pg from 'pg';
import { startpruefung } from '../datenbank/migrationen.js';
import { fremderCodeAus } from '../module/code/signatur.js';
import { gemeldeteVersion } from '../status/instanz.js';
import { installerDienst } from './dienst.js';
import { rollenAusAdressen } from './einrichten-sql.js';
import { kurzText } from './einspielen.js';
import type { Log } from './lauf.js';
import { installerRechtePruefen } from './rollen.js';

const EXIT_SCHEMA_NICHT_AUF_STAND = 3;

/** Eine JSON-Zeile je Ereignis, mit den Feldern und Stufen wie im Log des Cockpits. */
function zeile(level: number): Log['info'] {
  return (felder, msg) => {
    process.stdout.write(`${JSON.stringify({ level, time: Date.now(), ...felder, msg })}\n`);
  };
}

const log: Log = { info: zeile(30), warn: zeile(40), error: zeile(50) };

function abbrechen(meldung: string, code = 1): never {
  process.stderr.write(`\nINSTALLER STARTET NICHT\n${meldung}\n\n`);
  process.exit(code);
}

function umgebung(name: string): string {
  return process.env[name]?.trim() || abbrechen(`${name} ist nicht gesetzt (docs/handbuch/betreuer/ersteinrichtung.md, „Installer einrichten“).`);
}

function fremderCode(): readonly string[] {
  try {
    return fremderCodeAus(process.env.COCKPIT_FREMDER_CODE);
  } catch (fehler) {
    return abbrechen((fehler as Error).message);
  }
}

async function mitPool<T>(url: string, arbeit: (pool: pg.Pool) => Promise<T>): Promise<T> {
  const pool = new pg.Pool({ connectionString: url, max: 1, connectionTimeoutMillis: 10_000 });
  pool.on('error', () => undefined);
  try {
    return await arbeit(pool);
  } finally {
    await pool.end();
  }
}

async function starten(signal: AbortSignal): Promise<void> {
  const installerUrl = umgebung('COCKPIT_INSTALLER_URL');
  const kernUrl = umgebung('DATABASE_URL');
  const rollen = rollenAusAdressen(installerUrl, umgebung('COCKPIT_LESER_URL'));
  const erlaubterCode = fremderCode();
  if ('fehler' in rollen) {
    abbrechen(rollen.fehler);
  }
  const schema = await mitPool(kernUrl, (pool) => startpruefung(pool));
  if (!schema.ok) {
    abbrechen(schema.meldung, EXIT_SCHEMA_NICHT_AUF_STAND);
  }
  const gruende = await mitPool(installerUrl, installerRechtePruefen);
  if (gruende.length > 0) {
    abbrechen(gruende.join('\n'));
  }
  await installerDienst({ installerUrl, kernUrl, leserRolle: rollen.leser, holen: fetch, log, version: gemeldeteVersion(), signal, fremderCode: erlaubterCode });
}

const ende = new AbortController();
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => ende.abort());
}

starten(ende.signal).then(
  () => process.exit(0),
  (fehler: unknown) => {
    log.error({ grund: kurzText(fehler instanceof Error ? fehler.message : 'unbekannt', 300) }, 'Installer: Start gescheitert');
    process.exit(1);
  },
);
