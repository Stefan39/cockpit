/**
 * `kern-update` (COPI-261): womit ein Skript auf dem Server einen freigegebenen Antrag der Art `cockpit-image` ausführt. Das
 * Cockpit selbst aktualisiert weiter nichts; die Befehle gibt es nur im Server-Kommando. `erledigt` gibt es auch hier nicht:
 * das setzt nur ein Cockpit mit dem Ziel, das Anfragen annimmt (`status/instanz-speicher.ts`).
 *
 *   * `naechster` — der älteste freigegebene Antrag als `<id> <version> <digest>`, sonst nichts.
 *   * `start <id>` — `freigegeben` → `laeuft`.
 *   * `status <id>` — der Status des Antrags.
 *   * `fehlgeschlagen <id> <grund>` — `laeuft` → `fehlgeschlagen`, der Grund nur aus `GRUENDE`.
 *
 * Exit-Codes: 0 erledigt, 2 falsche Bedienung, 3 nur „der Antrag steht in einem anderen Status“, 4 nur „diesen Antrag gibt es
 * nicht“; alles andere 1, das Skript behandelt es als „unbekannt“. Auf stdout steht nur, was das Skript liest.
 */
import type pg from 'pg';
import { eingriffLesen, eingriffWeiterschalten, type Uebergang } from '../status/eingriff-speicher.js';
import type { CliUmgebung } from './befehle.js';
import { EXIT_ABGELEHNT, EXIT_ANDERER_STATUS, EXIT_ERLEDIGT, EXIT_KEIN_ANTRAG } from './exit.js';

const GRUENDE = {
  platz: 'Auf dem Server ist nicht genug Platz.',
  sicherung: 'Die Sicherung vor dem Update ist gescheitert.',
  laden: 'Das neue Image ließ sich nicht laden.',
  version: 'Die Version im Image passt nicht zum Antrag.',
  migration: 'Die Migration der Datenbank ist gescheitert.',
  start: 'Das Cockpit ist mit dem neuen Image nicht gestartet.',
} as const;

type Grund = keyof typeof GRUENDE;

export type KernUpdate =
  | { readonly befehl: 'kern-update'; readonly aktion: 'naechster' }
  | { readonly befehl: 'kern-update'; readonly aktion: 'start' | 'status'; readonly id: number }
  | { readonly befehl: 'kern-update'; readonly aktion: 'fehlgeschlagen'; readonly id: number; readonly grund: Grund };

const NUTZUNG_FEHLER = 'Erwartet: kern-update naechster | start <id> | status <id> | fehlgeschlagen <id> <grund>.';

/**
 * Die Verbindung des Server-Kommandos. Nur `kern-update` bekommt Zeitgrenzen: cron ruft es alle zwei Minuten auf, und bei einer
 * hängenden Datenbank sammelten sich sonst die Prozesse. Eine Migration dagegen darf dauern.
 */
export function poolEinstellungen(befehl: string | undefined, connectionString: string | undefined): pg.PoolConfig {
  return {
    ...(connectionString ? { connectionString } : {}),
    ...(befehl === 'kern-update' ? { connectionTimeoutMillis: 5_000, lock_timeout: 5_000, statement_timeout: 8_000, query_timeout: 10_000 } : {}),
  };
}

const KEIN_ANTRAG = 'Diesen Antrag gibt es nicht.';

/** So viele Wörter nach der Aktion nimmt jede genau. */
const ANGABEN = { naechster: 0, start: 1, status: 1, fehlgeschlagen: 2 } as const;

/** Die Nummer eines Antrags: positiv, ohne führende Null, passt in eine Datenbank-`int`. */
function nummer(wert: string): number | undefined {
  return /^[1-9][0-9]{0,9}$/.test(wert) && Number(wert) <= 2_147_483_647 ? Number(wert) : undefined;
}

function istAktion(wert: string): wert is keyof typeof ANGABEN {
  return Object.hasOwn(ANGABEN, wert);
}

function istGrund(wert: string): wert is Grund {
  return Object.hasOwn(GRUENDE, wert);
}

/** Die Wörter nach `kern-update`. */
export function kernUpdateLesen([aktion = '', ...angaben]: readonly string[]): KernUpdate | { readonly fehler: string } {
  if (!istAktion(aktion) || angaben.length !== ANGABEN[aktion]) {
    return { fehler: NUTZUNG_FEHLER };
  }
  if (aktion === 'naechster') {
    return { befehl: 'kern-update', aktion };
  }
  const [erste = '', grund = ''] = angaben;
  const id = nummer(erste);
  if (id === undefined) {
    return { fehler: '<id> muss die Nummer eines Antrags sein.' };
  }
  if (aktion !== 'fehlgeschlagen') {
    return { befehl: 'kern-update', aktion, id };
  }
  return istGrund(grund) ? { befehl: 'kern-update', aktion, id, grund } : { fehler: `<grund> muss einer von ${Object.keys(GRUENDE).join(', ')} sein.` };
}

async function naechsterAusgeben({ pool, ausgabe }: CliUmgebung): Promise<number> {
  const ergebnis = await pool.query<{ id: number; ziel_version: string; ziel_digest: string }>(
    `SELECT id::int AS id, ziel_version, ziel_digest FROM cockpit.eingriff WHERE art = 'cockpit-image' AND status = 'freigegeben' ORDER BY id LIMIT 1`,
  );
  const antrag = ergebnis.rows[0];
  if (antrag !== undefined) {
    ausgabe(`${String(antrag.id)} ${antrag.ziel_version} ${antrag.ziel_digest}`);
  }
  return EXIT_ERLEDIGT;
}

async function weiterschalten({ pool, fehlerausgabe }: CliUmgebung, id: number, uebergang: Uebergang, jetzt: Date): Promise<number> {
  const ergebnis = await eingriffWeiterschalten(pool, id, uebergang, 'konsole', jetzt);
  if (ergebnis.ok) {
    return EXIT_ERLEDIGT;
  }
  if (ergebnis.grund === 'unbekannt') {
    fehlerausgabe(KEIN_ANTRAG);
    return EXIT_KEIN_ANTRAG;
  }
  if (ergebnis.grund !== 'status') {
    fehlerausgabe('Der Antrag ließ sich nicht weiterschalten.');
    return EXIT_ABGELEHNT;
  }
  fehlerausgabe(`Der Antrag steht in „${ergebnis.status}“.`);
  return EXIT_ANDERER_STATUS;
}

export async function kernUpdateAusfuehren(umgebung: CliUmgebung, befehl: KernUpdate): Promise<number> {
  if (befehl.aktion === 'naechster') {
    return naechsterAusgeben(umgebung);
  }
  const jetzt = umgebung.jetzt?.() ?? new Date();
  // Die Art steht seit dem Antrag fest, vorab gelesen genügt: ein Antrag anderer Art ist für diese Befehle keiner.
  const antrag = await eingriffLesen(umgebung.pool, befehl.id, jetzt);
  if (antrag?.art !== 'cockpit-image') {
    umgebung.fehlerausgabe(KEIN_ANTRAG);
    return EXIT_KEIN_ANTRAG;
  }
  if (befehl.aktion === 'status') {
    umgebung.ausgabe(antrag.status);
    return EXIT_ERLEDIGT;
  }
  const uebergang: Uebergang = befehl.aktion === 'fehlgeschlagen' ? { nach: 'fehlgeschlagen', grund: GRUENDE[befehl.grund] } : { nach: 'laeuft' };
  return weiterschalten(umgebung, befehl.id, uebergang, jetzt);
}
